/**
 * Aufträge: Anlegen mit Positionen, Board/Filter, Statuswechsel, Zuweisung, Kommentare/Verlauf, Umsatz, Rechte.
 * Personen: Mia (mechanic 0 = Azubi), Max (mechanic 2 = Meister), Lena (police 1, kein Modul), Kunde Tim (char1:eeee5555).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_orders';
const TIM = 'char1:eeee5555';
const MIA = 'char1:dddd4444';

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

describe('Aufträge', () => {
    let mia: Record<string, string>;
    let max: Record<string, string>;
    let lena: Record<string, string>;
    let orderId: number;
    beforeAll(async () => {
        const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
        await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
        await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
        await conn.query(
            `INSERT INTO users (identifier,\`group\`,job,job_grade,firstname,lastname,dateofbirth,sex,height,phone_number) VALUES ('char1:hhhh8888','user','mechanic',2,'Max','Brandt','1984-07-07','m',186,'555-0108')`,
        );
        await conn.end();
        const dir = mkdtempSync(join(tmpdir(), 'vantpad-ord-'));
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
        mia = await ingame('dddd4444');
        max = await ingame('hhhh8888');
        lena = await ingame('bbbb2222');
    });
    afterAll(async () => {
        await app?.close();
        await ctx?.pool?.end();
    });

    it('Rechte: Azubi darf anlegen, Meister verwalten, Polizei nichts', async () => {
        const p = (await call('GET', '/api/auth/me', undefined, mia)).body.perms;
        expect(p).toEqual(expect.arrayContaining(['orders.view', 'orders.edit']));
        expect(p).not.toContain('orders.manage');
        expect((await call('GET', '/api/auth/me', undefined, max)).body.perms).toContain('orders.manage');
        expect((await call('GET', '/api/orders', undefined, lena)).status).toBe(403);
        expect((await call('GET', '/api/orders/stats', undefined, mia)).status).toBe(403);
    });

    it('Auftrag mit Kunde, Fahrzeug und Positionen anlegen; Summe wird berechnet', async () => {
        const r = await call(
            'POST',
            '/api/orders',
            {
                title: 'Inspektion und Bremsen',
                customerIdentifier: TIM,
                plate: 'kra 77',
                dueDate: '2030-01-15',
                assignee: MIA,
                items: [
                    { label: 'Bremsbeläge vorne', qty: 2, price: 120.5 },
                    { label: 'Arbeitszeit', qty: 1.5, price: 80 },
                ],
            },
            mia,
        );
        expect(r.status).toBe(200);
        orderId = r.body.id;
        const d = (await call('GET', `/api/orders/${orderId}`, undefined, mia)).body;
        expect(d.order).toMatchObject({ title: 'Inspektion und Bremsen', customerName: 'Tim Krause', plate: 'KRA 77', status: 'open', total: 361, assigneeName: 'Mia Schulz', dueDate: '2030-01-15' });
        expect(d.items).toHaveLength(2);
        expect(d.activity.map((a: any) => a.kind)).toEqual(['created', 'assigned']);

        // freier Kundenname, Zuweisung nur an Mitglieder
        expect((await call('POST', '/api/orders', { title: 'Abschleppen', customerName: 'Unbekannter Fahrer' }, max)).status).toBe(200);
        expect((await call('POST', '/api/orders', { title: 'Test', assignee: TIM }, max)).status).toBe(400);
        expect((await call('POST', '/api/orders', { title: 'x' }, mia)).status).toBe(400);
    });

    it('Board: Filter „meine“ und Status', async () => {
        const all = (await call('GET', '/api/orders', undefined, mia)).body;
        expect(all.orders).toHaveLength(2);
        expect(all.statuses.map((s: any) => s.id)).toEqual(['open', 'in_progress', 'done', 'paid', 'cancelled']);
        const mine = (await call('GET', '/api/orders?mine=1', undefined, mia)).body.orders;
        expect(mine.map((o: any) => o.id)).toEqual([orderId]);
        expect((await call('GET', '/api/orders?q=KRA', undefined, mia)).body.orders).toHaveLength(1);
    });

    it('Status, Kommentare, Verlauf; bezahlt nur durch Leitung wieder änderbar', async () => {
        expect((await call('POST', `/api/orders/${orderId}/status`, { status: 'in_progress' }, mia)).status).toBe(200);
        expect((await call('POST', `/api/orders/${orderId}/comments`, { text: 'Teile bestellt' }, mia)).status).toBe(200);
        expect((await call('POST', `/api/orders/${orderId}/status`, { status: 'done' }, mia)).status).toBe(200);
        expect((await call('POST', `/api/orders/${orderId}/status`, { status: 'paid' }, mia)).status).toBe(200);
        expect((await call('POST', `/api/orders/${orderId}/status`, { status: 'open' }, mia)).status).toBe(403);
        expect((await call('PUT', `/api/orders/${orderId}`, { title: 'Geändert' }, mia)).status).toBe(403);
        const d = (await call('GET', `/api/orders/${orderId}`, undefined, max)).body;
        expect(d.order.status).toBe('paid');
        expect(d.order.paidAt).toBeTruthy();
        expect(d.activity.filter((a: any) => a.kind === 'comment').map((a: any) => a.text)).toEqual(['Teile bestellt']);
        expect(d.activity.filter((a: any) => a.kind === 'status')).toHaveLength(3);
    });

    it('Umsatzstatistik je Woche und Mitglied; Löschen nur durch Leitung', async () => {
        const s = (await call('GET', '/api/orders/stats', undefined, max)).body;
        expect(s.total).toBe(361);
        expect(s.byWeek).toHaveLength(1);
        expect(s.byMember[0]).toMatchObject({ member: MIA, name: 'Mia Schulz', count: 1, revenue: 361 });

        const other = (await call('GET', '/api/orders', undefined, max)).body.orders.find((o: any) => o.id !== orderId);
        expect((await call('DELETE', `/api/orders/${other.id}`, undefined, mia)).status).toBe(403);
        expect((await call('POST', `/api/orders/${other.id}/claim`, undefined, mia)).status).toBe(200);
        expect((await call('GET', `/api/orders/${other.id}`, undefined, mia)).body.order.assigneeName).toBe('Mia Schulz');
        expect((await call('DELETE', `/api/orders/${other.id}`, undefined, max)).status).toBe(200);
        expect((await call('GET', `/api/orders/${other.id}`, undefined, max)).status).toBe(404);
    });
});
