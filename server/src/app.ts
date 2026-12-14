import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ZodError } from 'zod';
import { HttpError, type AppContext } from './context.js';
import { explainDbError } from './db/pool.js';
import { aiRoutes } from './routes/ai.js';
import { authRoutes } from './routes/auth.js';
import { calendarRoutes } from './routes/calendar.js';
import { citizenFileRoutes } from './routes/citizenfile.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { dispatchRoutes } from './routes/dispatch.js';
import { documentRoutes, notificationRoutes } from './routes/documents.js';
import { staffRoutes } from './routes/staff.js';
import { orderRoutes } from './routes/orders.js';
import { patientRoutes } from './routes/patients.js';
import { lawRoutes } from './routes/laws.js';
import { wikiRoutes } from './routes/wiki.js';
import { qualificationRoutes } from './routes/qualifications.js';
import { livemapRoutes } from './routes/livemap.js';
import { mailRoutes } from './routes/mail.js';
import { factionRoutes } from './routes/factions.js';
import { fivemRoutes } from './routes/fivem.js';
import { registryRoutes } from './routes/registry.js';
import { setupRoutes } from './routes/setup.js';
import { timeclockRoutes } from './routes/timeclock.js';
import { uploadRoutes } from './routes/uploads.js';
import { liveRoutes } from './routes/live.js';

export async function buildApp(ctx: AppContext, opts: { logger?: boolean; webDist?: string } = {}) {
    const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 2 * 1024 * 1024, trustProxy: true });
    await app.register(cors, { origin: true });

    app.setErrorHandler((err, req, reply) => {
        if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message });
        if (err instanceof ZodError) {
            const first = err.issues[0];
            return reply.status(400).send({ error: `Ungültige Eingabe${first?.path.length ? ` (${first.path.join('.')})` : ''}: ${first?.message}`, issues: err.issues });
        }
        const e = err as { code?: string; statusCode?: number; message?: string };
        if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: e.message });
        if (e.code?.startsWith('ER_') || e.code?.startsWith('E')) {
            req.log.error(err);
            return reply.status(500).send({ error: `Datenbankfehler: ${explainDbError(err)}` });
        }
        req.log.error(err);
        return reply.status(500).send({ error: 'Interner Fehler. Details stehen im Serverprotokoll.' });
    });

    app.get('/api/health', async () => ({ ok: true, setupComplete: ctx.config.setupComplete, mode: ctx.mode }));

    // Live-Hinweise zuerst: ihr onResponse-Hook gilt dann für alle folgenden Routen
    liveRoutes(app, ctx);
    setupRoutes(app, ctx);
    authRoutes(app, ctx);
    factionRoutes(app, ctx);
    dashboardRoutes(app, ctx);
    registryRoutes(app, ctx);
    citizenFileRoutes(app, ctx);
    documentRoutes(app, ctx);
    timeclockRoutes(app, ctx);
    dispatchRoutes(app, ctx);
    livemapRoutes(app, ctx);
    calendarRoutes(app, ctx);
    mailRoutes(app, ctx);
    lawRoutes(app, ctx);
    wikiRoutes(app, ctx);
    qualificationRoutes(app, ctx);
    staffRoutes(app, ctx);
    patientRoutes(app, ctx);
    orderRoutes(app, ctx);
    notificationRoutes(app, ctx);
    aiRoutes(app, ctx);
    uploadRoutes(app, ctx);
    fivemRoutes(app, ctx, () => {});

    const dist = opts.webDist ?? process.env.VANTPAD_WEB ?? resolve(import.meta.dirname, '../../web/dist');
    if (existsSync(join(dist, 'index.html'))) {
        // Die Oberfläche ist mit relativen Pfaden gebaut (läuft auch im FiveM-Tablet). Auf dem Server immer ab "/" laden,
        // sonst würden tiefe Links wie /staff/123 die Dateien unter /staff/assets suchen.
        const indexHtml = () => readFileSync(join(dist, 'index.html'), 'utf8').replace('<head>', '<head><base href="/" />');
        // wildcard: true prüft Dateien bei jeder Anfrage, damit ein neuer Build ohne Neustart greift
        await app.register(fastifyStatic, { root: dist, wildcard: true, index: false });
        app.get('/', (req, reply) => reply.type('text/html').send(indexHtml()));
        // Single-Page-App: alle unbekannten Nicht-API-Pfade liefern index.html
        app.setNotFoundHandler((req, reply) => {
            if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'Nicht gefunden.' });
            return reply.type('text/html').send(indexHtml());
        });
    }
    return app;
}
