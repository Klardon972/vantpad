/**
 * Gesetzbuch und Strafenrechner: Strafmaß-Erkennung (Einheit) und End-to-End gegen echte MariaDB.
 * Personen: Konstantin (police 4), Lena (police 1), Mia (mechanic 0), Tim (arbeitslos, ohne Gesetzbuch-Modul).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lineValues, parsePenalty } from '../src/core/laws.js';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_laws';

describe('Strafmaß-Erkennung', () => {
    it('Haft mit Rahmen und Wahl Geldstrafe', () => {
        const [v] = parsePenalty('- HAFT bis 60 HE  |  REGEL 18 HE  oder  GELDSTRAFE $ 37.500');
        expect(v).toMatchObject({ jail: 18, fine: 37500, range: { min: 1, max: 60 }, alt: { def: 'jail' } });
        expect(lineValues(v, { lawId: 1, variant: 0, count: 1 })).toMatchObject({ mode: 'jail', jail: 18, fine: 0 });
        expect(lineValues(v, { lawId: 1, variant: 0, count: 1, mode: 'fine' })).toMatchObject({ jail: 0, fine: 37500 });
        // Haft innerhalb des Rahmens anpassbar, außerhalb begrenzt
        expect(lineValues(v, { lawId: 1, variant: 0, count: 1, jail: 99 }).jail).toBe(60);
    });
    it('Regel Geldstrafe, Verbrechen ohne Umwandlung, lebenslang', () => {
        expect(parsePenalty('- HAFT bis 12 HE  |  REGEL GELDSTRAFE $ 22.500')[0]).toMatchObject({ jail: 12, fine: 22500, alt: { def: 'fine' } });
        expect(parsePenalty('- HAFT bis 60 HE  |  REGEL 18 HE  oder  GELDSTRAFE $ 37.500', ['C'])[0].alt).toBeNull();
        expect(parsePenalty('- HAFT 120 – LEBENSLANG  |  REGEL 180 HE  |  ⛔')[0]).toMatchObject({ jail: 180, life: true, range: { min: 120, max: 300 } });
    });
    it('Stufen und Überschriften werden einzelne Varianten mit Punkten und Fahrverbot', () => {
        const v = parsePenalty('── GESCHWINDIGKEITSÜBERSCHREITUNG INNERORTS ── [OWi]\nbis 10 km/h .......... $ 300 | P 0 | FV –\n31 – 40 km/h ......... $ 2.600 | P 2 | FV 30 Tage\n> ► Hinweis ohne Wert\nZU LANGSAMES FAHREN [OWi]\n$ 400 | P 0');
        expect(v.map((x) => `${x.label}:${x.fine}:${x.points}`)).toEqual([
            'GESCHWINDIGKEITSÜBERSCHREITUNG INNERORTS – bis 10 km/h:300:0',
            'GESCHWINDIGKEITSÜBERSCHREITUNG INNERORTS – 31 – 40 km/h:2600:2',
            'ZU LANGSAMES FAHREN:400:0',
        ]);
        expect(v[1].extra).toBe('Fahrverbot 30 Tage');
    });
    it('Mehrzeilige Angaben bleiben eine Variante', () => {
        const v = parsePenalty('Strafrahmen: 24–180 HE\nMindeststrafe: 24 HE\nRegel: 24 HE\nGeldstrafe: ⛔');
        expect(v).toHaveLength(1);
        expect(v[0]).toMatchObject({ label: '', jail: 24, fine: 0, range: { min: 24, max: 180 } });
    });
    it('Alle mitgelieferten Strafmaße mit Beträgen werden erkannt', () => {
        const L = JSON.parse(readFileSync(join(ROOT, 'server/data/vantage-city-laws.json'), 'utf8'));
        const missed: string[] = [];
        for (const l of L)
            for (const c of l.chapters)
                for (const p of c.paragraphs) {
                    if (!p.penalty?.trim()) continue;
                    const hasValue = /\$\s*\d|\d+\s*HE|LEBENSLANG/i.test(p.penalty.split('\n').filter((x: string) => !/^\s*>/.test(x)).join('\n'));
                    const v = parsePenalty(p.penalty, p.tags);
                    if (hasValue && !v.length) missed.push(`${l.short} ${p.num}`);
                    for (const x of v) expect(x.jail <= 300 && x.fine < 10_000_000 && x.points <= 20, `${l.short} ${p.num}`).toBe(true);
                }
        expect(missed).toEqual([]);
    });
});

let app: any;
let ctx: any;
const tok: Record<string, Record<string, string>> = {};
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}
const as = (who: string) => (method: string, url: string, body?: unknown) => call(method, url, body, tok[who]);

describe('Gesetzbuch', () => {
    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-laws-'));
        process.env.VANTPAD_CONFIG = join(dir, 'config.json');
        process.chdir(dir);
        const { AppContext } = await import('../src/context.js');
        const { buildApp } = await import('../src/app.js');
        const { ensureSetupToken } = await import('../src/routes/setup.js');
        ctx = new AppContext();
        app = await buildApp(ctx, { webDist: join(dir, 'none') });
        const s = { 'x-setup-token': ensureSetupToken() };
        expect((await call('POST', '/api/setup/db', { cfg: { ...DB, database: NAME } }, s)).status).toBe(200);
        await call('POST', '/api/setup/migrate', {}, s);
        await call('POST', '/api/setup/framework', { framework: 'esx' }, s);
        const sug = (await call('GET', '/api/setup/factions', undefined, s)).body.suggestions;
        await call('POST', '/api/setup/factions', { factions: sug.filter((x: any) => x.recommended) }, s);
        await call('POST', '/api/setup/admin', { username: 'admin', password: 'geheim123' }, s);
        await call('POST', '/api/setup/finish', {}, s);
        const sv = { 'x-vantpad-token': ctx.config.serverToken };
        for (const [who, h] of Object.entries({ chief: 'aaaa1111', lena: 'bbbb2222', mia: 'dddd4444', tim: 'eeee5555' })) {
            const lt = await call('POST', '/api/fivem/login-token', { license: `license:${h}`, identifier: `char1:${h}` }, sv);
            tok[who] = { authorization: `Bearer ${(await call('POST', '/api/auth/ingame', { token: lt.body.token })).body.token}` };
        }
    });
    afterAll(async () => {
        await app?.close();
        await ctx?.pool?.end();
    });

    let stgb: any;
    it('Gesetze von Vantage City werden beim ersten Aufruf übernommen', async () => {
        const r = (await as('lena')('GET', '/api/laws/books')).body;
        expect(r.books.map((b: any) => b.short)).toEqual(['StGB', 'BGB', 'BtMG', 'GSE', 'WaffG', 'VollstrG', 'RAO', 'StVO', 'LuftVO']);
        expect(r.books.reduce((n: number, b: any) => n + b.laws, 0)).toBe(927);
        expect(r.books.find((b: any) => b.short === 'StGB').calculable).toBeGreaterThan(200);
        expect(r.can.manage).toBe(false);
        // Zweiter Aufruf legt nichts doppelt an
        await as('chief')('GET', '/api/laws/books');
        const [n] = await ctx.pool.query('SELECT COUNT(*) AS n FROM vp_law_books');
        expect(Number(n[0].n)).toBe(9);
        stgb = (await as('lena')('GET', '/api/laws/books/stgb')).body;
        expect(stgb.laws.find((l: any) => l.num === '223').title).toBe('Körperverletzung');
        // Ohne Modul (Tim ist arbeitslos) kein Zugriff
        expect((await as('tim')('GET', '/api/laws/books')).status).toBe(403);
    });

    it('Suche nach Paragraph und Stichwort', async () => {
        const lena = as('lena');
        expect((await lena('GET', `/api/laws/search?q=${encodeURIComponent('§ 223 StGB')}`)).body.map((l: any) => `${l.book.short} ${l.num}`)).toEqual(['StGB 223']);
        expect((await lena('GET', '/api/laws/search?q=StGB%20242')).body[0].title).toBe('Diebstahl');
        const r = (await lena('GET', '/api/laws/search?q=Geschwindigkeit&calc=1')).body;
        expect(r.length).toBeGreaterThan(0);
        expect(r.every((l: any) => l.variants.length > 0)).toBe(true);
    });

    let lawIds: Record<string, number> = {};
    it('Rechner rechnet serverseitig: Menge, Wahl Geldstrafe, Minderung, Punkte', async () => {
        const lena = as('lena');
        const find = async (q: string) => (await lena('GET', `/api/laws/search?q=${encodeURIComponent(q)}`)).body[0];
        const kv = await find('StGB 223');
        const speed = await find('StVO 3');
        const s85 = await find('StGB 85');
        lawIds = { kv: kv.id, speed: speed.id, s85: s85.id };
        const v40 = speed.variants.findIndex((v: any) => v.label.includes('INNERORTS – 31 – 40'));
        expect(v40).toBeGreaterThan(-1);
        const r = await lena('POST', '/api/laws/calculate', {
            items: [
                { lawId: kv.id, variant: 0, count: 2 },
                { lawId: speed.id, variant: v40, count: 1 },
                { lawId: s85.id, variant: 0, count: 1, mode: 'fine' },
            ],
            reduction: 10,
        });
        expect(r.status).toBe(200);
        const kvJail = kv.variants[0].alt?.def === 'fine' ? 0 : kv.variants[0].jail;
        const kvFine = kv.variants[0].alt?.def === 'fine' ? kv.variants[0].alt.fine : kv.variants[0].fine;
        expect(r.body.totals.rawJail).toBe(kvJail * 2);
        expect(r.body.totals.rawFine).toBe(kvFine * 2 + 2600 + 37500);
        expect(r.body.totals.jail).toBe(Math.round(kvJail * 2 * 0.9));
        expect(r.body.totals.points).toBe(2);
        expect(r.body.lines[1].extra).toBe('Fahrverbot 30 Tage');
        expect(r.body.markdown).toContain('Minderung: 10 %');
        // Unbekannte Variante wird abgelehnt
        expect((await lena('POST', '/api/laws/calculate', { items: [{ lawId: kv.id, variant: 99 }] })).status).toBe(400);
    });

    it('Speichern in der Bürgerakte mit Punkten und als Dokument-Entwurf', async () => {
        const lena = as('lena');
        const items = [{ lawId: lawIds.speed, variant: 5, count: 1 }];
        // Lena (Rang 1) darf Bürgerdaten bearbeiten? Punkte brauchen citizens.edit
        const me = (await lena('GET', '/api/auth/me')).body;
        const r = await lena('POST', '/api/laws/calculate/save', { items, citizen: 'char1:dddd4444', addPoints: me.perms.includes('citizens.edit'), createDocument: true, note: 'Kontrolle Vinewood Blvd.' });
        expect(r.status).toBe(200);
        expect(r.body.documentId).toBeGreaterThan(0);
        const doc = (await lena('GET', `/api/documents/${r.body.documentId}`)).body;
        expect(doc.title).toContain('Strafenberechnung – Mia Schulz');
        expect(doc.content).toContain('| Vorschrift | Anzahl |');
        expect(doc.relations.some((x: any) => x.target === 'char1:dddd4444')).toBe(true);

        const act = (await lena('GET', '/api/citizens/char1:dddd4444/activity')).body;
        expect(act.some((a: any) => a.type === 'penalty' && a.data.summary.includes('$'))).toBe(true);
        const pen = (await lena('GET', '/api/citizens/char1:dddd4444/penalties')).body;
        expect(pen[0]).toMatchObject({ fine: 2600, points: 2, documentId: r.body.documentId });
        if (me.perms.includes('citizens.edit')) expect(act.some((a: any) => a.type === 'points' && a.data.to === 2)).toBe(true);

        // Mechanikerin sieht die Berechnung der Polizei nicht
        expect((await as('mia')('GET', '/api/citizens/char1:dddd4444/penalties')).status).toBe(403);
        expect((await lena('POST', '/api/laws/calculate/save', { items })).status).toBe(400);

        const st = (await as('chief')('GET', '/api/laws/stats')).body;
        expect(st.calculations).toBe(1);
        expect(st.top[0].ref).toBe('§ 3 StVO');
    });

    it('Leitung bearbeitet Gesetze; Rechner nutzt sofort das neue Strafmaß', async () => {
        const chief = as('chief');
        expect((await chief('GET', '/api/laws/books')).body.can.manage).toBe(true);
        expect((await as('lena')('PUT', `/api/laws/${lawIds.kv}`, {})).status).toBe(403);
        const prev = await chief('POST', '/api/laws/parse', { penalty: 'HAFT bis 24 HE | REGEL 10 HE oder GELDSTRAFE $ 20.000', tags: ['V'] });
        expect(prev.body.variants[0]).toMatchObject({ jail: 10, fine: 20000 });

        const kv = stgb.laws.find((l: any) => l.id === lawIds.kv);
        expect((await chief('PUT', `/api/laws/${kv.id}`, { ...kv, bookId: kv.bookId, penalty: 'HAFT bis 24 HE | REGEL 10 HE oder GELDSTRAFE $ 20.000' })).status).toBe(200);
        const r = await as('lena')('POST', '/api/laws/calculate', { items: [{ lawId: kv.id, variant: 0, mode: 'fine' }] });
        expect(r.body.totals.fine).toBe(20000);

        // Neues Gesetzbuch mit Vorschrift, danach eingefügt
        const b = await chief('POST', '/api/laws/books', { short: 'PolG', title: 'Polizeigesetz', category: 'gesetz' });
        expect(b.body.slug).toBe('polg');
        const l1 = await chief('POST', '/api/laws', { bookId: b.body.id, num: '1', title: 'Aufgaben', text: 'Die Polizei schützt.' });
        await chief('POST', '/api/laws', { bookId: b.body.id, num: '3', title: 'Platzverweis', text: 'Wer …', penalty: 'Missachtung | Bußgeld bis $ 1.500', tags: ['OWi'] });
        await chief('POST', '/api/laws', { bookId: b.body.id, num: '2', title: 'Befugnisse', text: 'Die Polizei darf …', afterId: l1.body.id });
        const book = (await chief('GET', '/api/laws/books/polg')).body;
        expect(book.laws.map((l: any) => l.num)).toEqual(['1', '2', '3']);
        expect(book.laws[2].variants[0]).toMatchObject({ fine: 1500 });

        expect((await chief('DELETE', `/api/laws/${book.laws[1].id}`)).status).toBe(200);
        expect((await chief('GET', '/api/laws/books/polg')).body.laws.map((l: any) => l.num)).toEqual(['1', '3']);
        // Gelöschte Vorschrift kann nicht mehr berechnet werden
        expect((await as('lena')('POST', '/api/laws/calculate', { items: [{ lawId: book.laws[1].id, variant: 0 }] })).status).toBe(400);
    });
});
