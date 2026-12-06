/**
 * Konten: /vantpad im Spiel gibt einen Registrierungstoken bzw. den Benutzernamen, Registrierung im Browser,
 * Anmeldung mit Benutzername + Passwort, mehrere Charaktere mit eigenen Rechten, Passwort vergessen per neuem Token.
 * Konstantin (license aaaa1111) bekommt einen zweiten Charakter beim Rettungsdienst.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_accounts';

let app: any;
let ctx: any;
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers, remoteAddress: `10.0.0.${Math.floor(Math.random() * 250)}` });
    return { status: res.statusCode as number, body: res.json() as any };
}
const sv = () => ({ 'x-vantpad-token': ctx.config.serverToken });
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

describe('Konten', () => {
    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        // Zweiter Charakter desselben Spielers beim Rettungsdienst
        await conn.query(
            "INSERT INTO users (identifier, firstname, lastname, job, job_grade, dateofbirth, sex) VALUES ('char2:aaaa1111', 'Kai', 'Berger', 'ambulance', 1, '1992-01-01', 'm')",
        );
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-acc-'));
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
    });
    afterAll(async () => {
        await app?.close();
        await ctx?.pool?.end();
    });

    let regToken = '';
    let web = '';

    it('/vantpad ohne Konto gibt einen Registrierungstoken, ein neuer ersetzt den alten', async () => {
        expect((await call('POST', '/api/fivem/account', { license: 'license:aaaa1111' })).status).toBe(401);
        const a = await call('POST', '/api/fivem/account', { license: 'license:aaaa1111' }, sv());
        expect(a.status).toBe(200);
        expect(a.body).toMatchObject({ registered: false, minutes: 30 });
        expect(a.body.token).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
        const b = await call('POST', '/api/fivem/account', { license: 'license:aaaa1111' }, sv());
        expect(b.body.token).not.toBe(a.body.token);
        // Alter Token gilt nicht mehr
        const old = await call('POST', '/api/auth/register', { token: a.body.token, username: 'konsti', password: 'sicher123' });
        expect(old.status).toBe(400);
        regToken = b.body.token;
        // Nur der Hash liegt in der Datenbank
        const [rows] = await ctx.pool.query('SELECT token_hash FROM vp_account_tokens');
        expect(JSON.stringify(rows)).not.toContain(regToken.replace(/-/g, ''));
    });

    it('Registrieren prüft Benutzername und Passwort, verbraucht den Token erst bei Erfolg', async () => {
        expect((await call('POST', '/api/auth/register', { token: regToken, username: 'ko', password: 'sicher123' })).status).toBe(400);
        expect((await call('POST', '/api/auth/register', { token: regToken, username: 'konsti', password: 'kurz' })).status).toBe(400);
        expect((await call('POST', '/api/auth/register', { token: regToken, username: 'admin', password: 'sicher123' })).status).toBe(409);
        // Token klein und ohne Bindestriche geht auch
        const r = await call('POST', '/api/auth/register', { token: regToken.toLowerCase().replace(/-/g, ''), username: 'konsti', password: 'sicher123' });
        expect(r.status).toBe(200);
        expect(r.body.username).toBe('konsti');
        web = r.body.token;
        // Token ist verbraucht
        expect((await call('POST', '/api/auth/register', { token: regToken, username: 'konsti2', password: 'sicher123' })).status).toBe(400);
    });

    it('/vantpad zeigt danach den Benutzernamen', async () => {
        const a = await call('POST', '/api/fivem/account', { license: 'license:aaaa1111' }, sv());
        expect(a.body).toMatchObject({ registered: true, username: 'konsti' });
        expect(a.body.token).toBeUndefined();
    });

    it('mehrere Charaktere: Auswahl mit Fraktion und Rang, Rechte je Charakter', async () => {
        const me = (await call('GET', '/api/auth/me', undefined, bearer(web))).body;
        expect(me.citizen).toBeNull(); // zwei Charaktere → noch keiner gewählt
        const chars = me.characters.map((c: any) => [c.firstname, c.faction?.label, c.rank]);
        expect(chars).toEqual(
            expect.arrayContaining([
                ['Konstantin', expect.any(String), expect.any(String)],
                ['Kai', expect.any(String), expect.any(String)],
            ]),
        );
        // Fremden Charakter wählen geht nicht
        expect((await call('POST', '/api/auth/character', { identifier: 'char1:bbbb2222' }, bearer(web))).status).toBe(403);
        // Polizei-Charakter: Polizei-Rechte
        expect((await call('POST', '/api/auth/character', { identifier: 'char1:aaaa1111' }, bearer(web))).status).toBe(200);
        const pol = (await call('GET', '/api/auth/me', undefined, bearer(web))).body;
        expect(pol.faction.job).toBe('police');
        expect(pol.perms.length).toBeGreaterThan(0);
        // Rettungsdienst-Charakter: andere Fraktion, niedrigerer Rang
        expect((await call('POST', '/api/auth/character', { identifier: 'char2:aaaa1111' }, bearer(web))).status).toBe(200);
        const amb = (await call('GET', '/api/auth/me', undefined, bearer(web))).body;
        expect(amb.faction.job).toBe('ambulance');
        expect(amb.rank.grade).toBe(1);
        expect(amb.perms).not.toEqual(pol.perms);
    });

    it('Anmelden mit Benutzername und Passwort startet mit dem zuletzt gewählten Charakter', async () => {
        expect((await call('POST', '/api/auth/login', { username: 'konsti', password: 'falsch123' })).status).toBe(401);
        const l = await call('POST', '/api/auth/login', { username: 'konsti', password: 'sicher123' });
        expect(l.status).toBe(200);
        const me = (await call('GET', '/api/auth/me', undefined, bearer(l.body.token))).body;
        expect(me.citizen.identifier).toBe('char2:aaaa1111');
    });

    it('Passwort vergessen: neuer Token aus /vantpad, neues Passwort, alte Web-Sitzungen enden', async () => {
        const a = await call('POST', '/api/fivem/account', { license: 'license:aaaa1111', action: 'reset' }, sv());
        expect(a.body).toMatchObject({ registered: true, username: 'konsti' });
        expect(a.body.token).toMatch(/^[A-Z2-9]{4}-/);
        // Registrierungs-Endpunkt nimmt den Reset-Token nicht
        expect((await call('POST', '/api/auth/register', { token: a.body.token, username: 'x-user', password: 'sicher123' })).status).toBe(400);
        expect((await call('POST', '/api/auth/reset-password', { token: a.body.token, password: 'kurz' })).status).toBe(400);
        const r = await call('POST', '/api/auth/reset-password', { token: a.body.token, password: 'neuesPasswort1' });
        expect(r.status).toBe(200);
        expect(r.body.username).toBe('konsti');
        expect((await call('GET', '/api/auth/me', undefined, bearer(web))).status).toBe(401);
        expect((await call('POST', '/api/auth/login', { username: 'konsti', password: 'sicher123' })).status).toBe(401);
        expect((await call('POST', '/api/auth/login', { username: 'konsti', password: 'neuesPasswort1' })).status).toBe(200);
        // Token nur einmal
        expect((await call('POST', '/api/auth/reset-password', { token: a.body.token, password: 'nochmal123' })).status).toBe(400);
    });

    it('Reset ohne Registrierung gibt nur einen Registrierungstoken', async () => {
        const a = await call('POST', '/api/fivem/account', { license: 'license:bbbb2222', action: 'reset' }, sv());
        expect(a.body.registered).toBe(false);
        expect((await call('POST', '/api/auth/reset-password', { token: a.body.token, password: 'sicher123' })).status).toBe(400);
    });

    it('Spieler mit nur einem Charakter ist nach dem Registrieren gleich angemeldet', async () => {
        const a = await call('POST', '/api/fivem/account', { license: 'license:bbbb2222' }, sv());
        const r = await call('POST', '/api/auth/register', { token: a.body.token, username: 'lena.h', password: 'sicher123' });
        expect(r.status).toBe(200);
        const me = (await call('GET', '/api/auth/me', undefined, bearer(r.body.token))).body;
        expect(me.citizen.identifier).toBe('char1:bbbb2222');
    });
});
