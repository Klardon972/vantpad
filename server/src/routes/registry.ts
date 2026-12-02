import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePerm } from '../core/access.js';
import { authenticate } from '../core/auth.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';
import { loadCitizenProps, visibleLabels } from './citizenfile.js';

/**
 * Lesender Zugriff auf Bürger- und Fahrzeugregister (aus dem Framework).
 * Vermerke, Bearbeitung und Historie folgen mit dem Bürgerregister-Modul.
 */
export function registryRoutes(app: FastifyInstance, ctx: AppContext) {
    app.get('/api/citizens', async (req) => {
        const { access } = await authenticate(ctx, req);
        requirePerm(access, 'citizens.view');
        const { q, limit } = z.object({ q: z.string().max(80).default(''), limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(req.query);
        const list = await ctx.requireAdapter().searchCitizens(q, limit);
        if (!list.length) return list;
        // Fahndungsstatus und Punkte direkt in der Trefferliste anzeigen
        const [props] = await ctx.requirePool().query<Row[]>('SELECT identifier, wanted, traffic_points FROM vp_citizen_props WHERE identifier IN (?)', [list.map((c) => c.identifier)]);
        const byId = new Map(props.map((p) => [String(p.identifier), p]));
        return list.map((c) => ({ ...c, wanted: !!byId.get(c.identifier)?.wanted, trafficPoints: Number(byId.get(c.identifier)?.traffic_points ?? 0), online: ctx.fivem.players.has(c.identifier) }));
    });

    app.get('/api/citizens/:id', async (req) => {
        const { access } = await authenticate(ctx, req);
        requirePerm(access, 'citizens.view');
        const id = String((req.params as any).id);
        const adapter = ctx.requireAdapter();
        const citizen = await adapter.getCitizen(id);
        if (!citizen) throw new HttpError(404, 'Person nicht gefunden.');
        const [vehicles, licenses] = await Promise.all([
            access.perms.has('vehicles.view') ? adapter.vehiclesOf(id) : Promise.resolve([]),
            adapter.licensesOf(id),
        ]);
        const [props, labels] = await Promise.all([loadCitizenProps(ctx, id), visibleLabels(ctx, access, id)]);
        return {
            citizen,
            vehicles,
            licenses,
            online: ctx.fivem.players.has(id),
            props,
            labels,
            can: {
                wanted: access.perms.has('citizens.wanted'),
                edit: access.perms.has('citizens.edit'),
                notes: access.perms.has('citizens.notes'),
                labels: access.perms.has('citizens.labels'),
                manageLabels: access.superadmin || access.perms.has('citizens.labels_manage'),
            },
        };
    });

    app.get('/api/vehicles', async (req) => {
        const { access } = await authenticate(ctx, req);
        requirePerm(access, 'vehicles.view');
        const { q } = z.object({ q: z.string().min(1).max(20) }).parse(req.query);
        const adapter = ctx.requireAdapter();
        const list = await adapter.searchVehicles(q, 25);
        const owners = new Map<string, string>();
        for (const v of list) {
            if (!v.owner || owners.has(v.owner)) continue;
            const c = await adapter.getCitizen(v.owner);
            owners.set(v.owner, c ? `${c.firstname} ${c.lastname}`.trim() : v.owner);
        }
        const wanted = new Set<string>();
        if (list.length) {
            const [w] = await ctx.requirePool().query<Row[]>('SELECT plate FROM vp_vehicle_props WHERE wanted = 1 AND plate IN (?)', [list.map((v) => v.plate)]);
            for (const r of w) wanted.add(String(r.plate));
        }
        return list.map((v) => ({ ...v, ownerName: v.owner ? owners.get(v.owner) : null, wanted: wanted.has(v.plate) }));
    });
}
