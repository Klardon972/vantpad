/**
 * Automatischer Abgleich des Gesetzbuchs mit der Gesetz-Website (data/laws.js).
 * Statt der echten Website liefert ein lokaler Testserver die Datei.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_lawsync';

let app: any;
let ctx: any;
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}

let site = '';
let siteServer: Server;
let siteUrl = '';
const LAWS = JSON.parse(readFileSync(join(ROOT, 'server/data/vantage-city-laws.json'), 'utf8'));
const asJs = (data: unknown) => `/* Kopf */\nconst VC_LAWS = ${JSON.stringify(data, null, 1)};\n\nif (typeof window !== 'undefined') { window.VC_LAWS = VC_LAWS; }\n`;
const stgb = (data: any) => data.find((b: any) => b.id === 'stgb');
const para = (data: any, num: string) => stgb(data).chapters.flatMap((c: any) => c.paragraphs).find((p: any) => p.num === num);

describe('Gesetz-Abgleich', () => {
    let admin: Record<string, string>;
    const as = (m: string, u: string, b?: unknown) => call(m, u, b, admin);
    const lawRow = async (num: string) => {
        const [r] = await ctx.pool.query("SELECT l.* FROM vp_laws l JOIN vp_law_books b ON b.id = l.book_id WHERE b.slug = 'stgb' AND l.num = ? AND l.deleted_at IS NULL", [num]);
        return r[0];
    };

    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-law-'));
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
        const fin = await call('POST', '/api/setup/finish', {}, s);
        admin = { authorization: `Bearer ${fin.body.token}` };
        siteServer = createServer((req, res) => {
            if (req.url?.startsWith('/data/laws.js')) {
                res.writeHead(200, { 'content-type': 'application/javascript' });
                res.end(site);
            } else {
                res.writeHead(404);
                res.end();
            }
        });
        await new Promise<void>((r) => siteServer.listen(0, '127.0.0.1', r));
        siteUrl = `http://127.0.0.1:${(siteServer.address() as any).port}/data/laws.js`;
    });
    afterAll(async () => {
        siteServer?.close();
        await app?.close();
        await ctx?.pool?.end();
    });

    it('liest data/laws.js ohne Code auszuführen', async () => {
        const { parseLawsJs } = await import('../src/core/lawsync.js');
        expect(parseLawsJs(asJs(LAWS))).toHaveLength(LAWS.length);
        expect(() => parseLawsJs('const VC_LAWS = [process.exit(1)];')).toThrow(/JSON/);
        expect(() => parseLawsJs('alert(1)')).toThrow(/VC_LAWS/);
    });

    it('gleicher Stand: nichts ändert sich, alle Vorschriften werden verknüpft', async () => {
        expect((await as('GET', '/api/laws/books')).status).toBe(200); // übernimmt die mitgelieferten Gesetze
        site = asJs(LAWS);
        expect((await as('PUT', '/api/laws/sync', { enabled: true, url: siteUrl, intervalHours: 6 })).status).toBe(200);
        const r = await as('POST', '/api/laws/sync');
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ ok: true, added: 0, updated: 0, removed: 0, addedBooks: 0, unchanged: 927 });
        const [n] = await ctx.pool.query('SELECT COUNT(*) AS n FROM vp_laws WHERE source_key IS NULL');
        expect(Number(n[0].n)).toBe(0);
    });

    it('übernimmt neue, geänderte und entfernte Vorschriften; Rechner rechnet mit dem neuen Strafmaß', async () => {
        const data = structuredClone(LAWS);
        para(data, '82').penalty = '- HAFT 12 – 120 HE  |  REGEL 72 HE';
        const ch = stgb(data).chapters.find((c: any) => c.paragraphs.some((p: any) => p.num === '83'));
        const at = ch.paragraphs.findIndex((p: any) => p.num === '83');
        ch.paragraphs.splice(at + 1, 0, { num: '83x', title: 'Neue Vorschrift', tags: [], text: 'Neuer Text.', penalty: '- HAFT 6 – 24 HE  |  REGEL 12 HE', consequences: '', note: '' });
        for (const c of stgb(data).chapters) c.paragraphs = c.paragraphs.filter((p: any) => p.num !== '81');
        data.push({ id: 'testvo', title: 'Testverordnung', short: 'TestVO', category: 'verordnung', version: '1.0', chapters: [{ title: 'Allgemein', paragraphs: [{ num: '1', title: 'Geltung', text: 'Gilt.' }] }] });
        site = asJs(data);
        const r = await as('POST', '/api/laws/sync');
        expect(r.body).toMatchObject({ ok: true, added: 2, updated: 1, removed: 1, addedBooks: 1 });
        expect(r.body.changes.map((c: any) => `${c.kind} ${c.book} ${c.num}`)).toEqual(expect.arrayContaining(['updated StGB 82', 'added StGB 83x', 'removed StGB 81', 'added TestVO 1']));
        const l82 = await lawRow('82');
        expect(l82.penalty).toContain('REGEL 72 HE');
        const calc = await as('POST', '/api/laws/calculate', { items: [{ lawId: l82.id, variant: 0, count: 1 }] });
        expect(calc.status).toBe(200);
        expect(calc.body.totals.jail).toBe(72);
        // Einordnung: 83x direkt nach 83
        const l83 = await lawRow('83');
        const l83x = await lawRow('83x');
        const [between] = await ctx.pool.query('SELECT COUNT(*) AS n FROM vp_laws WHERE book_id = ? AND deleted_at IS NULL AND sort_order > ? AND sort_order < ?', [
            l83.book_id,
            l83.sort_order,
            l83x.sort_order,
        ]);
        expect(Number(l83x.sort_order)).toBeGreaterThan(Number(l83.sort_order));
        expect(Number(between[0].n)).toBe(0);
        expect(await lawRow('81')).toBeUndefined();
        expect((await as('GET', '/api/laws/books')).body.books.map((b: any) => b.short)).toContain('TestVO');
        // erneuter Abgleich ändert nichts
        expect((await as('POST', '/api/laws/sync')).body).toMatchObject({ added: 0, updated: 0, removed: 0, addedBooks: 0 });
        const [a] = await ctx.pool.query("SELECT actor FROM vp_audit WHERE action = 'laws.synced'");
        expect(a.length).toBe(1);
    });

    it('lokale Bearbeitungen werden nicht überschrieben, entfernte Vorschriften kommen zurück', async () => {
        const l = await lawRow('83');
        const edit = { bookId: l.book_id, part: l.part, chapter: l.chapter, num: '83', title: l.title, tags: [], text: l.text || 'Lokal ergänzter Text.', penalty: '- HAFT 12 – 60 HE  |  REGEL 40 HE', consequences: null, note: null };
        expect((await as('PUT', `/api/laws/${l.id}`, edit)).status).toBe(200);
        const data = structuredClone(LAWS);
        para(data, '82').penalty = '- HAFT 12 – 120 HE  |  REGEL 72 HE';
        para(data, '83').penalty = '- HAFT 12 – 60 HE  |  REGEL 30 HE';
        site = asJs(data);
        const r = await as('POST', '/api/laws/sync');
        expect(r.body.ok).toBe(true);
        expect((await lawRow('83')).penalty).toContain('REGEL 40 HE');
        expect(r.body.kept.map((k: any) => `${k.book} ${k.num}`)).toContain('StGB 83');
        expect(await lawRow('81')).toBeDefined();
        expect(await lawRow('83x')).toBeUndefined();
    });

    it('Fehler der Website werden gemeldet, Gesetzbuch bleibt; ausgeschaltet läuft nichts; nur gültige Adressen', async () => {
        site = '<html>Wartung</html>';
        const r = await as('POST', '/api/laws/sync');
        expect(r.status).toBe(502);
        expect(r.body.error).toMatch(/VC_LAWS/);
        expect((await as('GET', '/api/laws/sync')).body.last).toMatchObject({ ok: false });
        expect(await lawRow('82')).toBeDefined();
        const { lawSyncDue } = await import('../src/core/lawsync.js');
        await as('PUT', '/api/laws/sync', { enabled: false, url: siteUrl, intervalHours: 6 });
        expect(await lawSyncDue(ctx.pool)).toBe(false);
        expect((await as('PUT', '/api/laws/sync', { enabled: true, url: 'ftp://x', intervalHours: 6 })).status).toBe(400);
    });
});
