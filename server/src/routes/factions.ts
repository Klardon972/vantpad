import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { canManageFaction, parseFaction, requirePerm, requireSuperadmin } from '../core/access.js';
import { audit } from '../core/audit.js';
import { authenticate, clearSuperuserGroupCache, superuserGroups } from '../core/auth.js';
import { buildSuggestions, decideProposal, grantModulePermissions, importFaction, syncWithFramework } from '../core/factions.js';
import { MODULES, PERMISSION_IDS, PERMISSIONS, type ModuleId } from '../core/permissions.js';
import { getTemplate, TEMPLATES } from '../core/templates.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';

const moduleIds = MODULES.map((m) => m.id) as [string, ...string[]];

export function factionRoutes(app: FastifyInstance, ctx: AppContext) {
    const actorOf = (s: { username: string | null; identifier: string | null; accountId: number }) => s.identifier ?? s.username ?? `account:${s.accountId}`;

    app.get('/api/factions', async (req) => {
        const { access } = await authenticate(ctx, req);
        const pool = ctx.requirePool();
        const [rows] = await pool.query<Row[]>(
            `SELECT f.*, (SELECT COUNT(*) FROM vp_members m WHERE m.faction_id = f.id AND m.left_at IS NULL) AS members,
                    (SELECT COUNT(*) FROM vp_ranks r WHERE r.faction_id = f.id) AS ranks
             FROM vp_factions f ORDER BY f.label`,
        );
        const [rk] = await pool.query<Row[]>('SELECT faction_id, grade, label FROM vp_ranks ORDER BY faction_id, grade');
        const list = rows.map((r) => ({
            ...parseFaction(r),
            members: Number(r.members),
            ranks: Number(r.ranks),
            rankList: rk.filter((x) => Number(x.faction_id) === Number(r.id)).map((x) => ({ grade: Number(x.grade), label: String(x.label) })),
        }));
        // Superuser (auch während einer Rang-Simulation) sieht alle Fraktionen für den Wechsel
        return access.superadmin || req.session?.superuser ? list : list.filter((f) => f.id === access.faction?.id);
    });

    app.get('/api/factions/:id', async (req) => {
        const { access } = await authenticate(ctx, req);
        const id = Number((req.params as any).id);
        if (!access.superadmin && access.faction?.id !== id) throw new HttpError(403, 'Kein Zugriff auf diese Fraktion.');
        const pool = ctx.requirePool();
        const [f] = await pool.query<Row[]>('SELECT * FROM vp_factions WHERE id = ?', [id]);
        if (!f[0]) throw new HttpError(404, 'Fraktion nicht gefunden.');
        const [ranks] = await pool.query<Row[]>('SELECT * FROM vp_ranks WHERE faction_id = ? ORDER BY grade', [id]);
        const [perms] = await pool.query<Row[]>('SELECT rp.rank_id, rp.perm FROM vp_rank_permissions rp JOIN vp_ranks r ON r.id = rp.rank_id WHERE r.faction_id = ?', [id]);
        return {
            faction: parseFaction(f[0]),
            ranks: ranks.map((r) => ({
                id: Number(r.id),
                grade: Number(r.grade),
                name: r.name,
                label: r.label,
                source: r.source,
                missingInFramework: !!r.missing_in_framework,
                perms: perms.filter((p) => p.rank_id === r.id).map((p) => String(p.perm)),
            })),
            canManage: canManageFaction(access, id, 'faction.ranks'),
            canSettings: canManageFaction(access, id, 'faction.settings'),
        };
    });

    /** Name, Farbe, Module einer Fraktion. Modul-Abschaltung wirkt sofort auf alle Rechte. */
    app.patch('/api/factions/:id', async (req) => {
        const { access, session } = await authenticate(ctx, req);
        const id = Number((req.params as any).id);
        if (!canManageFaction(access, id, 'faction.settings')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const body = z
            .object({
                label: z.string().min(1).max(100).optional(),
                short_label: z.string().max(20).nullable().optional(),
                color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
                modules: z.array(z.enum(moduleIds)).optional(),
                enabled: z.boolean().optional(),
            })
            .parse(req.body);
        if (body.enabled !== undefined) requireSuperadmin(access);
        const pool = ctx.requirePool();
        const sets: string[] = [];
        const vals: unknown[] = [];
        for (const [k, v] of Object.entries(body)) {
            sets.push(`${k} = ?`);
            vals.push(k === 'modules' ? JSON.stringify(v) : typeof v === 'boolean' ? Number(v) : v);
        }
        if (!sets.length) return { ok: true };
        const [before] = await pool.query<Row[]>('SELECT modules FROM vp_factions WHERE id = ?', [id]);
        await pool.query(`UPDATE vp_factions SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
        // Neu eingeschaltete Module: Ränge bekommen die vorgeschlagenen Rechte dafür, sonst bleibt das Modul für alle unsichtbar
        if (body.modules && before[0]) {
            const m0 = before[0].modules;
            const old = new Set<string>(typeof m0 === 'string' ? JSON.parse(m0) : (m0 ?? []));
            const added = body.modules.filter((m) => !old.has(m));
            if (added.length) {
                await grantModulePermissions(pool, id, added as ModuleId[]);
            }
        }
        ctx.timeclock.invalidateFactions();
        await audit(pool, { actor: actorOf(session), actorType: 'user', action: 'faction.settings_changed', targetType: 'faction', targetId: id, factionId: id, data: body });
        return { ok: true };
    });

    /** Rechte eines Rangs setzen. */
    app.put('/api/factions/:id/ranks/:rankId/perms', async (req) => {
        const { access, session } = await authenticate(ctx, req);
        const id = Number((req.params as any).id);
        const rankId = Number((req.params as any).rankId);
        if (!canManageFaction(access, id, 'faction.ranks')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const { perms } = z.object({ perms: z.array(z.string()) }).parse(req.body);
        const pool = ctx.requirePool();
        const [r] = await pool.query<Row[]>('SELECT id, grade, label FROM vp_ranks WHERE id = ? AND faction_id = ?', [rankId, id]);
        if (!r[0]) throw new HttpError(404, 'Rang nicht gefunden.');
        // Niemand kann sich selbst mehr Rechte geben, als er hat (außer Serveradmins)
        const valid = perms.filter((p) => PERMISSION_IDS.has(p));
        if (!access.superadmin) {
            const extra = valid.filter((p) => !access.perms.has(p));
            if (extra.length) throw new HttpError(403, `Du kannst nur Rechte vergeben, die du selbst hast: ${extra.join(', ')}`);
            if (access.rank && Number(r[0].grade) >= access.rank.grade) throw new HttpError(403, 'Du kannst nur Ränge unterhalb deines eigenen bearbeiten.');
        }
        const [before] = await pool.query<Row[]>('SELECT perm FROM vp_rank_permissions WHERE rank_id = ?', [rankId]);
        const conn = await pool.getConnection();
        try {
            await conn.beginTransaction();
            await conn.query('DELETE FROM vp_rank_permissions WHERE rank_id = ?', [rankId]);
            if (valid.length) await conn.query('INSERT INTO vp_rank_permissions (rank_id, perm) VALUES ?', [valid.map((p) => [rankId, p])]);
            await conn.commit();
        } catch (e) {
            await conn.rollback();
            throw e;
        } finally {
            conn.release();
        }
        const old = new Set(before.map((b) => String(b.perm)));
        await audit(pool, {
            actor: actorOf(session),
            actorType: 'user',
            action: 'rank.perms_changed',
            targetType: 'rank',
            targetId: rankId,
            factionId: id,
            data: { rank: r[0].label, added: valid.filter((p) => !old.has(p)), removed: [...old].filter((p) => !valid.includes(p)) },
        });
        return { ok: true };
    });

    /** Rang anlegen/umbenennen/löschen (eigene Ränge ohne Framework-Gegenstück, z. B. im Standalone-Modus). */
    app.post('/api/factions/:id/ranks', async (req) => {
        const { access, session } = await authenticate(ctx, req);
        const id = Number((req.params as any).id);
        if (!canManageFaction(access, id, 'faction.ranks')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const body = z.object({ grade: z.number().int().min(0).max(999), label: z.string().min(1).max(100), name: z.string().max(50).optional() }).parse(req.body);
        const pool = ctx.requirePool();
        try {
            const [res] = await pool.query<any>("INSERT INTO vp_ranks (faction_id, grade, name, label, sort, source) VALUES (?, ?, ?, ?, ?, 'manual')", [
                id,
                body.grade,
                body.name ?? body.label.toLowerCase().replace(/\W+/g, '_'),
                body.label,
                body.grade,
            ]);
            await audit(pool, { actor: actorOf(session), actorType: 'user', action: 'rank.created', targetType: 'rank', targetId: res.insertId, factionId: id, data: body });
            return { id: Number(res.insertId) };
        } catch (e: any) {
            if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, `Stufe ${body.grade} ist bereits vergeben.`);
            throw e;
        }
    });

    app.patch('/api/factions/:id/ranks/:rankId', async (req) => {
        const { access, session } = await authenticate(ctx, req);
        const id = Number((req.params as any).id);
        const rankId = Number((req.params as any).rankId);
        if (!canManageFaction(access, id, 'faction.ranks')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const { label } = z.object({ label: z.string().min(1).max(100) }).parse(req.body);
        const pool = ctx.requirePool();
        // Manuell umbenannte Ränge werden vom Abgleich nicht mehr überschrieben
        await pool.query("UPDATE vp_ranks SET label = ?, source = 'manual' WHERE id = ? AND faction_id = ?", [label, rankId, id]);
        await audit(pool, { actor: actorOf(session), actorType: 'user', action: 'rank.renamed', targetType: 'rank', targetId: rankId, factionId: id, data: { label } });
        return { ok: true };
    });

    app.delete('/api/factions/:id/ranks/:rankId', async (req) => {
        const { access, session } = await authenticate(ctx, req);
        const id = Number((req.params as any).id);
        const rankId = Number((req.params as any).rankId);
        if (!canManageFaction(access, id, 'faction.ranks')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const pool = ctx.requirePool();
        const [r] = await pool.query<Row[]>('SELECT label, source, missing_in_framework FROM vp_ranks WHERE id = ? AND faction_id = ?', [rankId, id]);
        if (!r[0]) throw new HttpError(404, 'Rang nicht gefunden.');
        if (r[0].source === 'framework' && !r[0].missing_in_framework) {
            throw new HttpError(409, 'Dieser Rang existiert im Framework. Entferne ihn dort, VantPad gleicht das dann an.');
        }
        await pool.query('DELETE FROM vp_ranks WHERE id = ?', [rankId]);
        await audit(pool, { actor: actorOf(session), actorType: 'user', action: 'rank.deleted', targetType: 'rank', targetId: rankId, factionId: id, data: { label: r[0].label } });
        return { ok: true };
    });

    /** Rechte eines Rangs auf den Vorlagen-Vorschlag zurücksetzen (Hilfe bei verkonfigurierten Rängen). */
    app.get('/api/factions/:id/suggest-perms', async (req) => {
        const { access } = await authenticate(ctx, req);
        const id = Number((req.params as any).id);
        if (!canManageFaction(access, id, 'faction.ranks')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const pool = ctx.requirePool();
        const [f] = await pool.query<Row[]>('SELECT * FROM vp_factions WHERE id = ?', [id]);
        const faction = parseFaction(f[0]);
        const [ranks] = await pool.query<Row[]>('SELECT id, grade, name, label FROM vp_ranks WHERE faction_id = ? ORDER BY grade', [id]);
        const { suggestLevel, suggestPermissions } = await import('../core/permissions.js');
        return {
            ranks: ranks.map((r, i) => ({ id: Number(r.id), perms: suggestPermissions(faction.modules, suggestLevel(i, ranks.length, `${r.name} ${r.label}`)) })),
        };
    });

    // ---- Sonderrechte einzelner Personen ----
    app.get('/api/factions/:id/overrides', async (req) => {
        const { access } = await authenticate(ctx, req);
        const id = Number((req.params as any).id);
        if (!canManageFaction(access, id, 'faction.ranks')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const pool = ctx.requirePool();
        const [rows] = await pool.query<Row[]>(
            'SELECT up.* FROM vp_user_permissions up JOIN vp_members m ON m.identifier = up.identifier AND m.faction_id = ? AND m.left_at IS NULL ORDER BY up.created_at DESC',
            [id],
        );
        const adapter = ctx.requireAdapter();
        const out = [];
        for (const r of rows) {
            const c = await adapter.getCitizen(String(r.identifier));
            out.push({ identifier: r.identifier, name: c ? `${c.firstname} ${c.lastname}` : r.identifier, perm: r.perm, mode: r.mode, reason: r.reason, createdBy: r.created_by, createdAt: r.created_at });
        }
        return out;
    });

    app.put('/api/factions/:id/overrides', async (req) => {
        const { access, session } = await authenticate(ctx, req);
        const id = Number((req.params as any).id);
        if (!canManageFaction(access, id, 'faction.ranks')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const body = z
            .object({ identifier: z.string().min(1), perm: z.string(), mode: z.enum(['grant', 'deny', 'remove']), reason: z.string().max(255).optional() })
            .parse(req.body);
        if (!PERMISSION_IDS.has(body.perm)) throw new HttpError(400, 'Unbekannte Berechtigung.');
        if (!access.superadmin && body.mode === 'grant' && !access.perms.has(body.perm)) throw new HttpError(403, 'Du kannst nur Rechte vergeben, die du selbst hast.');
        const pool = ctx.requirePool();
        const [m] = await pool.query<Row[]>('SELECT 1 FROM vp_members WHERE faction_id = ? AND identifier = ? AND left_at IS NULL', [id, body.identifier]);
        if (!m[0]) throw new HttpError(404, 'Diese Person ist kein Mitglied der Fraktion.');
        if (body.mode === 'remove') {
            await pool.query('DELETE FROM vp_user_permissions WHERE identifier = ? AND perm = ?', [body.identifier, body.perm]);
        } else {
            await pool.query(
                'INSERT INTO vp_user_permissions (identifier, perm, mode, reason, created_by) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE mode = VALUES(mode), reason = VALUES(reason), created_by = VALUES(created_by)',
                [body.identifier, body.perm, body.mode, body.reason ?? null, actorOf(session)],
            );
        }
        await audit(pool, { actor: actorOf(session), actorType: 'user', action: 'user.perm_override', targetType: 'citizen', targetId: body.identifier, factionId: id, data: body });
        return { ok: true };
    });

    // ---- Mitarbeiter (Grundliste; Personalakte folgt im Personal-Modul) ----
    app.get('/api/factions/:id/members', async (req) => {
        const { access } = await authenticate(ctx, req);
        const id = Number((req.params as any).id);
        if (!access.superadmin && access.faction?.id !== id) throw new HttpError(403, 'Kein Zugriff.');
        if (!access.superadmin) requirePerm(access, 'staff.view');
        const pool = ctx.requirePool();
        const [f] = await pool.query<Row[]>('SELECT job FROM vp_factions WHERE id = ?', [id]);
        if (!f[0]) throw new HttpError(404, 'Fraktion nicht gefunden.');
        const [ranks] = await pool.query<Row[]>('SELECT grade, label FROM vp_ranks WHERE faction_id = ?', [id]);
        const [joined] = await pool.query<Row[]>('SELECT identifier, joined_at FROM vp_members WHERE faction_id = ? AND left_at IS NULL', [id]);
        const joinedAt = new Map(joined.map((j) => [String(j.identifier), j.joined_at]));
        const members = await ctx.requireAdapter().listMembers(String(f[0].job));
        return members.map((m) => {
            const online = ctx.fivem.players.get(m.identifier);
            return {
                identifier: m.identifier,
                firstname: m.firstname,
                lastname: m.lastname,
                phone: m.phone,
                grade: m.jobGrade,
                rank: ranks.find((r) => Number(r.grade) === m.jobGrade)?.label ?? `Stufe ${m.jobGrade}`,
                online: !!online,
                onDuty: online?.onDuty ?? false,
                joinedAt: joinedAt.get(m.identifier) ?? null,
            };
        });
    });

    // ---- Serveradmin: neue Fraktionen, Vorschläge, Abgleich, Protokoll ----
    app.get('/api/admin/suggestions', async (req) => {
        const { access } = await authenticate(ctx, req);
        requireSuperadmin(access);
        return { suggestions: await buildSuggestions(ctx), templates: TEMPLATES.map((t) => ({ id: t.id, label: t.label, color: t.color, modules: t.modules })) };
    });

    app.post('/api/admin/factions', async (req) => {
        const { access, session } = await authenticate(ctx, req);
        requireSuperadmin(access);
        const body = z
            .object({
                job: z.string().min(1).max(50),
                label: z.string().min(1).max(100),
                template: z.string(),
                modules: z.array(z.enum(moduleIds)).optional(),
                ranks: z.array(z.object({ grade: z.number().int(), name: z.string(), label: z.string(), perms: z.array(z.string()) })),
            })
            .parse(req.body);
        const tpl = getTemplate(body.template);
        const id = await importFaction(ctx.requirePool(), { ...body, modules: (body.modules ?? tpl.modules) as any }, actorOf(session), 'user');
        await syncWithFramework(ctx).catch(() => null);
        return { id };
    });

    /** Welche Spielgruppen den Superuser-Modus nutzen dürfen (z. B. pl, tl). */
    app.get('/api/admin/superuser-groups', async (req) => {
        const { access } = await authenticate(ctx, req);
        requireSuperadmin(access);
        const [acc] = await ctx
            .requirePool()
            .query<Row[]>('SELECT a.id, a.username, a.license, a.game_groups, a.last_char, a.superadmin FROM vp_accounts a WHERE a.game_groups IS NOT NULL AND JSON_LENGTH(a.game_groups) > 0 ORDER BY a.last_login DESC LIMIT 200');
        return {
            groups: await superuserGroups(ctx),
            accounts: acc.map((a) => ({
                id: Number(a.id),
                username: a.username ?? null,
                identifier: a.last_char ?? null,
                groups: typeof a.game_groups === 'string' ? JSON.parse(a.game_groups) : a.game_groups,
                superadmin: !!a.superadmin,
            })),
        };
    });

    app.put('/api/admin/superuser-groups', async (req) => {
        const { access, session } = await authenticate(ctx, req);
        requireSuperadmin(access);
        const { groups } = z.object({ groups: z.array(z.string().trim().toLowerCase().min(1).max(40)).max(30) }).parse(req.body);
        const list = [...new Set(groups)];
        const pool = ctx.requirePool();
        await pool.query("INSERT INTO vp_settings (k, v) VALUES ('superuser_groups', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [JSON.stringify(list)]);
        clearSuperuserGroupCache();
        await audit(pool, { actor: actorOf(session), actorType: 'user', action: 'superuser.groups', data: { groups: list } });
        return { groups: list };
    });

    app.post('/api/admin/sync', async (req) => {
        const { access } = await authenticate(ctx, req);
        requireSuperadmin(access);
        return await syncWithFramework(ctx);
    });

    app.get('/api/proposals', async (req) => {
        const { access } = await authenticate(ctx, req);
        const pool = ctx.requirePool();
        const [rows] = await pool.query<Row[]>("SELECT * FROM vp_proposals WHERE status = 'pending' ORDER BY created_at DESC");
        // Fraktionsleitungen sehen Rang-Vorschläge ihrer Fraktion, Admins alles
        const visible = rows.filter((r) => access.superadmin || (r.faction_id && canManageFaction(access, Number(r.faction_id), 'faction.ranks')));
        return visible.map((r) => ({
            id: Number(r.id),
            kind: r.kind,
            title: r.title,
            factionId: r.faction_id,
            payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload,
            createdAt: r.created_at,
        }));
    });

    app.post('/api/proposals/:id', async (req) => {
        const { access, session } = await authenticate(ctx, req);
        const id = Number((req.params as any).id);
        const { accept } = z.object({ accept: z.boolean() }).parse(req.body);
        const pool = ctx.requirePool();
        const [rows] = await pool.query<Row[]>("SELECT faction_id, kind FROM vp_proposals WHERE id = ? AND status = 'pending'", [id]);
        if (!rows[0]) throw new HttpError(404, 'Vorschlag nicht gefunden oder bereits entschieden.');
        const allowed = access.superadmin || (rows[0].faction_id && rows[0].kind !== 'faction.new' && canManageFaction(access, Number(rows[0].faction_id), 'faction.ranks'));
        if (!allowed) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        await decideProposal(pool, id, accept, actorOf(session));
        return { ok: true };
    });

    app.get('/api/audit', async (req) => {
        const { access } = await authenticate(ctx, req);
        const q = z
            .object({ factionId: z.coerce.number().optional(), actorType: z.enum(['user', 'system', 'automation', 'fivem']).optional(), before: z.coerce.number().optional() })
            .parse(req.query);
        let factionId = q.factionId;
        if (!access.superadmin) {
            requirePerm(access, 'faction.audit');
            factionId = access.faction!.id;
        }
        const where: string[] = [];
        const vals: unknown[] = [];
        if (factionId) {
            where.push('faction_id = ?');
            vals.push(factionId);
        }
        if (q.actorType) {
            where.push('actor_type = ?');
            vals.push(q.actorType);
        }
        if (q.before) {
            where.push('id < ?');
            vals.push(q.before);
        }
        const [rows] = await ctx.requirePool().query<Row[]>(`SELECT * FROM vp_audit ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 100`, vals);
        return rows.map((r) => ({
            id: Number(r.id),
            at: r.at,
            actor: r.actor,
            actorType: r.actor_type,
            action: r.action,
            targetType: r.target_type,
            targetId: r.target_id,
            factionId: r.faction_id,
            data: typeof r.data === 'string' ? JSON.parse(r.data) : r.data,
        }));
    });

    void PERMISSIONS;
}
