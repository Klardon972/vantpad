import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePerm } from '../core/access.js';
import { authenticate } from '../core/auth.js';
import { HttpError, type AppContext } from '../context.js';

/**
 * Lesender Zugriff auf Bürger- und Fahrzeugregister (aus dem Framework).
 * Vermerke, Bearbeitung und Historie folgen mit dem Bürgerregister-Modul.
 */
export function registryRoutes(app: FastifyInstance, ctx: AppContext) {
    app.get('/api/citizens', async (req) => {
        const { access } = await authenticate(ctx, req);
        requirePerm(access, 'citizens.view');
        const { q, limit } = z.object({ q: z.string().max(80).default(''), limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(req.query);
        return ctx.requireAdapter().searchCitizens(q, limit);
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
        return { citizen, vehicles, licenses, online: ctx.fivem.players.has(id) };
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
        return list.map((v) => ({ ...v, ownerName: v.owner ? owners.get(v.owner) : null }));
    });
}
