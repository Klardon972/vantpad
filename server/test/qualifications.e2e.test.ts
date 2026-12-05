/**
 * Qualifikationen: Anlegen mit Voraussetzungen, Antrag, Vergeben/Entziehen mit Begründung,
 * Prüfung mit automatischer (Auswahl) und manueller (Freitext) Bewertung, Ablauf und Verlauf.
 * Personen: Konstantin (police 4, Leitung), Lena (police 1), Jonas (ambulance 2).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_quals';
const LENA = 'char1:bbbb2222';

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

describe('Qualifikationen', () => {
    let boss: Record<string, string>;
    let lena: Record<string, string>;
    let jonas: Record<string, string>;
    let basic: number;
    let advanced: number;
    let exam: number;

    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-quals-'));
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
        boss = await ingame('aaaa1111');
        lena = await ingame('bbbb2222');
        jonas = await ingame('cccc3333');
    });
    afterAll(async () => {
        await app?.close();
        await ctx?.pool?.end();
    });

    it('nur die Verwaltung legt Qualifikationen an', async () => {
        expect((await call('POST', '/api/qualifications', { abbreviation: 'X', title: 'x' }, lena)).status).toBe(403);
        basic = (await call('POST', '/api/qualifications', { abbreviation: 'GL', title: 'Grundlehrgang', description: 'Basis', examMode: 'none' }, boss)).body.id;
        advanced = (await call('POST', '/api/qualifications', { abbreviation: 'FS', title: 'Führerschein Streife', examMode: 'request', requirements: [basic], validDays: 30 }, boss)).body.id;
        const list = (await call('GET', '/api/qualifications', undefined, lena)).body;
        expect(list.can).toEqual({ grant: false, manage: false });
        expect(list.items.map((q: any) => q.abbreviation)).toEqual(['FS', 'GL']);
        expect(list.items.find((q: any) => q.id === advanced).requirementsMet).toBe(false);
        // keine Kreise in den Voraussetzungen
        expect((await call('PUT', `/api/qualifications/${basic}`, { abbreviation: 'GL', title: 'Grundlehrgang', requirements: [advanced] }, boss)).status).toBe(400);
        // andere Fraktion sieht die Qualifikationen der Polizei nicht
        expect((await call('GET', `/api/qualifications/${basic}`, undefined, jonas)).status).toBe(404);
    });

    it('Antrag: Voraussetzungen werden geprüft, Annehmen ohne Prüfung vergibt direkt', async () => {
        const r = await call('POST', `/api/qualifications/${advanced}/request`, {}, lena);
        expect(r.status).toBe(409);
        expect(r.body.error).toContain('GL');
        expect((await call('POST', `/api/qualifications/${basic}/request`, { comment: 'Bitte' }, lena)).status).toBe(200);
        expect((await call('POST', `/api/qualifications/${basic}/request`, {}, lena)).status).toBe(409);
        const d = (await call('GET', `/api/qualifications/${basic}`, undefined, boss)).body;
        expect(d.requests).toHaveLength(1);
        expect((await call('POST', `/api/qualifications/${basic}/requests/${d.requests[0].id}/decide`, { accept: true }, lena)).status).toBe(403);
        const ok = await call('POST', `/api/qualifications/${basic}/requests/${d.requests[0].id}/decide`, { accept: true, comment: 'passt' }, boss);
        expect(ok.body.granted).toBe(true);
        const mine = (await call('GET', `/api/qualifications/${basic}`, undefined, lena)).body.mine;
        expect(mine.status).toBe('granted');
        expect(mine.expiresAt).toBeNull();
    });

    it('Ablehnen braucht eine Begründung; angenommener Antrag schaltet die Prüfung frei', async () => {
        await call('POST', `/api/qualifications/${advanced}/request`, {}, lena);
        const rid = (await call('GET', `/api/qualifications/${advanced}`, undefined, boss)).body.requests[0].id;
        expect((await call('POST', `/api/qualifications/${advanced}/requests/${rid}/decide`, { accept: false }, boss)).status).toBe(400);
        expect((await call('POST', `/api/qualifications/${advanced}/requests/${rid}/decide`, { accept: false, comment: 'erst Praxis' }, boss)).status).toBe(200);
        expect((await call('GET', `/api/qualifications/${advanced}`, undefined, lena)).body.myRequest.decisionComment).toBe('erst Praxis');
    });

    it('Vergeben und Entziehen von Hand mit Pflicht-Begründung und Ablaufdatum', async () => {
        expect((await call('POST', `/api/qualifications/${advanced}/grant`, { identifier: LENA, reason: 'x' }, boss)).status).toBe(400);
        expect((await call('POST', `/api/qualifications/${advanced}/grant`, { identifier: 'char1:cccc3333', reason: 'falsche Fraktion' }, boss)).status).toBe(404);
        expect((await call('POST', `/api/qualifications/${advanced}/grant`, { identifier: LENA, reason: 'Praxis bestanden' }, boss)).status).toBe(200);
        const p = (await call('GET', `/api/qualifications/person/${encodeURIComponent(LENA)}`, undefined, boss)).body.items;
        const fs = p.find((x: any) => x.abbreviation === 'FS');
        expect(fs.status).toBe('granted');
        const days = (new Date(fs.expiresAt).getTime() - Date.now()) / 86400000;
        expect(days).toBeGreaterThan(29);
        expect(days).toBeLessThan(31);
        expect((await call('POST', `/api/qualifications/${advanced}/revoke`, { identifier: LENA, reason: 'Unfall im Dienst' }, boss)).status).toBe(200);
        const d = (await call('GET', `/api/qualifications/${advanced}`, undefined, boss)).body;
        expect(d.results.find((r: any) => r.identifier === LENA).status).toBe('revoked');
        expect(d.activity.map((a: any) => a.action)).toEqual(expect.arrayContaining(['granted', 'revoked', 'request_denied']));
        // Ablauf: abgelaufene Qualifikation zählt als „expired“
        await call('POST', `/api/qualifications/${advanced}/grant`, { identifier: LENA, reason: 'erneut', expiresAt: '2020-01-01' }, boss);
        const again = (await call('GET', `/api/qualifications/${advanced}`, undefined, lena)).body.mine;
        expect(again.status).toBe('expired');
    });

    it('Prüfung: Auswahlfragen automatisch, Freitext von Hand bewertet', async () => {
        exam = (
            await call(
                'POST',
                '/api/qualifications',
                {
                    abbreviation: 'FUNK',
                    title: 'Funklehrgang',
                    examMode: 'direct',
                    passPercent: 60,
                    timeLimitMin: 15,
                    questions: [
                        { type: 'single', text: 'Kanal der Leitstelle?', options: ['1', '2', '3'], answer: 0, points: 2 },
                        { type: 'multi', text: 'Welche Codes gibt es?', options: ['10-4', '10-99', 'XY'], answer: [0, 1], points: 2 },
                        { type: 'yesno', text: 'Darf man privat funken?', answer: false, points: 1 },
                        { type: 'text', text: 'Beschreibe eine Lagemeldung.', answer: 'Wer, wo, was', points: 5 },
                    ],
                },
                boss,
            )
        ).body.id;
        // ungültige Frage wird abgelehnt
        expect((await call('POST', '/api/qualifications', { abbreviation: 'B', title: 'b', questions: [{ type: 'single', text: 'x', options: ['a'], answer: 0 }] }, boss)).status).toBe(400);

        const st = (await call('POST', `/api/qualifications/${exam}/exam/start`, {}, lena)).body;
        expect(st.questions).toHaveLength(4);
        expect(st.questions[0].answer).toBeUndefined(); // keine Lösungen in der Prüfung
        expect(st.deadline).toBeTruthy();
        const [q1, q2, q3, q4] = st.questions.map((q: any) => String(q.id));
        // Zweiter Start liefert dieselbe Prüfung
        expect((await call('POST', `/api/qualifications/${exam}/exam/start`, {}, lena)).body.attemptId).toBe(st.attemptId);
        const sub = (await call('POST', `/api/qualifications/${exam}/exam/submit`, { answers: { [q1]: 0, [q2]: [1, 0], [q3]: true, [q4]: 'Wer, wo, was passiert ist.' } }, lena)).body;
        expect(sub).toMatchObject({ status: 'grading', points: 4, maxPoints: 10 });
        expect((await call('POST', `/api/qualifications/${exam}/exam/start`, {}, lena)).status).toBe(409);

        const d = (await call('GET', `/api/qualifications/${exam}`, undefined, boss)).body;
        const att = d.attempts[0];
        expect(att.status).toBe('grading');
        const view = (await call('GET', `/api/qualifications/${exam}/attempts/${att.id}`, undefined, boss)).body;
        expect(view.can.grade).toBe(true);
        expect(view.grading[q3]).toBe(0);
        expect((await call('POST', `/api/qualifications/${exam}/attempts/${att.id}/grade`, { points: { [q4]: 3 } }, lena)).status).toBe(403);
        const g = (await call('POST', `/api/qualifications/${exam}/attempts/${att.id}/grade`, { points: { [q4]: 9 } }, boss)).body;
        // 4 + 5 (gedeckelt) = 9 von 10 → bestanden
        expect(g).toMatchObject({ status: 'passed', points: 9, maxPoints: 10, percent: 90 });
        const mine = (await call('GET', `/api/qualifications/${exam}`, undefined, lena)).body.mine;
        expect(mine.status).toBe('granted');
        expect(mine.score).toBe(90);
    });

    it('reine Auswahlprüfung wird sofort bewertet, Durchfallen vergibt nichts', async () => {
        const id = (
            await call('POST', '/api/qualifications', { abbreviation: 'ERST', title: 'Erste Hilfe', examMode: 'direct', passPercent: 100, questions: [{ type: 'yesno', text: 'Atmung prüfen?', answer: true, points: 1 }] }, boss)
        ).body.id;
        const st = (await call('POST', `/api/qualifications/${id}/exam/start`, {}, lena)).body;
        const r = (await call('POST', `/api/qualifications/${id}/exam/submit`, { answers: { [st.questions[0].id]: false } }, lena)).body;
        expect(r.status).toBe('failed');
        expect((await call('GET', `/api/qualifications/${id}`, undefined, lena)).body.mine).toBeNull();
        const own = (await call('GET', `/api/qualifications/${id}`, undefined, lena)).body.myAttempts[0];
        const v = (await call('GET', `/api/qualifications/${id}/attempts/${own.id}`, undefined, lena)).body;
        expect(v.questions[0].answer).toBe(true); // nach Abschluss mit Lösung
        expect(v.can.grade).toBe(false);
    });

    it('Löschen nur mit qualifications.manage', async () => {
        expect((await call('DELETE', `/api/qualifications/${basic}`, undefined, lena)).status).toBe(403);
        expect((await call('DELETE', `/api/qualifications/${basic}`, undefined, boss)).status).toBe(200);
        expect((await call('GET', '/api/qualifications', undefined, boss)).body.items.find((q: any) => q.id === advanced).requirements).toEqual([]);
    });
});
