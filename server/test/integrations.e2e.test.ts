/**
 * Anbindungen an andere Scripts:
 *  - lb-phone: Telefonnummern aus phone_phones / phone_last_phone (Vorrang vor users.phone_number), Suche nach Nummer
 *  - Emergency Dispatch: besetzte Fahrzeuge mit dem Spielerstand → Livemap
 *  - Sperrzonen-Script: Zonen als Marker auf der Livemap
 *  - Radar: Fahndungsliste nach Kennzeichen (Fahrzeug- und Personenfahndung)
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_integrations';

let app: any;
let ctx: any;
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}

describe('Anbindungen', () => {
    let admin: Record<string, string>;
    const as = (m: string, u: string, b?: unknown) => call(m, u, b, admin);

    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        // Tabellen wie von lb-phone angelegt (gekürzt auf die gelesenen Spalten)
        await conn.query(`
            CREATE TABLE phone_phones (id VARCHAR(100) NOT NULL PRIMARY KEY, owner_id VARCHAR(100) NOT NULL, phone_number VARCHAR(15) NOT NULL UNIQUE,
                name VARCHAR(50), last_seen TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP);
            CREATE TABLE phone_last_phone (id VARCHAR(100) NOT NULL PRIMARY KEY, phone_number VARCHAR(15) NOT NULL);
            INSERT INTO phone_phones (id, owner_id, phone_number) VALUES
                ('char1:aaaa1111', 'char1:aaaa1111', '7123456'),
                ('uniq-phone-1', 'char1:bbbb2222', '7000111'),
                ('uniq-phone-2', 'char1:bbbb2222', '7000222');
            INSERT INTO phone_last_phone (id, phone_number) VALUES ('char1:bbbb2222', '7000222');
        `);
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-int-'));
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

    describe('lb-phone', () => {
        it('zeigt die lb-phone-Nummer statt der Framework-Nummer', async () => {
            const k = await as('GET', `/api/citizens/${encodeURIComponent('char1:aaaa1111')}`);
            expect(k.status).toBe(200);
            expect(k.body.citizen?.phone ?? k.body.phone).toBe('7123456');
            // zuletzt benutztes Telefon hat Vorrang
            const l = await ctx.adapter.getCitizen('char1:bbbb2222');
            expect(l.phone).toBe('7000222');
            // ohne lb-phone-Eintrag bleibt die Framework-Nummer
            expect((await ctx.adapter.getCitizen('char1:cccc3333')).phone).toBe('555-0103');
        });

        it('findet Bürger über ihre lb-phone-Nummer', async () => {
            const r = await as('GET', '/api/citizens?q=700-0111');
            expect(r.status).toBe(200);
            expect(r.body.map((c: any) => c.identifier)).toContain('char1:bbbb2222');
            const r2 = await as('GET', '/api/citizens?q=7123456');
            expect(r2.body.map((c: any) => `${c.firstname} ${c.phone}`)).toEqual(['Konstantin 7123456']);
        });

        it('Mitgliederlisten tragen ebenfalls die lb-phone-Nummer', async () => {
            const m = await ctx.adapter.listMembers('police');
            expect(m.find((x: any) => x.identifier === 'char1:aaaa1111').phone).toBe('7123456');
        });
    });

    describe('Spiel-Anbindungen', () => {
        const sv = () => ({ 'x-vantpad-token': ctx.config.serverToken });
        const player = (src: number, hash: string, job: string, name: string, x: number, y: number) => ({
            source: src, license: `license:${hash}`, identifier: `char1:${hash}`, name, job, grade: 2, onDuty: true,
            x, y, z: 30, heading: 0, inVehicle: true, hidden: false,
        });

        it('Emergency Dispatch: besetzte Fahrzeuge erscheinen mit Funkrufname und Status auf der Livemap', async () => {
            const emd = {
                units: [
                    { source: 3, callsign: 'Christoph 1/83-1', vehicleType: 'RTW', job: 'ambulance', status: 3, radioMode: 'TMO', radioChannel: 301, dispatch: 17, department: 'Rettungswache 1' },
                    { source: 9, callsign: 'Fremd 1', vehicleType: 'HLF', job: 'fire', status: 2 },
                ],
                control: [{ source: 4, job: 'ambulance', radioChannel: '301', status: 'darkgreen' }], // so wie die Resource sie umsetzt
            };
            const r = await call('POST', '/api/fivem/players', { players: [player(3, 'cccc3333', 'ambulance', 'Jonas Weber', 300, -600)], emd }, sv());
            expect(r.status).toBe(200);
            const map = await as('GET', '/api/livemap');
            expect(map.status).toBe(200);
            const jonas = map.body.players.find((p: any) => p.identifier === 'char1:cccc3333');
            expect(jonas.emd).toMatchObject({ callsign: 'Christoph 1/83-1', status: '3', statusText: 'Einsatz übernommen', radioChannel: '301', dispatch: '17' });
            const unit = map.body.emdUnits.find((u: any) => u.callsign === 'Christoph 1/83-1');
            expect(unit).toMatchObject({ crew: [{ identifier: 'char1:cccc3333', name: 'Jonas Weber', source: 3 }], position: { x: 300, y: -600 }, vehicleType: 'RTW' });
            // Leitstelle des Rettungsdienstes: Fahrzeuge, besetzte Leitstelle, Funkkanäle
            const facs = (await as('GET', '/api/dispatch/targets')).body;
            const amb = (Array.isArray(facs) ? facs : facs.factions ?? facs.targets).find((f: any) => f.job === 'ambulance');
            const ds = await as('GET', `/api/dispatch/state?faction=${amb.id}`);
            expect(ds.status).toBe(200);
            expect(ds.body.emd.vehicles.map((v: any) => v.callsign)).toEqual(['Christoph 1/83-1']); // fremde Fahrzeuge (Feuerwehr) nicht
            expect(ds.body.emd.channels).toEqual([{ channel: '301', vehicles: ['Christoph 1/83-1'], control: ['Spieler 4'] }]);
            expect(ds.body.emd.fms['5']).toBe('Sprechwunsch');
            // Livemap: Fahrzeug mit Besatzung und Telefonnummer; Person mit Einheit und Telefon
            const ev = await as('GET', `/api/livemap/emd/${encodeURIComponent('Christoph 1/83-1')}`);
            expect(ev.status).toBe(200);
            expect(ev.body.crew).toEqual([{ identifier: 'char1:cccc3333', name: 'Jonas Weber', phone: '555-0103', rank: expect.any(String) }]);
            expect((await as('GET', '/api/livemap/emd/Unbekannt')).status).toBe(404);
            const pi = await as('GET', `/api/livemap/person/${encodeURIComponent('char1:cccc3333')}`);
            expect(pi.status).toBe(200);
            expect(pi.body).toMatchObject({ name: 'Jonas Weber', phone: '555-0103', emd: { callsign: 'Christoph 1/83-1' } });
            expect((await as('GET', `/api/livemap/person/${encodeURIComponent('char1:eeee5555')}`)).status).toBe(404); // nicht auf der Karte
            // ohne Emergency Dispatch: keine Fahrzeugliste
            await call('POST', '/api/fivem/players', { players: [player(3, 'cccc3333', 'ambulance', 'Jonas Weber', 300, -600)] }, sv());
            expect((await as('GET', '/api/livemap')).body.emdUnits).toBeNull();
        });

        it('Emergency Dispatch: Fahrzeuge und Typen werden erkannt, Symbol und Farbe sind einstellbar', async () => {
            const { forgetSeen } = await import('../src/core/emdStyles.js');
            forgetSeen(ctx);
            const emd = {
                units: [
                    { source: 3, callsign: 'Christoph 1/83-1', vehicleType: 'RTW', job: 'ambulance', status: 2, department: 'Rettungswache 1' },
                    { source: 5, callsign: 'Christoph 1/82-1', vehicleType: 'NEF', job: 'ambulance', status: 1 },
                ],
                control: [],
                types: [{ job: 'ambulance', vehicleType: 'RTW' }, { job: 'ambulance', vehicleType: 'KTW' }, { job: 'fire', vehicleType: 'HLF' }],
            };
            const players = [player(3, 'cccc3333', 'ambulance', 'Jonas Weber', 300, -600), player(5, 'dddd4444', 'ambulance', 'Paul Kraft', 310, -610)];
            expect((await call('POST', '/api/fivem/players', { players, emd }, sv())).status).toBe(200);
            const facs = (await as('GET', '/api/dispatch/targets')).body;
            const amb = facs.find((f: any) => f.job === 'ambulance');
            const q = `?faction=${amb.id}`;
            const list = await as('GET', `/api/dispatch/emd-units${q}`);
            expect(list.status).toBe(200);
            expect(list.body.types.map((t: any) => t.vehicleType)).toEqual(['KTW', 'NEF', 'RTW']); // nur eigener Job, auch unbesetzte Typen
            expect(list.body.units.map((u: any) => [u.callsign, u.online, u.effective.icon])).toEqual([
                ['Christoph 1/82-1', true, 'nef'],
                ['Christoph 1/83-1', true, 'rtw'],
            ]);
            // Typ einstellen: gilt für alle Fahrzeuge des Typs
            expect((await as('PUT', `/api/dispatch/emd-types${q}`, { vehicleType: 'RTW', icon: 'ktw', color: '#e11d48' })).status).toBe(200);
            // einzelnes Fahrzeug überschreibt den Typ
            expect((await as('PUT', `/api/dispatch/emd-units${q}`, { callsign: 'Christoph 1/82-1', icon: 'heli', color: '#2563eb', label: 'Christoph 82', hidden: false })).status).toBe(200);
            expect((await as('PUT', `/api/dispatch/emd-units${q}`, { callsign: 'Gibt es nicht', icon: null, color: null, label: null, hidden: false })).status).toBe(404);
            expect((await as('PUT', `/api/dispatch/emd-types${q}`, { vehicleType: 'RTW', icon: '<script>', color: 'rot' })).status).toBe(400);
            const ds = await as('GET', `/api/dispatch/state${q}`);
            const byCs = Object.fromEntries(ds.body.emd.vehicles.map((v: any) => [v.callsign, v]));
            expect(byCs['Christoph 1/83-1']).toMatchObject({ icon: 'ktw', color: '#e11d48', label: null });
            expect(byCs['Christoph 1/82-1']).toMatchObject({ icon: 'heli', color: '#2563eb', label: 'Christoph 82' });
            const map = await as('GET', '/api/livemap');
            expect(map.body.players.find((p: any) => p.identifier === 'char1:cccc3333').emd).toMatchObject({ icon: 'ktw', color: '#e11d48' });
            // ausgeblendet: erscheint nicht mehr in Leitstelle und Livemap
            await as('PUT', `/api/dispatch/emd-units${q}`, { callsign: 'Christoph 1/82-1', icon: null, color: null, label: null, hidden: true });
            expect((await as('GET', `/api/dispatch/state${q}`)).body.emd.vehicles.map((v: any) => v.callsign)).toEqual(['Christoph 1/83-1']);
            // ohne Recht „Einheiten verwalten“ kein Zugriff
            expect((await call('GET', `/api/dispatch/emd-units${q}`)).status).toBe(401);
        });

        it('Sperrzonen werden als Kreis auf der Livemap gezeigt, aktualisiert und entfernt', async () => {
            const zone = (id: number, reason: string) => ({ id, x: 100 + id, y: 200, radius: 150, reason, job: 'police' });
            expect((await call('POST', '/api/fivem/zones', { zones: [zone(1, 'Banküberfall'), zone(2, 'Unfall')], full: true }, sv())).status).toBe(200);
            let m = (await as('GET', '/api/livemap')).body.markers.filter((x: any) => x.name.startsWith('Sperrzone'));
            expect(m.map((x: any) => `${x.name}|${x.type}|${x.radius}|${x.public}`).sort()).toEqual(['Sperrzone: Banküberfall|circle|150|true', 'Sperrzone: Unfall|circle|150|true']);
            // vollständige Liste ohne Zone 2 → Zone 2 verschwindet, Zone 1 bleibt derselbe Marker
            const id1 = m.find((x: any) => x.name.includes('Bank')).id;
            await call('POST', '/api/fivem/zones', { zones: [{ ...zone(1, 'Banküberfall'), radius: 300 }], full: true }, sv());
            m = (await as('GET', '/api/livemap')).body.markers.filter((x: any) => x.name.startsWith('Sperrzone'));
            expect(m.map((x: any) => [x.id, x.radius])).toEqual([[id1, 300]]);
            await call('POST', '/api/fivem/zones', { zones: [], full: true }, sv());
            expect((await as('GET', '/api/livemap')).body.markers.filter((x: any) => x.name.startsWith('Sperrzone'))).toEqual([]);
            expect((await call('POST', '/api/fivem/zones', { zones: [], full: true })).status).toBe(401);
        });

        it('Radar: Fahndungsliste nach Kennzeichen (Fahrzeugfahndung und Fahrzeuge gesuchter Personen)', async () => {
            expect((await as('PUT', `/api/vehicles/${encodeURIComponent('LS 4021')}/wanted`, { wanted: true, reason: 'Fahrerflucht' })).status).toBe(200);
            expect((await as('PUT', `/api/citizens/${encodeURIComponent('char1:eeee5555')}/wanted`, { wanted: true, reason: 'Haftbefehl' })).status).toBe(200);
            const r = await call('GET', '/api/fivem/wanted-plates', undefined, sv());
            expect(r.status).toBe(200);
            expect(r.body.plates.LS4021).toEqual({ reason: 'Fahrerflucht', kind: 'vehicle' });
            expect(r.body.plates.KRA77).toEqual({ reason: 'Haftbefehl', kind: 'person', name: 'Tim Krause' });
            expect((await call('GET', '/api/fivem/wanted-plates')).status).toBe(401);
        });

        it('Livemap: Orte mit Art eintragen und bearbeiten; Einheit zeigt Besatzung mit Telefon', async () => {
            const m = await as('POST', '/api/livemap/markers', { type: 'dot', category: 'meeting', x: 10, y: 20, name: 'Treffpunkt Bank', color: '#22c55e', public: true });
            expect(m.status).toBe(200);
            expect((await as('POST', '/api/livemap/markers', { type: 'dot', category: 'quatsch', x: 0, y: 0, name: 'x' })).status).toBe(400);
            let mk = (await as('GET', '/api/livemap')).body.markers.find((x: any) => x.id === m.body.id);
            expect(mk).toMatchObject({ name: 'Treffpunkt Bank', category: 'meeting', public: true });
            expect((await as('PUT', `/api/livemap/markers/${m.body.id}`, { name: 'Treffpunkt Pillbox', description: 'Hintereingang', color: '#3b82f6', category: 'place', public: false })).status).toBe(200);
            mk = (await as('GET', '/api/livemap')).body.markers.find((x: any) => x.id === m.body.id);
            expect(mk).toMatchObject({ name: 'Treffpunkt Pillbox', description: 'Hintereingang', category: 'place', public: false, color: '#3b82f6' });
            // Einheit mit Besatzung
            const pol = (await as('GET', '/api/factions')).body.factions?.find?.((f: any) => f.job === 'police') ?? (await as('GET', '/api/factions')).body.find((f: any) => f.job === 'police');
            const u = await as('POST', `/api/dispatch/units?faction=${pol.id}`, { name: 'Adler 1', initials: 'A1', color: '#2563eb' });
            expect(u.status).toBe(200);
            const uid = u.body.id ?? u.body.unit?.id;
            expect((await as('POST', `/api/dispatch/units/${uid}/members?faction=${pol.id}`, { identifier: 'char1:aaaa1111', action: 'add' })).status).toBe(200);
            const ud = await as('GET', `/api/livemap/unit/${uid}`);
            expect(ud.status).toBe(200);
            expect(ud.body).toMatchObject({ name: 'Adler 1', members: [{ identifier: 'char1:aaaa1111', name: 'Konstantin Berger', phone: '7123456' }] });
        });
    });
});
