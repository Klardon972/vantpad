/**
 * Notbetrieb → VantPad-Server: Änderungen werden festgehalten und übertragen.
 *  - Gleiche Datenbank: Server erkennt das an der Datenbank-Kennung und übernimmt nichts doppelt.
 *  - Eigene Datenbank: Anfragen werden im Namen derselben Person ausgeführt, neue Nummern umgeschrieben, nur einmal.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };

interface Inst {
    app: any;
    ctx: any;
    call: (method: string, url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
    login: (hash: string) => Promise<Record<string, string>>;
}

async function instance(name: string, extra?: (conn: mysql.Connection) => Promise<void>): Promise<Inst> {
    const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
    await conn.query(`DROP DATABASE IF EXISTS ${name}; CREATE DATABASE ${name}; USE ${name};`);
    await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
    if (extra) await extra(conn);
    await conn.end();
    const dir = mkdtempSync(join(tmpdir(), `vantpad-${name}-`));
    process.env.VANTPAD_CONFIG = join(dir, 'config.json');
    process.chdir(dir);
    const { AppContext } = await import('../src/context.js');
    const { buildApp } = await import('../src/app.js');
    const { ensureSetupToken } = await import('../src/routes/setup.js');
    const ctx = new AppContext();
    const app = await buildApp(ctx, { webDist: join(dir, 'none') });
    const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
        const res = await app.inject({ method, url, payload: body as any, headers });
        return { status: res.statusCode as number, body: res.json() as any };
    };
    const s = { 'x-setup-token': ensureSetupToken() };
    await call('POST', '/api/setup/db', { cfg: { ...DB, database: name } }, s);
    await call('POST', '/api/setup/migrate', {}, s);
    await call('POST', '/api/setup/framework', { framework: 'esx' }, s);
    const sug = (await call('GET', '/api/setup/factions', undefined, s)).body.suggestions;
    await call('POST', '/api/setup/factions', { factions: sug.filter((x: any) => x.recommended) }, s);
    await call('POST', '/api/setup/admin', { username: 'admin', password: 'geheim123' }, s);
    await call('POST', '/api/setup/finish', {}, s);
    // Konfiguration dieser Instanz festhalten (die nächste Instanz liest eine andere Datei)
    ctx.config = { ...ctx.config };
    const sv = { 'x-vantpad-token': ctx.config.serverToken };
    const login = async (hash: string) => {
        const lt = await call('POST', '/api/fivem/login-token', { license: `license:${hash}`, identifier: `char1:${hash}` }, sv);
        return { authorization: `Bearer ${(await call('POST', '/api/auth/ingame', { token: lt.body.token })).body.token}` };
    };
    return { app, ctx, call, login };
}

let fb: Inst; // Notbetrieb mit eigener Datenbank
let srv: Inst; // VantPad-Server

describe('Übertragung nach dem Notbetrieb', () => {
    beforeAll(async () => {
        srv = await instance('vp_e2e_off_srv', async (c) => {
            // Auf dem Server gibt es schon Dokumente: neue bekommen dort andere Nummern
            void c;
        });
        fb = await instance('vp_e2e_off_fb');
        // Server hat bereits zwei Dokumente → Nummern weichen ab
        const chief = await srv.login('aaaa1111');
        await srv.call('POST', '/api/documents', { title: 'Alt 1', content: 'x' }, chief);
        await srv.call('POST', '/api/documents', { title: 'Alt 2', content: 'x' }, chief);
    }, 120_000); // zwei komplette Einrichtungen; unter Last (alle Tests parallel) dauert das
    afterAll(async () => {
        for (const i of [fb, srv]) {
            await i?.app?.close();
            await i?.ctx?.pool?.end();
        }
    });

    it('hält im Notbetrieb nur ändernde Anfragen mit Spielerkonto fest', async () => {
        const { journal, pendingEntries } = await import('../src/core/offline.js');
        const lena = await fb.login('bbbb2222');
        const doc = await fb.call('POST', '/api/documents', { title: 'Bericht im Notbetrieb', content: 'Erster Stand' }, lena);
        expect(doc.status).toBe(200);
        await journal(fb.ctx, 'POST', '/api/documents', JSON.stringify({ title: 'Bericht im Notbetrieb', content: 'Erster Stand' }), lena.authorization, 200, JSON.stringify(doc.body));
        const upd = { title: 'Bericht im Notbetrieb', content: 'Ergänzt' };
        await fb.call('PUT', `/api/documents/${doc.body.id}`, upd, lena);
        await journal(fb.ctx, 'PUT', `/api/documents/${doc.body.id}`, JSON.stringify(upd), lena.authorization, 200, '{"ok":true}');
        const com = { content: 'Kommentar offline' };
        await fb.call('POST', `/api/documents/${doc.body.id}/comments`, com, lena);
        await journal(fb.ctx, 'POST', `/api/documents/${doc.body.id}/comments`, JSON.stringify(com), lena.authorization, 200, '{"id":1}');
        // nicht festgehalten: Lesen, Fehler, Anmeldung
        await journal(fb.ctx, 'GET', '/api/documents', null, lena.authorization, 200, '[]');
        await journal(fb.ctx, 'POST', '/api/documents', '{}', lena.authorization, 400, '{"error":"x"}');
        await journal(fb.ctx, 'POST', '/api/auth/logout', '{}', lena.authorization, 200, '{}');
        const entries = await pendingEntries(fb.ctx);
        expect(entries.map((e) => `${e.method} ${e.url}`)).toEqual(['POST /api/documents', `PUT /api/documents/${doc.body.id}`, `POST /api/documents/${doc.body.id}/comments`]);
        expect(entries[0]).toMatchObject({ license: 'license:bbbb2222', identifier: 'char1:bbbb2222', createdId: String(doc.body.id) });
    });

    it('gleiche Datenbank: nichts wird doppelt angelegt', async () => {
        const { dbInstance, pendingEntries } = await import('../src/core/offline.js');
        const entries = await pendingEntries(fb.ctx);
        const sv = { 'x-vantpad-token': fb.ctx.config.serverToken };
        const r = await fb.call('POST', '/api/fivem/offline-sync', { instance: await dbInstance(fb.ctx), entries }, sv);
        expect(r.body.sameDatabase).toBe(true);
        expect(r.body.results.every((x: any) => x.status === 'shared')).toBe(true);
        const [n] = await fb.ctx.pool.query("SELECT COUNT(*) AS n FROM vp_documents WHERE title = 'Bericht im Notbetrieb'");
        expect(Number(n[0].n)).toBe(1);
    });

    it('eigene Datenbank: Server übernimmt Dokument, Änderung und Kommentar mit eigenen Nummern, nur einmal', async () => {
        const { dbInstance, markEntries, pendingEntries, journalStats } = await import('../src/core/offline.js');
        const entries = await pendingEntries(fb.ctx);
        const origin = await dbInstance(fb.ctx);
        expect(origin).not.toBe(await dbInstance(srv.ctx));
        const sv = { 'x-vantpad-token': srv.ctx.config.serverToken };
        const r = await srv.call('POST', '/api/fivem/offline-sync', { instance: origin, entries }, sv);
        expect(r.status).toBe(200);
        expect(r.body.sameDatabase).toBe(false);
        expect(r.body.results.map((x: any) => x.status)).toEqual(['sent', 'sent', 'sent']);

        const [docs] = await srv.ctx.pool.query("SELECT id, content, creator FROM vp_documents WHERE title = 'Bericht im Notbetrieb'");
        expect(docs).toHaveLength(1);
        expect(Number(docs[0].id)).not.toBe(Number(entries[0].createdId)); // eigene Nummer auf dem Server
        expect(docs[0].content).toContain('Ergänzt'); // PUT auf die umgeschriebene Nummer
        const [com] = await srv.ctx.pool.query('SELECT content FROM vp_doc_comments WHERE document_id = ?', [docs[0].id]);
        expect(com.map((c: any) => c.content)).toEqual(['Kommentar offline']);

        // Wiederholte Übertragung (z. B. Abbruch vor dem Markieren) legt nichts doppelt an
        const again = await srv.call('POST', '/api/fivem/offline-sync', { instance: origin, entries }, sv);
        expect(again.body.results.map((x: any) => x.status)).toEqual(['sent', 'sent', 'sent']);
        const [docs2] = await srv.ctx.pool.query("SELECT id FROM vp_documents WHERE title = 'Bericht im Notbetrieb'");
        expect(docs2).toHaveLength(1);
        // Kurzlebige Sitzungen wieder entfernt, Protokoll vorhanden
        const [a] = await srv.ctx.pool.query("SELECT data FROM vp_audit WHERE action = 'offline.imported'");
        expect(a.length).toBeGreaterThan(0);

        await markEntries(fb.ctx, r.body.results);
        expect(await journalStats(fb.ctx)).toMatchObject({ pending: 0, sent: 3 });
    });

    it('nur mit Server-Token; Spielerschnittstellen werden nicht übernommen', async () => {
        expect((await srv.call('POST', '/api/fivem/offline-sync', { instance: 'x', entries: [] })).status).toBe(401);
        const sv = { 'x-vantpad-token': srv.ctx.config.serverToken };
        const bad = { id: 99, method: 'POST', url: '/api/fivem/players', body: '{}', createdId: null, license: 'license:bbbb2222', identifier: null, createdAt: new Date().toISOString() };
        const r = await srv.call('POST', '/api/fivem/offline-sync', { instance: 'fremd', entries: [bad] }, sv);
        expect(r.body.results).toEqual([{ id: 99, status: 'failed', result: 'nicht erlaubt' }]);
        // So schickt es die Lua-Resource: json.encode lässt leere Felder (nil) ganz weg
        const { createdId, identifier, ...fromLua } = bad;
        const r2 = await srv.call('POST', '/api/fivem/offline-sync', { instance: 'fremd', entries: [fromLua] }, sv);
        expect(r2.status).toBe(200);
        expect(r2.body.results).toEqual([{ id: 99, status: 'failed', result: 'nicht erlaubt' }]);
    });

    it('rewriteIds schreibt verschachtelte Nummern um', async () => {
        const { rewriteIds } = await import('../src/core/offline.js');
        const m = new Map([
            ['/api/documents/12', '57'],
            ['/api/documents/57/comments/3', '9'],
        ]);
        expect(rewriteIds('/api/documents/12/comments/3?x=1', m)).toBe('/api/documents/57/comments/9?x=1');
        expect(rewriteIds('/api/documents/13', m)).toBe('/api/documents/13');
    });
});
