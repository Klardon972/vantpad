import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../core/audit.js';
import { checkAccountToken, dropAccountToken } from '../core/accounts.js';
import { accountForLicense, authenticate, createSession, getSession, hashPassword, sha256, verifyPassword } from '../core/auth.js';
import { MODULES, PERMISSIONS } from '../core/permissions.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';

// Einfache Bremse gegen Passwortraten: max. 10 Versuche pro IP in 10 Minuten
const attempts = new Map<string, { n: number; until: number }>();
function limit(ip: string) {
    const now = Date.now();
    const a = attempts.get(ip);
    if (!a || a.until < now) {
        attempts.set(ip, { n: 1, until: now + 600_000 });
        return;
    }
    if (++a.n > 10) throw new HttpError(429, 'Zu viele Anmeldeversuche. Bitte warte einige Minuten.');
}

export function authRoutes(app: FastifyInstance, ctx: AppContext) {
    /** Charakter für eine neue Web-Sitzung: der zuletzt genutzte (falls noch vorhanden), sonst bei genau einem Charakter dieser. */
    async function startCharacter(accountId: number): Promise<string | null> {
        const [r] = await ctx.requirePool().query<Row[]>('SELECT license, last_char FROM vp_accounts WHERE id = ?', [accountId]);
        const license = r[0]?.license as string | null;
        if (!license || !ctx.adapter) return (r[0]?.last_char as string) ?? null;
        const chars = await ctx.adapter.charactersOf(license);
        if (chars.some((c) => c.identifier === r[0].last_char)) return String(r[0].last_char);
        return chars.length === 1 ? chars[0].identifier : null;
    }

    /** Charaktere mit Fraktion und Rang, damit man bei der Auswahl sieht, mit welchen Rechten man arbeitet. */
    async function describeCharacters(chars: { identifier: string; firstname: string; lastname: string; job: string; jobGrade: number }[]) {
        if (!chars.length) return [];
        const pool = ctx.requirePool();
        const jobs = [...new Set(chars.map((c) => c.job))];
        const [f] = await pool.query<Row[]>(
            `SELECT f.job, f.label, f.color, r.grade, r.label AS rank FROM vp_factions f LEFT JOIN vp_ranks r ON r.faction_id = f.id
             WHERE f.enabled = 1 AND f.job IN (${jobs.map(() => '?').join(',')})`,
            jobs,
        );
        return chars.map((c) => {
            const mine = f.filter((x) => x.job === c.job);
            return {
                ...c,
                faction: mine[0] ? { label: String(mine[0].label), color: String(mine[0].color) } : null,
                rank: (mine.find((x) => Number(x.grade) === c.jobGrade)?.rank as string) ?? null,
            };
        });
    }

    app.post('/api/auth/login', async (req) => {
        limit(req.ip);
        const body = z.object({ username: z.string().min(1), password: z.string().min(1) }).parse(req.body);
        const pool = ctx.requirePool();
        const [rows] = await pool.query<Row[]>('SELECT id, password_hash, license FROM vp_accounts WHERE username = ?', [body.username]);
        const acc = rows[0];
        if (!acc?.password_hash || !(await verifyPassword(acc.password_hash, body.password))) {
            throw new HttpError(401, 'Benutzername oder Passwort ist falsch.');
        }
        const token = await createSession(ctx, Number(acc.id), await startCharacter(Number(acc.id)), false);
        return { token };
    });

    const usernameSchema = z
        .string()
        .trim()
        .min(3, 'Der Benutzername braucht mindestens 3 Zeichen.')
        .max(24, 'Der Benutzername darf höchstens 24 Zeichen haben.')
        .regex(/^[A-Za-z0-9._-]+$/, 'Erlaubt sind Buchstaben ohne Umlaute, Ziffern, Punkt, Bindestrich und Unterstrich.');
    const passwordSchema = z.string().min(8, 'Das Passwort braucht mindestens 8 Zeichen.').max(128, 'Das Passwort ist zu lang.');

    /**
     * Registrieren mit dem Token aus dem Spiel (/vantpad): Benutzername und Passwort festlegen, danach angemeldet.
     * Das Konto gehört zur FiveM-License, also zu allen Charakteren des Spielers.
     */
    app.post('/api/auth/register', async (req) => {
        limit(req.ip);
        const body = z.object({ token: z.string().min(8).max(40), username: usernameSchema, password: passwordSchema }).parse(req.body);
        const pool = ctx.requirePool();
        const t = await checkAccountToken(ctx, body.token, 'register');
        if (t.username) throw new HttpError(409, `Dieses Konto ist schon registriert. Dein Benutzername ist „${t.username}“.`);
        const [taken] = await pool.query<Row[]>('SELECT id FROM vp_accounts WHERE username = ?', [body.username]);
        if (taken[0]) throw new HttpError(409, 'Dieser Benutzername ist schon vergeben.');
        await pool.query('UPDATE vp_accounts SET username = ?, password_hash = ? WHERE id = ?', [body.username, await hashPassword(body.password), t.accountId]);
        await dropAccountToken(ctx, t.hash);
        await audit(pool, { actor: `account:${t.accountId}`, actorType: 'user', action: 'account.registered', targetType: 'account', targetId: t.accountId, data: { username: body.username } });
        return { token: await createSession(ctx, t.accountId, await startCharacter(t.accountId), false), username: body.username };
    });

    /** Passwort vergessen: neuer Token aus dem Spiel (/vantpad → „Passwort vergessen“), neues Passwort. Meldet alle Web-Sitzungen ab. */
    app.post('/api/auth/reset-password', async (req) => {
        limit(req.ip);
        const body = z.object({ token: z.string().min(8).max(40), password: passwordSchema }).parse(req.body);
        const pool = ctx.requirePool();
        const t = await checkAccountToken(ctx, body.token, 'reset');
        if (!t.username) throw new HttpError(400, 'Dieses Konto ist noch nicht registriert. Registriere dich zuerst.');
        await pool.query('UPDATE vp_accounts SET password_hash = ? WHERE id = ?', [await hashPassword(body.password), t.accountId]);
        await pool.query('DELETE FROM vp_sessions WHERE account_id = ? AND ingame = 0', [t.accountId]);
        await dropAccountToken(ctx, t.hash);
        await audit(pool, { actor: `account:${t.accountId}`, actorType: 'user', action: 'account.password_reset', targetType: 'account', targetId: t.accountId, data: {} });
        return { username: t.username };
    });

    /**
     * Anmeldung aus dem Ingame-Tablet. Der Einmal-Token der FiveM-Resource beweist nur, wer im Spiel sitzt (License + Charakter) –
     * hinein kommt man trotzdem nur über das eigene Konto:
     *  - noch kein Konto registriert → 403 { need: 'register' } (Registrieren mit dem Token aus /vantpad)
     *  - noch angemeldet (gültige Tablet-Sitzung desselben Kontos, `session`) → weiter ohne Passwort, Charakter aus dem Spiel
     *  - sonst (erstes Mal, nach dem Abmelden) → 401 { need: 'password', username }, dann mit `password` erneut
     * Der Token wird erst bei Erfolg verbraucht und gilt 15 Minuten.
     */
    app.post('/api/auth/ingame', async (req, reply) => {
        const body = z.object({ token: z.string().min(10).max(100), session: z.string().max(100).nullish(), password: z.string().max(128).nullish() }).parse(req.body);
        const pool = ctx.requirePool();
        await pool.query('DELETE FROM vp_login_tokens WHERE expires_at < UTC_TIMESTAMP()');
        const [rows] = await pool.query<Row[]>('SELECT license, identifier FROM vp_login_tokens WHERE token_hash = ?', [sha256(body.token)]);
        const lt = rows[0];
        if (!lt) throw new HttpError(401, 'Der Anmeldelink ist abgelaufen. Schließe das Tablet und öffne es erneut.');
        const acc = await accountForLicense(ctx, String(lt.license));
        const [ar] = await pool.query<Row[]>('SELECT username, password_hash FROM vp_accounts WHERE id = ?', [acc.id]);
        const username = (ar[0]?.username as string) ?? null;
        if (!username || !ar[0]?.password_hash) {
            return reply.status(403).send({ error: 'Du hast noch kein VantPad-Konto. Gib im Spiel /vantpad ein und registriere dich mit dem Token.', need: 'register' });
        }
        const finish = async (token: string) => {
            await pool.query('DELETE FROM vp_login_tokens WHERE token_hash = ?', [sha256(body.token)]);
            await pool.query('UPDATE vp_accounts SET last_char = ? WHERE id = ?', [lt.identifier, acc.id]);
            return { token, username };
        };
        // Noch angemeldet: bestehende Tablet-Sitzung desselben Kontos weiterverwenden, Charakter aus dem Spiel übernehmen
        if (body.session) {
            const [sr] = await pool.query<Row[]>('SELECT token_hash FROM vp_sessions WHERE token_hash = ? AND account_id = ? AND ingame = 1 AND expires_at > UTC_TIMESTAMP()', [
                sha256(body.session),
                acc.id,
            ]);
            if (sr[0]) {
                await pool.query('UPDATE vp_sessions SET identifier = ? WHERE token_hash = ?', [lt.identifier, sr[0].token_hash]);
                return finish(body.session);
            }
        }
        if (!body.password) return reply.status(401).send({ error: 'Bitte melde dich mit deinem Passwort an.', need: 'password', username });
        limit(req.ip + ':' + acc.id);
        if (!(await verifyPassword(String(ar[0].password_hash), body.password))) {
            return reply.status(401).send({ error: 'Das Passwort ist falsch.', need: 'password', username });
        }
        return finish(await createSession(ctx, acc.id, String(lt.identifier), true));
    });

    app.post('/api/auth/logout', async (req) => {
        const { session } = await authenticate(ctx, req);
        await ctx.requirePool().query('DELETE FROM vp_sessions WHERE token_hash = ?', [session.tokenHash]);
        return { ok: true };
    });

    /** Alles, was die Oberfläche nach dem Start braucht, in einer Anfrage. */
    app.get('/api/auth/me', async (req) => {
        const { session, access } = await authenticate(ctx, req);
        const pool = ctx.requirePool();
        const [prefRows] = await pool.query<Row[]>('SELECT prefs FROM vp_accounts WHERE id = ?', [session.accountId]);
        const prefs = prefRows[0]?.prefs ? (typeof prefRows[0].prefs === 'string' ? JSON.parse(prefRows[0].prefs) : prefRows[0].prefs) : {};
        const characters = session.license && ctx.adapter ? await describeCharacters(await ctx.adapter.charactersOf(session.license)) : [];
        let maxGrade = 0;
        if (access.faction) {
            const [mg] = await pool.query<Row[]>('SELECT MAX(grade) AS m FROM vp_ranks WHERE faction_id = ?', [access.faction.id]);
            maxGrade = Number(mg[0]?.m ?? 0);
        }
        const online = access.identifier ? ctx.fivem.players.get(access.identifier) : undefined;
        return {
            account: {
                id: session.accountId,
                username: session.username,
                superadmin: session.superadmin,
                ingame: session.ingame,
                canSuperuser: session.canSuperuser,
                superuser: session.superuser,
                suFaction: session.suFaction,
                suGrade: session.suGrade,
                groups: session.groups,
            },
            citizen: access.citizen,
            faction: access.faction,
            rank: access.rank ? { ...access.rank, maxGrade } : null,
            presence: { online: !!online, onDuty: online?.onDuty ?? false },
            perms: [...access.perms],
            modules: access.superadmin && !access.faction ? MODULES.map((m) => m.id) : (access.faction?.modules ?? []),
            characters: session.ingame ? [] : characters,
            prefs,
            framework: ctx.config.framework,
        };
    });

    /** Charakter wählen (nur Weblogin; ingame ist der Charakter durch das Spiel festgelegt). */
    app.post('/api/auth/character', async (req) => {
        const { session } = await authenticate(ctx, req);
        if (session.ingame) throw new HttpError(400, 'Im Spiel wird der Charakter automatisch gewählt.');
        const { identifier } = z.object({ identifier: z.string().nullable() }).parse(req.body);
        const pool = ctx.requirePool();
        if (identifier) {
            const chars = session.license && ctx.adapter ? await ctx.adapter.charactersOf(session.license) : [];
            if (!chars.some((c) => c.identifier === identifier)) throw new HttpError(403, 'Dieser Charakter gehört nicht zu deinem Konto.');
        }
        await pool.query('UPDATE vp_sessions SET identifier = ? WHERE token_hash = ?', [identifier, session.tokenHash]);
        await pool.query('UPDATE vp_accounts SET last_char = ? WHERE id = ?', [identifier, session.accountId]);
        return { ok: true };
    });

    /** Persönliche Einstellungen (Design, Akzentfarbe, Widgets, Schnellzugriffe). Wird automatisch gespeichert. */
    app.put('/api/auth/prefs', async (req) => {
        const { session } = await authenticate(ctx, req);
        const prefs = z
            .object({
                theme: z.enum(['dark', 'light', 'system']).optional(),
                accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
                density: z.enum(['compact', 'comfortable']).optional(),
                paperTone: z.enum(['light', 'dark']).optional(),
                widgets: z.array(z.string().max(32)).max(20).optional(),
                navOrder: z.array(z.string().max(32)).max(30).optional(),
                pinned: z.array(z.object({ label: z.string().max(40), to: z.string().max(200) })).max(12).optional(),
                navCollapsed: z.boolean().optional(),
            })
            .strict()
            .parse(req.body);
        await ctx.requirePool().query('UPDATE vp_accounts SET prefs = ? WHERE id = ?', [JSON.stringify(prefs), session.accountId]);
        return { ok: true };
    });

    /**
     * Superuser-Modus ein/aus (wie FiveNet SetSuperuserMode). Optional als andere Fraktion und Rang handeln,
     * z. B. um eine Fraktion einzurichten oder deren Sicht zu prüfen. Jeder Wechsel steht im Audit-Log.
     */
    app.post('/api/auth/superuser', async (req) => {
        const session = await getSession(ctx, req);
        if (!session) throw new HttpError(401, 'Bitte melde dich an.');
        if (!session.canSuperuser) throw new HttpError(403, 'Dein Konto darf den Superuser-Modus nicht nutzen.');
        const b = z
            .object({ enabled: z.boolean(), factionId: z.number().int().nullable().optional(), grade: z.number().int().nullable().optional() })
            .parse(req.body);
        const pool = ctx.requirePool();
        let factionId: number | null = null;
        if (b.enabled && b.factionId != null) {
            const [f] = await pool.query<Row[]>('SELECT id FROM vp_factions WHERE id = ?', [b.factionId]);
            if (!f[0]) throw new HttpError(404, 'Fraktion nicht gefunden.');
            factionId = b.factionId;
        }
        await pool.query('UPDATE vp_sessions SET superuser = ?, su_faction = ?, su_grade = ? WHERE token_hash = ?', [
            b.enabled ? 1 : 0,
            factionId,
            factionId != null ? (b.grade ?? null) : null,
            session.tokenHash,
        ]);
        await audit(pool, {
            actor: session.identifier ?? `account:${session.accountId}`,
            actorType: 'user',
            action: b.enabled ? 'superuser.on' : 'superuser.off',
            targetType: 'account',
            targetId: session.accountId,
            data: { factionId, grade: b.grade ?? null, groups: session.groups },
        });
        return { ok: true };
    });

    app.get('/api/catalog', async (req) => {
        await authenticate(ctx, req);
        return { modules: MODULES, permissions: PERMISSIONS };
    });

    void audit;
}
