/**
 * End-to-End-Test Leitstelle und Livemap gegen eine echte MariaDB (ESX-Beispieldaten).
 * Personen: Konstantin (police 4, Leitung), Lena (police 1), Jonas (ambulance 2), Mia (mechanic 0).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_dispatch';

let app: any;
let ctx: any;
const tok: Record<string, Record<string, string>> = {};

async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}
const as = (who: string) => (method: string, url: string, body?: unknown) => call(method, url, body, tok[who]);
const sv = () => ({ 'x-vantpad-token': ctx.config.serverToken });
const player = (id: string, job: string, grade: number, x: number, y: number, extra: Record<string, unknown> = {}) => ({
    source: 1,
    license: `license:${id}`,
    identifier: `char1:${id}`,
    name: { aaaa1111: 'Konstantin Berger', bbbb2222: 'Lena Hoffmann', cccc3333: 'Jonas Weber', dddd4444: 'Mia Schulz' }[id] ?? id,
    job,
    grade,
    onDuty: true,
    x,
    y,
    z: 30,
    heading: 0,
    inVehicle: false,
    hidden: false,
    ...extra,
});
let online: any[] = [];
async function push(players = online) {
    online = players;
    return call('POST', '/api/fivem/players', { players }, sv());
}

beforeAll(async () => {
    const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
    await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
    await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
    await conn.end();

    const dir = mkdtempSync(join(tmpdir(), 'vantpad-dispatch-'));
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

    for (const [who, h] of Object.entries({ chief: 'aaaa1111', lena: 'bbbb2222', jonas: 'cccc3333', mia: 'dddd4444' })) {
        const lt = await call('POST', '/api/fivem/login-token', { license: `license:${h}`, identifier: `char1:${h}` }, sv());
        const ig = await call('POST', '/api/auth/ingame', { token: lt.body.token });
        tok[who] = { authorization: `Bearer ${ig.body.token}` };
    }
    const login = await call('POST', '/api/auth/login', { username: 'admin', password: 'geheim123' });
    tok.admin = { authorization: `Bearer ${login.body.token}` };

    // Konstantin am MRPD, Lena weiter nördlich, Jonas am Krankenhaus, Mia (Mechaniker) irgendwo
    await push([player('aaaa1111', 'police', 4, 440, -980), player('bbbb2222', 'police', 1, 200, 300), player('cccc3333', 'ambulance', 2, 300, -1400), player('dddd4444', 'mechanic', 0, 0, 0)]);
});

afterAll(async () => {
    await app?.close();
    await ctx?.pool?.end();
});

describe('Leitstelle', () => {
    let s1: number;
    let s2: number;
    let d1: number;

    it('Leitung legt Einheiten an, Beamte treten bei, Einheit wird automatisch verfügbar', async () => {
        const chief = as('chief');
        expect((await as('lena')('POST', '/api/dispatch/units', { name: 'Adam 1', initials: 'A1' })).status).toBe(403);
        const a = await chief('POST', '/api/dispatch/units', { name: 'Adam 1', initials: 'a1', color: '#3b82f6' });
        expect(a.status).toBe(200);
        s1 = a.body.id;
        expect((await chief('POST', '/api/dispatch/units', { name: 'Adam 1', initials: 'A1' })).status).toBe(409);
        const bulk = await chief('POST', '/api/dispatch/units/bulk', { prefix: 'Streife', initials: 'S', from: 1, to: 3 });
        expect(bulk.body.created).toBe(3);

        let st = (await chief('GET', '/api/dispatch/state')).body;
        expect(st.units.map((u: any) => u.name)).toEqual(['Adam 1', 'Streife 1', 'Streife 2', 'Streife 3']);
        expect(st.units[0].initials).toBe('A1');
        expect(st.units[0].status).toBe('unavailable');
        s2 = st.units[1].id;

        // Rettungsdienst sieht die Polizei-Einheiten nicht
        const amb = (await as('jonas')('GET', '/api/dispatch/state')).body;
        expect(amb.units).toEqual([]);
        // Mechaniker hat kein Leitstellen-Modul
        expect((await as('mia')('GET', '/api/dispatch/state')).status).toBe(403);

        expect((await chief('POST', `/api/dispatch/units/${s1}/join`)).status).toBe(200);
        expect((await as('lena')('POST', `/api/dispatch/units/${s2}/join`)).status).toBe(200);
        // Jonas kann nicht einer Polizei-Einheit beitreten
        expect((await as('jonas')('POST', `/api/dispatch/units/${s1}/join`)).status).toBe(404);

        st = (await chief('GET', '/api/dispatch/state')).body;
        const u1 = st.units.find((u: any) => u.id === s1);
        expect(u1.status).toBe('available');
        expect(u1.members.map((m: any) => m.name)).toEqual(['Konstantin Berger']);
        expect(u1.position).toEqual({ x: 440, y: -980 });
        expect(st.myUnit).toBe(s1);
    });

    it('Manueller Modus: Einsatz mit PLZ, Einheit übernimmt selbst, Status bis Abschluss', async () => {
        const lena = as('lena');
        expect((await as('mia')('POST', '/api/dispatch/dispatches', { message: 'Test' })).status).toBe(403);
        expect((await lena('POST', '/api/dispatch/dispatches', { message: 'Raub', postal: '99999' })).status).toBe(400);

        const r = await lena('POST', '/api/dispatch/dispatches', { message: 'Ladendiebstahl', description: 'Täter flüchtig Richtung Süden', postal: '200' });
        expect(r.status).toBe(200);
        d1 = r.body.id;
        let d = (await lena('GET', `/api/dispatch/dispatches/${d1}`)).body;
        expect(d.postal).toBe('200');
        expect(Math.round(d.x)).toBe(4968);
        expect(d.status).toBe('new');
        expect(d.creatorName).toBe('Lena Hoffmann');

        // Neuer Einsatz → Hinweis an alle verfügbaren Einheiten im Spiel
        const cmds = (await push()).body.commands;
        expect(cmds.some((c: any) => c.identifier === 'char1:aaaa1111' && c.type === 'notify' && c.title.includes(`#${d1}`))).toBe(true);

        // Rettungsdienst sieht den Polizei-Einsatz nicht
        expect((await as('jonas')('GET', `/api/dispatch/dispatches/${d1}`)).status).toBe(404);

        expect((await lena('POST', `/api/dispatch/dispatches/${d1}/take`)).status).toBe(200);
        d = (await lena('GET', `/api/dispatch/dispatches/${d1}`)).body;
        expect(d.status).toBe('assigned');
        expect(d.units).toEqual([{ unitId: s2, state: 'accepted', expiresAt: null }]);
        let st = (await lena('GET', '/api/dispatch/state')).body;
        expect(st.units.find((u: any) => u.id === s2).status).toBe('busy');
        // Wegpunkt für die Mitglieder der Einheit
        expect((await push()).body.commands.some((c: any) => c.identifier === 'char1:bbbb2222' && c.type === 'waypoint')).toBe(true);

        // Einheit darf nur „ihre“ Status setzen
        expect((await lena('POST', `/api/dispatch/dispatches/${d1}/status`, { status: 'cancelled', reason: 'egal' })).status).toBe(403);
        expect((await lena('POST', `/api/dispatch/dispatches/${d1}/status`, { status: 'en_route' })).status).toBe(200);
        expect((await lena('POST', `/api/dispatch/dispatches/${d1}/status`, { status: 'on_scene' })).status).toBe(200);
        expect((await lena('POST', `/api/dispatch/dispatches/${d1}/status`, { status: 'completed', reason: 'Person festgenommen' })).status).toBe(200);
        d = (await lena('GET', `/api/dispatch/dispatches/${d1}`)).body;
        expect(d.status).toBe('completed');
        expect(d.closedAt).not.toBeNull();
        expect(d.activity.map((a: any) => a.type)).toEqual(['created', 'assigned', 'status', 'status', 'status', 'status']);
        const ua = (await lena('GET', `/api/dispatch/units/${s2}/activity`)).body.map((a: any) => `${a.type}:${a.status ?? ''}`);
        expect(ua.slice(0, 2)).toEqual(['unit_status:available', 'unit_status:busy']);
        // Einheit wieder frei, Einsatz nicht mehr in der Liste, aber im Archiv
        st = (await lena('GET', '/api/dispatch/state')).body;
        expect(st.units.find((u: any) => u.id === s2).status).toBe('available');
        expect(st.dispatches.map((x: any) => x.id)).not.toContain(d1);
        const arch = (await lena('GET', '/api/dispatch/archive?q=Laden')).body;
        expect(arch.items.map((x: any) => x.id)).toEqual([d1]);
    });

    it('Zentrale Leitstelle: nur Disponenten weisen zu; ohne Disponent greift der Ausweichmodus', async () => {
        const chief = as('chief');
        const lena = as('lena');
        const base = (await chief('GET', '/api/dispatch/state')).body.settings;
        expect((await lena('PUT', '/api/dispatch/settings', { ...base, mode: 'central' })).status).toBe(403);
        expect((await chief('PUT', '/api/dispatch/settings', { ...base, mode: 'central', fallbackMode: 'manual' })).status).toBe(200);

        const r = await lena('POST', '/api/dispatch/dispatches', { message: 'Ruhestörung', x: 250, y: 250 });
        expect(r.body.id).toBeGreaterThan(0);
        // Ohne Disponent: Ausweichmodus „manuell“ → Selbstübernahme erlaubt
        let st = (await lena('GET', '/api/dispatch/state')).body;
        expect(st.mode).toEqual({ configured: 'central', effective: 'manual', dispatchers: 0 });
        expect(st.dispatches.find((x: any) => x.id === r.body.id).postal).toBeTruthy(); // nächste PLZ automatisch

        // Disponent meldet sich an → Selbstübernahme gesperrt
        expect((await lena('POST', '/api/dispatch/signon', { on: true })).status).toBe(403);
        expect((await chief('POST', '/api/dispatch/signon', { on: true })).status).toBe(200);
        st = (await lena('GET', '/api/dispatch/state')).body;
        expect(st.mode.effective).toBe('central');
        expect(st.dispatchers.map((x: any) => x.name)).toEqual(['Konstantin Berger']);
        expect((await lena('POST', `/api/dispatch/dispatches/${r.body.id}/take`)).status).toBe(403);

        // Disponent fragt Streife 1 an → Lena muss annehmen
        expect((await chief('POST', `/api/dispatch/dispatches/${r.body.id}/assign`, { unitId: s2, mode: 'request' })).status).toBe(200);
        let d = (await lena('GET', `/api/dispatch/dispatches/${r.body.id}`)).body;
        expect(d.units[0].state).toBe('pending');
        expect(d.status).toBe('new');
        expect((await lena('POST', `/api/dispatch/dispatches/${r.body.id}/take`)).status).toBe(200);
        d = (await lena('GET', `/api/dispatch/dispatches/${r.body.id}`)).body;
        expect(d.units[0].state).toBe('accepted');
        expect(d.status).toBe('assigned');

        // Disponent nimmt Einheit wieder heraus → Einsatz „nicht zugewiesen“, Einheit frei
        expect((await chief('POST', `/api/dispatch/dispatches/${r.body.id}/unassign`, { unitId: s2 })).status).toBe(200);
        d = (await lena('GET', `/api/dispatch/dispatches/${r.body.id}`)).body;
        expect(d.status).toBe('unassigned');
        expect((await lena('GET', '/api/dispatch/state')).body.units.find((u: any) => u.id === s2).status).toBe('available');

        // Abbruch nur mit Grund
        expect((await chief('POST', `/api/dispatch/dispatches/${r.body.id}/status`, { status: 'cancelled' })).status).toBe(400);
        expect((await chief('POST', `/api/dispatch/dispatches/${r.body.id}/status`, { status: 'cancelled', reason: 'Fehlalarm' })).status).toBe(200);
        expect((await chief('POST', '/api/dispatch/signon', { on: false })).status).toBe(200);
    });

    it('Automatik: nächste freie Einheit wird angefragt; Ablehnung und Fristablauf geben weiter', async () => {
        const chief = as('chief');
        const lena = as('lena');
        const base = (await chief('GET', '/api/dispatch/state')).body.settings;
        await chief('PUT', '/api/dispatch/settings', { ...base, mode: 'auto', acceptSeconds: 10 });

        // Einsatz nahe Lena (200/300) → Streife 1 zuerst, nicht Adam 1 (Konstantin am MRPD)
        const r = await chief('POST', '/api/dispatch/dispatches', { message: 'Verkehrsunfall', x: 210, y: 320 });
        let d = (await chief('GET', `/api/dispatch/dispatches/${r.body.id}`)).body;
        expect(d.units).toEqual([expect.objectContaining({ unitId: s2, state: 'pending' })]);
        expect((await push()).body.commands.some((c: any) => c.identifier === 'char1:bbbb2222' && c.title.includes('angefragt'))).toBe(true);

        // Lena lehnt ab → Adam 1 wird angefragt
        expect((await lena('POST', `/api/dispatch/dispatches/${r.body.id}/decline`, { reason: 'Tanken' })).status).toBe(200);
        d = (await chief('GET', `/api/dispatch/dispatches/${r.body.id}`)).body;
        expect(d.units).toEqual([expect.objectContaining({ unitId: s1, state: 'pending' })]);

        // Frist läuft ab → keine weitere freie Einheit, Einsatz bleibt offen
        await ctx.pool.query('UPDATE vp_dispatch_units SET expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 SECOND) WHERE dispatch_id = ?', [r.body.id]);
        await ctx.dispatch.tick();
        d = (await chief('GET', `/api/dispatch/dispatches/${r.body.id}`)).body;
        expect(d.units).toEqual([]);
        expect(d.status).toBe('new');
        expect(d.activity.map((a: any) => a.type)).toEqual(expect.arrayContaining(['requested', 'declined', 'timeout']));

        // Neue freie Einheit (Lena wechselt zu Streife 2) → wird angefragt, weil frühere Ablehnung nur Streife 1 betraf
        const s3 = (await chief('GET', '/api/dispatch/state')).body.units.find((u: any) => u.name === 'Streife 2').id;
        await lena('POST', `/api/dispatch/units/${s3}/join`);
        await ctx.dispatch.tick();
        d = (await chief('GET', `/api/dispatch/dispatches/${r.body.id}`)).body;
        expect(d.units).toEqual([expect.objectContaining({ unitId: s3, state: 'pending' })]);
        expect((await lena('POST', `/api/dispatch/dispatches/${r.body.id}/take`)).status).toBe(200);
        // Streife 1 hat jetzt keine Mitglieder mehr → nicht verfügbar
        const st = (await chief('GET', '/api/dispatch/state')).body;
        expect(st.units.find((u: any) => u.id === s2).status).toBe('unavailable');
        expect(st.units.find((u: any) => u.id === s3).status).toBe('busy');
        s2 = s3;
    });

    it('Dienstende im Spiel nimmt Person aus der Einheit, Einsatz fällt zurück', async () => {
        const chief = as('chief');
        const open = (await chief('GET', '/api/dispatch/state')).body.dispatches.find((x: any) => x.message === 'Verkehrsunfall');
        expect(open.status).toBe('assigned');
        await push(online.map((p) => (p.identifier === 'char1:bbbb2222' ? { ...p, onDuty: false } : p)));
        await ctx.dispatch.tick();
        const st = (await chief('GET', '/api/dispatch/state')).body;
        expect(st.units.find((u: any) => u.id === s2).members).toEqual([]);
        expect(st.units.find((u: any) => u.id === s2).status).toBe('unavailable');
        const d = (await chief('GET', `/api/dispatch/dispatches/${open.id}`)).body;
        expect(d.status).toBe('unassigned');
        expect(d.activity.some((a: any) => a.type === 'unassigned' && a.reason.includes('nicht verfügbar'))).toBe(true);
        const ua = (await chief('GET', `/api/dispatch/units/${s2}/activity`)).body;
        expect(ua.some((a: any) => a.type === 'unit_leave' && a.reason.includes('Dienstende'))).toBe(true);
        // Automatik fragt die verbleibende freie Einheit an (Adam 1)
        expect(d.units).toEqual([expect.objectContaining({ unitId: s1, state: 'pending' })]);
        await push(online.map((p) => (p.identifier === 'char1:bbbb2222' ? { ...p, onDuty: true } : p)));
    });

    it('Doppelte Meldungen, öffentliche Leitstelle, Panikknopf, Eskalation, Spielserver-Einsatz', async () => {
        const chief = as('chief');
        const jonas = as('jonas');
        const base = (await chief('GET', '/api/dispatch/state')).body.settings;
        await chief('PUT', '/api/dispatch/settings', { ...base, mode: 'manual', dedupRadius: 50, public: true, maxWaitSeconds: 60 });

        // Rettungsdienst darf jetzt an die Polizei melden
        const targets = (await jonas('GET', '/api/dispatch/targets')).body.map((f: any) => f.job);
        expect(targets).toEqual(expect.arrayContaining(['police', 'ambulance']));
        const police = (await jonas('GET', '/api/dispatch/targets')).body.find((f: any) => f.job === 'police').id;
        const a = await jonas('POST', '/api/dispatch/dispatches', { message: 'Schlägerei', x: 1000, y: 1000, targets: [police] });
        expect(a.body.duplicateOf).toBeNull();
        const b = await chief('POST', '/api/dispatch/dispatches', { message: 'Schlägerei vor Bar', x: 1020, y: 1010 });
        expect(b.body.duplicateOf).toBe(a.body.id);
        const orig = (await chief('GET', `/api/dispatch/dispatches/${a.body.id}`)).body;
        expect(orig.duplicates).toBe(1);
        expect(orig.duplicateList[0].message).toBe('Schlägerei vor Bar');
        // Jonas sieht seinen eigenen Einsatz trotzdem, obwohl er an die Polizei ging
        expect((await jonas('GET', `/api/dispatch/dispatches/${a.body.id}`)).status).toBe(200);

        // Panikknopf: Einsatz „Verstärkung benötigt“, Hinweis + Wegpunkt an alle Polizisten im Dienst
        const p = await call('POST', '/api/fivem/panic', { identifier: 'char1:bbbb2222' }, sv());
        expect(p.status).toBe(200);
        const pd = (await chief('GET', `/api/dispatch/dispatches/${p.body.id}`)).body;
        expect(pd.status).toBe('need_assistance');
        expect(pd.source).toBe('panic');
        expect(pd.x).toBe(200);
        expect(p.body.commands.filter((c: any) => c.identifier === 'char1:aaaa1111').map((c: any) => c.type)).toEqual(expect.arrayContaining(['notify', 'waypoint']));
        expect(p.body.commands.some((c: any) => c.identifier === 'char1:cccc3333')).toBe(false);
        expect((await call('POST', '/api/fivem/panic', { identifier: 'char1:bbbb2222' }, sv())).status).toBe(400); // Sperre gegen Doppelauslösung

        // Eskalation nach maxWaitSeconds ohne Einheit
        await ctx.pool.query('UPDATE vp_dispatches SET created_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 MINUTE) WHERE id = ?', [a.body.id]);
        await ctx.dispatch.tick();
        const esc = (await chief('GET', `/api/dispatch/dispatches/${a.body.id}`)).body;
        expect(esc.escalated).toBe(true);
        expect((await push()).body.commands.some((c: any) => c.title.includes(`#${a.body.id} ohne Einheit`))).toBe(true);

        // Einsatz aus einem Spiel-Script an Polizei und Rettungsdienst, anonym
        const g = await call('POST', '/api/fivem/dispatch', { jobs: ['police', 'ambulance', 'mechanic'], message: 'Notruf: Person bewusstlos', postal: '201', anon: true }, sv());
        expect(g.status).toBe(200);
        const gd = (await as('lena')('GET', `/api/dispatch/dispatches/${g.body.id}`)).body;
        expect(gd.targets.length).toBe(2);
        expect(gd.creatorName).toBe('Anonym'); // einfache Beamte sehen anonyme Melder nicht
        expect((await jonas('GET', `/api/dispatch/dispatches/${g.body.id}`)).body.creatorName).toBe('Spielserver'); // Disponenten-Recht schon
        expect(gd.source).toBe('game');
        expect((await call('POST', '/api/fivem/dispatch', { jobs: ['mechanic'], message: 'x' }, sv())).status).toBe(400);
    });

    it('Disponenten ohne Aktivität werden abgemeldet; Einheit löschen nur ohne laufenden Einsatz', async () => {
        const chief = as('chief');
        await chief('POST', '/api/dispatch/signon', { on: true });
        await ctx.pool.query('UPDATE vp_dispatchers SET last_seen = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE)');
        await ctx.dispatch.tick();
        expect((await chief('GET', '/api/dispatch/state')).body.dispatchers).toEqual([]);

        const tmp = (await chief('POST', '/api/dispatch/units', { name: 'Löschtest', initials: 'LT' })).body.id;
        expect((await chief('DELETE', `/api/dispatch/units/${tmp}`)).status).toBe(200);
        const log = (await as('admin')('GET', '/api/audit')).body.map((l: any) => l.action);
        expect(log).toEqual(expect.arrayContaining(['unit.created', 'unit.deleted', 'dispatch.settings_changed']));
    });
});

describe('Livemap', () => {
    it('Zeigt nur eigene Fraktion im Dienst, keine verdeckten Spieler; Einsätze und Einheiten', async () => {
        await push([
            player('aaaa1111', 'police', 4, 440, -980),
            player('bbbb2222', 'police', 1, 200, 300, { hidden: true }),
            player('cccc3333', 'ambulance', 2, 300, -1400),
            player('dddd4444', 'mechanic', 0, 0, 0),
        ]);
        // Lena (ohne „andere Fraktionen sehen“): nur Polizei, sich selbst verdeckt
        const m = (await as('lena')('GET', '/api/livemap')).body;
        expect(m.players.map((p: any) => p.identifier)).toEqual(['char1:aaaa1111']);
        // Leitung hat „andere Fraktionen sehen“
        expect((await as('chief')('GET', '/api/livemap')).body.players.map((p: any) => p.identifier).sort()).toEqual(['char1:aaaa1111', 'char1:cccc3333']);
        expect(m.players[0].unit.initials).toBe('A1');
        expect(m.players[0].me).toBe(false);
        expect(m.players[0].postal).toBeTruthy();
        expect(m.dispatches.length).toBeGreaterThan(0);
        expect(m.dispatches.every((d: any) => d.x != null)).toBe(true);

        // Rettungsdienst: nie verdeckte Spieler, nur Einsätze an den Rettungsdienst
        const j = (await as('jonas')('GET', '/api/livemap')).body;
        expect(j.players.map((p: any) => p.identifier)).toContain('char1:cccc3333');
        expect(j.players.map((p: any) => p.identifier)).not.toContain('char1:bbbb2222');
        const amb = j.factions.find((f: any) => f.job === 'ambulance').id;
        expect(j.dispatches.length).toBeGreaterThan(0);
        expect(j.dispatches.every((d: any) => d.targets.includes(amb))).toBe(true);

        // Admin sieht alle Fraktionen mit Livemap
        const ad = (await as('admin')('GET', '/api/livemap')).body;
        expect(ad.players.map((p: any) => p.identifier).sort()).toEqual(['char1:aaaa1111', 'char1:cccc3333']);

        // Mechaniker: kein Livemap-Modul
        expect((await as('mia')('GET', '/api/livemap')).status).toBe(403);
    });

    it('Marker: Fraktionsmarker, öffentlich, Ablauf, Löschrechte, Spielserver-Marker, Wegpunkt', async () => {
        const chief = as('chief');
        const lena = as('lena');
        const jonas = as('jonas');
        expect((await chief('POST', '/api/livemap/markers', { type: 'circle', x: 100, y: 100, name: 'Sperrzone' })).status).toBe(400);
        const a = (await chief('POST', '/api/livemap/markers', { type: 'circle', x: 100, y: 100, radius: 150, name: 'Sperrzone', hours: 2 })).body.id;
        const b = (await chief('POST', '/api/livemap/markers', { x: 50, y: 50, name: 'Treffpunkt', public: true })).body.id;
        expect((await jonas('GET', '/api/livemap')).body.markers.map((x: any) => x.id)).toEqual([b]);
        const mine = (await lena('GET', '/api/livemap')).body.markers;
        expect(mine.map((x: any) => x.id)).toEqual([a, b]);
        expect(mine[0].expiresAt).not.toBeNull();
        expect((await jonas('DELETE', `/api/livemap/markers/${b}`)).status).toBe(403);
        expect((await lena('DELETE', `/api/livemap/markers/${a}`)).status).toBe(200); // eigene Fraktion mit Markerrecht

        // Abgelaufene Marker erscheinen nicht mehr
        await ctx.pool.query('UPDATE vp_map_markers SET expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE id = ?', [b]);
        expect((await jonas('GET', '/api/livemap')).body.markers).toEqual([]);

        const g = await call('POST', '/api/fivem/marker', { name: 'Brand', x: 10, y: 10, radius: 80 }, sv());
        const gm = (await jonas('GET', '/api/livemap')).body.markers;
        expect(gm.map((x: any) => x.id)).toEqual([g.body.id]);
        expect(gm[0].public).toBe(true);
        expect(gm[0].canDelete).toBe(false);

        expect((await chief('POST', '/api/livemap/waypoint', { x: 1, y: 2, label: 'Hier' })).status).toBe(200);
        expect((await push()).body.commands).toEqual([{ identifier: 'char1:aaaa1111', type: 'waypoint', x: 1, y: 2, label: 'Hier' }]);
        expect((await as('admin')('POST', '/api/livemap/waypoint', { x: 1, y: 2 })).status).toBe(400);
    });
});
