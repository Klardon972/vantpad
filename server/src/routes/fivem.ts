import { ensureStyles, rememberEmd } from '../core/emdStyles.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../core/audit.js';
import { ACCOUNT_TOKEN_MINUTES, createAccountToken } from '../core/accounts.js';
import { accountForLicense, newToken, rememberGroups, safeEqual, sha256 } from '../core/auth.js';
import { syncWithFramework } from '../core/factions.js';
import { learnModels, modelsToResolve } from '../core/vehicles.js';
import { removeZone, setEmdState, syncZones, wantedPlates } from '../core/integrations.js';
import { dbInstance, importEntries, type JournalEntry } from '../core/offline.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';

/**
 * Schnittstelle für die FiveM-Resource. Authentifiziert über das gemeinsame Server-Token
 * (Convar `vantpad_token`). Spieler kommen nie direkt an diese Endpunkte.
 */
export function fivemRoutes(app: FastifyInstance, ctx: AppContext, onPlayers: () => void) {
    const guard = (req: FastifyRequest) => {
        const t = String(req.headers['x-vantpad-token'] ?? '');
        if (!safeEqual(t, ctx.config.serverToken)) throw new HttpError(401, 'Ungültiges Server-Token.');
        ctx.fivem.lastSeen = Date.now();
    };

    const gradeSchema = z.object({ grade: z.number().int(), name: z.string(), label: z.string() });
    const jobSchema = z.object({ name: z.string().min(1).max(50), label: z.string().max(100), grades: z.array(gradeSchema) });

    /** Beim Start der Resource und danach alle 5 Minuten: Framework, Jobs, Verbindungsdaten. */
    app.post('/api/fivem/hello', async (req) => {
        guard(req);
        const body = z
            .object({
                framework: z.enum(['esx', 'qbcore', 'standalone']).nullable(),
                version: z.string().max(20),
                serverName: z.string().max(200).optional(),
                connectionString: z.string().max(500).optional(),
                jobs: z.array(jobSchema).max(500).optional(),
            })
            .parse(req.body);
        ctx.fivem.framework = body.framework;
        ctx.fivem.resourceVersion = body.version;
        ctx.fivem.serverName = body.serverName ?? null;
        // Verbindungsdaten nur während der Einrichtung annehmen
        if (!ctx.config.setupComplete && body.connectionString) ctx.fivem.connectionString = body.connectionString;
        if (body.jobs) {
            ctx.fivem.jobs = body.jobs.map((j) => ({ ...j, source: 'fivem' as const }));
            if (ctx.pool && ctx.config.framework === 'standalone') {
                for (const j of body.jobs) {
                    await ctx.pool.query(
                        'INSERT INTO vp_framework_jobs (name, label, grades) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE label = VALUES(label), grades = VALUES(grades)',
                        [j.name, j.label, JSON.stringify(j.grades)],
                    );
                }
            }
        }
        let sync = null;
        if (ctx.config.setupComplete && ctx.adapter) sync = await syncWithFramework(ctx).catch(() => null);
        return { ok: true, setupComplete: ctx.config.setupComplete, publicUrl: ctx.config.publicUrl, sync };
    });

    /**
     * Nach dem Notbetrieb: Änderungen übernehmen. Gleiche Datenbank → nichts zu tun (Antwort „shared“),
     * sonst werden die Anfragen im Namen derselben Personen ausgeführt.
     */
    app.post('/api/fivem/offline-sync', async (req) => {
        guard(req);
        const entrySchema = z.object({
            id: z.number().int().positive(),
            method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']),
            url: z.string().startsWith('/api/').max(500),
            // Lua (json.encode) lässt nil-Felder ganz weg → fehlend = null
            body: z.string().max(2_000_000).nullish().transform((v) => v ?? null),
            createdId: z.string().max(64).nullish().transform((v) => v ?? null),
            license: z.string().min(5).max(64),
            identifier: z.string().max(64).nullish().transform((v) => v ?? null),
            createdAt: z.string(),
        });
        const body = z.object({ instance: z.string().max(64), entries: z.array(entrySchema).max(200) }).parse(req.body);
        const mine = await dbInstance(ctx);
        if (body.instance && body.instance === mine) {
            return { sameDatabase: true, results: body.entries.map((e) => ({ id: e.id, status: 'shared' as const })) };
        }
        // Spielerschnittstellen und Einrichtung nie über diesen Weg
        const safe = body.entries.filter((e) => !/^\/api\/(fivem|setup)\b/.test(e.url));
        const results = await importEntries(app, ctx, body.instance || 'unbekannt', safe as JournalEntry[]);
        const blocked = body.entries.filter((e) => !safe.includes(e)).map((e) => ({ id: e.id, status: 'failed' as const, result: 'nicht erlaubt' }));
        return { sameDatabase: false, results: [...results, ...blocked] };
    });

    /** Erzeugt einen Einmal-Anmeldelink für das Ingame-Tablet (15 min gültig, verbraucht bei erfolgreicher Anmeldung). */
    app.post('/api/fivem/login-token', async (req) => {
        guard(req);
        const body = z
            .object({ license: z.string().min(5).max(64), identifier: z.string().min(1).max(64), groups: z.array(z.string().max(40)).max(20).optional() })
            .parse(req.body);
        const pool = ctx.requirePool();
        // Konto sofort anlegen und Gruppen merken, damit der Superuser-Modus schon bei der ersten Anmeldung verfügbar ist
        if (body.groups) {
            await accountForLicense(ctx, body.license);
            await rememberGroups(ctx, body.license, body.groups);
        }
        const token = newToken();
        await pool.query('INSERT INTO vp_login_tokens (token_hash, license, identifier, expires_at) VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE))', [
            sha256(token),
            body.license,
            body.identifier,
        ]);
        return { token };
    });

    /**
     * /vantpad im Spiel: registriert → Benutzername; noch nicht → Registrierungstoken.
     * action 'reset' (Passwort vergessen) → Token zum Zurücksetzen. Ein neuer Token ersetzt den alten.
     */
    app.post('/api/fivem/account', async (req) => {
        guard(req);
        const body = z
            .object({ license: z.string().min(5).max(64), action: z.enum(['info', 'reset']).default('info'), groups: z.array(z.string().max(40)).max(20).optional() })
            .parse(req.body);
        const acc = await accountForLicense(ctx, body.license);
        if (body.groups) await rememberGroups(ctx, body.license, body.groups);
        const [r] = await ctx.requirePool().query<Row[]>('SELECT username FROM vp_accounts WHERE id = ?', [acc.id]);
        const username = (r[0]?.username as string) ?? null;
        const url = ctx.config.publicUrl || null;
        if (!username) return { registered: false, token: await createAccountToken(ctx, acc.id, 'register'), minutes: ACCOUNT_TOKEN_MINUTES, url };
        if (body.action === 'reset') return { registered: true, username, token: await createAccountToken(ctx, acc.id, 'reset'), minutes: ACCOUNT_TOKEN_MINUTES, url };
        return { registered: true, username, url };
    });

    const playerSchema = z.object({
        source: z.number().int(),
        license: z.string().max(64),
        identifier: z.string().max(64),
        name: z.string().max(100),
        job: z.string().max(50),
        grade: z.number().int(),
        onDuty: z.boolean(),
        x: z.number(),
        y: z.number(),
        z: z.number(),
        heading: z.number(),
        inVehicle: z.boolean(),
        hidden: z.boolean(),
        // Gruppen aus dem Spiel (ESX-Gruppe, QBCore-Rechte, ACE vantpad.superuser) – für den Superuser-Modus
        groups: z.array(z.string().max(40)).max(20).optional(),
    });

    const str = (n: number) => z.union([z.string(), z.number()]).transform((v) => String(v).slice(0, n)).nullish();
    /** Emergency Dispatch: besetzte Fahrzeuge und Leitstellen (Exports mannedvehicles / mannedcontrol). */
    const emdSchema = z.object({
        units: z
            .array(
                z.object({
                    source: z.number().int(),
                    callsign: z.union([z.string(), z.number()]).transform((v) => String(v).slice(0, 80)),
                    vehicleType: str(40),
                    job: str(50),
                    status: str(40),
                    radioMode: str(10),
                    radioChannel: str(40),
                    dispatch: str(20),
                    department: str(80),
                }),
            )
            .max(1024)
            .default([]),
        control: z
            .array(z.object({ source: z.number().int(), job: str(50), radioChannel: str(40), status: str(20) }))
            .max(256)
            .default([]),
        // Export vehtypes (alle Fahrzeugtypen); die Resource schickt sie nur ab und zu mit
        types: z
            .array(z.object({ job: str(50), vehicleType: z.union([z.string(), z.number()]).transform((v) => String(v).slice(0, 40)) }))
            .max(500)
            .optional(),
    });

    /** Vollständiger Spielerstand (alle paar Sekunden). Ersetzt den bisherigen Stand. */
    app.post('/api/fivem/players', async (req) => {
        guard(req);
        const { players, emd } = z.object({ players: z.array(playerSchema).max(2048), emd: emdSchema.nullish() }).parse(req.body);
        setEmdState(ctx, emd ? { units: emd.units.map((u) => ({ ...u, vehicleType: u.vehicleType ?? null, job: u.job ?? null, status: u.status ?? null, radioMode: u.radioMode ?? null, radioChannel: u.radioChannel ?? null, dispatch: u.dispatch && u.dispatch !== '0' ? u.dispatch : null, department: u.department ?? null })), control: emd.control.map((c) => ({ source: c.source, job: c.job ?? null, radioChannel: c.radioChannel ?? null, status: c.status ?? null })) } : null);
        const now = Date.now();
        const next = new Map<string, (typeof players)[number] & { updatedAt: number }>();
        for (const p of players) next.set(p.identifier, { ...p, updatedAt: now });
        ctx.fivem.players = next;
        if (emd) {
            const bySource = new Map(players.map((p) => [p.source, p.job]));
            await rememberEmd(
                ctx,
                emd.units.map((u) => ({ callsign: u.callsign, job: u.job ?? bySource.get(u.source) ?? null, vehicleType: u.vehicleType ?? null, department: u.department ?? null })),
                emd.types?.map((t) => ({ job: t.job ?? null, vehicleType: t.vehicleType })),
            ).catch(() => {});
            await ensureStyles(ctx);
        }
        for (const p of players) if (p.groups) await rememberGroups(ctx, p.license, p.groups).catch(() => {});
        await ctx.timeclock.sync();
        onPlayers();
        const commands: unknown[] = takeCommands();
        // Unbekannte Fahrzeugmodelle (Add-ons) von einem Spieler im Spiel nachschlagen lassen
        if (players.length) {
            const hashes = await modelsToResolve(ctx.requirePool()).catch(() => []);
            if (hashes.length) commands.push({ identifier: players[0].identifier, type: 'resolveModels', hashes });
        }
        return { ok: true, commands };
    });

    /** Antwort aus dem Spiel: Modellname und Bezeichnung zu Fahrzeug-Hashes. */
    app.post('/api/fivem/vehicle-models', async (req) => {
        guard(req);
        const { models } = z
            .object({
                models: z
                    .array(
                        z.object({
                            hash: z.number().int(),
                            name: z.string().max(64),
                            label: z.string().max(100).nullish(),
                            manufacturer: z.string().max(100).nullish(),
                            classId: z.number().int().min(0).max(30).nullish(),
                        }),
                    )
                    .max(200),
            })
            .parse(req.body);
        return { ok: true, learned: await learnModels(ctx.requirePool(), models) };
    });

    /** Offene Befehle an Spieler (Hinweise, Wegpunkte) abholen. Werden nur einmal ausgeliefert. */
    function takeCommands() {
        const out = ctx.fivem.commands.filter((c) => ctx.fivem.players.has(c.identifier));
        ctx.fivem.commands = [];
        return out;
    }

    /**
     * Einsatz aus dem Spiel (Notruf-Script, Telefon, Alarmanlage, eigener Befehl).
     * jobs: Ziel-Jobs (z. B. ["police","ambulance"]); Fraktionen ohne Leitstelle werden ignoriert.
     */
    app.post('/api/fivem/dispatch', async (req) => {
        guard(req);
        const b = z
            .object({
                jobs: z.array(z.string().max(50)).min(1).max(10),
                message: z.string().trim().min(1).max(255),
                description: z.string().max(5000).optional(),
                x: z.number().optional(),
                y: z.number().optional(),
                postal: z.string().max(10).optional(),
                anon: z.boolean().optional(),
                identifier: z.string().max(64).optional(),
                name: z.string().max(120).optional(),
            })
            .parse(req.body);
        const factions = await ctx.dispatch.factions();
        const targets = factions.filter((f) => b.jobs.includes(f.job)).map((f) => f.id);
        if (!targets.length) throw new HttpError(400, 'Keiner der Jobs nutzt die Leitstelle.');
        let { x, y } = b;
        const p = b.identifier ? ctx.fivem.players.get(b.identifier) : undefined;
        if (x == null && p) {
            x = p.x;
            y = p.y;
        }
        const r = await ctx.dispatch.create({
            message: b.message,
            description: b.description,
            x,
            y,
            postal: b.postal,
            anon: b.anon,
            targets,
            source: 'game',
            creator: { key: b.identifier ?? null, name: b.name ?? p?.name ?? 'Spielserver' },
        });
        return { ok: true, ...r, commands: takeCommands() };
    });

    /** Panikknopf aus dem Spiel (Befehl oder Taste in der Resource). */
    app.post('/api/fivem/panic', async (req) => {
        guard(req);
        const { identifier } = z.object({ identifier: z.string().max(64) }).parse(req.body);
        const r = await ctx.dispatch.panic(identifier);
        if ('error' in r) throw new HttpError(400, r.error);
        return { ok: true, ...r, commands: takeCommands() };
    });

    /** Temporärer Marker vom Spielserver (z. B. Sperrzone). Standard: 24 h, öffentlich. */
    app.post('/api/fivem/marker', async (req) => {
        guard(req);
        const b = z
            .object({
                job: z.string().max(50).nullable().optional(),
                type: z.enum(['dot', 'circle', 'icon']).default('circle'),
                x: z.number(),
                y: z.number(),
                radius: z.number().int().min(5).max(3000).optional(),
                name: z.string().trim().min(1).max(80),
                description: z.string().max(500).optional(),
                color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#f43f5e'),
                hours: z.number().min(0.1).max(720).default(24),
            })
            .parse(req.body);
        const pool = ctx.requirePool();
        let fid: number | null = null;
        if (b.job) {
            const [f] = await pool.query<Row[]>('SELECT id FROM vp_factions WHERE job = ?', [b.job]);
            fid = f[0] ? Number(f[0].id) : null;
        }
        const [res] = await pool.query<any>(
            "INSERT INTO vp_map_markers (faction_id, type, x, y, radius, name, description, color, public, expires_at, creator_name, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND), 'Spielserver', 'game')",
            [fid, b.type, b.x, b.y, b.type === 'circle' ? (b.radius ?? 100) : null, b.name, b.description ?? null, b.color, fid == null, Math.round(b.hours * 3600)],
        );
        return { ok: true, id: Number(res.insertId) };
    });

    /**
     * Sperrzonen aus dem Sperrzonen-Script. full = vollständige Liste (ersetzt den Stand), sonst nur hinzufügen/ändern.
     * remove = einzelne Zone entfernen, removeAll = alle entfernen.
     */
    app.post('/api/fivem/zones', async (req) => {
        guard(req);
        const b = z
            .object({
                zones: z
                    .array(
                        z.object({
                            id: z.union([z.string(), z.number()]).transform((v) => String(v).slice(0, 60)),
                            x: z.number(),
                            y: z.number(),
                            radius: z.number().min(1).max(5000),
                            reason: z.string().max(200).default(''),
                            job: z.string().max(50).nullish(),
                        }),
                    )
                    .max(200)
                    .default([]),
                full: z.boolean().default(false),
                remove: z.union([z.string(), z.number()]).transform(String).nullish(),
                removeAll: z.boolean().default(false),
            })
            .parse(req.body);
        if (b.removeAll) await removeZone(ctx, null);
        if (b.remove != null) await removeZone(ctx, b.remove);
        if (b.zones.length || b.full) await syncZones(ctx, b.zones, b.full);
        return { ok: true };
    });

    /** Fahndungsliste nach Kennzeichen für das Radar im Spiel. */
    app.get('/api/fivem/wanted-plates', async (req) => {
        guard(req);
        return { plates: await wantedPlates(ctx) };
    });

    /** Einzelereignisse aus dem Spiel (Jobwechsel, Dienstbeginn/-ende, Verlassen). */
    app.post('/api/fivem/event', async (req) => {
        guard(req);
        const ev = z
            .discriminatedUnion('type', [
                z.object({ type: z.literal('job'), identifier: z.string(), job: z.string(), grade: z.number().int(), oldJob: z.string().optional(), oldGrade: z.number().int().optional() }),
                z.object({ type: z.literal('duty'), identifier: z.string(), job: z.string(), onDuty: z.boolean() }),
                z.object({ type: z.literal('dropped'), identifier: z.string() }),
            ])
            .parse(req.body);
        const pool = ctx.requirePool();
        if (ev.type === 'job') {
            const p = ctx.fivem.players.get(ev.identifier);
            if (p) {
                p.job = ev.job;
                p.grade = ev.grade;
            }
            await audit(pool, { actorType: 'fivem', action: 'player.job_changed', targetType: 'citizen', targetId: ev.identifier, data: ev });
            // Personalhistorie sofort aktualisieren, nicht erst beim nächsten Intervall
            if (ctx.adapter && ctx.config.setupComplete) await syncWithFramework(ctx).catch(() => null);
        } else if (ev.type === 'duty') {
            const p = ctx.fivem.players.get(ev.identifier);
            if (p) p.onDuty = ev.onDuty;
        } else if (ev.type === 'dropped') {
            ctx.fivem.players.delete(ev.identifier);
        }
        await ctx.timeclock.sync();
        onPlayers();
        return { ok: true };
    });
}
