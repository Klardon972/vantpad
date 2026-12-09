import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorKey, actorName, requirePerm, type Access } from '../core/access.js';
import { audit } from '../core/audit.js';
import { authenticate } from '../core/auth.js';
import { CLOSED, DISPATCH_STATUS, MODES, OPEN, UNIT_STATUS, type Actor, type UnitView } from '../core/dispatch.js';
import { postalByCode, postals } from '../core/postals.js';
import { FMS, emdChannels, emdControl, emdVehicles, getEmdState } from '../core/integrations.js';
import { ICON_IDS, ensureStyles, guessIcon, reloadStyles, styleFor } from '../core/emdStyles.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';

/**
 * Leitstelle: Einsätze, Einheiten, Disponenten, Einstellungen.
 * Rechte: dispatch.view (sehen, Einheit beitreten, eigene Einsätze bearbeiten), dispatch.create (Einsätze anlegen),
 * dispatch.operate (Disponent: zuweisen, alle Status), dispatch.units (Einheiten und Einstellungen).
 */
const OPEN_SQL = OPEN.map((s) => `'${s}'`).join(',');
/** Status, die eine Einheit für ihren eigenen Einsatz setzen darf. */
const UNIT_SETTABLE = ['en_route', 'on_scene', 'need_assistance', 'completed'] as const;

export function toDispatch(r: Row, targets: number[], units: { unitId: number; state: string; expiresAt: string | null }[], showCreator: boolean) {
    return {
        id: Number(r.id),
        message: String(r.message),
        description: r.description ?? null,
        x: r.x != null ? Number(r.x) : null,
        y: r.y != null ? Number(r.y) : null,
        postal: r.postal ?? null,
        anon: !!r.anon,
        creator: r.anon && !showCreator ? null : (r.creator ?? null),
        creatorName: r.anon && !showCreator ? 'Anonym' : (r.creator_name ?? null),
        source: r.source,
        status: r.status,
        statusReason: r.status_reason ?? null,
        duplicateOf: r.duplicate_of != null ? Number(r.duplicate_of) : null,
        duplicates: Number(r.duplicates),
        escalated: !!r.escalated,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        closedAt: r.closed_at ?? null,
        targets,
        units,
    };
}

export async function loadDispatches(ctx: AppContext, where: string, params: unknown[], showCreator: boolean, limit = 200, offset = 0) {
    const pool = ctx.requirePool();
    const [rows] = await pool.query<Row[]>(`SELECT d.* FROM vp_dispatches d WHERE ${where} ORDER BY d.created_at DESC LIMIT ${Number(limit)} OFFSET ${Number(offset)}`, params);
    if (!rows.length) return [];
    const ids = rows.map((r) => Number(r.id));
    const [t] = await pool.query<Row[]>('SELECT dispatch_id, faction_id FROM vp_dispatch_targets WHERE dispatch_id IN (?)', [ids]);
    const [u] = await pool.query<Row[]>('SELECT dispatch_id, unit_id, state, expires_at FROM vp_dispatch_units WHERE dispatch_id IN (?) ORDER BY assigned_at', [ids]);
    return rows.map((r) => {
        const id = Number(r.id);
        return toDispatch(
            r,
            t.filter((x) => Number(x.dispatch_id) === id).map((x) => Number(x.faction_id)),
            u.filter((x) => Number(x.dispatch_id) === id).map((x) => ({ unitId: Number(x.unit_id), state: x.state, expiresAt: x.expires_at ?? null })),
            showCreator,
        );
    });
}

export function dispatchRoutes(app: FastifyInstance, ctx: AppContext) {
    const dc = ctx.dispatch;

    async function auth(req: FastifyRequest) {
        const { session, access } = await authenticate(ctx, req);
        const actor: Actor = { key: actorKey(access), name: actorName(access, session.username) };
        return { access, pool: ctx.requirePool(), actor };
    }

    /** Fraktion, deren Leitstelle bedient wird: eigene, beim Serveradmin per ?faction= wählbar. */
    async function factionOf(access: Access, q: unknown) {
        const f = z.object({ faction: z.coerce.number().int().optional() }).parse(q ?? {});
        const list = await dc.factions();
        if (access.superadmin && f.faction) {
            if (!list.some((x) => x.id === f.faction)) throw new HttpError(404, 'Diese Fraktion nutzt keine Leitstelle.');
            return f.faction;
        }
        if (access.faction && list.some((x) => x.id === access.faction!.id)) return access.faction.id;
        if (access.superadmin && list[0]) return list[0].id;
        throw new HttpError(403, 'Deine Fraktion nutzt keine Leitstelle.');
    }

    const can = (access: Access, perm: string) => access.superadmin || access.perms.has(perm);

    /** Einsatz laden und prüfen, dass er die Fraktion betrifft (oder vom Nutzer stammt). */
    async function requireDispatch(id: number, fid: number, access: Access, actor: Actor) {
        const d = await dc.dispatchRow(id);
        if (!d) throw new HttpError(404, 'Einsatz nicht gefunden.');
        const targets = await dc.targets(id);
        if (!access.superadmin && !targets.includes(fid) && d.creator !== actor.key) throw new HttpError(404, 'Einsatz nicht gefunden.');
        return { d, targets };
    }

    async function requireUnit(id: number, fid: number, access: Access) {
        const u = await dc.unit(id);
        if (!u || (u.factionId !== fid && !access.superadmin)) throw new HttpError(404, 'Einheit nicht gefunden.');
        return u;
    }

    async function myUnit(actor: Actor, fid: number): Promise<UnitView | null> {
        if (!actor.key) return null;
        const u = await dc.unitOf(actor.key);
        return u && u.factionId === fid ? u : null;
    }

    async function isDispatcher(fid: number, actor: Actor) {
        if (!actor.key) return false;
        const [r] = await ctx.requirePool().query<Row[]>('SELECT 1 FROM vp_dispatchers WHERE faction_id = ? AND identifier = ?', [fid, actor.key]);
        return r.length > 0;
    }

    // ---------------------------------------------------------------- Gesamtzustand (Polling alle paar Sekunden)

    app.get('/api/dispatch/state', async (req) => {
        const { access, pool, actor } = await auth(req);
        requirePerm(access, 'dispatch.view');
        const fid = await factionOf(access, req.query);
        const dispatcher = await isDispatcher(fid, actor);
        if (dispatcher && actor.key) await dc.touchDispatcher(fid, actor.key);
        const [settings, mode, dispatchers, units, factions] = await Promise.all([dc.settings(fid), dc.mode(fid), dc.dispatchers(fid), dc.units(fid), dc.factions(), ensureStyles(ctx)]);
        const operate = can(access, 'dispatch.operate');
        const dispatches = await loadDispatches(
            ctx,
            `d.status IN (${OPEN_SQL}) AND EXISTS (SELECT 1 FROM vp_dispatch_targets t WHERE t.dispatch_id = d.id AND t.faction_id = ?)`,
            [fid],
            operate,
        );
        const [feed] = await pool.query<Row[]>(
            `SELECT a.* FROM vp_dispatch_activity a WHERE a.faction_id = ? OR a.dispatch_id IN (SELECT dispatch_id FROM vp_dispatch_targets WHERE faction_id = ?)
             ORDER BY a.id DESC LIMIT 40`,
            [fid, fid],
        );
        const mine = await myUnit(actor, fid);
        // Kollegen im Dienst (für Einheiten-Zuteilung)
        const job = factions.find((f) => f.id === fid)?.job;
        const inUnit = new Map<string, string>();
        for (const u of units) for (const m of u.members) inUnit.set(m.identifier, u.name);
        const onDuty = [...ctx.fivem.players.values()]
            .filter((p) => p.job === job && p.onDuty)
            .map((p) => ({
                identifier: p.identifier,
                name: p.name,
                unit: inUnit.get(p.identifier) ?? null,
                // Position für die Karte (ausgeblendete Spieler ohne Ortung nicht zeigen)
                position: p.hidden ? null : { x: p.x, y: p.y, heading: p.heading, inVehicle: p.inVehicle },
            }));
        // Emergency Dispatch: besetzte Fahrzeuge, Leitstellen und Funkkanäle dieser Fraktion
        let emd: unknown = null;
        if (getEmdState(ctx) && job) {
            const jobs = new Set([job]);
            const vehicles = emdVehicles(ctx, jobs);
            const control = emdControl(ctx, jobs);
            emd = { vehicles, control, channels: emdChannels(vehicles, control), fms: FMS };
        }
        return {
            emd,
            faction: factions.find((f) => f.id === fid),
            factions: access.superadmin ? factions : undefined,
            settings,
            mode,
            dispatchers,
            units,
            dispatches,
            feed: feed.map(feedEntry),
            myUnit: mine?.id ?? null,
            onDuty,
            gameConnected: ctx.fivemConnected,
            inGame: actor.key ? ctx.fivem.players.has(actor.key) : false,
            can: {
                create: can(access, 'dispatch.create'),
                operate,
                units: can(access, 'dispatch.units'),
                dispatcher,
                selfAssign: mode.effective === 'manual' || dispatcher,
            },
        };
    });

    function feedEntry(a: Row) {
        return {
            id: Number(a.id),
            dispatchId: a.dispatch_id != null ? Number(a.dispatch_id) : null,
            unitId: a.unit_id != null ? Number(a.unit_id) : null,
            type: a.type,
            status: a.status ?? null,
            reason: a.reason ?? null,
            actor: a.actor_name ?? null,
            at: a.at,
        };
    }

    /** Fraktionen, an die man Einsätze schicken darf: eigene und öffentliche. */
    app.get('/api/dispatch/targets', async (req) => {
        const { access } = await auth(req);
        requirePerm(access, 'dispatch.create');
        const list = await dc.factions();
        return list.filter((f) => access.superadmin || f.public || f.id === access.faction?.id);
    });

    app.get('/api/postals', async (req) => {
        await auth(req);
        const q = z.object({ q: z.string().max(10).optional() }).parse(req.query);
        const all = postals();
        if (!q.q) return all;
        const s = q.q.trim().toLowerCase();
        return all.filter((p) => p.code.toLowerCase().startsWith(s)).slice(0, 20);
    });

    // ---------------------------------------------------------------- Einsätze

    const locSchema = {
        x: z.number().min(-10000).max(10000).nullable().optional(),
        y: z.number().min(-10000).max(10000).nullable().optional(),
        postal: z.string().trim().max(10).nullable().optional(),
    };

    app.post('/api/dispatch/dispatches', async (req) => {
        const { access, actor } = await auth(req);
        requirePerm(access, 'dispatch.create');
        const body = z
            .object({
                message: z.string().trim().min(3, 'Bitte kurz beschreiben, worum es geht.').max(255),
                description: z.string().trim().max(5000).nullable().optional(),
                anon: z.boolean().optional(),
                targets: z.array(z.number().int()).min(1, 'Bitte mindestens eine Fraktion wählen.').max(10).optional(),
                ...locSchema,
            })
            .parse(req.body);
        if (body.postal && body.x == null && !postalByCode(body.postal)) throw new HttpError(400, `PLZ ${body.postal} gibt es nicht.`);
        const allowed = (await dc.factions()).filter((f) => access.superadmin || f.public || f.id === access.faction?.id).map((f) => f.id);
        const targets = body.targets ?? (access.faction ? [access.faction.id] : []);
        if (!targets.length) throw new HttpError(400, 'Bitte mindestens eine Fraktion wählen.');
        for (const t of targets) if (!allowed.includes(t)) throw new HttpError(403, 'An diese Fraktion darfst du keine Einsätze schicken.');
        // Ohne Ort: eigene Position im Spiel
        let { x, y } = body;
        if (x == null && !body.postal && actor.key) {
            const p = ctx.fivem.players.get(actor.key);
            if (p) {
                x = p.x;
                y = p.y;
            }
        }
        const r = await dc.create({ ...body, x, y, targets, source: 'web', creator: actor, creatorFaction: access.faction?.id ?? null });
        return r;
    });

    app.get('/api/dispatch/dispatches/:id', async (req) => {
        const { access, pool, actor } = await auth(req);
        requirePerm(access, 'dispatch.view');
        const fid = await factionOf(access, req.query);
        const id = Number((req.params as any).id);
        await requireDispatch(id, fid, access, actor);
        const [d] = await loadDispatches(ctx, 'd.id = ?', [id], can(access, 'dispatch.operate'));
        const [act] = await pool.query<Row[]>('SELECT * FROM vp_dispatch_activity WHERE dispatch_id = ? ORDER BY id', [id]);
        const units = await dc.units(null, d.units.map((u) => u.unitId));
        const [dups] = await pool.query<Row[]>('SELECT id, message, creator_name, anon, created_at FROM vp_dispatches WHERE duplicate_of = ? ORDER BY id', [id]);
        return {
            ...d,
            activity: act.map(feedEntry),
            unitInfo: units.map((u) => ({ id: u.id, name: u.name, initials: u.initials, color: u.color, factionId: u.factionId, members: u.members })),
            duplicateList: dups.map((x) => ({ id: Number(x.id), message: x.message, creatorName: x.anon ? 'Anonym' : x.creator_name, createdAt: x.created_at })),
        };
    });

    /** Archiv: abgeschlossene und abgebrochene Einsätze der Fraktion, durchsuchbar. */
    app.get('/api/dispatch/archive', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'dispatch.view');
        const fid = await factionOf(access, req.query);
        const q = z
            .object({
                q: z.string().max(100).optional(),
                status: z.enum(DISPATCH_STATUS).optional(),
                postal: z.string().max(10).optional(),
                page: z.coerce.number().int().min(0).default(0),
                from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
                to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
            })
            .parse(req.query);
        const where = ['EXISTS (SELECT 1 FROM vp_dispatch_targets t WHERE t.dispatch_id = d.id AND t.faction_id = ?)'];
        const params: unknown[] = [fid];
        if (q.status) {
            where.push('d.status = ?');
            params.push(q.status);
        } else where.push(`d.status IN (${CLOSED.map((s) => `'${s}'`).join(',')})`);
        if (q.q) {
            where.push('(d.message LIKE ? OR d.description LIKE ? OR d.id = ?)');
            params.push(`%${q.q}%`, `%${q.q}%`, Number(q.q.replace('#', '')) || 0);
        }
        if (q.postal) {
            where.push('d.postal = ?');
            params.push(q.postal);
        }
        if (q.from) {
            where.push('d.created_at >= ?');
            params.push(q.from);
        }
        if (q.to) {
            where.push('d.created_at < DATE_ADD(?, INTERVAL 1 DAY)');
            params.push(q.to);
        }
        const [c] = await pool.query<Row[]>(`SELECT COUNT(*) AS n FROM vp_dispatches d WHERE ${where.join(' AND ')}`, params);
        const items = await loadDispatches(ctx, where.join(' AND '), params, can(access, 'dispatch.operate'), 40, q.page * 40);
        return { total: Number(c[0].n), items };
    });

    app.patch('/api/dispatch/dispatches/:id', async (req) => {
        const { access, pool, actor } = await auth(req);
        requirePerm(access, 'dispatch.view');
        const fid = await factionOf(access, req.query);
        const id = Number((req.params as any).id);
        const { d } = await requireDispatch(id, fid, access, actor);
        if (!can(access, 'dispatch.operate') && d.creator !== actor.key) throw new HttpError(403, 'Nur Disponenten oder der Ersteller dürfen den Einsatz ändern.');
        const body = z.object({ message: z.string().trim().min(3).max(255).optional(), description: z.string().trim().max(5000).nullable().optional(), ...locSchema }).parse(req.body);
        const loc = body.x !== undefined || body.postal !== undefined ? dc.resolveLocation({ x: body.x, y: body.y, postal: body.postal }) : null;
        await pool.query(
            'UPDATE vp_dispatches SET message = ?, description = ?, x = ?, y = ?, postal = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
            [body.message ?? d.message, body.description !== undefined ? body.description : d.description, loc ? loc.x : d.x, loc ? loc.y : d.y, loc ? loc.postal : d.postal, id],
        );
        await dc.log({ dispatchId: id, type: 'updated', actor });
        return { ok: true };
    });

    app.post('/api/dispatch/dispatches/:id/status', async (req) => {
        const { access, actor } = await auth(req);
        requirePerm(access, 'dispatch.view');
        const fid = await factionOf(access, req.query);
        const id = Number((req.params as any).id);
        const { d } = await requireDispatch(id, fid, access, actor);
        const body = z.object({ status: z.enum(DISPATCH_STATUS), reason: z.string().trim().max(255).nullable().optional() }).parse(req.body);
        if (body.status === 'cancelled' && (body.reason ?? '').length < 3) throw new HttpError(400, 'Bitte einen Grund für den Abbruch angeben.');
        if (!can(access, 'dispatch.operate')) {
            // Einheit darf ihren eigenen Einsatz fortschreiben
            const mine = await myUnit(actor, fid);
            const assigned = mine?.assignments.some((a) => a.dispatchId === id && a.state === 'accepted');
            if (!assigned || !(UNIT_SETTABLE as readonly string[]).includes(body.status)) throw new HttpError(403, 'Nur die zugewiesene Einheit oder Disponenten dürfen den Status ändern.');
        }
        if ((CLOSED as readonly string[]).includes(d.status) && !can(access, 'dispatch.operate')) throw new HttpError(400, 'Der Einsatz ist bereits abgeschlossen.');
        await dc.setStatus(id, body.status, body.reason ?? null, actor);
        return { ok: true };
    });

    /** Disponent weist zu: „request“ = Einheit muss annehmen, „force“ = sofort verbindlich. */
    app.post('/api/dispatch/dispatches/:id/assign', async (req) => {
        const { access, actor } = await auth(req);
        requirePerm(access, 'dispatch.operate');
        const fid = await factionOf(access, req.query);
        const id = Number((req.params as any).id);
        const { d } = await requireDispatch(id, fid, access, actor);
        if ((CLOSED as readonly string[]).includes(d.status)) throw new HttpError(400, 'Der Einsatz ist bereits abgeschlossen.');
        const body = z.object({ unitId: z.number().int(), mode: z.enum(['request', 'force']).default('force') }).parse(req.body);
        const u = await requireUnit(body.unitId, fid, access);
        if (!u.members.length) throw new HttpError(400, 'Die Einheit hat keine Mitglieder.');
        if (u.status === 'unavailable') throw new HttpError(400, 'Die Einheit ist nicht verfügbar.');
        await dc.assign(id, u.id, body.mode === 'force' ? 'accepted' : 'pending', actor);
        return { ok: true };
    });

    app.post('/api/dispatch/dispatches/:id/unassign', async (req) => {
        const { access, actor } = await auth(req);
        const fid = await factionOf(access, req.query);
        const id = Number((req.params as any).id);
        await requireDispatch(id, fid, access, actor);
        const body = z.object({ unitId: z.number().int(), reason: z.string().trim().max(255).optional() }).parse(req.body);
        const mine = await myUnit(actor, fid);
        // Disponent für alle, Einheit nur für sich selbst
        if (!can(access, 'dispatch.operate') && mine?.id !== body.unitId) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        await dc.unassign(id, body.unitId, actor, body.reason);
        return { ok: true };
    });

    /** Eigene Einheit übernimmt den Einsatz oder nimmt eine Anfrage an. */
    app.post('/api/dispatch/dispatches/:id/take', async (req) => {
        const { access, actor } = await auth(req);
        requirePerm(access, 'dispatch.view');
        const fid = await factionOf(access, req.query);
        const id = Number((req.params as any).id);
        const { d } = await requireDispatch(id, fid, access, actor);
        const mine = await myUnit(actor, fid);
        if (!mine) throw new HttpError(400, 'Tritt zuerst einer Einheit bei.');
        if ((CLOSED as readonly string[]).includes(d.status)) throw new HttpError(400, 'Der Einsatz ist bereits abgeschlossen.');
        if (await dc.respond(id, mine.id, true, actor)) return { ok: true };
        const mode = await dc.mode(fid);
        if (mode.effective === 'central' && !(await isDispatcher(fid, actor))) throw new HttpError(403, 'Im Modus „Zentrale Leitstelle“ weisen nur Disponenten Einsätze zu.');
        if (mine.status === 'unavailable') throw new HttpError(400, 'Deine Einheit ist nicht verfügbar.');
        await dc.assign(id, mine.id, 'accepted', actor);
        return { ok: true };
    });

    app.post('/api/dispatch/dispatches/:id/decline', async (req) => {
        const { access, actor } = await auth(req);
        requirePerm(access, 'dispatch.view');
        const fid = await factionOf(access, req.query);
        const id = Number((req.params as any).id);
        await requireDispatch(id, fid, access, actor);
        const body = z.object({ reason: z.string().trim().max(255).optional() }).parse(req.body ?? {});
        const mine = await myUnit(actor, fid);
        if (!mine || !(await dc.respond(id, mine.id, false, actor, body.reason))) throw new HttpError(400, 'Für deine Einheit liegt keine Anfrage vor.');
        return { ok: true };
    });

    /** Einsatzort als Wegpunkt ins Spiel schicken. */
    app.post('/api/dispatch/dispatches/:id/waypoint', async (req) => {
        const { access, actor } = await auth(req);
        requirePerm(access, 'dispatch.view');
        const fid = await factionOf(access, req.query);
        const id = Number((req.params as any).id);
        const { d } = await requireDispatch(id, fid, access, actor);
        if (d.x == null) throw new HttpError(400, 'Der Einsatz hat keinen Ort.');
        if (!actor.key || !ctx.fivem.players.has(actor.key)) throw new HttpError(400, 'Du bist gerade nicht im Spiel.');
        ctx.queueCommand({ identifier: actor.key, type: 'waypoint', x: Number(d.x), y: Number(d.y), label: `Einsatz #${id}` });
        return { ok: true };
    });

    app.post('/api/dispatch/panic', async (req) => {
        const { access, actor } = await auth(req);
        requirePerm(access, 'dispatch.view');
        if (!actor.key) throw new HttpError(400, 'Panikknopf geht nur im Spiel.');
        const r = await dc.panic(actor.key);
        if ('error' in r) throw new HttpError(400, r.error);
        return r;
    });

    // ---------------------------------------------------------------- Disponenten

    app.post('/api/dispatch/signon', async (req) => {
        const { access, actor } = await auth(req);
        requirePerm(access, 'dispatch.operate');
        const fid = await factionOf(access, req.query);
        const { on } = z.object({ on: z.boolean() }).parse(req.body);
        if (!actor.key) throw new HttpError(400, 'Kein Charakter.');
        if (on) await dc.signOn(fid, actor);
        else await dc.signOff(fid, actor.key, actor);
        return { ok: true };
    });

    app.delete('/api/dispatch/dispatchers/:identifier', async (req) => {
        const { access, actor } = await auth(req);
        requirePerm(access, 'dispatch.units');
        const fid = await factionOf(access, req.query);
        await dc.signOff(fid, String((req.params as any).identifier), actor);
        return { ok: true };
    });

    // ---------------------------------------------------------------- Einheiten

    const unitSchema = z.object({
        name: z.string().trim().min(1).max(60),
        initials: z.string().trim().min(1).max(8),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#5b8cff'),
        description: z.string().trim().max(255).nullable().optional(),
        homePostal: z.string().trim().max(10).nullable().optional(),
        noAuto: z.boolean().optional(),
    });

    app.post('/api/dispatch/units', async (req) => {
        const { access, pool, actor } = await auth(req);
        requirePerm(access, 'dispatch.units');
        const fid = await factionOf(access, req.query);
        const b = unitSchema.parse(req.body);
        const [m] = await pool.query<Row[]>('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM vp_units WHERE faction_id = ?', [fid]);
        try {
            const [res] = await pool.query<any>('INSERT INTO vp_units (faction_id, name, initials, color, description, sort, home_postal, no_auto) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
                fid,
                b.name,
                b.initials.toUpperCase(),
                b.color,
                b.description ?? null,
                Number(m[0].s),
                b.homePostal ?? null,
                !!b.noAuto,
            ]);
            await audit(pool, { actor: actor.name, actorType: 'user', action: 'unit.created', targetType: 'unit', targetId: res.insertId, factionId: fid, data: { name: b.name } });
            return { id: Number(res.insertId) };
        } catch (e: any) {
            if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'Eine Einheit mit diesem Namen gibt es schon.');
            throw e;
        }
    });

    /** Mehrere Einheiten auf einmal anlegen (z. B. „Streife 1–6“). */
    app.post('/api/dispatch/units/bulk', async (req) => {
        const { access, pool, actor } = await auth(req);
        requirePerm(access, 'dispatch.units');
        const fid = await factionOf(access, req.query);
        const b = z.object({ prefix: z.string().trim().min(1).max(50), initials: z.string().trim().min(1).max(5), from: z.number().int().min(0).max(999), to: z.number().int().min(0).max(999), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#5b8cff') }).parse(req.body);
        if (b.to < b.from || b.to - b.from > 29) throw new HttpError(400, 'Bitte höchstens 30 Einheiten auf einmal.');
        const [m] = await pool.query<Row[]>('SELECT COALESCE(MAX(sort), 0) AS s FROM vp_units WHERE faction_id = ?', [fid]);
        let sort = Number(m[0].s);
        let created = 0;
        for (let i = b.from; i <= b.to; i++) {
            const [res] = await pool.query<any>('INSERT IGNORE INTO vp_units (faction_id, name, initials, color, sort) VALUES (?, ?, ?, ?, ?)', [fid, `${b.prefix} ${i}`, `${b.initials.toUpperCase()}${i}`, b.color, ++sort]);
            created += res.affectedRows;
        }
        await audit(pool, { actor: actor.name, actorType: 'user', action: 'unit.created', targetType: 'unit', factionId: fid, data: { name: `${b.prefix} ${b.from}–${b.to}`, count: created } });
        return { created };
    });

    app.put('/api/dispatch/units/:id', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'dispatch.units');
        const fid = await factionOf(access, req.query);
        const u = await requireUnit(Number((req.params as any).id), fid, access);
        const b = unitSchema.parse(req.body);
        try {
            await pool.query('UPDATE vp_units SET name = ?, initials = ?, color = ?, description = ?, home_postal = ?, no_auto = ? WHERE id = ?', [
                b.name,
                b.initials.toUpperCase(),
                b.color,
                b.description ?? null,
                b.homePostal ?? null,
                !!b.noAuto,
                u.id,
            ]);
        } catch (e: any) {
            if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'Eine Einheit mit diesem Namen gibt es schon.');
            throw e;
        }
        return { ok: true };
    });

    app.put('/api/dispatch/units-order', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'dispatch.units');
        const fid = await factionOf(access, req.query);
        const { ids } = z.object({ ids: z.array(z.number().int()).max(200) }).parse(req.body);
        for (const [i, id] of ids.entries()) await pool.query('UPDATE vp_units SET sort = ? WHERE id = ? AND faction_id = ?', [i + 1, id, fid]);
        return { ok: true };
    });

    app.delete('/api/dispatch/units/:id', async (req) => {
        const { access, pool, actor } = await auth(req);
        requirePerm(access, 'dispatch.units');
        const fid = await factionOf(access, req.query);
        const u = await requireUnit(Number((req.params as any).id), fid, access);
        if (u.assignments.some((a) => a.state === 'accepted')) throw new HttpError(409, 'Die Einheit ist gerade im Einsatz.');
        await pool.query('DELETE FROM vp_units WHERE id = ?', [u.id]);
        await audit(pool, { actor: actor.name, actorType: 'user', action: 'unit.deleted', targetType: 'unit', targetId: u.id, factionId: fid, data: { name: u.name } });
        return { ok: true };
    });

    app.post('/api/dispatch/units/:id/join', async (req) => {
        const { access, actor } = await auth(req);
        requirePerm(access, 'dispatch.view');
        const fid = await factionOf(access, req.query);
        if (!access.faction || access.faction.id !== fid || !actor.key) throw new HttpError(403, 'Du kannst nur Einheiten deiner Fraktion beitreten.');
        const u = await requireUnit(Number((req.params as any).id), fid, access);
        await dc.joinUnit(u.id, { key: actor.key, name: actor.name });
        return { ok: true };
    });

    app.post('/api/dispatch/units/leave', async (req) => {
        const { actor } = await auth(req);
        if (actor.key) await dc.leaveUnit(actor.key, actor);
        return { ok: true };
    });

    /** Disponent teilt Personen ein oder nimmt sie heraus. */
    app.post('/api/dispatch/units/:id/members', async (req) => {
        const { access, actor } = await auth(req);
        requirePerm(access, 'dispatch.operate');
        const fid = await factionOf(access, req.query);
        const u = await requireUnit(Number((req.params as any).id), fid, access);
        const b = z.object({ identifier: z.string().min(1).max(64), action: z.enum(['add', 'remove']) }).parse(req.body);
        if (b.action === 'remove') {
            if (!u.members.some((m) => m.identifier === b.identifier)) throw new HttpError(404, 'Diese Person ist nicht in der Einheit.');
            await dc.leaveUnit(b.identifier, actor, 'vom Disponenten entfernt');
            return { ok: true };
        }
        const job = (await dc.factions()).find((f) => f.id === u.factionId)?.job;
        const p = ctx.fivem.players.get(b.identifier);
        let name = p?.name;
        if (!p || p.job !== job) {
            const [m] = await ctx.requirePool().query<Row[]>('SELECT 1 FROM vp_members WHERE faction_id = ? AND identifier = ? AND left_at IS NULL', [u.factionId, b.identifier]);
            if (!m.length) throw new HttpError(400, 'Diese Person gehört nicht zur Fraktion.');
            const c = await ctx.adapter?.getCitizen(b.identifier);
            name = c ? `${c.firstname} ${c.lastname}` : b.identifier;
        }
        await dc.joinUnit(u.id, { key: b.identifier, name: name! }, actor);
        return { ok: true };
    });

    app.post('/api/dispatch/units/:id/status', async (req) => {
        const { access, actor } = await auth(req);
        requirePerm(access, 'dispatch.view');
        const fid = await factionOf(access, req.query);
        const u = await requireUnit(Number((req.params as any).id), fid, access);
        const b = z.object({ status: z.enum(UNIT_STATUS), reason: z.string().trim().max(255).nullable().optional() }).parse(req.body);
        const mine = await myUnit(actor, fid);
        if (!can(access, 'dispatch.operate') && mine?.id !== u.id) throw new HttpError(403, 'Du kannst nur den Status deiner eigenen Einheit ändern.');
        if (b.status !== 'unavailable' && !u.members.length) throw new HttpError(400, 'Die Einheit hat keine Mitglieder.');
        await dc.setUnitStatus(u.id, b.status, b.reason ?? null, actor);
        return { ok: true };
    });

    app.get('/api/dispatch/units/:id/activity', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'dispatch.view');
        const fid = await factionOf(access, req.query);
        const u = await requireUnit(Number((req.params as any).id), fid, access);
        const [rows] = await pool.query<Row[]>('SELECT * FROM vp_dispatch_activity WHERE unit_id = ? ORDER BY id DESC LIMIT 100', [u.id]);
        return rows.map(feedEntry);
    });

    // ---------------------------------------------------------------- Emergency-Dispatch-Fahrzeuge (Darstellung)
    // Alle Fahrzeuge, die Emergency Dispatch je als besetzt gemeldet hat, und alle Fahrzeugtypen dieser Fraktion.
    // Symbol/Farbe je Typ gelten für alle Fahrzeuge des Typs, je Fahrzeug lässt sich das überschreiben.

    const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable();
    const icon = z.enum(ICON_IDS).nullable();

    app.get('/api/dispatch/emd-units', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'dispatch.units');
        const fid = await factionOf(access, req.query);
        const job = (await dc.factions()).find((f) => f.id === fid)!.job;
        await ensureStyles(ctx);
        const [types] = await pool.query<Row[]>('SELECT vehicle_type, icon, color FROM vp_emd_types WHERE job = ? ORDER BY vehicle_type', [job]);
        const [units] = await pool.query<Row[]>('SELECT callsign, vehicle_type, department, icon, color, label, hidden, last_seen FROM vp_emd_units WHERE job = ? ORDER BY callsign', [job]);
        const live = new Set((getEmdState(ctx)?.units ?? []).map((u) => u.callsign));
        return {
            job,
            connected: !!getEmdState(ctx),
            types: types.map((t) => ({
                vehicleType: String(t.vehicle_type),
                icon: t.icon ?? null,
                color: t.color ?? null,
                suggested: guessIcon(String(t.vehicle_type), '', job),
                count: units.filter((u) => u.vehicle_type === t.vehicle_type).length,
            })),
            units: units.map((u) => {
                const eff = styleFor(ctx, job, String(u.callsign), u.vehicle_type ?? null);
                return {
                    callsign: String(u.callsign),
                    vehicleType: u.vehicle_type ?? null,
                    department: u.department ?? null,
                    icon: u.icon ?? null,
                    color: u.color ?? null,
                    label: u.label ?? null,
                    hidden: !!u.hidden,
                    lastSeen: u.last_seen ?? null,
                    online: live.has(String(u.callsign)),
                    effective: { icon: eff.icon, color: eff.color },
                };
            }),
        };
    });

    app.put('/api/dispatch/emd-units', async (req) => {
        const { access, pool, actor } = await auth(req);
        requirePerm(access, 'dispatch.units');
        const fid = await factionOf(access, req.query);
        const job = (await dc.factions()).find((f) => f.id === fid)!.job;
        const b = z
            .object({ callsign: z.string().min(1).max(80), icon, color: hex, label: z.string().trim().max(80).nullable(), hidden: z.boolean() })
            .parse(req.body);
        const [r] = await pool.query<any>('UPDATE vp_emd_units SET icon = ?, color = ?, label = ?, hidden = ? WHERE job = ? AND callsign = ?', [b.icon, b.color, b.label || null, b.hidden, job, b.callsign]);
        if (!r.affectedRows) throw new HttpError(404, 'Dieses Fahrzeug kennt VantPad noch nicht.');
        await audit(pool, { actor: actor.name, actorType: 'user', action: 'dispatch.emd_unit_changed', targetType: 'faction', targetId: fid, factionId: fid, data: { callsign: b.callsign, icon: b.icon, color: b.color } });
        await reloadStyles(ctx);
        return { ok: true };
    });

    app.put('/api/dispatch/emd-types', async (req) => {
        const { access, pool, actor } = await auth(req);
        requirePerm(access, 'dispatch.units');
        const fid = await factionOf(access, req.query);
        const job = (await dc.factions()).find((f) => f.id === fid)!.job;
        const b = z.object({ vehicleType: z.string().min(1).max(40), icon, color: hex }).parse(req.body);
        await pool.query('INSERT INTO vp_emd_types (job, vehicle_type, icon, color) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE icon = VALUES(icon), color = VALUES(color)', [job, b.vehicleType, b.icon, b.color]);
        await audit(pool, { actor: actor.name, actorType: 'user', action: 'dispatch.emd_type_changed', targetType: 'faction', targetId: fid, factionId: fid, data: b });
        await reloadStyles(ctx);
        return { ok: true };
    });

    /** Altes Fahrzeug aus der Liste entfernen (taucht wieder auf, sobald es erneut besetzt wird). */
    app.delete('/api/dispatch/emd-units', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'dispatch.units');
        const fid = await factionOf(access, req.query);
        const job = (await dc.factions()).find((f) => f.id === fid)!.job;
        const { callsign } = z.object({ callsign: z.string().min(1).max(80) }).parse(req.query);
        await pool.query('DELETE FROM vp_emd_units WHERE job = ? AND callsign = ?', [job, callsign]);
        await reloadStyles(ctx);
        return { ok: true };
    });

    // ---------------------------------------------------------------- Einstellungen

    app.put('/api/dispatch/settings', async (req) => {
        const { access, pool, actor } = await auth(req);
        requirePerm(access, 'dispatch.units');
        const fid = await factionOf(access, req.query);
        const b = z
            .object({
                mode: z.enum(MODES),
                fallbackMode: z.enum(['manual', 'auto']),
                public: z.boolean(),
                acceptSeconds: z.number().int().min(10).max(600),
                maxWaitSeconds: z.number().int().min(30).max(3600),
                requireUnit: z.boolean(),
                requireUnitSeconds: z.number().int().min(60).max(3600),
                dedupRadius: z.number().int().min(0).max(1000),
                dedupMinutes: z.number().int().min(1).max(120),
                presets: z.array(z.string().trim().min(1).max(80)).max(30),
            })
            .parse(req.body);
        await dc.saveSettings(fid, b);
        await audit(pool, { actor: actor.name, actorType: 'user', action: 'dispatch.settings_changed', targetType: 'faction', targetId: fid, factionId: fid, data: { mode: b.mode, public: b.public } });
        await dc.autoAssignFaction(fid);
        return { ok: true };
    });
}
