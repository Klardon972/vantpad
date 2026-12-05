/**
 * Bürgernummern (Stb-<n>) und Dokumentnummern (Dok-<id>): Vergabe beim Abgleich und beim Anzeigen,
 * Suche nach Nummer, Zusammenfassung der Bürgerakte.
 * ESX-Fixture: aaaa1111 Konstantin Berger … ffff6666 Sarah Neumann (in dieser Reihenfolge → Stb-1 … Stb-6).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_numbers';

let app: any;
let ctx: any;
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}
const enc = encodeURIComponent;

describe('Bürger- und Dokumentnummern', () => {
    let admin: Record<string, string>;
    const as = (m: string, u: string, b?: unknown) => call(m, u, b, admin);

    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-num-'));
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
    });
    afterAll(async () => {
        await app?.close();
        await ctx?.pool?.end();
    });

    it('der Abgleich nummeriert alle Bürger in stabiler Reihenfolge, ohne Framework-Tabellen zu ändern', async () => {
        const [rows] = await ctx.pool.query('SELECT num, identifier FROM vp_citizen_numbers ORDER BY num');
        expect(rows.map((r: any) => r.identifier)).toEqual(['char1:aaaa1111', 'char1:bbbb2222', 'char1:cccc3333', 'char1:dddd4444', 'char1:eeee5555', 'char1:ffff6666']);
        expect(rows[0].num).toBe(1);
        const [cols] = await ctx.pool.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users'", [NAME]);
        expect(cols.map((c: any) => c.COLUMN_NAME)).not.toContain('num');
        // erneuter Abgleich ändert nichts
        const { syncWithFramework } = await import('../src/core/factions.js');
        await syncWithFramework(ctx);
        const [again] = await ctx.pool.query('SELECT COUNT(*) AS n, MAX(num) AS m FROM vp_citizen_numbers');
        expect(Number(again[0].n)).toBe(6);
        expect(Number(again[0].m)).toBe(6);
    });

    it('Suche findet Personen über Stb-12, stb12 und die reine Zahl', async () => {
        for (const q of ['Stb-4', 'stb4', 'STB 4', '4']) {
            const r = await as('GET', `/api/citizens?q=${enc(q)}`);
            expect(r.status).toBe(200);
            expect(r.body[0]?.identifier, q).toBe('char1:dddd4444');
            expect(r.body[0].num).toBe(4);
        }
        // Stb-Suche liefert nur die Person, keine Namenstreffer
        expect((await as('GET', `/api/citizens?q=${enc('Stb-4')}`)).body).toHaveLength(1);
        expect((await as('GET', `/api/citizens?q=${enc('Stb-999')}`)).body).toEqual([]);
        // normale Suche liefert die Nummer mit
        const byName = (await as('GET', '/api/citizens?q=hoffmann')).body;
        expect(byName[0].num).toBe(2);
        expect((await as('GET', '/api/citizens/by-number/Stb-6')).body.identifier).toBe('char1:ffff6666');
        expect((await as('GET', '/api/citizens/by-number/77')).status).toBe(404);
    });

    it('neue Personen bekommen beim Anzeigen sofort eine Nummer', async () => {
        await ctx.pool.query("INSERT INTO users (identifier,`group`,job,job_grade,firstname,lastname,dateofbirth,sex,height,phone_number) VALUES ('char1:gggg7777','user','unemployed',0,'Nora','Lang','2001-03-05','f',170,'555-0107')");
        const r = (await as('GET', '/api/citizens?q=nora')).body;
        expect(r[0].num).toBe(7);
        const p = (await as('GET', `/api/citizens/${enc('char1:gggg7777')}`)).body;
        expect(p.num).toBe(7);
    });

    it('Bürgerakte liefert Nummer, Alter, Fraktion und Zusammenfassung', async () => {
        const id = 'char1:aaaa1111';
        await as('POST', `/api/citizens/${enc(id)}/notes`, { content: 'Testvermerk', visibility: 'faction' });
        const doc = (await as('POST', '/api/documents', { title: 'Bericht Berger', content: 'Inhalt', citizens: [id] })).body;
        const p = (await as('GET', `/api/citizens/${enc(id)}`)).body;
        expect(p.num).toBe(1);
        expect(p.age).toBeGreaterThanOrEqual(30);
        expect(p.job?.label).toBeTruthy();
        expect(p.summary).toMatchObject({ notes: 1, vehicles: 1 });
        expect(p.summary.documents).toBeGreaterThanOrEqual(1);
        expect(p.summary.finesTotal).toBe(0);
        expect(p.can).toMatchObject({ documents: true, createDocument: true, vehicles: true, penalties: true });
        const docs = (await as('GET', `/api/citizens/${enc(id)}/documents`)).body;
        expect(docs.some((d: any) => d.id === doc.id)).toBe(true);
        // Verknüpfungen im Dokument zeigen die Bürgernummer
        const full = (await as('GET', `/api/documents/${doc.id}`)).body;
        expect(full.relations.find((r: any) => r.target === id)?.num).toBe(1);
    });

    it('Dokumentsuche findet Dok-5, dok5 und #5', async () => {
        const d = (await as('POST', '/api/documents', { title: 'Nummerntest', content: 'x' })).body;
        for (const q of [`Dok-${d.id}`, `dok${d.id}`, `DOK ${d.id}`, `#${d.id}`, String(d.id)]) {
            const r = await as('GET', `/api/documents?q=${enc(q)}`);
            expect(r.status).toBe(200);
            expect(r.body.items.map((x: any) => x.id), q).toContain(d.id);
        }
        expect((await as('GET', `/api/documents?q=${enc('Dok-99999')}`)).body.items).toEqual([]);
    });

    it('Kollegenliste zeigt die Bürgernummer', async () => {
        const { numberAllCitizens } = await import('../src/core/numbers.js');
        expect(await numberAllCitizens(ctx)).toBe(0);
        const { parseCitizenNo, parseDocNo } = await import('../src/core/numbers.js');
        expect(parseCitizenNo('Stb-12')).toBe(12);
        expect(parseCitizenNo('12')).toBeNull();
        expect(parseDocNo('dok-3')).toBe(3);
        expect(parseDocNo('Dokument')).toBeNull();
    });
});
