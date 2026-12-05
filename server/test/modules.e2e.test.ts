/**
 * Module nachträglich einschalten: Ränge bekommen die Rechte dafür, sonst bleibt der Bereich unsichtbar.
 * Alte Fraktionen mit unpassender Vorlage (Bundeswehr als „Regierung“) werden beim Abgleich auf die Militär-Vorlage gehoben.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_modules';

let app: any;
let ctx: any;
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}
const permsOf = async (factionId: number, grade: number) => {
    const [r] = await ctx.pool.query(
        'SELECT rp.perm FROM vp_rank_permissions rp JOIN vp_ranks k ON k.id = rp.rank_id WHERE k.faction_id = ? AND k.grade = ?',
        [factionId, grade],
    );
    return r.map((x: any) => x.perm as string);
};

describe('Module nachrüsten', () => {
    let admin: Record<string, string>;
    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.query(`INSERT INTO jobs VALUES ('army','Bundeswehr',1);
            INSERT INTO job_grades (job_name,grade,name,label,salary,skin_male,skin_female) VALUES
            ('army',0,'soldat','Soldat',500,'{}','{}'),('army',1,'offizier','Offizier',800,'{}','{}'),('army',2,'boss','Generalinspekteur',1500,'{}','{}');`);
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-mod-'));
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
        // Bundeswehr so anlegen, wie es die alte Version tat: Vorlage „Regierung“ ohne Fahrzeuge/Leitstelle/Karte
        const army = sug.find((x: any) => x.job === 'army');
        expect(army.template).toBe('military');
        army.template = 'government';
        army.modules = ['citizens', 'documents', 'staff', 'timeclock', 'calendar', 'mail', 'laws'];
        await call('POST', '/api/setup/factions', { factions: [...sug.filter((x: any) => x.recommended && x.job !== 'army'), army] }, s);
        await call('POST', '/api/setup/admin', { username: 'admin', password: 'geheim123' }, s);
        const fin = await call('POST', '/api/setup/finish', {}, s);
        admin = { authorization: `Bearer ${fin.body.token}` };
    });
    afterAll(async () => {
        await app?.close();
        await ctx?.pool?.end();
    });

    it('Modul einschalten vergibt die Rechte dafür an die Ränge', async () => {
        const [[pd]] = await ctx.pool.query("SELECT id, modules FROM vp_factions WHERE job = 'police'");
        const mods = (typeof pd.modules === 'string' ? JSON.parse(pd.modules) : pd.modules).filter((m: string) => m !== 'wiki');
        await call('PATCH', `/api/factions/${pd.id}`, { modules: mods }, admin);
        await ctx.pool.query("DELETE rp FROM vp_rank_permissions rp JOIN vp_ranks k ON k.id = rp.rank_id WHERE k.faction_id = ? AND rp.perm LIKE 'wiki.%'", [pd.id]);
        expect(await permsOf(pd.id, 0)).not.toContain('wiki.view');
        expect((await call('PATCH', `/api/factions/${pd.id}`, { modules: [...mods, 'wiki'] }, admin)).status).toBe(200);
        expect(await permsOf(pd.id, 0)).toContain('wiki.view');
        expect(await permsOf(pd.id, 4)).toEqual(expect.arrayContaining(['wiki.view', 'wiki.edit']));
    });

    it('Bundeswehr wird beim Abgleich auf die Militär-Vorlage gehoben und sieht Fahrzeuge, Leitstelle, Karte', async () => {
        // Zustand wie nach dem Einrichten mit der alten Version herstellen (die Einrichtung gleicht bereits ab)
        const [[before]] = await ctx.pool.query("SELECT id FROM vp_factions WHERE job = 'army'");
        await ctx.pool.query(
            `UPDATE vp_factions SET template = 'government', modules = '["citizens","documents","staff","timeclock","calendar","mail","laws"]' WHERE id = ?`,
            [before.id],
        );
        await ctx.pool.query(
            "DELETE rp FROM vp_rank_permissions rp JOIN vp_ranks k ON k.id = rp.rank_id WHERE k.faction_id = ? AND SUBSTRING_INDEX(rp.perm, '.', 1) IN ('vehicles','dispatch','livemap')",
            [before.id],
        );
        expect(await permsOf(before.id, 2)).not.toContain('dispatch.view');
        expect((await call('POST', '/api/admin/sync', {}, admin)).status).toBe(200);
        const [[after]] = await ctx.pool.query("SELECT template, modules FROM vp_factions WHERE job = 'army'");
        const mods = typeof after.modules === 'string' ? JSON.parse(after.modules) : after.modules;
        expect(after.template).toBe('military');
        expect(mods).toEqual(expect.arrayContaining(['vehicles', 'dispatch', 'livemap', 'citizens', 'documents']));
        const boss = await permsOf(before.id, 2);
        expect(boss).toEqual(expect.arrayContaining(['vehicles.view', 'dispatch.view', 'livemap.view']));
        // Bestehende Rechte bleiben erhalten
        expect(boss).toContain('citizens.view');
    });
});
