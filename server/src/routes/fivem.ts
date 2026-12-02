import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../core/audit.js';
import { newToken, safeEqual, sha256 } from '../core/auth.js';
import { syncWithFramework } from '../core/factions.js';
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

    /** Erzeugt einen Einmal-Anmeldelink für das Ingame-Tablet (60 s gültig). */
    app.post('/api/fivem/login-token', async (req) => {
        guard(req);
        const body = z.object({ license: z.string().min(5).max(64), identifier: z.string().min(1).max(64) }).parse(req.body);
        const pool = ctx.requirePool();
        const token = newToken();
        await pool.query('INSERT INTO vp_login_tokens (token_hash, license, identifier, expires_at) VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 60 SECOND))', [
            sha256(token),
            body.license,
            body.identifier,
        ]);
        return { token };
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
    });

    /** Vollständiger Spielerstand (alle paar Sekunden). Ersetzt den bisherigen Stand. */
    app.post('/api/fivem/players', async (req) => {
        guard(req);
        const { players } = z.object({ players: z.array(playerSchema).max(2048) }).parse(req.body);
        const now = Date.now();
        const next = new Map<string, (typeof players)[number] & { updatedAt: number }>();
        for (const p of players) next.set(p.identifier, { ...p, updatedAt: now });
        ctx.fivem.players = next;
        await ctx.timeclock.sync();
        onPlayers();
        return { ok: true };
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

    void ({} as Row);
}
