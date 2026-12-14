import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { authenticate, getSession } from '../core/auth.js';
import { HttpError } from '../context.js';
import { publish, subscribe, topicForWrite, type LiveEvent } from '../core/live.js';
import type { AppContext } from '../context.js';

/**
 * GET /api/live?ticket=… – Server-Sent Events. EventSource kann keine Kopfzeilen setzen; damit das Sitzungstoken nicht
 * in Zugriffsprotokollen (Nginx) landet, holt die Oberfläche vorher per POST /api/live/ticket ein Einmal-Ticket (30 s).
 * Schickt nur Themen-Hinweise; die Oberfläche lädt danach über die normalen Schnittstellen nach.
 * Hinter Nginx: Antwort mit „X-Accel-Buffering: no“, damit nichts gepuffert wird; alle 20 s ein Kommentar
 * hält die Verbindung offen (Nginx-Standard proxy_read_timeout 60 s).
 */
export function liveRoutes(app: FastifyInstance, ctx: AppContext) {
    // Erfolgreiche Änderungen melden (statt jede Route einzeln anzupassen)
    app.addHook('onResponse', async (req, reply) => {
        if (req.method === 'GET' || req.method === 'HEAD' || reply.statusCode >= 400) return;
        const t = topicForWrite(req.url);
        if (t) publish(t);
        if (req.url.startsWith('/api/mail/')) publish('mail');
    });

    const tickets = new Map<string, { auth: string; until: number }>();
    app.post('/api/live/ticket', async (req) => {
        await authenticate(ctx, req);
        const now = Date.now();
        for (const [k, v] of tickets) if (v.until < now) tickets.delete(k);
        if (tickets.size > 5000) throw new HttpError(429, 'Zu viele Anfragen.');
        const ticket = randomBytes(18).toString('base64url');
        tickets.set(ticket, { auth: req.headers.authorization!, until: now + 30_000 });
        return { ticket };
    });

    app.get('/api/live', async (req, reply) => {
        const q = req.query as { ticket?: string };
        const t = q.ticket ? tickets.get(q.ticket) : undefined;
        if (q.ticket) tickets.delete(q.ticket);
        if (!t || t.until < Date.now()) throw new HttpError(401, 'Bitte melde dich an.');
        req.headers.authorization = t.auth;
        const { session } = await authenticate(ctx, req);
        const me = session.identifier ?? null;

        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
        });
        // Nach Verbindungsabbruch nach 3 s neu verbinden
        res.write('retry: 3000\n\n');
        res.write(`event: hello\ndata: {}\n\n`);

        // Mehrere Hinweise zum selben Thema kurz sammeln (z. B. Spielerstand alle 3 s + Einsatzänderung)
        const pending = new Set<string>();
        let timer: NodeJS.Timeout | null = null;
        const flush = () => {
            timer = null;
            if (!pending.size) return;
            res.write(`event: change\ndata: ${JSON.stringify({ topics: [...pending] })}\n\n`);
            pending.clear();
        };
        const off = subscribe((e: LiveEvent) => {
            if (e.to && e.to !== me) return;
            pending.add(e.topic);
            timer ??= setTimeout(flush, 250);
        });
        const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
        // Sitzung regelmäßig prüfen: abgemeldet oder abgelaufen → Verbindung beenden
        const check = setInterval(async () => {
            const s = await getSession(ctx, req).catch(() => null);
            if (!s) res.end();
        }, 60_000);
        const close = () => {
            off();
            clearInterval(ping);
            clearInterval(check);
            if (timer) clearTimeout(timer);
        };
        req.raw.on('close', close);
        res.on('error', close);
    });
}
