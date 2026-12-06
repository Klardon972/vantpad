/**
 * Personal: Tagesmeldung/Funk, Einstellen/Befördern/Entlassen (schreibt ins Framework), Abwesenheiten,
 * Labels, Namenszusätze, Notizen, Aktivität, Führungsregister, Statistik – gegen echte MariaDB.
 * Personen: Konstantin (police 4 = Leitung), Lena (police 1), Jonas (ambulance 2), Tim (arbeitslos).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_staff';

let app: any;
let ctx: any;
const tok: Record<string, Record<string, string>> = {};
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}
const as = (who: string) => (method: string, url: string, body?: unknown) => call(method, url, body, tok[who]);
const sv = () => ({ 'x-vantpad-token': ctx.config.serverToken });
const LENA = 'char1:bbbb2222';
const TIM = 'char1:eeee5555';
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
function player(identifier: string, job: string, grade: number) {
    return { source: 1, license: `license:${identifier.split(':')[1]}`, identifier, name: identifier, job, grade, onDuty: true, x: 0, y: 0, z: 0, heading: 0, inVehicle: false, hidden: false };
}

describe('Personal', () => {
    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-staff-'));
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
        for (const [who, h] of Object.entries({ chief: 'aaaa1111', lena: 'bbbb2222', jonas: 'cccc3333', tim: 'eeee5555' })) {
            const lt = await call('POST', '/api/fivem/login-token', { license: `license:${h}`, identifier: `char1:${h}` }, sv());
            tok[who] = { authorization: `Bearer ${(await call('POST', '/api/auth/ingame', { token: lt.body.token })).body.token}` };
        }
    });
    afterAll(async () => {
        await app?.close();
        await ctx?.pool?.end();
    });

    it('Tagesmeldung und Funkfrequenz: Leitung setzt, alle sehen, Beitritt nur im Spiel', async () => {
        expect((await as('lena')('PUT', '/api/staff/motd', { motd: 'Hallo' })).status).toBe(403);
        const r = await as('chief')('PUT', '/api/staff/motd', { motd: 'Briefing 20 Uhr', radio: '101.5' });
        expect(r.status).toBe(200);
        const o = (await as('lena')('GET', '/api/staff/overview')).body;
        expect(o).toMatchObject({ motd: 'Briefing 20 Uhr', motdBy: 'Konstantin Berger', radio: '101.5', counts: { members: 2 } });
        expect(o.can.motd).toBe(false);
        expect((await as('chief')('PUT', '/api/staff/motd', { radio: '1; DROP' })).status).toBe(400);
        // Nicht im Spiel → 409; im Spiel → Befehl an die Resource
        expect((await as('lena')('POST', '/api/staff/radio/join')).status).toBe(409);
        await call('POST', '/api/fivem/players', { players: [player(LENA, 'police', 1)] }, sv());
        expect((await as('lena')('POST', '/api/staff/radio/join')).status).toBe(200);
        const cmds = (await call('POST', '/api/fivem/players', { players: [player(LENA, 'police', 1)] }, sv())).body.commands;
        expect(cmds).toContainEqual({ identifier: LENA, type: 'radio', frequency: '101.5' });
        // Ohne Fraktion kein Personal
        expect((await as('tim')('GET', '/api/staff/overview')).status).toBe(403);
    });

    it('Einstellen schreibt den Job ins Framework, mit Rang- und Fraktionsgrenzen', async () => {
        const chief = as('chief');
        expect((await as('lena')('POST', '/api/staff/hire', { identifier: TIM, grade: 0, reason: 'Bewerbung' })).status).toBe(403);
        expect((await chief('POST', '/api/staff/hire', { identifier: TIM, grade: 0 })).status).toBe(400); // Begründung fehlt
        expect((await chief('POST', '/api/staff/hire', { identifier: TIM, grade: 4, reason: 'Bewerbung' })).status).toBe(403); // nicht bis zum eigenen Rang
        expect((await chief('POST', '/api/staff/hire', { identifier: 'char1:cccc3333', grade: 0, reason: 'Wechsel' })).body.error).toContain('Rettungsdienst');
        const r = await chief('POST', '/api/staff/hire', { identifier: TIM, grade: 0, reason: 'Bewerbung angenommen' });
        expect(r.status).toBe(200);
        expect(r.body.online).toBe(false);
        const [u] = await ctx.pool.query('SELECT job, job_grade FROM users WHERE identifier = ?', [TIM]);
        expect(u[0]).toMatchObject({ job: 'police', job_grade: 0 });
        expect((await chief('POST', '/api/staff/hire', { identifier: TIM, grade: 0, reason: 'nochmal' })).status).toBe(409);
        // Tim sieht jetzt das Personal und hat eine Benachrichtigung
        const list = (await as('tim')('GET', '/api/staff/colleagues')).body.colleagues;
        expect(list.map((c: any) => c.name)).toEqual(['Konstantin Berger', 'Lena Hoffmann', 'Tim Krause']);
        const n = (await as('tim')('GET', '/api/notifications')).body;
        expect(JSON.stringify(n)).toContain('Eingestellt bei');
    });

    it('Befördern nur unter den eigenen Rang, mit Historie und Begründung', async () => {
        const chief = as('chief');
        expect((await as('lena')('POST', `/api/staff/colleagues/${TIM}/grade`, { grade: 1, reason: 'gut' })).status).toBe(403);
        expect((await chief('POST', `/api/staff/colleagues/${LENA}/grade`, { grade: 1, reason: 'gleich' })).status).toBe(400);
        expect((await chief('POST', `/api/staff/colleagues/${LENA}/grade`, { grade: 2, reason: 'Gute Arbeit im Einsatz' })).status).toBe(200);
        const [u] = await ctx.pool.query('SELECT job_grade FROM users WHERE identifier = ?', [LENA]);
        expect(u[0].job_grade).toBe(2);
        const p = (await chief('GET', `/api/staff/colleagues/${LENA}`)).body;
        expect(p).toMatchObject({ grade: 2, rank: 'Polizeiobermeister', current: true });
        const a = (await chief('GET', `/api/staff/activity?user=${LENA}`)).body.items;
        expect(a[0]).toMatchObject({ kind: 'promoted', oldRank: 'Polizeimeister', newRank: 'Polizeiobermeister', reason: 'Gute Arbeit im Einsatz', actor: 'Konstantin Berger' });
        // Ein späterer Abgleich mit dem Framework erzeugt keinen doppelten Eintrag
        await call('POST', '/api/admin/sync', {}, tok.chief);
        const { syncWithFramework } = await import('../src/core/factions.js');
        expect((await syncWithFramework(ctx)).gradeChanges).toBe(0);
    });

    it('Abwesenheit: selbst in den erlaubten Grenzen, für Untergebene mit Recht', async () => {
        const tim = as('tim');
        expect((await tim('PUT', `/api/staff/colleagues/${TIM}/absence`, { from: day(0), to: day(3) })).status).toBe(400); // Grund fehlt
        expect((await tim('PUT', `/api/staff/colleagues/${TIM}/absence`, { from: day(0), to: day(200), reason: 'Urlaub' })).body.error).toContain('90 Tage');
        expect((await tim('PUT', `/api/staff/colleagues/${TIM}/absence`, { from: day(-30), to: day(1), reason: 'Krank' })).body.error).toContain('rückwirkend');
        expect((await tim('PUT', `/api/staff/colleagues/${TIM}/absence`, { from: day(0), to: day(3), reason: 'Urlaub' })).status).toBe(200);
        const o = (await as('lena')('GET', '/api/staff/overview')).body;
        expect(o.absent).toMatchObject([{ identifier: TIM, to: day(3), reason: 'Urlaub' }]);
        // Tim darf andere nicht eintragen, Lena (jetzt Rang 2 mit Recht) Tim schon, aber nicht die Leitung
        expect((await tim('PUT', `/api/staff/colleagues/${LENA}/absence`, { from: day(0), to: day(1), reason: 'x y z' })).status).toBe(403);
        expect((await as('lena')('PUT', `/api/staff/colleagues/char1:aaaa1111/absence`, { from: day(0), to: day(1), reason: 'Urlaub' })).status).toBe(403);
        expect((await as('lena')('PUT', `/api/staff/colleagues/${TIM}/absence`, { from: null, to: null })).status).toBe(200);
        expect((await as('lena')('GET', '/api/staff/colleagues?absent=1')).body.colleagues).toEqual([]);
        // Grenzen sind einstellbar
        expect((await as('lena')('PUT', '/api/staff/settings', { absencePastDays: 1, absenceFutureDays: 300 })).status).toBe(403);
        expect((await as('chief')('PUT', '/api/staff/settings', { absencePastDays: 1, absenceFutureDays: 300 })).status).toBe(200);
        expect((await tim('PUT', `/api/staff/colleagues/${TIM}/absence`, { from: day(100), to: day(200), reason: 'Elternzeit' })).status).toBe(200);
    });

    it('Labels, Namenszusatz und Notiz mit Pflicht-Begründung; Sichtbarkeit nach Recht', async () => {
        const chief = as('chief');
        expect((await as('lena')('POST', '/api/staff/labels', { name: 'SEK', color: '#ff0000' })).status).toBe(403);
        const sek = (await chief('POST', '/api/staff/labels', { name: 'SEK', color: '#dc2626' })).body.id;
        expect((await chief('POST', '/api/staff/labels', { name: 'SEK', color: '#000000' })).status).toBe(409);
        const ausb = (await chief('POST', '/api/staff/labels', { name: 'Ausbilder', color: '#2563eb' })).body.id;
        expect((await chief('PUT', `/api/staff/colleagues/${LENA}/labels`, { labelIds: [sek, ausb] })).status).toBe(400);
        expect((await chief('PUT', `/api/staff/colleagues/${LENA}/labels`, { labelIds: [sek, ausb, 99999], reason: 'Lehrgang bestanden' })).status).toBe(200);
        expect((await chief('PUT', `/api/staff/colleagues/${LENA}/name`, { prefix: 'Dr.', suffix: '(SEK)', reason: 'Zugehörigkeit' })).status).toBe(200);
        expect((await chief('PUT', `/api/staff/colleagues/${LENA}/note`, { note: 'Sehr zuverlässig', reason: 'Beurteilung' })).status).toBe(200);
        // Lena: Rang 2 → kein Notizrecht
        expect((await as('lena')('PUT', `/api/staff/colleagues/${TIM}/note`, { note: 'x', reason: 'abc' })).status).toBe(403);
        const byLabel = (await as('tim')('GET', `/api/staff/colleagues?label=${sek}`)).body;
        expect(byLabel.colleagues.map((c: any) => c.name)).toEqual(['Dr. Lena Hoffmann (SEK)']);
        expect(byLabel.colleagues[0].note).toBeUndefined();
        expect(byLabel.labels.find((l: any) => l.id === sek).members).toBe(1);
        expect((await chief('GET', `/api/staff/colleagues/${LENA}`)).body.note).toBe('Sehr zuverlässig');
        // Aktivität: Tim sieht Beförderung, aber keine Notizen oder Labels
        const kinds = (await as('tim')('GET', '/api/staff/activity')).body.items.map((x: any) => x.kind);
        expect(kinds).toContain('promoted');
        expect(kinds).not.toContain('note');
        expect(kinds).not.toContain('labels');
        expect((await chief('GET', '/api/staff/activity?kinds=note')).body.items[0]).toMatchObject({ text: 'Sehr zuverlässig', reason: 'Beurteilung' });
        // Label löschen entfernt die Zuordnung
        expect((await chief('DELETE', `/api/staff/labels/${ausb}`)).status).toBe(200);
        expect((await chief('GET', `/api/staff/colleagues/${LENA}`)).body.labels).toEqual([sek]);
    });

    it('Führungsregister: Entwürfe privat, Ablauf, Löschen und Wiederherstellen', async () => {
        const chief = as('chief');
        expect((await as('lena')('GET', '/api/staff/conduct')).status).toBe(403);
        const w = (await chief('POST', '/api/staff/conduct', { identifier: LENA, type: 'warning', message: 'Verspätet zum Dienst', expiresAt: day(30) })).body.id;
        const old = (await chief('POST', '/api/staff/conduct', { identifier: LENA, type: 'negative', message: 'Alte Sache', expiresAt: day(-1) })).body.id;
        const d = (await chief('POST', '/api/staff/conduct', { identifier: TIM, type: 'positive', message: 'Entwurf Lob', draft: true })).body.id;
        expect((await chief('POST', '/api/staff/conduct', { identifier: 'char1:aaaa1111', type: 'note', message: 'Selbst' })).status).toBe(403);
        let list = (await chief('GET', '/api/staff/conduct')).body;
        expect(list.map((x: any) => x.id).sort()).toEqual([w, d].sort());
        expect((await chief('GET', '/api/staff/conduct?expired=1')).body.map((x: any) => x.id)).toContain(old);
        // Profil zählt nur gültige, veröffentlichte Einträge
        expect((await chief('GET', `/api/staff/colleagues/${LENA}`)).body.conduct).toEqual({ warning: 1 });
        // Entwurf veröffentlichen; danach kein Zurück zum Entwurf
        expect((await chief('PUT', `/api/staff/conduct/${d}`, { type: 'positive', message: 'Lob für Einsatz', draft: false })).status).toBe(200);
        await chief('PUT', `/api/staff/conduct/${d}`, { type: 'positive', message: 'Lob für Einsatz', draft: true });
        expect((await chief('GET', `/api/staff/conduct?user=${TIM}`)).body[0]).toMatchObject({ draft: false, message: 'Lob für Einsatz' });
        // Löschen ist weich und umkehrbar
        expect((await chief('DELETE', `/api/staff/conduct/${w}`)).status).toBe(200);
        list = (await chief('GET', '/api/staff/conduct')).body;
        expect(list.map((x: any) => x.id)).not.toContain(w);
        expect((await chief('GET', '/api/staff/conduct?deleted=1')).body.map((x: any) => x.id)).toEqual([w]);
        expect((await chief('PUT', `/api/staff/conduct/${w}`, { type: 'warning', message: 'x y z' })).status).toBe(409);
        expect((await chief('POST', `/api/staff/conduct/${w}/restore`)).status).toBe(200);
        expect((await chief('GET', '/api/staff/conduct')).body.map((x: any) => x.id)).toContain(w);
    });

    it('Entlassen: online über das Spiel, Historie und Statistik', async () => {
        await call('POST', '/api/fivem/players', { players: [player(TIM, 'police', 0)] }, sv());
        expect((await as('lena')('POST', `/api/staff/colleagues/${TIM}/fire`, { reason: 'Inaktiv' })).status).toBe(403);
        const r = await as('chief')('POST', `/api/staff/colleagues/${TIM}/fire`, { reason: 'Unentschuldigt gefehlt' });
        expect(r.body).toEqual({ ok: true, online: true });
        const cmds = (await call('POST', '/api/fivem/players', { players: [player(TIM, 'unemployed', 0)] }, sv())).body.commands;
        expect(cmds).toContainEqual({ identifier: TIM, type: 'setjob', job: 'unemployed', grade: 0 });
        const [u] = await ctx.pool.query('SELECT job FROM users WHERE identifier = ?', [TIM]);
        expect(u[0].job).toBe('unemployed');
        expect((await as('tim')('GET', '/api/staff/overview')).status).toBe(403);
        // Ehemalige bleiben im Profil (z. B. Führungsregister) erreichbar
        const p = (await as('chief')('GET', `/api/staff/colleagues/${TIM}`)).body;
        expect(p.current).toBe(false);
        expect(p.leftAt).not.toBeNull();
        expect((await as('chief')('POST', `/api/staff/colleagues/${TIM}/grade`, { grade: 1, reason: 'abc' })).status).toBe(404);
        const s = (await as('lena')('GET', '/api/staff/stats?days=30')).body;
        expect(s.series).toHaveLength(30);
        expect(s.series.at(-1)).toMatchObject({ count: 2, hired: 1, left: 1 });
        expect(s.byRank.find((x: any) => x.grade === 2).count).toBe(1);
        expect(s.changes).toEqual({ hired: 1, left: 1, promoted: 1 });
        // Bestand bei Einrichtung zählt nicht als Einstellung: vor heute waren es schon 2
        expect(s.series[0].count).toBe(2);
        // Dashboard zeigt nur Personalwechsel, keine Notizen
        const dash = (await as('chief')('GET', '/api/dashboard')).body;
        expect(dash.staffChanges.every((c: any) => ['hired', 'left', 'promoted', 'demoted'].includes(c.kind))).toBe(true);
        // Übersicht: eigene Wochenzeit als Zahl, Einsatzliste vorhanden (Modul kann aus sein → leer)
        expect(typeof dash.me.weekSeconds).toBe('number');
        expect(Array.isArray(dash.dispatches)).toBe(true);
        expect(dash.faction).toHaveProperty('motd');
    });

    it('Dienstnummer: beim Einstellen festlegen, Prüfung auf doppelt, ändern, beim Entlassen frei; Labels gleich mit', async () => {
        const chief = as('chief');
        // Lena bekommt 007
        expect((await chief('PUT', `/api/staff/colleagues/${LENA}/service-no`, { serviceNo: '007', reason: 'Neue Nummer' })).status).toBe(200);
        expect((await chief('GET', `/api/staff/colleagues/${LENA}`)).body.serviceNo).toBe('007');
        // Prüfung: vergeben, frei, ungültig
        const taken = (await chief('GET', '/api/staff/service-no?no=007')).body;
        expect(taken).toMatchObject({ free: false, takenBy: 'Lena Hoffmann', next: '008' });
        expect((await chief('GET', `/api/staff/service-no?no=007&except=${LENA}`)).body.free).toBe(true);
        expect((await chief('GET', '/api/staff/service-no?no=042')).body).toMatchObject({ free: true, takenBy: null });
        expect((await chief('GET', '/api/staff/service-no?no=1;DROP')).status).toBe(400);
        // Einstellen mit vergebener Nummer → 409, nichts passiert
        const sek = (await chief('GET', '/api/staff/colleagues')).body.labels.find((l: any) => l.name === 'SEK').id;
        expect((await chief('GET', '/api/staff/colleagues')).body.nextServiceNo).toBe('008');
        const dup = await chief('POST', '/api/staff/hire', { identifier: TIM, grade: 0, reason: 'Wiedereinstellung', serviceNo: '007' });
        expect(dup.status).toBe(409);
        expect(dup.body.error).toContain('007');
        const [u0] = await ctx.pool.query('SELECT job FROM users WHERE identifier = ?', [TIM]);
        expect(u0[0].job).toBe('unemployed');
        // Lena (ohne staff.hire) darf nicht, Labels ohne Recht auch nicht
        expect((await as('lena')('POST', '/api/staff/hire', { identifier: TIM, grade: 0, reason: 'Wiedereinstellung', serviceNo: '042' })).status).toBe(403);
        // Einstellen mit freier Nummer und Label
        const r = await chief('POST', '/api/staff/hire', { identifier: TIM, grade: 0, reason: 'Wiedereinstellung', serviceNo: '042', labelIds: [sek, 99999] });
        expect(r.status).toBe(200);
        expect(r.body.serviceNo).toBe('042');
        const tim = (await chief('GET', `/api/staff/colleagues/${TIM}`)).body;
        expect(tim).toMatchObject({ serviceNo: '042', labels: [sek] });
        const list = (await chief('GET', '/api/staff/colleagues?search=042')).body.colleagues;
        expect(list.map((c: any) => c.name)).toEqual(['Tim Krause']);
        // Ändern auf vergebene Nummer → 409; Lena darf Tim nicht ändern (gleicher Rang/kein Recht)
        expect((await chief('PUT', `/api/staff/colleagues/${TIM}/service-no`, { serviceNo: '007', reason: 'Tausch' })).status).toBe(409);
        expect((await chief('PUT', `/api/staff/colleagues/${TIM}/service-no`, { serviceNo: '043', reason: 'Tausch' })).status).toBe(200);
        // Entlassen gibt die Nummer frei
        expect((await chief('POST', `/api/staff/colleagues/${LENA}/fire`, { reason: 'Wechsel zur Feuerwehr' })).status).toBe(200);
        expect((await chief('GET', '/api/staff/service-no?no=007')).body.free).toBe(true);
        expect((await chief('PUT', `/api/staff/colleagues/${TIM}/service-no`, { serviceNo: '007', reason: 'Übernahme' })).status).toBe(200);
        const a = (await chief('GET', `/api/staff/activity?user=${TIM}`)).body.items;
        expect(a[0]).toMatchObject({ kind: 'name', text: 'Dienstnummer 007', reason: 'Übernahme' });
    });
});
