/**
 * End-to-End-Test der Einrichtung gegen eine echte MariaDB (scripts/devdb.sh start).
 * Pro Framework wird eine frische Kopie der Beispieldatenbank angelegt.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };

async function freshDb(name: string, fixture: string) {
    const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
    await conn.query(`DROP DATABASE IF EXISTS ${name}; CREATE DATABASE ${name}; USE ${name};`);
    await conn.query(readFileSync(join(ROOT, 'scripts/fixtures', fixture), 'utf8'));
    await conn.end();
}

async function startApp() {
    const dir = mkdtempSync(join(tmpdir(), 'vantpad-'));
    process.env.VANTPAD_CONFIG = join(dir, 'config.json');
    process.chdir(dir); // setup-token.txt landet im Temp-Ordner
    const { AppContext } = await import('../src/context.js');
    const { buildApp } = await import('../src/app.js');
    const { ensureSetupToken } = await import('../src/routes/setup.js');
    const ctx = new AppContext();
    const app = await buildApp(ctx, { webDist: join(dir, 'none') });
    return { app, ctx, setupToken: ensureSetupToken() };
}

type App = Awaited<ReturnType<typeof startApp>>;

function client(t: App) {
    return async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
        const res = await t.app.inject({ method: method as any, url, payload: body as any, headers: { 'x-setup-token': t.setupToken, ...headers } });
        return { status: res.statusCode, body: res.json() as any };
    };
}

describe.each([
    { fw: 'esx', db: 'vp_e2e_esx', fixture: 'esx.sql', expectJobs: ['police', 'ambulance', 'mechanic', 'doj'], expectPoliceRanks: 5 },
    { fw: 'qbcore', db: 'vp_e2e_qb', fixture: 'qbcore.sql', expectJobs: ['police', 'ambulance', 'mechanic'], expectPoliceRanks: 2 },
])('Einrichtung mit $fw', ({ fw, db, fixture, expectJobs, expectPoliceRanks }) => {
    let t: App;
    let call: ReturnType<typeof client>;

    beforeAll(async () => {
        await freshDb(db, fixture);
        t = await startApp();
        call = client(t);
    });
    afterAll(async () => {
        await t.app.close();
        await t.ctx.pool?.end();
    });

    it('lehnt falschen Einrichtungsschlüssel ab', async () => {
        const r = await call('POST', '/api/setup/verify', {}, { 'x-setup-token': 'falsch' });
        expect(r.status).toBe(401);
    });

    it('meldet verständlichen Fehler bei falschem Passwort', async () => {
        const r = await call('POST', '/api/setup/db', { cfg: { ...DB, password: 'nope', database: db } });
        expect(r.status).toBe(400);
        expect(r.body.error).toContain('Passwort');
    });

    it('übernimmt Verbindungsdaten aus der server.cfg, die die Resource meldet', async () => {
        t.ctx.fivem.connectionString = `mysql://root:vantpad@127.0.0.1:3307/${db}?charset=utf8mb4`;
        const s = await call('GET', '/api/setup/db/suggest');
        expect(s.body.found).toBe(true);
        expect(s.body.cfg.password).not.toBe('vantpad');
        const r = await call('POST', '/api/setup/db', { useSuggested: true });
        expect(r.status).toBe(200);
    });

    it('legt Tabellen an und ist wiederholbar', async () => {
        const a = await call('POST', '/api/setup/migrate');
        expect(a.body.applied).toEqual(['grundlage', 'dokumente', 'buergerakte', 'dienstzeiten', 'leitstelle', 'kalender_nachrichten', 'gesetzbuch', 'personal', 'notbetrieb', 'superuser', 'nummern', 'wiki', 'qualifikationen', 'patienten_auftraege', 'fahrzeugmodelle', 'notbetrieb_abgleich', 'anbindungen', 'dienstnummern', 'konten', 'bilder', 'emd_einheiten']);
        const b = await call('POST', '/api/setup/migrate');
        expect(b.body.applied).toEqual([]);
        expect(b.body.skipped).toEqual(['grundlage', 'dokumente', 'buergerakte', 'dienstzeiten', 'leitstelle', 'kalender_nachrichten', 'gesetzbuch', 'personal', 'notbetrieb', 'superuser', 'nummern', 'wiki', 'qualifikationen', 'patienten_auftraege', 'fahrzeugmodelle', 'notbetrieb_abgleich', 'anbindungen', 'dienstnummern', 'konten', 'bilder', 'emd_einheiten']);
    }, 120_000); // alle Migrationen zweimal; parallel zu den anderen Tests gegen dieselbe Datenbank

    it('erkennt das Framework', async () => {
        const r = await call('GET', '/api/setup/detect');
        expect(r.body.framework).toBe(fw);
        expect(r.body.confidence).toBe('high');
        const s = await call('POST', '/api/setup/framework', { framework: fw });
        expect(s.body.citizens).toBeGreaterThan(0);
    });

    it('schlägt Fraktionen mit Vorlagen und Rechten vor', async () => {
        const r = await call('GET', '/api/setup/factions');
        const jobs = r.body.suggestions.map((s: any) => s.job);
        for (const j of expectJobs) expect(jobs).toContain(j);
        expect(jobs).not.toContain('unemployed');
        const police = r.body.suggestions.find((s: any) => s.job === 'police');
        expect(police.template).toBe('police');
        expect(police.ranks).toHaveLength(expectPoliceRanks);
        const top = police.ranks[police.ranks.length - 1];
        expect(top.level).toBe(4);
        expect(top.perms).toContain('faction.ranks');
        if (police.ranks.length > 1) expect(police.ranks[0].perms).not.toContain('staff.hire');
        expect(r.body.suggestions.find((s: any) => s.job === 'ambulance').template).toBe('ambulance');
        expect(r.body.suggestions.find((s: any) => s.job === 'mechanic').template).toBe('mechanic');
    });

    it('importiert Fraktionen samt Mitarbeiterstand', async () => {
        const s = await call('GET', '/api/setup/factions');
        const pick = s.body.suggestions.filter((x: any) => x.recommended);
        const r = await call('POST', '/api/setup/factions', { factions: pick });
        expect(r.status).toBe(200);
        expect(r.body.imported).toBe(pick.length);
        expect(r.body.members).toBeGreaterThan(0);
    });

    it('legt Admin an und schließt ab', async () => {
        const short = await call('POST', '/api/setup/admin', { username: 'admin', password: 'kurz' });
        expect(short.status).toBe(400);
        const a = await call('POST', '/api/setup/admin', { username: 'admin', password: 'geheim123', license: 'license:1111' });
        expect(a.status).toBe(200);
        const st = await call('GET', '/api/setup/status');
        expect(st.body.steps).toMatchObject({ database: true, migrations: true, framework: fw, admin: true });
        expect(st.body.steps.factions).toBeGreaterThanOrEqual(expectJobs.length);
        const f = await call('POST', '/api/setup/finish');
        expect(f.body.token).toBeTruthy();
        const again = await call('POST', '/api/setup/migrate');
        expect(again.status).toBe(409);
    });

    it('Anmeldung und Rechte wirken sofort', async () => {
        const login = await call('POST', '/api/auth/login', { username: 'admin', password: 'geheim123' });
        expect(login.status).toBe(200);
        const auth = { authorization: `Bearer ${login.body.token}` };
        const me = await call('GET', '/api/auth/me', undefined, auth);
        expect(me.body.account.superadmin).toBe(true);

        // Ingame-Anmeldung eines normalen Polizisten über die Resource
        const sv = { 'x-vantpad-token': t.ctx.config.serverToken };
        const lowCop = fw === 'esx' ? { license: 'license:bbbb2222', identifier: 'char1:bbbb2222' } : { license: 'license:2222', identifier: 'DEF67890' };
        const lt = await call('POST', '/api/fivem/login-token', lowCop, sv);
        // Ohne Konto kommt niemand ins Tablet
        const noAcc = await call('POST', '/api/auth/ingame', { token: lt.body.token });
        expect(noAcc.status).toBe(403);
        expect(noAcc.body.need).toBe('register');
        // Registrieren mit dem Token aus /vantpad
        const reg = await call('POST', '/api/fivem/account', { license: lowCop.license }, sv);
        expect((await call('POST', '/api/auth/register', { token: reg.body.token, username: 'lena.cop', password: 'lenapass1' })).status).toBe(200);
        // Mit Konto, aber ohne Passwort/Sitzung → Passwort verlangt; falsches Passwort → abgelehnt
        const noPw = await call('POST', '/api/auth/ingame', { token: lt.body.token });
        expect(noPw.status).toBe(401);
        expect(noPw.body).toMatchObject({ need: 'password', username: 'lena.cop' });
        expect((await call('POST', '/api/auth/ingame', { token: lt.body.token, password: 'falsch123' })).status).toBe(401);
        // Fremde Sitzung (Admin) hilft nicht weiter
        expect((await call('POST', '/api/auth/ingame', { token: lt.body.token, session: login.body.token })).body.need).toBe('password');
        const ig = await call('POST', '/api/auth/ingame', { token: lt.body.token, password: 'lenapass1' });
        expect(ig.status).toBe(200);
        const copAuth = { authorization: `Bearer ${ig.body.token}` };
        const copMe = await call('GET', '/api/auth/me', undefined, copAuth);
        expect(copMe.body.faction.job).toBe('police');
        expect(copMe.body.perms).toContain('citizens.view');
        expect(copMe.body.perms).not.toContain('staff.hire');
        // Token ist nur einmal gültig
        expect((await call('POST', '/api/auth/ingame', { token: lt.body.token, password: 'lenapass1' })).status).toBe(401);
        // Noch angemeldet: neues Öffnen des Tablets mit der bestehenden Sitzung braucht kein Passwort
        const lt2 = await call('POST', '/api/fivem/login-token', lowCop, sv);
        const again = await call('POST', '/api/auth/ingame', { token: lt2.body.token, session: ig.body.token });
        expect(again.status).toBe(200);
        expect(again.body.token).toBe(ig.body.token);
        // Nach dem Abmelden wieder Passwort nötig
        await call('POST', '/api/auth/logout', {}, copAuth);
        const lt3 = await call('POST', '/api/fivem/login-token', lowCop, sv);
        expect((await call('POST', '/api/auth/ingame', { token: lt3.body.token, session: ig.body.token })).body.need).toBe('password');
        const relog = await call('POST', '/api/auth/ingame', { token: lt3.body.token, password: 'lenapass1' });
        expect(relog.status).toBe(200);
        const copAuth2 = { authorization: `Bearer ${relog.body.token}` };

        // Admin entzieht dem Rang ein Recht -> sofort wirksam
        const factions = (await call('GET', '/api/factions', undefined, auth)).body;
        const police = factions.find((f: any) => f.job === 'police');
        const detail = (await call('GET', `/api/factions/${police.id}`, undefined, auth)).body;
        const rank = detail.ranks.find((r: any) => r.grade === copMe.body.rank.grade);
        await call('PUT', `/api/factions/${police.id}/ranks/${rank.id}/perms`, { perms: rank.perms.filter((p: string) => p !== 'citizens.view') }, auth);
        const after = await call('GET', '/api/auth/me', undefined, copAuth2);
        expect(after.body.perms).not.toContain('citizens.view');

        // Sonderrecht für eine Person
        await call('PUT', `/api/factions/${police.id}/overrides`, { identifier: lowCop.identifier, perm: 'citizens.view', mode: 'grant', reason: 'Test' }, auth);
        expect((await call('GET', '/api/auth/me', undefined, copAuth2)).body.perms).toContain('citizens.view');

        // Modul abschalten -> Recht verschwindet trotz Sonderrecht
        const mods = detail.faction.modules.filter((m: string) => m !== 'citizens');
        await call('PATCH', `/api/factions/${police.id}`, { modules: mods }, auth);
        expect((await call('GET', '/api/auth/me', undefined, copAuth2)).body.perms).not.toContain('citizens.view');

        // Normaler Polizist darf keine Ränge ändern
        const deny = await call('PUT', `/api/factions/${police.id}/ranks/${rank.id}/perms`, { perms: [] }, copAuth2);
        expect(deny.status).toBe(403);

        // Protokoll enthält die Änderungen
        const log = (await call('GET', `/api/audit?factionId=${police.id}`, undefined, auth)).body;
        const actions = log.map((l: any) => l.action);
        expect(actions).toContain('rank.perms_changed');
        expect(actions).toContain('user.perm_override');
        expect(actions).toContain('faction.settings_changed');
    });

    it('Register: Suche nach Namen und Kennzeichen (auch ohne Leerzeichen)', async () => {
        const login = await call('POST', '/api/auth/login', { username: 'admin', password: 'geheim123' });
        const auth = { authorization: `Bearer ${login.body.token}` };
        const name = fw === 'esx' ? 'hoff' : 'vog';
        const c = await call('GET', `/api/citizens?q=${name}`, undefined, auth);
        expect(c.body).toHaveLength(1);
        const plate = fw === 'esx' ? 'ls40' : 'anna9';
        const v = await call('GET', `/api/vehicles?q=${plate}`, undefined, auth);
        expect(v.body).toHaveLength(1);
        expect(v.body[0].ownerName).toBeTruthy();
        const p = await call('GET', `/api/citizens/${encodeURIComponent(v.body[0].owner)}`, undefined, auth);
        expect(p.body.vehicles.length).toBeGreaterThan(0);
        expect(p.body.licenses.length).toBeGreaterThan(0);
    });

    it('erkennt neue Ränge und Jobs als Vorschlag, Beförderungen automatisch', async () => {
        const conn = await mysql.createConnection({ ...DB, database: db });
        if (fw === 'esx') {
            await conn.query("INSERT INTO job_grades (job_name,grade,name,label,salary,skin_male,skin_female) VALUES ('police',5,'commissioner','Polizeidirektor',2000,'{}','{}')");
            await conn.query("INSERT INTO jobs VALUES ('fire','Feuerwehr',1)");
            await conn.query("INSERT INTO job_grades (job_name,grade,name,label,salary,skin_male,skin_female) VALUES ('fire',0,'ff','Feuerwehrmann',500,'{}','{}'),('fire',1,'lead','Wachleiter',900,'{}','{}')");
            await conn.query("UPDATE job_grades SET label = 'Polizeihauptmeister' WHERE job_name = 'police' AND grade = 2");
            await conn.query("UPDATE users SET job_grade = 2 WHERE identifier = 'char1:bbbb2222'");
        } else {
            // QBCore: Jobs kommen vollständig von der Resource
            t.ctx.fivem.jobs = [
                { name: 'police', label: 'Law Enforcement', source: 'fivem', grades: [{ grade: 0, name: 'recruit', label: 'Recruit' }, { grade: 1, name: 'officer', label: 'Officer' }, { grade: 2, name: 'sergeant', label: 'Sergeant' }, { grade: 4, name: 'chief', label: 'Chief' }] },
                { name: 'ambulance', label: 'EMS', source: 'fivem', grades: [{ grade: 1, name: 'paramedic', label: 'Paramedic' }] },
                { name: 'mechanic', label: 'Mechanic', source: 'fivem', grades: [{ grade: 4, name: 'owner', label: 'Owner' }] },
                { name: 'fire', label: 'Fire Department', source: 'fivem', grades: [{ grade: 0, name: 'ff', label: 'Firefighter' }, { grade: 1, name: 'lt', label: 'Lieutenant' }] },
            ];
            await conn.query(`UPDATE players SET job = JSON_SET(job, '$.grade.level', 2, '$.grade.name', 'Sergeant') WHERE citizenid = 'DEF67890'`);
        }
        await conn.end();

        const login = await call('POST', '/api/auth/login', { username: 'admin', password: 'geheim123' });
        const auth = { authorization: `Bearer ${login.body.token}` };
        const sync = (await call('POST', '/api/admin/sync', undefined, auth)).body;
        expect(sync.newJobs).toContain('fire');
        expect(sync.newRanks.some((r: any) => r.job === 'police')).toBe(true);
        expect(sync.gradeChanges).toBeGreaterThanOrEqual(1);
        if (fw === 'esx') expect(sync.renamedRanks[0]).toMatchObject({ to: 'Polizeihauptmeister' });

        // Doppelt abgleichen erzeugt keine doppelten Vorschläge
        const again = (await call('POST', '/api/admin/sync', undefined, auth)).body;
        expect(again.newJobs).toEqual([]);
        expect(again.newRanks).toEqual([]);

        const proposals = (await call('GET', '/api/proposals', undefined, auth)).body;
        const fire = proposals.find((p: any) => p.kind === 'faction.new' && p.payload.job === 'fire');
        expect(fire.payload.template).toBe('fire');
        await call('POST', `/api/proposals/${fire.id}`, { accept: true }, auth);
        const factions = (await call('GET', '/api/factions', undefined, auth)).body;
        expect(factions.some((f: any) => f.job === 'fire')).toBe(true);

        const rankProp = proposals.find((p: any) => p.kind === 'rank.new');
        await call('POST', `/api/proposals/${rankProp.id}`, { accept: false }, auth);
        const third = (await call('POST', '/api/admin/sync', undefined, auth)).body;
        expect(third.newRanks).toEqual([]); // abgelehnt -> nicht erneut vorschlagen
    });
});

void execFileSync;
