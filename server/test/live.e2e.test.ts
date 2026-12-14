/**
 * Live-Hinweise (Server-Sent Events): Ticket statt Token in der Adresse, Hinweise nach Änderungen,
 * persönliche Benachrichtigungen nur an die betroffene Person.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_live';

let app: any;
let ctx: any;
let base = '';
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}

/** Echte HTTP-Verbindung (inject kann keine offenen Streams), sammelt Ereignisse. */
async function open(ticket: string) {
    const ac = new AbortController();
    const res = await fetch(`${base}/api/live?ticket=${ticket}`, { signal: ac.signal });
    const events: any[] = [];
    let buf = '';
    const reader = res.body!.getReader();
    (async () => {
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                buf += new TextDecoder().decode(value);
                let i;
                while ((i = buf.indexOf('\n\n')) >= 0) {
                    const block = buf.slice(0, i);
                    buf = buf.slice(i + 2);
                    const ev = /^event: (.+)$/m.exec(block)?.[1];
                    const data = /^data: (.+)$/m.exec(block)?.[1];
                    if (ev) events.push({ ev, data: data ? JSON.parse(data) : null });
                }
            }
        } catch {}
    })();
    return { res, events, close: () => ac.abort() };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Live-Hinweise', () => {
    let admin: Record<string, string>;
    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-live-'));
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
        await app.listen({ port: 0, host: '127.0.0.1' });
        base = `http://127.0.0.1:${app.server.address().port}`;
    });
    afterAll(async () => {
        await app?.close();
        await ctx?.pool?.end();
    });

    it('nur mit gültigem Einmal-Ticket, nicht mit Token in der Adresse', async () => {
        expect((await call('POST', '/api/live/ticket')).status).toBe(401);
        expect((await fetch(`${base}/api/live`)).status).toBe(401);
        expect((await fetch(`${base}/api/live?token=${admin.authorization.slice(7)}`)).status).toBe(401);
        const { ticket } = (await call('POST', '/api/live/ticket', {}, admin)).body;
        const c = await open(ticket);
        expect(c.res.status).toBe(200);
        expect(c.res.headers.get('content-type')).toContain('text/event-stream');
        expect(c.res.headers.get('x-accel-buffering')).toBe('no');
        c.close();
        // Ticket ist verbraucht
        expect((await fetch(`${base}/api/live?ticket=${ticket}`)).status).toBe(401);
    });

    it('meldet Änderungen an der Leitstelle und aus dem Spiel', async () => {
        const c = await open((await call('POST', '/api/live/ticket', {}, admin)).body.ticket);
        await wait(150);
        expect(c.events[0]?.ev).toBe('hello');
        const facs = (await call('GET', '/api/dispatch/targets', undefined, admin)).body;
        const pol = facs.find((f: any) => f.job === 'police');
        const r = await call('POST', `/api/dispatch/dispatches?faction=${pol.id}`, { message: 'Test-Einsatz', targets: [pol.id], postal: null }, admin);
        expect(r.status).toBeLessThan(300);
        await call('POST', '/api/fivem/players', { players: [] }, { 'x-vantpad-token': ctx.config.serverToken });
        await wait(600);
        const topics = c.events.filter((e) => e.ev === 'change').flatMap((e) => e.data.topics);
        expect(topics).toEqual(expect.arrayContaining(['dispatch', 'players']));
        // fehlgeschlagene Änderung meldet nichts
        const before = c.events.length;
        await call('POST', `/api/dispatch/dispatches?faction=${pol.id}`, { message: '' }, admin);
        await wait(400);
        expect(c.events.length).toBe(before);
        c.close();
    });

    it('persönliche Benachrichtigungen nur an die betroffene Person', async () => {
        const { publish } = await import('../src/core/live.js');
        const c = await open((await call('POST', '/api/live/ticket', {}, admin)).body.ticket);
        await wait(150);
        publish('notifications', 'char1:jemand-anderes');
        await wait(400);
        expect(c.events.filter((e) => e.ev === 'change')).toEqual([]);
        publish('notifications');
        await wait(400);
        expect(c.events.filter((e) => e.ev === 'change').flatMap((e) => e.data.topics)).toEqual(['notifications']);
        c.close();
    });
});
