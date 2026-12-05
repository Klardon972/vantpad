/**
 * Superuser-Modus: über Spielgruppen (pl, tl, ACE) freigeschaltet, ein- und ausschaltbar, als Fraktion/Rang handeln.
 * Personen: Lena (police 1, Gruppe pl), Jonas (ambulance 2, ohne Gruppe).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_superuser';

let app: any;
let ctx: any;
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}
const sv = () => ({ 'x-vantpad-token': ctx.config.serverToken });
async function ingame(hash: string, groups?: string[]) {
    const lt = await call('POST', '/api/fivem/login-token', { license: `license:${hash}`, identifier: `char1:${hash}`, groups }, sv());
    return { authorization: `Bearer ${(await call('POST', '/api/auth/ingame', { token: lt.body.token })).body.token}` };
}

describe('Superuser-Modus', () => {
    let admin: Record<string, string>;
    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-su-'));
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

    it('ohne passende Gruppe gibt es keinen Superuser-Modus', async () => {
        const jonas = await ingame('cccc3333', ['user']);
        const me = (await call('GET', '/api/auth/me', undefined, jonas)).body;
        expect(me.account.canSuperuser).toBe(false);
        expect((await call('POST', '/api/auth/superuser', { enabled: true }, jonas)).status).toBe(403);
    });

    it('Gruppe pl: startet aus, einschalten gibt alle Rechte, ausschalten nimmt sie wieder', async () => {
        const lena = await ingame('bbbb2222', ['pl']);
        let me = (await call('GET', '/api/auth/me', undefined, lena)).body;
        expect(me.account.canSuperuser).toBe(true);
        expect(me.account.superuser).toBe(false);
        const normal = me.perms.length;
        expect((await call('GET', '/api/admin/superuser-groups', undefined, lena)).status).toBe(403);

        expect((await call('POST', '/api/auth/superuser', { enabled: true }, lena)).status).toBe(200);
        me = (await call('GET', '/api/auth/me', undefined, lena)).body;
        expect(me.account.superuser).toBe(true);
        expect(me.perms.length).toBeGreaterThan(normal);
        expect(me.faction.job).toBe('police');
        expect((await call('GET', '/api/admin/superuser-groups', undefined, lena)).status).toBe(200);
        expect((await call('GET', '/api/factions', undefined, lena)).body.length).toBeGreaterThan(1);

        expect((await call('POST', '/api/auth/superuser', { enabled: false }, lena)).status).toBe(200);
        me = (await call('GET', '/api/auth/me', undefined, lena)).body;
        expect(me.account.superuser).toBe(false);
        expect(me.perms.length).toBe(normal);
    });

    it('als andere Fraktion handeln und einen Rang genau simulieren', async () => {
        const lena = await ingame('bbbb2222', ['tl']);
        const factions = (await call('GET', '/api/factions', undefined, admin)).body;
        const amb = factions.find((f: any) => f.job === 'ambulance');
        await call('POST', '/api/auth/superuser', { enabled: true, factionId: amb.id }, lena);
        let me = (await call('GET', '/api/auth/me', undefined, lena)).body;
        expect(me.faction.job).toBe('ambulance');
        expect(me.account.superadmin).toBe(true);

        await call('POST', '/api/auth/superuser', { enabled: true, factionId: amb.id, grade: 0 }, lena);
        me = (await call('GET', '/api/auth/me', undefined, lena)).body;
        expect(me.faction.job).toBe('ambulance');
        expect(me.rank.grade).toBe(0);
        // Rang-Sicht: keine Superuser-Abkürzungen, nur die Rechte des Rangs
        expect(me.account.superadmin).toBe(false);
        expect(me.perms).not.toContain('faction.ranks');
        expect((await call('GET', '/api/admin/superuser-groups', undefined, lena)).status).toBe(403);
        // Schalter und Fraktionswechsel bleiben erreichbar
        expect((await call('GET', '/api/factions', undefined, lena)).body.length).toBeGreaterThan(1);
        expect((await call('POST', '/api/auth/superuser', { enabled: false }, lena)).status).toBe(200);
    });

    it('Gruppen sind einstellbar; Änderungen wirken sofort und stehen im Protokoll', async () => {
        const r = await call('PUT', '/api/admin/superuser-groups', { groups: ['Projektleitung', 'pl'] }, admin);
        expect(r.body.groups).toEqual(['projektleitung', 'pl']);
        const lena = await ingame('bbbb2222', ['tl']);
        expect((await call('GET', '/api/auth/me', undefined, lena)).body.account.canSuperuser).toBe(false);
        // ACE vantpad.superuser berechtigt unabhängig von der Liste
        const lena2 = await ingame('bbbb2222', ['tl', 'ace:vantpad.superuser']);
        expect((await call('GET', '/api/auth/me', undefined, lena2)).body.account.canSuperuser).toBe(true);
        const [a] = await ctx.pool.query("SELECT action FROM vp_audit WHERE action LIKE 'superuser.%'");
        expect(a.map((x: any) => x.action)).toEqual(expect.arrayContaining(['superuser.on', 'superuser.off', 'superuser.groups']));
    });

    it('Gruppen kommen auch mit dem Spielerstand an', async () => {
        await call('PUT', '/api/admin/superuser-groups', { groups: ['pl'] }, admin);
        const p = { source: 3, license: 'license:cccc3333', identifier: 'char1:cccc3333', name: 'Jonas', job: 'ambulance', grade: 2, onDuty: true, x: 0, y: 0, z: 0, heading: 0, inVehicle: false, hidden: false, groups: ['pl'] };
        expect((await call('POST', '/api/fivem/players', { players: [p] }, sv())).status).toBe(200);
        const jonas = await ingame('cccc3333');
        expect((await call('GET', '/api/auth/me', undefined, jonas)).body.account.canSuperuser).toBe(true);
    });
});
