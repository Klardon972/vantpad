/**
 * Fahrzeugmodelle: ESX-Hash → echtes Modell (Grundspiel aus vehicles.json), Zusatzfahrzeuge aus dem Spiel gelernt,
 * unbekannte Hashes als „Unbekanntes Modell“ und Nachfrage an die Resource.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { joaat, parseHash, resolveModelSync } from '../src/core/vehicles.js';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_vehicles';
const ADDON = joaat('vp_testcar'); // nicht im Grundspiel

let app: any;
let ctx: any;
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}
const sv = () => ({ 'x-vantpad-token': ctx.config.serverToken });

describe('Fahrzeugmodelle', () => {
    let admin: Record<string, string>;
    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.query(
            `INSERT INTO owned_vehicles (owner, plate, vehicle, type) VALUES
             ('char1:aaaa1111', 'ADD 1', '{"model":${ADDON | 0}}', 'car'),
             ('char1:aaaa1111', 'ADR 1', '{"model":${joaat('adder')}}', 'car')`,
        );
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-veh-'));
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

    it('Hash wird zum Grundspiel-Modell aufgelöst (vorzeichenbehaftet und -los, Name)', () => {
        expect(joaat('adder')).toBe(3078201489);
        expect(parseHash('-1216765807')).toBe(3078201489);
        for (const m of ['-1216765807', '3078201489', 'adder', 'ADDER']) {
            const r = resolveModelSync(m);
            expect(r).toMatchObject({ name: 'adder', label: 'Adder', manufacturer: 'Truffade', className: 'Supersportwagen', known: true });
            expect(r.image).toBe('https://docs.fivem.net/vehicles/adder.webp');
        }
        // Polizeiwagen aus den Testdaten
        expect(resolveModelSync('-1973172295').known).toBe(true);
    });

    it('Suche und Fahrzeugakte liefern das Modell; unbekannter Hash bleibt erkennbar', async () => {
        const list = (await call('GET', '/api/vehicles?q=AD', undefined, admin)).body;
        const adr = list.find((v: any) => v.plate === 'ADR 1');
        expect(adr.modelInfo.label).toBe('Adder');
        const add = list.find((v: any) => v.plate === 'ADD 1');
        expect(add.modelInfo.known).toBe(false);
        expect(add.modelInfo.label).toContain(String(ADDON | 0));
        const det = (await call('GET', '/api/vehicles/ADR%201', undefined, admin)).body;
        expect(det.vehicle.modelInfo.image).toContain('adder.webp');
        const cit = (await call('GET', '/api/citizens/char1%3Aaaaa1111', undefined, admin)).body;
        expect(cit.vehicles.find((v: any) => v.plate === 'ADR 1').modelInfo.label).toBe('Adder');
    });

    it('Unbekannter Hash wird im Spiel nachgefragt und danach gelernt', async () => {
        const p = { source: 1, license: 'license:aaaa1111', identifier: 'char1:aaaa1111', name: 'K', job: 'police', grade: 4, onDuty: true, x: 0, y: 0, z: 0, heading: 0, inVehicle: false, hidden: false };
        const r = (await call('POST', '/api/fivem/players', { players: [p] }, sv())).body;
        const cmd = r.commands.find((c: any) => c.type === 'resolveModels');
        expect(cmd.identifier).toBe('char1:aaaa1111');
        expect(cmd.hashes).toContain(ADDON);
        // nicht sofort erneut fragen
        const r2 = (await call('POST', '/api/fivem/players', { players: [p] }, sv())).body;
        expect(r2.commands.some((c: any) => c.type === 'resolveModels')).toBe(false);
        // Antwort aus dem Spiel (ohne Token abgelehnt)
        const models = [{ hash: ADDON | 0, name: 'VP_TESTCAR', label: 'Streifenwagen BW', manufacturer: 'Vapid', classId: 18 }];
        expect((await call('POST', '/api/fivem/vehicle-models', { models })).status).toBe(401);
        expect((await call('POST', '/api/fivem/vehicle-models', { models }, sv())).body.learned).toBe(1);
        const list = (await call('GET', '/api/vehicles?q=ADD', undefined, admin)).body;
        expect(list[0].modelInfo).toMatchObject({ name: 'vp_testcar', label: 'Streifenwagen BW', manufacturer: 'Vapid', className: 'Einsatzfahrzeug', known: true, image: null });
    });
});
