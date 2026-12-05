/**
 * Wiki: Seitenbaum, Versionen mit Wiederherstellen, Startseite, Zugriff ab Rang, öffentliche Seiten, Suche.
 * Personen: Konstantin (police 4, Leitung), Lena (police 1, nur lesen), Jonas (ambulance 2, andere Fraktion).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_wiki';

let app: any;
let ctx: any;
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}
const sv = () => ({ 'x-vantpad-token': ctx.config.serverToken });
async function ingame(hash: string) {
    const lt = await call('POST', '/api/fivem/login-token', { license: `license:${hash}`, identifier: `char1:${hash}` }, sv());
    return { authorization: `Bearer ${(await call('POST', '/api/auth/ingame', { token: lt.body.token })).body.token}` };
}

describe('Wiki', () => {
    let boss: Record<string, string>;
    let lena: Record<string, string>;
    let jonas: Record<string, string>;
    let root: number;
    let child: number;
    let secret: number;

    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-wiki-'));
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
        boss = await ingame('aaaa1111');
        lena = await ingame('bbbb2222');
        jonas = await ingame('cccc3333');
    });
    afterAll(async () => {
        await app?.close();
        await ctx?.pool?.end();
    });

    it('Rechte: Leitung verwaltet, einfacher Rang liest nur', async () => {
        const b = (await call('GET', '/api/wiki', undefined, boss)).body;
        expect(b.can).toEqual({ edit: true, manage: true });
        const l = await call('GET', '/api/wiki', undefined, lena);
        expect(l.status).toBe(200);
        expect(l.body.can).toEqual({ edit: false, manage: false });
        expect((await call('POST', '/api/wiki/pages', { title: 'Von Lena', content: 'x' }, lena)).status).toBe(403);
    });

    it('legt Seiten im Baum an, Startseite ist eindeutig', async () => {
        root = (await call('POST', '/api/wiki/pages', { title: 'Dienstanweisungen', content: '# Übersicht\nAlles Wichtige.', startpage: true }, boss)).body.id;
        child = (await call('POST', '/api/wiki/pages', { title: 'Funkverkehr', content: 'Kanal 1 ist Leitstelle. Siehe [Start](#/wiki/' + root + ')', parentId: root }, boss)).body.id;
        const other = (await call('POST', '/api/wiki/pages', { title: 'Neue Startseite', content: 'x', startpage: true }, boss)).body.id;
        const list = (await call('GET', '/api/wiki', undefined, lena)).body.pages;
        expect(list.filter((p: any) => p.startpage).map((p: any) => p.id)).toEqual([other]);
        expect(list.find((p: any) => p.id === child).parentId).toBe(root);
        const page = (await call('GET', `/api/wiki/pages/${child}`, undefined, lena)).body;
        expect(page.path).toEqual([{ id: root, title: 'Dienstanweisungen' }]);
        expect((await call('GET', `/api/wiki/pages/${root}`, undefined, lena)).body.children.map((c: any) => c.id)).toEqual([child]);
        // keine Schleifen
        expect((await call('PUT', `/api/wiki/pages/${root}`, { title: 'Dienstanweisungen', content: 'x', parentId: child }, boss)).status).toBe(400);
    });

    it('Versionen: jede Änderung wird gespeichert und lässt sich wiederherstellen', async () => {
        await call('PUT', `/api/wiki/pages/${child}`, { title: 'Funkverkehr', content: 'Kanal 2 ist Leitstelle.', note: 'Kanal geändert' }, boss);
        const v = (await call('GET', `/api/wiki/pages/${child}/versions`, undefined, lena)).body;
        expect(v).toHaveLength(2);
        expect(v[0].note).toBe('Kanal geändert');
        const first = v[1].id;
        expect((await call('POST', `/api/wiki/pages/${child}/versions/${first}/restore`, {}, lena)).status).toBe(403);
        expect((await call('POST', `/api/wiki/pages/${child}/versions/${first}/restore`, {}, boss)).status).toBe(200);
        const page = (await call('GET', `/api/wiki/pages/${child}`, undefined, lena)).body;
        expect(page.content).toContain('Kanal 1');
        expect(page.versions).toBe(3);
    });

    it('Zugriff ab Rang und öffentliche Seiten für andere Fraktionen', async () => {
        secret = (await call('POST', '/api/wiki/pages', { title: 'Einsatztaktik', content: 'nur Leitung', minGrade: 3 }, boss)).body.id;
        expect((await call('GET', `/api/wiki/pages/${secret}`, undefined, lena)).status).toBe(403);
        expect((await call('GET', '/api/wiki', undefined, lena)).body.pages.some((p: any) => p.id === secret)).toBe(false);
        // Rettungsdienst sieht nichts von der Polizei …
        expect((await call('GET', `/api/wiki/pages/${root}`, undefined, jonas)).status).toBe(403);
        // … bis die Seite öffentlich ist
        await call('PUT', `/api/wiki/pages/${root}`, { title: 'Dienstanweisungen', content: '# Übersicht\nAlles Wichtige.', public: true }, boss);
        const j = (await call('GET', '/api/wiki', undefined, jonas)).body;
        expect(j.pages.map((p: any) => p.id)).toEqual([root]);
        expect(j.factions.map((f: any) => f.own)).toContain(false);
        expect((await call('PUT', `/api/wiki/pages/${root}`, { title: 'Hack', content: '' }, jonas)).status).toBe(403);
    });

    it('Suche findet Inhalt, aber keine gesperrten Seiten', async () => {
        const r = (await call('GET', '/api/wiki/search?q=Leitstelle', undefined, lena)).body;
        expect(r.map((x: any) => x.id)).toEqual([child]);
        expect(r[0].snippet).toContain('Leitstelle');
        expect((await call('GET', '/api/wiki/search?q=Leitung', undefined, lena)).body).toEqual([]);
        expect((await call('GET', '/api/wiki/search?q=Leitung', undefined, boss)).body.map((x: any) => x.id)).toEqual([secret]);
    });

    it('Löschen nur mit wiki.manage, Unterseiten rücken nach oben', async () => {
        expect((await call('DELETE', `/api/wiki/pages/${root}`, undefined, lena)).status).toBe(403);
        expect((await call('DELETE', `/api/wiki/pages/${root}`, undefined, boss)).status).toBe(200);
        expect((await call('GET', `/api/wiki/pages/${root}`, undefined, boss)).status).toBe(404);
        expect((await call('GET', `/api/wiki/pages/${child}`, undefined, boss)).body.parentId).toBeNull();
        const audit = await ctx.pool.query("SELECT action FROM vp_audit WHERE action LIKE 'wiki.%'");
        expect(audit[0].map((r: any) => r.action)).toContain('wiki.page_deleted');
    });
});
