import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../core/auth.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';

/**
 * Bilder für Dokumente, Vorlagen und Wiki.
 *  POST /api/uploads            { data: "data:image/…;base64,…" } → { key, url }   (angemeldet)
 *  GET  /api/uploads/:key       das Bild selbst (für <img>, ohne Anmeldung – Schlüssel ist nicht erratbar)
 *  GET  /api/uploads/:key?format=json   { mime, data } (Notbetrieb: Bilder laufen dort über den Spielserver)
 *
 * Gespeichert wird in der Datenbank: funktioniert damit auch im Notbetrieb (gleiche DB) und in Docker ohne extra Speicher.
 * Der Schlüssel ist ein Hash des Inhalts: gleiches Bild = gleicher Schlüssel. Wird ein Upload aus einem Notbetrieb mit
 * eigener Datenbank übertragen, entsteht derselbe Schlüssel, die Verweise in den Dokumenten stimmen also weiter.
 * SVG ist nicht erlaubt (könnte Skripte enthalten), der Typ wird an den ersten Bytes erkannt, nicht aus der Angabe.
 */
export const MAX_UPLOAD = 1_500_000;

export function sniffImage(b: Buffer): string | null {
    if (b.length > 8 && b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return 'image/png';
    if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.length > 6 && b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
    if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    return null;
}

const recent = new Map<number, { n: number; until: number }>();
function limit(accountId: number) {
    const now = Date.now();
    const a = recent.get(accountId);
    if (!a || a.until < now) return void recent.set(accountId, { n: 1, until: now + 600_000 });
    if (++a.n > 60) throw new HttpError(429, 'Zu viele Bilder in kurzer Zeit. Bitte warte einige Minuten.');
}

export function uploadRoutes(app: FastifyInstance, ctx: AppContext) {
    app.post('/api/uploads', async (req) => {
        const { session } = await authenticate(ctx, req);
        const b = z.object({ data: z.string().max(2_100_000), name: z.string().max(200).optional() }).parse(req.body);
        const m = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(b.data);
        if (!m) throw new HttpError(400, 'Das Bild konnte nicht gelesen werden.');
        const buf = Buffer.from(m[2], 'base64');
        if (!buf.length) throw new HttpError(400, 'Das Bild ist leer.');
        if (buf.length > MAX_UPLOAD) throw new HttpError(413, 'Das Bild ist zu groß (höchstens 1,5 MB).');
        const mime = sniffImage(buf);
        if (!mime) throw new HttpError(415, 'Nur Bilder im Format PNG, JPG, GIF oder WebP.');
        limit(session.accountId);
        const key = createHash('sha256').update(buf).digest('hex').slice(0, 32);
        await ctx
            .requirePool()
            .query('INSERT IGNORE INTO vp_uploads (upload_key, mime, size, data, account_id) VALUES (?, ?, ?, ?, ?)', [key, mime, buf.length, buf, session.accountId]);
        return { key, url: `/api/uploads/${key}`, mime, size: buf.length };
    });

    app.get('/api/uploads/:key', async (req, reply) => {
        const { key } = req.params as { key: string };
        if (!/^[a-f0-9]{32}$/.test(key)) throw new HttpError(404, 'Bild nicht gefunden.');
        const [r] = await ctx.requirePool().query<Row[]>('SELECT mime, data FROM vp_uploads WHERE upload_key = ?', [key]);
        if (!r[0]) throw new HttpError(404, 'Bild nicht gefunden.');
        const mime = String(r[0].mime);
        const data = r[0].data as Buffer;
        if ((req.query as any)?.format === 'json') return { mime, data: data.toString('base64') };
        return reply
            .header('content-type', mime)
            .header('cache-control', 'public, max-age=31536000, immutable')
            .header('x-content-type-options', 'nosniff')
            .header('content-security-policy', "default-src 'none'; sandbox")
            .header('cross-origin-resource-policy', 'cross-origin')
            .send(data);
    });
}
