import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorKey, actorName, requirePerm, type Access } from '../core/access.js';
import { authenticate } from '../core/auth.js';
import { logCitizenActivity } from '../core/citizenfile.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';
import { withModels } from '../core/vehicles.js';

/**
 * Bürgerakte: Fahndung, Verkehrspunkte, Blutgruppe, Foto, Labels, Vermerke, Verlauf.
 * Daten liegen in eigenen vp_-Tabellen, das Framework wird nicht verändert.
 * Sichtbarkeit: Fahndung, Punkte und Blutgruppe sehen alle mit „Bürgerdaten ansehen“ (behördenübergreifend);
 * Labels, Vermerke und Verlaufseinträge einer Fraktion nur diese Fraktion (außer ausdrücklich „für alle“).
 */
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', '0+', '0-'] as const;

export async function loadCitizenProps(ctx: AppContext, identifier: string) {
    const [r] = await ctx.requirePool().query<Row[]>('SELECT * FROM vp_citizen_props WHERE identifier = ?', [identifier]);
    const p = r[0];
    return {
        wanted: !!p?.wanted,
        wantedReason: p?.wanted_reason ?? null,
        wantedBy: p?.wanted_by ?? null,
        wantedAt: p?.wanted_at ?? null,
        wantedUntil: p?.wanted_until ?? null,
        trafficPoints: Number(p?.traffic_points ?? 0),
        bloodType: p?.blood_type ?? null,
        mugshot: p?.mugshot ?? null,
    };
}

export async function visibleLabels(ctx: AppContext, access: Access, identifier?: string) {
    const pool = ctx.requirePool();
    const fid = access.faction?.id ?? -1;
    if (identifier) {
        const [rows] = await pool.query<Row[]>(
            `SELECT l.id, l.name, l.color, l.faction_id, a.expires_at, a.added_by, a.added_at FROM vp_citizen_label_assign a JOIN vp_citizen_labels l ON l.id = a.label_id
             WHERE a.identifier = ? AND (? OR l.faction_id IS NULL OR l.faction_id = ?) ORDER BY l.sort, l.name`,
            [identifier, access.superadmin, fid],
        );
        return rows.map((r) => ({ id: Number(r.id), name: r.name, color: r.color, factionId: r.faction_id, expiresAt: r.expires_at, addedBy: r.added_by, addedAt: r.added_at }));
    }
    const [rows] = await pool.query<Row[]>(
        `SELECT l.*, (SELECT COUNT(*) FROM vp_citizen_label_assign a WHERE a.label_id = l.id) AS uses FROM vp_citizen_labels l
         WHERE ? OR l.faction_id IS NULL OR l.faction_id = ? ORDER BY l.sort, l.name`,
        [access.superadmin, fid],
    );
    return rows.map((r) => ({ id: Number(r.id), name: r.name, color: r.color, factionId: r.faction_id, defaultDays: r.default_days, uses: Number(r.uses) }));
}

export function citizenFileRoutes(app: FastifyInstance, ctx: AppContext) {
    async function auth(req: FastifyRequest) {
        const { session, access } = await authenticate(ctx, req);
        return { access, pool: ctx.requirePool(), key: actorKey(access), name: actorName(access, session.username) };
    }
    const ident = (req: FastifyRequest) => String((req.params as any).id);

    async function requireCitizen(identifier: string) {
        const c = await ctx.requireAdapter().getCitizen(identifier);
        if (!c) throw new HttpError(404, 'Person nicht gefunden.');
        return c;
    }

    // ---------------------------------------------------------------- Fahndung & Eigenschaften

    app.put('/api/citizens/:id/wanted', async (req) => {
        const { access, pool, key, name } = await auth(req);
        requirePerm(access, 'citizens.wanted');
        const id = ident(req);
        const c = await requireCitizen(id);
        const body = z
            .object({ wanted: z.boolean(), reason: z.string().trim().min(3, 'Bitte eine Begründung angeben.').max(255), days: z.number().int().min(1).max(90).nullable().optional() })
            .parse(req.body);
        const until = body.wanted && body.days ? new Date(Date.now() + body.days * 86400000) : null;
        await pool.query(
            `INSERT INTO vp_citizen_props (identifier, wanted, wanted_reason, wanted_by, wanted_at, wanted_until) VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE wanted = VALUES(wanted), wanted_reason = VALUES(wanted_reason), wanted_by = VALUES(wanted_by), wanted_at = VALUES(wanted_at), wanted_until = VALUES(wanted_until)`,
            [id, body.wanted, body.wanted ? body.reason : null, body.wanted ? name : null, body.wanted ? new Date() : null, until],
        );
        await logCitizenActivity(pool, { target: id, type: body.wanted ? 'wanted_set' : 'wanted_cleared', actor: key, actorName: name, reason: body.reason, data: { until } });
        return { ok: true, name: `${c.firstname} ${c.lastname}` };
    });

    app.patch('/api/citizens/:id/props', async (req) => {
        const { access, pool, key, name } = await auth(req);
        requirePerm(access, 'citizens.edit');
        const id = ident(req);
        await requireCitizen(id);
        const body = z
            .object({
                reason: z.string().trim().min(3, 'Bitte eine Begründung angeben.').max(255),
                trafficPoints: z.number().int().min(0).max(100).optional(),
                addPoints: z.number().int().min(-50).max(50).optional(),
                bloodType: z.enum(BLOOD).nullable().optional(),
                mugshot: z
                    .string()
                    .url()
                    .max(500)
                    .refine((u) => /^https:\/\//i.test(u), 'Nur https-Bildlinks.')
                    .nullable()
                    .optional(),
            })
            .parse(req.body);
        const before = await loadCitizenProps(ctx, id);
        let points = before.trafficPoints;
        if (body.trafficPoints !== undefined) points = body.trafficPoints;
        if (body.addPoints !== undefined) points = Math.max(0, points + body.addPoints);
        const blood = body.bloodType !== undefined ? body.bloodType : before.bloodType;
        const mug = body.mugshot !== undefined ? body.mugshot : before.mugshot;
        await pool.query(
            `INSERT INTO vp_citizen_props (identifier, traffic_points, blood_type, mugshot) VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE traffic_points = VALUES(traffic_points), blood_type = VALUES(blood_type), mugshot = VALUES(mugshot)`,
            [id, points, blood, mug],
        );
        if (points !== before.trafficPoints) await logCitizenActivity(pool, { target: id, type: 'points', actor: key, actorName: name, reason: body.reason, data: { from: before.trafficPoints, to: points } });
        if (blood !== before.bloodType) await logCitizenActivity(pool, { target: id, type: 'blood_type', actor: key, actorName: name, reason: body.reason, data: { from: before.bloodType, to: blood } });
        if (mug !== before.mugshot) await logCitizenActivity(pool, { target: id, type: 'mugshot', actor: key, actorName: name, reason: body.reason, data: { set: !!mug } });
        return loadCitizenProps(ctx, id);
    });

    /** Alle aktuell zur Fahndung ausgeschriebenen Personen und Fahrzeuge. */
    app.get('/api/wanted', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'citizens.view');
        const [c] = await pool.query<Row[]>('SELECT * FROM vp_citizen_props WHERE wanted = 1 ORDER BY wanted_at DESC LIMIT 200');
        const adapter = ctx.requireAdapter();
        const people = [];
        for (const r of c) {
            const p = await adapter.getCitizen(String(r.identifier));
            people.push({
                identifier: r.identifier,
                name: p ? `${p.firstname} ${p.lastname}` : r.identifier,
                reason: r.wanted_reason,
                by: r.wanted_by,
                at: r.wanted_at,
                until: r.wanted_until,
                online: ctx.fivem.players.has(String(r.identifier)),
            });
        }
        let vehicles: unknown[] = [];
        if (access.perms.has('vehicles.view')) {
            const [v] = await pool.query<Row[]>('SELECT * FROM vp_vehicle_props WHERE wanted = 1 ORDER BY wanted_at DESC LIMIT 200');
            vehicles = v.map((r) => ({ plate: r.plate, reason: r.wanted_reason, by: r.wanted_by, at: r.wanted_at, until: r.wanted_until }));
        }
        return { people, vehicles };
    });

    // ---------------------------------------------------------------- Labels

    app.get('/api/citizen-labels', async (req) => {
        const { access } = await auth(req);
        requirePerm(access, 'citizens.view');
        return visibleLabels(ctx, access);
    });

    const labelSchema = z.object({
        name: z.string().trim().min(1).max(48),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#f43f5e'),
        defaultDays: z.number().int().min(1).max(365).nullable().optional(),
        global: z.boolean().optional(),
    });

    function labelOwner(access: Access, factionId: number | null) {
        if (access.superadmin) return;
        requirePerm(access, 'citizens.labels_manage');
        if (factionId !== access.faction?.id) throw new HttpError(403, factionId == null ? 'Fraktionsübergreifende Labels verwaltet nur die Serveradministration.' : 'Das Label gehört einer anderen Fraktion.');
    }

    app.post('/api/citizen-labels', async (req) => {
        const { access, pool } = await auth(req);
        const body = labelSchema.parse(req.body);
        const factionId = body.global && access.superadmin ? null : (access.faction?.id ?? null);
        labelOwner(access, factionId);
        const [res] = await pool.query<any>('INSERT INTO vp_citizen_labels (faction_id, name, color, default_days) VALUES (?, ?, ?, ?)', [factionId, body.name, body.color, body.defaultDays ?? null]);
        return { id: res.insertId };
    });

    app.patch('/api/citizen-labels/:lid', async (req) => {
        const { access, pool } = await auth(req);
        const lid = Number((req.params as any).lid);
        const [r] = await pool.query<Row[]>('SELECT faction_id FROM vp_citizen_labels WHERE id = ?', [lid]);
        if (!r[0]) throw new HttpError(404, 'Label nicht gefunden.');
        labelOwner(access, r[0].faction_id);
        const body = labelSchema.omit({ global: true }).partial().parse(req.body);
        await pool.query('UPDATE vp_citizen_labels SET name = COALESCE(?, name), color = COALESCE(?, color), default_days = ? WHERE id = ?', [
            body.name ?? null,
            body.color ?? null,
            body.defaultDays ?? null,
            lid,
        ]);
        return { ok: true };
    });

    app.delete('/api/citizen-labels/:lid', async (req) => {
        const { access, pool } = await auth(req);
        const lid = Number((req.params as any).lid);
        const [r] = await pool.query<Row[]>('SELECT faction_id FROM vp_citizen_labels WHERE id = ?', [lid]);
        if (!r[0]) throw new HttpError(404, 'Label nicht gefunden.');
        labelOwner(access, r[0].faction_id);
        await pool.query('DELETE FROM vp_citizen_labels WHERE id = ?', [lid]);
        return { ok: true };
    });

    app.post('/api/citizens/:id/labels', async (req) => {
        const { access, pool, key, name } = await auth(req);
        requirePerm(access, 'citizens.labels');
        const id = ident(req);
        await requireCitizen(id);
        const body = z.object({ labelId: z.number().int(), days: z.number().int().min(1).max(365).nullable().optional() }).parse(req.body);
        const [l] = await pool.query<Row[]>('SELECT * FROM vp_citizen_labels WHERE id = ?', [body.labelId]);
        if (!l[0] || (!access.superadmin && l[0].faction_id != null && l[0].faction_id !== access.faction?.id)) throw new HttpError(404, 'Label nicht gefunden.');
        const days = body.days === undefined ? l[0].default_days : body.days;
        const expires = days ? new Date(Date.now() + Number(days) * 86400000) : null;
        await pool.query('INSERT INTO vp_citizen_label_assign (identifier, label_id, expires_at, added_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE expires_at = VALUES(expires_at), added_by = VALUES(added_by)', [
            id,
            body.labelId,
            expires,
            name,
        ]);
        await logCitizenActivity(pool, { target: id, type: 'label_added', actor: key, actorName: name, factionId: l[0].faction_id, data: { label: l[0].name, expires } });
        return { ok: true };
    });

    app.delete('/api/citizens/:id/labels/:lid', async (req) => {
        const { access, pool, key, name } = await auth(req);
        requirePerm(access, 'citizens.labels');
        const id = ident(req);
        const lid = Number((req.params as any).lid);
        const [l] = await pool.query<Row[]>('SELECT * FROM vp_citizen_labels WHERE id = ?', [lid]);
        if (!l[0] || (!access.superadmin && l[0].faction_id != null && l[0].faction_id !== access.faction?.id)) throw new HttpError(404, 'Label nicht gefunden.');
        const [res] = await pool.query<any>('DELETE FROM vp_citizen_label_assign WHERE identifier = ? AND label_id = ?', [id, lid]);
        if (res.affectedRows) await logCitizenActivity(pool, { target: id, type: 'label_removed', actor: key, actorName: name, factionId: l[0].faction_id, data: { label: l[0].name } });
        return { ok: true };
    });

    // ---------------------------------------------------------------- Vermerke (Personen und Fahrzeuge)

    const noteVisible = (access: Access) => ({
        sql: '(? OR n.visibility = \'all\' OR n.faction_id = ? OR n.author = ?)',
        params: [access.superadmin, access.faction?.id ?? -1, actorKey(access)],
    });

    async function listNotes(access: Access, kind: 'citizen' | 'vehicle', target: string) {
        const v = noteVisible(access);
        const [rows] = await ctx.requirePool().query<Row[]>(
            `SELECT n.*, f.label AS faction_label, f.color AS faction_color FROM vp_citizen_notes n LEFT JOIN vp_factions f ON f.id = n.faction_id
             WHERE n.kind = ? AND n.target = ? AND n.deleted_at IS NULL AND ${v.sql} ORDER BY n.created_at DESC LIMIT 200`,
            [kind, target, ...v.params],
        );
        const key = actorKey(access);
        return rows.map((r) => ({
            id: Number(r.id),
            content: r.content,
            visibility: r.visibility,
            author: r.author,
            authorName: r.author_name,
            faction: r.faction_label ? { label: r.faction_label, color: r.faction_color } : null,
            createdAt: r.created_at,
            canDelete: r.author === key || access.superadmin || (access.perms.has('documents.edit_all') && r.faction_id === access.faction?.id),
        }));
    }

    const noteSchema = z.object({ content: z.string().trim().min(1).max(4000), visibility: z.enum(['faction', 'all']).default('faction') });

    app.get('/api/citizens/:id/notes', async (req) => {
        const { access } = await auth(req);
        requirePerm(access, 'citizens.view');
        return listNotes(access, 'citizen', ident(req));
    });
    app.get('/api/vehicles/:plate/notes', async (req) => {
        const { access } = await auth(req);
        requirePerm(access, 'vehicles.view');
        return listNotes(access, 'vehicle', String((req.params as any).plate));
    });

    async function addNote(req: FastifyRequest, kind: 'citizen' | 'vehicle', target: string) {
        const { access, pool, key, name } = await auth(req);
        requirePerm(access, kind === 'citizen' ? 'citizens.notes' : 'vehicles.edit');
        const body = noteSchema.parse(req.body);
        const [res] = await pool.query<any>('INSERT INTO vp_citizen_notes (kind, target, faction_id, visibility, author, author_name, content) VALUES (?, ?, ?, ?, ?, ?, ?)', [
            kind,
            target,
            access.faction?.id ?? null,
            body.visibility,
            key,
            name,
            body.content,
        ]);
        await logCitizenActivity(pool, {
            kind,
            target,
            type: 'note_added',
            actor: key,
            actorName: name,
            factionId: body.visibility === 'all' ? null : (access.faction?.id ?? null),
            data: { id: res.insertId },
        });
        return { id: res.insertId };
    }
    app.post('/api/citizens/:id/notes', async (req) => {
        await requireCitizen(ident(req));
        return addNote(req, 'citizen', ident(req));
    });
    app.post('/api/vehicles/:plate/notes', async (req) => addNote(req, 'vehicle', String((req.params as any).plate)));

    app.delete('/api/notes/:nid', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const nid = Number((req.params as any).nid);
        const [r] = await pool.query<Row[]>('SELECT * FROM vp_citizen_notes WHERE id = ? AND deleted_at IS NULL', [nid]);
        if (!r[0]) throw new HttpError(404, 'Vermerk nicht gefunden.');
        const may = r[0].author === key || access.superadmin || (access.perms.has('documents.edit_all') && r[0].faction_id === access.faction?.id);
        if (!may) throw new HttpError(403, 'Nur der Verfasser oder die Leitung darf Vermerke löschen.');
        await pool.query('UPDATE vp_citizen_notes SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [nid]);
        await logCitizenActivity(pool, { kind: r[0].kind, target: r[0].target, type: 'note_deleted', actor: key, actorName: name, factionId: r[0].faction_id });
        return { ok: true };
    });

    // ---------------------------------------------------------------- Verlauf

    async function activity(access: Access, kind: 'citizen' | 'vehicle', target: string) {
        const [rows] = await ctx.requirePool().query<Row[]>(
            'SELECT * FROM vp_citizen_activity WHERE kind = ? AND target = ? AND (? OR faction_id IS NULL OR faction_id = ?) ORDER BY at DESC, id DESC LIMIT 200',
            [kind, target, access.superadmin, access.faction?.id ?? -1],
        );
        return rows.map((r) => ({ id: Number(r.id), type: r.type, actorName: r.actor_name, reason: r.reason, data: typeof r.data === 'string' ? JSON.parse(r.data) : r.data, at: r.at }));
    }
    app.get('/api/citizens/:id/activity', async (req) => {
        const { access } = await auth(req);
        requirePerm(access, 'citizens.view');
        return activity(access, 'citizen', ident(req));
    });
    app.get('/api/vehicles/:plate/activity', async (req) => {
        const { access } = await auth(req);
        requirePerm(access, 'vehicles.view');
        return activity(access, 'vehicle', String((req.params as any).plate));
    });

    // ---------------------------------------------------------------- Fahrzeug-Fahndung & Detail

    app.get('/api/vehicles/:plate', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'vehicles.view');
        const plate = String((req.params as any).plate);
        const adapter = ctx.requireAdapter();
        const v = (await adapter.searchVehicles(plate, 5)).find((x) => x.plate.replace(/\s/g, '').toUpperCase() === plate.replace(/\s/g, '').toUpperCase());
        if (!v) throw new HttpError(404, 'Fahrzeug nicht gefunden.');
        const owner = v.owner ? await adapter.getCitizen(v.owner) : null;
        const [p] = await pool.query<Row[]>('SELECT * FROM vp_vehicle_props WHERE plate = ?', [v.plate]);
        return {
            vehicle: { ...v, modelInfo: (await withModels(pool, [v]))[0].modelInfo },
            owner: owner ? { identifier: owner.identifier, name: `${owner.firstname} ${owner.lastname}`, phone: owner.phone } : null,
            ownerWanted: owner ? (await loadCitizenProps(ctx, owner.identifier)).wanted : false,
            wanted: !!p[0]?.wanted,
            wantedReason: p[0]?.wanted_reason ?? null,
            wantedBy: p[0]?.wanted_by ?? null,
            wantedAt: p[0]?.wanted_at ?? null,
            wantedUntil: p[0]?.wanted_until ?? null,
        };
    });

    app.put('/api/vehicles/:plate/wanted', async (req) => {
        const { access, pool, key, name } = await auth(req);
        requirePerm(access, 'vehicles.edit');
        const plate = String((req.params as any).plate);
        const v = (await ctx.requireAdapter().searchVehicles(plate, 5)).find((x) => x.plate.replace(/\s/g, '').toUpperCase() === plate.replace(/\s/g, '').toUpperCase());
        if (!v) throw new HttpError(404, 'Fahrzeug nicht gefunden.');
        const body = z
            .object({ wanted: z.boolean(), reason: z.string().trim().min(3, 'Bitte eine Begründung angeben.').max(255), days: z.number().int().min(1).max(90).nullable().optional() })
            .parse(req.body);
        const until = body.wanted && body.days ? new Date(Date.now() + body.days * 86400000) : null;
        await pool.query(
            `INSERT INTO vp_vehicle_props (plate, wanted, wanted_reason, wanted_by, wanted_at, wanted_until) VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE wanted = VALUES(wanted), wanted_reason = VALUES(wanted_reason), wanted_by = VALUES(wanted_by), wanted_at = VALUES(wanted_at), wanted_until = VALUES(wanted_until)`,
            [v.plate, body.wanted, body.wanted ? body.reason : null, body.wanted ? name : null, body.wanted ? new Date() : null, until],
        );
        await logCitizenActivity(pool, { kind: 'vehicle', target: v.plate, type: body.wanted ? 'wanted_set' : 'wanted_cleared', actor: key, actorName: name, reason: body.reason, data: { until } });
        return { ok: true };
    });
}
