/**
 * Bilder: Hochladen nur angemeldet, Typ an den Bytes erkannt (kein SVG/HTML), Größenlimit, gleiches Bild = gleicher Schlüssel,
 * Abruf als Bild (mit Schutz-Kopfzeilen) und als JSON für den Notbetrieb.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingameToken } from './ingame-helper.js';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_uploads';

let app: any;
let ctx: any;
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    let json: any = null;
    try {
        json = res.json();
    } catch {
        /* Bild */
    }
    return { status: res.statusCode as number, body: json, raw: res.rawPayload as Buffer, headers: res.headers };
}
const sv = () => ({ 'x-vantpad-token': ctx.config.serverToken });

// 1×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const dataUrl = (b: Buffer, mime = 'image/png') => `data:${mime};base64,${b.toString('base64')}`;

describe('Bilder', () => {
    let cop: Record<string, string>;
    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-up-'));
        process.env.VANTPAD_CONFIG = join(dir, 'config.json');
        process.chdir(dir);
        const { AppContext } = await import('../src/context.js');
        const { buildApp } = await import('../src/app.js');
        const { ensureSetupToken } = await import('../src/routes/setup.js');
        ctx = new AppContext();
        app = await buildApp(ctx, { webDist: join(dir, 'none') });
        const s = { 'x-setup-token': ensureSetupToken() };
        await call('POST', '/api/setup/db', { cfg: { ...DB, database: NAME } }, s);
        await call('POST', '/api/setup/migrate', {}, s);
        await call('POST', '/api/setup/framework', { framework: 'esx' }, s);
        const sug = (await call('GET', '/api/setup/factions', undefined, s)).body.suggestions;
        await call('POST', '/api/setup/factions', { factions: sug.filter((x: any) => x.recommended) }, s);
        await call('POST', '/api/setup/admin', { username: 'admin', password: 'geheim123' }, s);
        await call('POST', '/api/setup/finish', {}, s);
        cop = { authorization: `Bearer ${await ingameToken(call, sv(), 'license:aaaa1111', 'char1:aaaa1111')}` };
    }, 120_000);
    afterAll(async () => {
        await app?.close();
        await ctx?.pool?.end();
    });

    it('nur angemeldet, nur echte Bilder, Größenlimit', async () => {
        expect((await call('POST', '/api/uploads', { data: dataUrl(PNG) })).status).toBe(401);
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
        expect((await call('POST', '/api/uploads', { data: dataUrl(svg, 'image/svg+xml') }, cop)).status).toBe(415);
        // Als PNG ausgegeben, aber HTML-Inhalt → abgelehnt
        expect((await call('POST', '/api/uploads', { data: dataUrl(Buffer.from('<html><script>x</script></html>')) }, cop)).status).toBe(415);
        expect((await call('POST', '/api/uploads', { data: 'kein bild' }, cop)).status).toBe(400);
        const big = Buffer.concat([PNG, Buffer.alloc(1_600_000)]);
        expect((await call('POST', '/api/uploads', { data: dataUrl(big) }, cop)).status).toBe(413);
    });

    it('hochladen, abrufen, gleiches Bild nur einmal', async () => {
        const r = await call('POST', '/api/uploads', { data: dataUrl(PNG) }, cop);
        expect(r.status).toBe(200);
        expect(r.body.url).toMatch(/^\/api\/uploads\/[a-f0-9]{32}$/);
        expect(r.body.mime).toBe('image/png');
        const again = await call('POST', '/api/uploads', { data: dataUrl(PNG) }, cop);
        expect(again.body.key).toBe(r.body.key);
        const [n] = await ctx.pool.query('SELECT COUNT(*) AS n FROM vp_uploads');
        expect(Number(n[0].n)).toBe(1);

        const img = await call('GET', r.body.url);
        expect(img.status).toBe(200);
        expect(img.headers['content-type']).toBe('image/png');
        expect(img.headers['x-content-type-options']).toBe('nosniff');
        expect(img.raw.equals(PNG)).toBe(true);
        const j = await call('GET', `${r.body.url}?format=json`);
        expect(j.body).toEqual({ mime: 'image/png', data: PNG.toString('base64') });
        expect((await call('GET', '/api/uploads/' + 'f'.repeat(32))).status).toBe(404);
        expect((await call('GET', '/api/uploads/../../etc')).status).toBe(404);
    });

    it('Bild in einem Dokument bleibt beim Speichern erhalten', async () => {
        const up = await call('POST', '/api/uploads', { data: dataUrl(PNG) }, cop);
        const content = `## Tatort\n\n![Foto](${up.body.url})\n\nText`;
        const d = await call('POST', '/api/documents', { title: 'Bericht mit Bild', content }, cop);
        expect(d.status).toBe(200);
        const got = await call('GET', `/api/documents/${d.body.id}`, undefined, cop);
        expect(got.body.content ?? got.body.document?.content).toContain(`![Foto](${up.body.url})`);
    });
});
