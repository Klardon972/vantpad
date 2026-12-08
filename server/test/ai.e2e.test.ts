/**
 * KI-Assistent: Einstellungen (Schlüssel bleibt geheim), nur Superuser, Vorschlag ohne Anlegen, Anlegen über die normalen Schnittstellen.
 * Der KI-Dienst ist ein lokaler Nachbau einer OpenAI-kompatiblen Schnittstelle.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingameToken } from './ingame-helper.js';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_ai';

let app: any;
let ctx: any;
let fake: Server;
let fakeUrl = '';
let lastRequest: any = null;
let reply = '';

async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}
const sv = () => ({ 'x-vantpad-token': ctx.config.serverToken });

const PLAN = {
    summary: 'Vorlage für einen Unfallbericht mit eigener Kategorie.',
    actions: [
        { type: 'template', title: 'Unfallbericht', category: 'Verkehr', contentTitle: 'Unfallbericht {{date}}', content: '## Unfall\n\nBeteiligte:\n{{#citizens}}- {{name}}\n{{/citizens}}', state: 'In Bearbeitung' },
        { type: 'category', name: 'Verkehr', color: '#3366ff' },
        { type: 'wiki', title: 'Leitfaden Verkehrsunfall', content: '## Ablauf\n\n1. Absichern' },
        { type: 'unbekannt', foo: 1 },
    ],
};

describe('KI-Assistent', () => {
    let admin: Record<string, string>;
    let cop: Record<string, string>;

    beforeAll(async () => {
        fake = createServer((req, res) => {
            let data = '';
            req.on('data', (c) => (data += c));
            req.on('end', () => {
                lastRequest = { url: req.url, auth: req.headers.authorization, body: JSON.parse(data || '{}') };
                if (req.headers.authorization !== 'Bearer sk-test-12345678') {
                    res.writeHead(401, { 'content-type': 'application/json' });
                    return res.end(JSON.stringify({ error: { message: 'invalid key' } }));
                }
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
            });
        });
        await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
        fakeUrl = `http://127.0.0.1:${(fake.address() as any).port}/v1`;

        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-ai-'));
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
        admin = { authorization: `Bearer ${(await call('POST', '/api/auth/login', { username: 'admin', password: 'geheim123' })).body.token}` };
        cop = { authorization: `Bearer ${await ingameToken(call, sv(), 'license:aaaa1111', 'char1:aaaa1111')}` };
    }, 120_000);
    afterAll(async () => {
        await app?.close();
        await ctx?.pool?.end();
        fake?.close();
    });

    it('nur Superuser dürfen den Assistenten nutzen', async () => {
        expect((await call('GET', '/api/ai/settings', undefined, cop)).status).toBe(403);
        expect((await call('POST', '/api/ai/plan', { prompt: 'Erstelle etwas' }, cop)).status).toBe(403);
        const s = await call('GET', '/api/ai/settings', undefined, admin);
        expect(s.status).toBe(200);
        expect(s.body).toMatchObject({ enabled: false, hasKey: false });
    });

    it('speichert Einstellungen, gibt den Schlüssel aber nie zurück', async () => {
        const r = await call('PUT', '/api/ai/settings', { enabled: true, provider: 'openai', baseUrl: fakeUrl, model: 'test-model', apiKey: 'sk-test-12345678' }, admin);
        expect(r.status).toBe(200);
        expect(JSON.stringify(r.body)).not.toContain('sk-test-12345678');
        expect(r.body).toMatchObject({ hasKey: true, keyHint: '…5678', model: 'test-model' });
        // Leeres Schlüsselfeld behält den Schlüssel
        const r2 = await call('PUT', '/api/ai/settings', { enabled: true, provider: 'openai', baseUrl: fakeUrl, model: 'test-model' }, admin);
        expect(r2.body.hasKey).toBe(true);
        expect((await call('PUT', '/api/ai/settings', { enabled: true, provider: 'openai', baseUrl: 'ftp://x', model: 'm' }, admin)).status).toBe(400);
    });

    it('Verbindungstest und verständlicher Fehler bei falschem Schlüssel', async () => {
        reply = 'OK';
        const ok = await call('POST', '/api/ai/test', {}, admin);
        expect(ok.status).toBe(200);
        expect(ok.body.reply).toBe('OK');
        const bad = await call('POST', '/api/ai/test', { provider: 'openai', baseUrl: fakeUrl, model: 'test-model', apiKey: 'falsch' }, admin);
        expect(bad.status).toBe(502);
        expect(bad.body.error).toContain('API-Schlüssel');
    });

    it('Vorschlag: legt nichts an, verwirft ungültige Aktionen', async () => {
        reply = 'Gern, hier der Vorschlag:\n```json\n' + JSON.stringify(PLAN) + '\n```';
        const before = (await call('GET', '/api/documents/templates', undefined, admin)).body.length;
        const r = await call('POST', '/api/ai/plan', { prompt: 'Erstelle eine Vorlage für Unfallberichte' }, admin);
        expect(r.status).toBe(200);
        expect(r.body.actions.map((a: any) => a.type)).toEqual(['template', 'category', 'wiki']);
        expect(r.body.rejected).toBe(1);
        expect(lastRequest.body.model).toBe('test-model');
        expect(lastRequest.body.messages[0].content).toContain('{{citizen.name}}');
        expect(lastRequest.body.messages[1].content).toBe('Erstelle eine Vorlage für Unfallberichte');
        expect((await call('GET', '/api/documents/templates', undefined, admin)).body.length).toBe(before);
    });

    it('unbrauchbare Antwort → verständlicher Fehler', async () => {
        reply = 'Das kann ich leider nicht.';
        const r = await call('POST', '/api/ai/plan', { prompt: 'Mach was' }, admin);
        expect(r.status).toBe(502);
        expect(r.body.error).toContain('KI');
    });

    it('Anlegen: Kategorie zuerst, Vorlage nutzt sie, Wiki-Seite als Entwurf', async () => {
        const factions = (await call('GET', '/api/factions', undefined, admin)).body;
        const police = factions.find((f: any) => f.job === 'police');
        const r = await call('POST', '/api/ai/apply', { actions: PLAN.actions.slice(0, 3), factionId: police.id }, admin);
        expect(r.status).toBe(200);
        expect(r.body.results.every((x: any) => x.ok)).toBe(true);
        expect(r.body.results[0].type).toBe('category');
        const tpl = (await call('GET', '/api/documents/templates', undefined, admin)).body.find((t: any) => t.title === 'Unfallbericht');
        const cat = (await call('GET', '/api/documents/categories', undefined, admin)).body.find((c: any) => c.name === 'Verkehr');
        expect(tpl.categoryId).toBe(cat.id);
        expect(tpl.factionId).toBe(police.id);
        // Polizist der Fraktion sieht die Vorlage
        expect((await call('GET', '/api/documents/templates', undefined, cop)).body.some((t: any) => t.title === 'Unfallbericht')).toBe(true);
        const wikiId = r.body.results.find((x: any) => x.type === 'wiki').id;
        expect((await call('GET', `/api/wiki/pages/${wikiId}`, undefined, admin)).body.title).toBe('Leitfaden Verkehrsunfall');
        // Nochmal anlegen: Kategorie wird wiederverwendet, nicht doppelt
        await call('POST', '/api/ai/apply', { actions: [PLAN.actions[1]], factionId: police.id }, admin);
        expect((await call('GET', '/api/documents/categories', undefined, admin)).body.filter((c: any) => c.name === 'Verkehr')).toHaveLength(1);
        expect((await call('POST', '/api/ai/apply', { actions: PLAN.actions.slice(0, 1) }, cop)).status).toBe(403);
    });
});
