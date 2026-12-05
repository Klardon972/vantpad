/**
 * Patientenakten: Suche, Behandlungen, dauerhafte Angaben + Blutgruppe, vertrauliche Vermerke, Rechte.
 * Personen: Jonas (ambulance 2 = Leitung), Paul (ambulance 0, ohne vertrauliche Vermerke), Lena (police 1, kein Modul),
 * Patient: Tim (char1:eeee5555).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_patients';
const TIM = 'char1:eeee5555';

let app: any;
let ctx: any;
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}
const sv = () => ({ 'x-vantpad-token': ctx.config.serverToken });
async function ingame(hash: string) {
    const lt = await call('POST', '/api/fivem/login-token', { license: `license:${hash}`, identifier: `char1:${hash}` }, sv());
    return { authorization: `Bearer ${(await call('POST', '/api/auth/ingame', { token: lt.body.token })).body.token}` };
}

describe('Patientenakten', () => {
    let jonas: Record<string, string>;
    let paul: Record<string, string>;
    let lena: Record<string, string>;
    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.query(
            `INSERT INTO users (identifier,\`group\`,job,job_grade,firstname,lastname,dateofbirth,sex,height,phone_number) VALUES ('char1:gggg7777','user','ambulance',0,'Paul','Richter','1999-03-03','m',180,'555-0107')`,
        );
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-pat-'));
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
        jonas = await ingame('cccc3333');
        paul = await ingame('gggg7777');
        lena = await ingame('bbbb2222');
    });
    afterAll(async () => {
        await app?.close();
        await ctx?.pool?.end();
    });

    it('Rechte: Rettungsdienst darf, Polizei ohne Modul nicht', async () => {
        const me = (await call('GET', '/api/auth/me', undefined, paul)).body;
        expect(me.perms).toContain('patients.view');
        expect(me.perms).toContain('patients.edit');
        expect(me.perms).not.toContain('patients.confidential');
        expect((await call('GET', '/api/auth/me', undefined, jonas)).body.perms).toContain('patients.confidential');
        expect((await call('GET', `/api/patients?q=Krause`, undefined, lena)).status).toBe(403);
        expect((await call('GET', `/api/patients/${TIM}`, undefined, lena)).status).toBe(403);
    });

    it('Suche nach Name und Bürgernummer', async () => {
        const r = await call('GET', '/api/patients?q=Krause', undefined, paul);
        expect(r.status).toBe(200);
        const tim = r.body.patients.find((p: any) => p.identifier === TIM);
        expect(tim).toBeTruthy();
        expect(tim.number).toMatch(/^Stb-\d+$/);
        const byNo = await call('GET', `/api/patients?q=${encodeURIComponent(tim.number)}`, undefined, paul);
        expect(byNo.body.patients.map((p: any) => p.identifier)).toEqual([TIM]);
    });

    it('Behandlung eintragen, Angaben und Blutgruppe speichern', async () => {
        const t = await call(
            'POST',
            `/api/patients/${TIM}/treatments`,
            { reason: 'Verkehrsunfall', postal: '8123', findings: 'Prellung linker Arm', measures: 'Kühlung, Verband', medication: 'Ibuprofen 400', severity: 'moderate', transport: 'hospital' },
            paul,
        );
        expect(t.status).toBe(200);
        expect((await call('POST', `/api/patients/${TIM}/treatments`, { reason: 'x' }, paul)).status).toBe(400);

        const info = await call('PUT', `/api/patients/${TIM}/info`, { allergies: 'Penicillin', conditions: 'Asthma', medication: '', emergencyContact: '', bloodType: 'AB-' }, paul);
        expect(info.status).toBe(200);

        const rec = (await call('GET', `/api/patients/${TIM}`, undefined, paul)).body;
        expect(rec.citizen.name).toBe('Tim Krause');
        expect(rec.bloodType).toBe('AB-');
        expect(rec.info.allergies).toBe('Penicillin');
        expect(rec.info.conditions).toBe('Asthma');
        expect(rec.treatments).toHaveLength(1);
        expect(rec.treatments[0]).toMatchObject({ reason: 'Verkehrsunfall', transport: 'hospital', severity: 'moderate', staffName: 'Paul Richter', postal: '8123' });
        expect(rec.notes).toBeNull();
        expect(rec.canConfidential).toBe(false);

        // Blutgruppe ist auch in der Bürgerakte sichtbar
        const [rows] = await ctx.pool.query('SELECT blood_type FROM vp_citizen_props WHERE identifier = ?', [TIM]);
        expect(rows[0].blood_type).toBe('AB-');

        const recent = (await call('GET', '/api/patients/recent', undefined, jonas)).body.treatments;
        expect(recent[0]).toMatchObject({ patientName: 'Tim Krause', reason: 'Verkehrsunfall' });
        expect((await call('GET', '/api/patients/recent?mine=1', undefined, jonas)).body.treatments).toHaveLength(0);
    });

    it('vertrauliche Vermerke nur mit Recht', async () => {
        expect((await call('POST', `/api/patients/${TIM}/notes`, { content: 'Geheim' }, paul)).status).toBe(403);
        const n = await call('POST', `/api/patients/${TIM}/notes`, { content: 'Verdacht auf Medikamentenmissbrauch' }, jonas);
        expect(n.status).toBe(200);
        const rec = (await call('GET', `/api/patients/${TIM}`, undefined, jonas)).body;
        expect(rec.notes.map((x: any) => x.content)).toEqual(['Verdacht auf Medikamentenmissbrauch']);
        expect((await call('GET', `/api/patients/${TIM}`, undefined, paul)).body.notes).toBeNull();
        expect((await call('DELETE', `/api/patients/notes/${n.body.id}`, undefined, paul)).status).toBe(403);
        expect((await call('DELETE', `/api/patients/notes/${n.body.id}`, undefined, jonas)).status).toBe(200);
        expect((await call('GET', `/api/patients/${TIM}`, undefined, jonas)).body.notes).toHaveLength(0);
    });

    it('Behandlungen ändern/löschen: eigene oder Leitung', async () => {
        const mine = await call('POST', `/api/patients/${TIM}/treatments`, { reason: 'Schnittwunde Hand' }, jonas);
        expect((await call('DELETE', `/api/patients/treatments/${mine.body.id}`, undefined, paul)).status).toBe(403);
        expect((await call('PUT', `/api/patients/treatments/${mine.body.id}`, { reason: 'Schnittwunde rechte Hand', severity: 'minor' }, jonas)).status).toBe(200);
        const rec = (await call('GET', `/api/patients/${TIM}`, undefined, jonas)).body;
        expect(rec.treatments.map((t: any) => t.reason)).toContain('Schnittwunde rechte Hand');
        expect((await call('DELETE', `/api/patients/treatments/${mine.body.id}`, undefined, jonas)).status).toBe(200);
        expect((await call('GET', `/api/patients/${TIM}`, undefined, jonas)).body.treatments).toHaveLength(1);
        const [a] = await ctx.pool.query(`SELECT COUNT(*) AS n FROM vp_audit WHERE action LIKE 'patient.%'`);
        expect(Number(a[0].n)).toBeGreaterThanOrEqual(5);
    });
});
