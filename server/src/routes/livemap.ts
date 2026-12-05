import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorKey, actorName, requirePerm, type Access } from '../core/access.js';
import { authenticate } from '../core/auth.js';
import { OPEN } from '../core/dispatch.js';
import { FMS, emdUnitByIdentifier, getEmdState } from '../core/integrations.js';
import { nearestPostal } from '../core/postals.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';
import { loadDispatches } from './dispatch.js';

/**
 * Livemap: Positionen der Kollegen im Dienst, Einheiten, Einsätze und Marker.
 * Sichtbarkeit wird serverseitig gefiltert, der Browser bekommt nie Positionen, die er nicht sehen darf:
 * - eigene Fraktion (livemap.view), andere Fraktionen mit Livemap nur mit livemap.all_factions
 * - verdeckte Spieler (ohne Funkgerät o. ä.) und Spieler außer Dienst erscheinen nie
 * - Einsätze nur mit dispatch.view, Marker der eigenen Fraktion und öffentliche Marker
 */
const OPEN_SQL = OPEN.map((s) => `'${s}'`).join(',');

function parseModules(m: unknown): string[] {
    return typeof m === 'string' ? JSON.parse(m) : (m as string[]);
}

export function livemapRoutes(app: FastifyInstance, ctx: AppContext) {
    async function auth(req: FastifyRequest) {
        const { session, access } = await authenticate(ctx, req);
        requirePerm(access, 'livemap.view');
        return { access, pool: ctx.requirePool(), key: actorKey(access), name: actorName(access, session.username) };
    }

    async function visibleFactions(access: Access) {
        const [rows] = await ctx.requirePool().query<Row[]>('SELECT id, job, label, color, modules FROM vp_factions WHERE enabled = 1');
        return rows
            .filter((r) => parseModules(r.modules).includes('livemap'))
            .filter((r) => access.superadmin || access.perms.has('livemap.all_factions') || Number(r.id) === access.faction?.id)
            .map((r) => ({ id: Number(r.id), job: String(r.job), label: String(r.label), color: String(r.color) }));
    }

    app.get('/api/livemap', async (req) => {
        const { access, pool, key } = await auth(req);
        const factions = await visibleFactions(access);
        const byJob = new Map(factions.map((f) => [f.job, f]));

        // Einheit je Person
        const [um] = await pool.query<Row[]>('SELECT m.identifier, u.id, u.name, u.initials, u.color, u.status FROM vp_unit_members m JOIN vp_units u ON u.id = m.unit_id');
        const unitOf = new Map(um.map((r) => [String(r.identifier), { id: Number(r.id), name: String(r.name), initials: String(r.initials), color: String(r.color), status: String(r.status) }]));

        // Emergency Dispatch: Funkrufname, Status und Funkkanal des besetzten Fahrzeugs
        const emd = emdUnitByIdentifier(ctx);
        const players = [];
        // Warum fehlen Spieler? Für einen klaren Hinweis statt einer leeren Karte
        const why = { total: ctx.fivem.players.size, offDuty: 0, hidden: 0, otherFaction: 0 };
        for (const p of ctx.fivem.players.values()) {
            const f = byJob.get(p.job);
            if (!f) {
                why.otherFaction++;
                continue;
            }
            if (!p.onDuty) {
                why.offDuty++;
                continue;
            }
            if (p.hidden) {
                why.hidden++;
                continue;
            }
            players.push({
                identifier: p.identifier,
                name: p.name,
                factionId: f.id,
                grade: p.grade,
                x: p.x,
                y: p.y,
                heading: p.heading,
                inVehicle: p.inVehicle,
                unit: unitOf.get(p.identifier) ?? null,
                me: p.identifier === key,
                postal: nearestPostal(p.x, p.y)?.code ?? null,
                emd: emd.has(p.identifier) ? emdView(emd.get(p.identifier)!) : null,
            });
        }

        let dispatches: unknown[] = [];
        if ((access.superadmin || access.perms.has('dispatch.view')) && (access.faction || access.superadmin)) {
            const where = access.superadmin
                ? `d.status IN (${OPEN_SQL}) AND d.x IS NOT NULL`
                : `d.status IN (${OPEN_SQL}) AND d.x IS NOT NULL AND EXISTS (SELECT 1 FROM vp_dispatch_targets t WHERE t.dispatch_id = d.id AND t.faction_id = ?)`;
            dispatches = await loadDispatches(ctx, where, access.superadmin ? [] : [access.faction!.id], access.superadmin || access.perms.has('dispatch.operate'));
        }

        const fid = access.faction?.id ?? -1;
        const [m] = await pool.query<Row[]>(
            `SELECT * FROM vp_map_markers WHERE deleted_at IS NULL AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP())
             AND (? OR public = 1 OR faction_id = ? OR (faction_id IS NULL AND creator = ?)) ORDER BY created_at`,
            [access.superadmin, fid, key],
        );
        const markers = m.map((r) => ({
            id: Number(r.id),
            factionId: r.faction_id != null ? Number(r.faction_id) : null,
            type: r.type,
            x: Number(r.x),
            y: Number(r.y),
            radius: r.radius != null ? Number(r.radius) : null,
            name: r.name,
            description: r.description ?? null,
            color: r.color,
            icon: r.icon ?? null,
            public: !!r.public,
            expiresAt: r.expires_at ?? null,
            creatorName: r.creator_name ?? null,
            source: r.source,
            createdAt: r.created_at,
            canDelete: canDeleteMarker(access, key, r),
        }));

        // Einheiten der sichtbaren Fraktionen mit Status und Einsatz (wie FiveNet-Livemap)
        const units = [];
        if (access.superadmin || access.perms.has('dispatch.view')) {
            for (const f of factions) {
                for (const u of await ctx.dispatch.units(f.id)) {
                    if (!u.members.some((m) => m.onDuty)) continue;
                    units.push({
                        id: u.id,
                        factionId: u.factionId,
                        name: u.name,
                        initials: u.initials,
                        color: u.color,
                        status: u.status,
                        members: u.members.filter((m) => m.online).map((m) => m.name),
                        dispatchIds: u.assignments.map((a) => a.dispatchId),
                        position: u.position,
                    });
                }
            }
        }

        // Emergency-Dispatch-Fahrzeuge der sichtbaren Fraktionen (Funkrufname, Status, Einsatz, Besatzung)
        let emdUnits: unknown[] | null = null;
        const st = getEmdState(ctx);
        if (st && (access.superadmin || access.perms.has('dispatch.view'))) {
            const jobs = new Set(factions.map((f) => f.job));
            const groups = new Map<string, { callsign: string; job: string | null; status: string | null; statusText: string | null; vehicleType: string | null; radioChannel: string | null; dispatch: string | null; department: string | null; crew: string[]; position: { x: number; y: number } | null }>();
            const bySource = new Map([...ctx.fivem.players.values()].map((p) => [p.source, p]));
            for (const u of st.units) {
                const p = bySource.get(u.source);
                const job = u.job ?? p?.job ?? null;
                if (!access.superadmin && (!job || !jobs.has(job))) continue;
                const g = groups.get(u.callsign) ?? { ...emdView(u), job, crew: [], position: null };
                if (p) {
                    g.crew.push(p.name);
                    if (!g.position && !p.hidden) g.position = { x: p.x, y: p.y };
                }
                groups.set(u.callsign, g);
            }
            emdUnits = [...groups.values()].sort((a, b) => a.callsign.localeCompare(b.callsign, 'de'));
        }

        return {
            factions,
            players,
            units,
            emdUnits,
            why,
            dispatches,
            markers,
            gameConnected: ctx.fivemConnected,
            inGame: ctx.fivem.players.has(key),
            can: { markers: access.superadmin || access.perms.has('livemap.markers'), dispatch: access.superadmin || access.perms.has('dispatch.create') },
        };
    });

    function emdView(u: { callsign: string; status: string | null; vehicleType: string | null; radioChannel: string | null; dispatch: string | null; department: string | null }) {
        return {
            callsign: u.callsign,
            status: u.status,
            statusText: u.status != null ? (FMS[u.status] ?? null) : null,
            vehicleType: u.vehicleType,
            radioChannel: u.radioChannel,
            dispatch: u.dispatch,
            department: u.department,
        };
    }

    function canDeleteMarker(access: Access, key: string, r: Row) {
        if (access.superadmin) return true;
        if (r.creator === key) return true;
        // Marker der eigenen Fraktion darf jeder mit „Marker setzen“ entfernen; Spielserver-Marker nur Admins
        return r.source !== 'game' && r.faction_id != null && Number(r.faction_id) === access.faction?.id && access.perms.has('livemap.markers');
    }

    app.post('/api/livemap/markers', async (req) => {
        const { access, pool, key, name } = await auth(req);
        if (!access.superadmin) requirePerm(access, 'livemap.markers');
        const b = z
            .object({
                type: z.enum(['dot', 'circle', 'icon']).default('dot'),
                x: z.number().min(-10000).max(10000),
                y: z.number().min(-10000).max(10000),
                radius: z.number().int().min(5).max(3000).nullable().optional(),
                name: z.string().trim().min(1, 'Bitte einen Namen angeben.').max(80),
                description: z.string().trim().max(500).nullable().optional(),
                color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#f43f5e'),
                icon: z.string().max(32).nullable().optional(),
                public: z.boolean().default(false),
                hours: z.number().int().min(1).max(24 * 30).nullable().optional(),
            })
            .parse(req.body);
        if (b.type === 'circle' && !b.radius) throw new HttpError(400, 'Bitte einen Radius angeben.');
        const expires = b.hours ? new Date(Date.now() + b.hours * 3600_000) : null;
        const [res] = await pool.query<any>(
            'INSERT INTO vp_map_markers (faction_id, type, x, y, radius, name, description, color, icon, public, expires_at, creator, creator_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [access.faction?.id ?? null, b.type, b.x, b.y, b.type === 'circle' ? b.radius : null, b.name, b.description ?? null, b.color, b.icon ?? null, b.public, expires, key, name],
        );
        return { id: Number(res.insertId) };
    });

    app.delete('/api/livemap/markers/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        const [r] = await pool.query<Row[]>('SELECT * FROM vp_map_markers WHERE id = ? AND deleted_at IS NULL', [Number((req.params as any).id)]);
        if (!r[0]) throw new HttpError(404, 'Marker nicht gefunden.');
        if (!canDeleteMarker(access, key, r[0])) throw new HttpError(403, 'Diesen Marker darfst du nicht entfernen.');
        await pool.query('UPDATE vp_map_markers SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [r[0].id]);
        return { ok: true };
    });

    /** Position als Wegpunkt ins Spiel schicken. */
    app.post('/api/livemap/waypoint', async (req) => {
        const { key } = await auth(req);
        const b = z.object({ x: z.number(), y: z.number(), label: z.string().max(80).optional() }).parse(req.body);
        if (!ctx.fivem.players.has(key)) throw new HttpError(400, 'Du bist gerade nicht im Spiel.');
        ctx.queueCommand({ identifier: key, type: 'waypoint', x: b.x, y: b.y, label: b.label });
        return { ok: true };
    });
}
