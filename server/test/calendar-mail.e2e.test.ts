/**
 * End-to-End-Test Kalender und Nachrichten gegen eine echte MariaDB (ESX-Beispieldaten).
 * Personen: Konstantin (police 4, Leitung), Lena (police 1), Jonas (ambulance 2), Mia (mechanic 0), Tim (arbeitslos).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_calmail';

let app: any;
let ctx: any;
const tok: Record<string, Record<string, string>> = {};

async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}
const as = (who: string) => (method: string, url: string, body?: unknown) => call(method, url, body, tok[who]);
const sv = () => ({ 'x-vantpad-token': ctx.config.serverToken });

beforeAll(async () => {
    const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
    await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
    await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
    await conn.end();

    const dir = mkdtempSync(join(tmpdir(), 'vantpad-calmail-'));
    process.env.VANTPAD_CONFIG = join(dir, 'config.json');
    process.chdir(dir);
    const { AppContext } = await import('../src/context.js');
    const { buildApp } = await import('../src/app.js');
    const { ensureSetupToken } = await import('../src/routes/setup.js');
    ctx = new AppContext();
    app = await buildApp(ctx, { webDist: join(dir, 'none') });
    const s = { 'x-setup-token': ensureSetupToken() };
    expect((await call('POST', '/api/setup/db', { cfg: { ...DB, database: NAME } }, s)).status).toBe(200);
    await call('POST', '/api/setup/migrate', {}, s);
    await call('POST', '/api/setup/framework', { framework: 'esx' }, s);
    const sug = (await call('GET', '/api/setup/factions', undefined, s)).body.suggestions;
    await call('POST', '/api/setup/factions', { factions: sug.filter((x: any) => x.recommended) }, s);
    await call('POST', '/api/setup/admin', { username: 'admin', password: 'geheim123' }, s);
    await call('POST', '/api/setup/finish', {}, s);

    for (const [who, h] of Object.entries({ chief: 'aaaa1111', lena: 'bbbb2222', jonas: 'cccc3333', mia: 'dddd4444', tim: 'eeee5555' })) {
        const lt = await call('POST', '/api/fivem/login-token', { license: `license:${h}`, identifier: `char1:${h}` }, sv());
        const ig = await call('POST', '/api/auth/ingame', { token: lt.body.token });
        tok[who] = { authorization: `Bearer ${ig.body.token}` };
    }
    const login = await call('POST', '/api/auth/login', { username: 'admin', password: 'geheim123' });
    tok.admin = { authorization: `Bearer ${login.body.token}` };
});

afterAll(async () => {
    await app?.close();
    await ctx?.pool?.end();
});

describe('Kalender', () => {
    let policeCal: number;
    let birthdayCal: number;
    let training: number;

    it('Fraktionskalender und Geburtstagskalender entstehen automatisch', async () => {
        const r = (await as('lena')('GET', '/api/calendars')).body;
        const names = r.calendars.map((c: any) => c.name);
        expect(names).toEqual(expect.arrayContaining(['LSPD – Termine', 'LSPD – Geburtstage']));
        policeCal = r.calendars.find((c: any) => c.name === 'LSPD – Termine').id;
        birthdayCal = r.calendars.find((c: any) => c.name === 'LSPD – Geburtstage').id;
        expect(r.calendars.find((c: any) => c.id === policeCal).level).toBe(1); // Beamtin: ansehen
        expect(r.can.createFaction).toBe(false);
        expect((await as('chief')('GET', '/api/calendars')).body.calendars.find((c: any) => c.id === policeCal).level).toBe(4);
        // Rettungsdienst sieht den Polizeikalender nicht
        expect((await as('jonas')('GET', '/api/calendars')).body.calendars.map((c: any) => c.id)).not.toContain(policeCal);
        expect((await as('jonas')('GET', `/api/calendar/entries/1`)).status).toBe(404);

        // Geburtstag: Lena 03.09.1996
        const b = (await as('lena')('GET', `/api/calendar/entries?from=2026-09-01&to=2026-09-30&calendars=${birthdayCal}`)).body.items;
        expect(b.map((x: any) => x.title)).toContain('🎂 Lena Hoffmann (30)');
        expect((await as('chief')('POST', '/api/calendar/entries', { calendarId: birthdayCal, title: 'x', startAt: '2026-09-01T10:00:00Z', endAt: '2026-09-01T11:00:00Z' })).status).toBe(400);
        expect((await as('chief')('DELETE', `/api/calendars/${policeCal}`)).status).toBe(400);
    });

    it('Leitung legt Serientermin mit Einladung an, Zusagen je Termin', async () => {
        const chief = as('chief');
        expect((await as('lena')('POST', '/api/calendar/entries', { calendarId: policeCal, title: 'X', startAt: '2026-12-10T18:00:00Z', endAt: '2026-12-10T19:00:00Z' })).status).toBe(403);
        expect((await chief('POST', '/api/calendar/entries', { calendarId: policeCal, title: 'X', startAt: '2026-12-10T18:00:00Z', endAt: '2026-12-10T17:00:00Z' })).status).toBe(400);
        const r = await chief('POST', '/api/calendar/entries', {
            calendarId: policeCal,
            title: 'Schießtraining',
            location: 'MRPD Schießstand',
            startAt: '2026-12-07T18:00:00Z',
            endAt: '2026-12-07T20:00:00Z',
            repeat: { every: 'week', count: 4 },
            reminderMinutes: 60,
            invite: ['char1:cccc3333'],
        });
        expect(r.status).toBe(200);
        expect(r.body.invited).toBe(1);
        training = r.body.id;

        const list = (await as('lena')('GET', '/api/calendar/entries?from=2026-12-01&to=2027-01-31')).body.items.filter((x: any) => x.id === training);
        expect(list.map((x: any) => x.startAt.slice(0, 10))).toEqual(['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']);

        // Jonas (andere Fraktion) ist eingeladen → sieht den Termin und bekommt Benachrichtigung
        expect((await as('jonas')('GET', `/api/calendar/entries/${training}`)).status).toBe(200);
        expect((await as('jonas')('GET', '/api/notifications')).body.items[0].title).toBe('Einladung: Schießtraining');
        // Mia (nicht eingeladen) nicht
        expect((await as('mia')('GET', `/api/calendar/entries/${training}`)).status).toBe(404);

        // Lena sagt allgemein zu, für den 14.12. ab
        const lena = as('lena');
        expect((await lena('POST', `/api/calendar/entries/${training}/rsvp`, { response: 'yes' })).status).toBe(200);
        expect((await lena('POST', `/api/calendar/entries/${training}/rsvp`, { response: 'no', occurrence: list[1].occurrence })).status).toBe(200);
        const mine = (await lena('GET', '/api/calendar/entries?from=2026-12-01&to=2026-12-20')).body.items.filter((x: any) => x.id === training).map((x: any) => x.myRsvp);
        expect(mine).toEqual(['yes', 'no']);
        const d = (await chief('GET', `/api/calendar/entries/${training}`)).body;
        expect(d.rsvp.map((x: any) => `${x.name}:${x.response}:${x.occurrence ? 'einzeln' : 'alle'}`).sort()).toEqual(['Jonas Weber:invited:alle', 'Lena Hoffmann:no:einzeln', 'Lena Hoffmann:yes:alle']);
        expect(d.can.edit).toBe(true);
        expect((await lena('GET', `/api/calendar/entries/${training}`)).body.can.edit).toBe(false);
    });

    it('Erinnerung vor Beginn geht an Zugesagte, nicht an Absager, nur einmal', async () => {
        const { runCalendarReminders } = await import('../src/core/calendar.js');
        const start = new Date(Date.now() + 30 * 60_000);
        const r = await as('chief')('POST', '/api/calendar/entries', {
            calendarId: policeCal,
            title: 'Dienstbesprechung',
            startAt: start.toISOString(),
            endAt: new Date(start.getTime() + 3600_000).toISOString(),
            reminderMinutes: 45,
            invite: ['char1:bbbb2222', 'char1:cccc3333'],
        });
        await as('jonas')('POST', `/api/calendar/entries/${r.body.id}/rsvp`, { response: 'no' });
        ctx.fivem.players = new Map([['char1:bbbb2222', { identifier: 'char1:bbbb2222' }]]);
        expect(await runCalendarReminders(ctx)).toBeGreaterThanOrEqual(1);
        expect(await runCalendarReminders(ctx)).toBe(0);
        const lena = (await as('lena')('GET', '/api/notifications')).body.items.map((n: any) => n.title);
        expect(lena).toContain('Termin: Dienstbesprechung');
        const jonas = (await as('jonas')('GET', '/api/notifications')).body.items.map((n: any) => n.title);
        expect(jonas).not.toContain('Termin: Dienstbesprechung');
        expect(ctx.fivem.commands.some((c: any) => c.identifier === 'char1:bbbb2222' && c.text.includes('Dienstbesprechung'))).toBe(true);
        ctx.fivem.players = new Map();
        ctx.fivem.commands = [];
    });

    it('Persönlicher Kalender, Freigabe an Person, öffentliche Kalender abonnieren', async () => {
        const mia = as('mia');
        const c = await mia('POST', '/api/calendars', { name: 'Werkstatt privat', color: '#10b981', access: [{ kind: 'citizen', target: 'char1:eeee5555', level: 3 }] });
        expect(c.status).toBe(200);
        // Tim darf Termine eintragen
        const e = await as('tim')('POST', '/api/calendar/entries', { calendarId: c.body.id, title: 'Ölwechsel', startAt: '2026-12-05T10:00:00Z', endAt: '2026-12-05T11:00:00Z' });
        expect(e.status).toBe(200);
        expect((await as('lena')('GET', `/api/calendar/entries/${e.body.id}`)).status).toBe(404);
        // Mia macht ihn öffentlich → Lena findet ihn, sieht ihn aber erst nach Abo in ihrer Ansicht
        await mia('PUT', `/api/calendars/${c.body.id}`, { name: 'Werkstatt privat', color: '#10b981', public: true, access: [{ kind: 'citizen', target: 'char1:eeee5555', level: 3 }] });
        const lc = (await as('lena')('GET', '/api/calendars')).body.calendars.find((x: any) => x.id === c.body.id);
        expect(lc.subscribed).toBe(false);
        const before = (await as('lena')('GET', '/api/calendar/entries?from=2026-12-01&to=2026-12-10')).body.items.map((x: any) => x.title);
        expect(before).not.toContain('Ölwechsel');
        await as('lena')('POST', `/api/calendars/${c.body.id}/subscribe`, { subscribe: true });
        const after = (await as('lena')('GET', '/api/calendar/entries?from=2026-12-01&to=2026-12-10')).body.items.map((x: any) => x.title);
        expect(after).toContain('Ölwechsel');
        expect((await as('lena')('POST', '/api/calendar/entries', { calendarId: c.body.id, title: 'x', startAt: '2026-12-05T10:00:00Z', endAt: '2026-12-05T11:00:00Z' })).status).toBe(403);
    });

    it('Verschieben benachrichtigt Teilnehmer, Löschen sagt ab', async () => {
        const chief = as('chief');
        const d = (await chief('GET', `/api/calendar/entries/${training}`)).body;
        expect(
            (await chief('PUT', `/api/calendar/entries/${training}`, { calendarId: policeCal, title: d.title, location: d.location, startAt: '2026-12-08T18:00:00Z', endAt: '2026-12-08T20:00:00Z', repeat: d.repeat, reminderMinutes: 60 }))
                .status,
        ).toBe(200);
        expect((await as('lena')('GET', '/api/notifications')).body.items.map((n: any) => n.title)).toContain('Termin verschoben: Schießtraining');
        expect((await chief('DELETE', `/api/calendar/entries/${training}`)).status).toBe(200);
        expect((await as('jonas')('GET', '/api/notifications')).body.items.map((n: any) => n.title)).toContain('Termin abgesagt: Schießtraining');
        expect((await as('lena')('GET', `/api/calendar/entries/${training}`)).status).toBe(404);
    });
});

describe('Nachrichten', () => {
    let lenaBox: number;
    let chiefBox: number;
    let policeBox: number;
    let thread: number;

    it('Postfächer entstehen automatisch: persönlich und für die Fraktion', async () => {
        const l = (await as('lena')('GET', '/api/mail/boxes')).body;
        expect(l.boxes.map((b: any) => `${b.kind}:${b.address}:${b.level}`)).toEqual(['person:lena.hoffmann:3', 'faction:police:2']);
        lenaBox = l.boxes[0].id;
        policeBox = l.boxes[1].id;
        const c = (await as('chief')('GET', '/api/mail/boxes')).body;
        chiefBox = c.boxes[0].id;
        expect(c.boxes[1].level).toBe(3); // Leitung verwaltet das Fraktionspostfach
        expect(c.can.broadcast).toBe(true);
        // Mechaniker-Fraktion ohne Modul „Nachrichten“? (Vorlage enthält mail) → eigenes Postfach
        expect((await as('jonas')('GET', '/api/mail/boxes')).body.boxes.map((b: any) => b.address)).toEqual(['jonas.weber', 'ambulance']);
        // Fremdes Postfach nicht lesbar
        expect((await as('jonas')('GET', `/api/mail/threads?box=${lenaBox}`)).status).toBe(404);
        // Empfängersuche findet Postfächer und Personen ohne Postfach
        const r = (await as('lena')('GET', '/api/mail/recipients?q=Tim')).body;
        expect(r).toEqual([expect.objectContaining({ value: 'citizen:char1:eeee5555', label: 'Tim Krause' })]);
    });

    it('Unterhaltung mit Anhang, Antwort, Teilnehmer hinzufügen, Gelesen-Status', async () => {
        const lena = as('lena');
        expect((await lena('POST', '/api/mail/threads', { box: lenaBox, subject: 'Test', recipients: ['gibtsnicht'], content: 'Hallo' })).status).toBe(400);
        // Dokument anhängen, das Lena nicht sehen darf → abgelehnt
        const [doc] = await ctx.pool.query("INSERT INTO vp_documents (title, content, creator, creator_name, faction_id, draft) VALUES ('Geheim', 'x', 'char1:aaaa1111', 'Konstantin', NULL, 1)");
        expect((await lena('POST', '/api/mail/threads', { box: lenaBox, subject: 'Test', recipients: ['konstantin.berger'], content: 'Hallo', attachments: [doc.insertId] })).status).toBe(400);
        const [pub] = await ctx.pool.query("INSERT INTO vp_documents (title, content, creator, creator_name, draft, public) VALUES ('Dienstanweisung 1', 'x', 'char1:bbbb2222', 'Lena', 0, 0)");

        const r = await lena('POST', '/api/mail/threads', { box: lenaBox, subject: 'Urlaubsantrag', recipients: ['konstantin.berger'], content: 'Ich bitte um Urlaub vom 20. bis 27.12.', attachments: [pub.insertId] });
        expect(r.status).toBe(200);
        thread = r.body.id;
        const unread = (await as('chief')('GET', '/api/mail/unread')).body.unread;
        expect(unread).toBe(1);
        expect((await as('chief')('GET', '/api/notifications')).body.items.map((n: any) => n.title)).toContain('Nachricht von Lena Hoffmann');

        const t = (await as('chief')('GET', `/api/mail/threads/${thread}?box=${chiefBox}`)).body;
        expect(t.messages[0].content).toContain('Urlaub');
        // Konstantin darf Lenas Dokument nicht sehen → Anhang ohne Titel
        expect(t.messages[0].attachments).toEqual([{ id: pub.insertId, title: null, visible: false }]);
        expect((await as('chief')('GET', '/api/mail/unread')).body.unread).toBe(0);

        // Antwort + Jonas hinzufügen
        expect((await as('chief')('POST', `/api/mail/threads/${thread}/messages`, { box: chiefBox, content: 'Genehmigt. Bitte Vertretung klären.', add: ['jonas.weber'] })).status).toBe(200);
        const t2 = (await lena('GET', `/api/mail/threads/${thread}?box=${lenaBox}`)).body;
        expect(t2.messages.map((m: any) => (m.system ? 'hinweis' : m.authorName))).toEqual(['Lena Hoffmann', 'hinweis', 'Konstantin Berger']);
        expect(t2.participants.map((p: any) => p.label)).toEqual(['Lena Hoffmann', 'Konstantin Berger', 'Jonas Weber']);
        expect((await as('jonas')('GET', '/api/mail/unread')).body.unread).toBe(1);
    });

    it('Fraktionspostfach: Mitglieder schreiben, nur Leitung verwaltet; Signatur, Vorlagen', async () => {
        const chief = as('chief');
        const lena = as('lena');
        expect((await lena('PUT', `/api/mail/boxes/${policeBox}`, { signature: 'x' })).status).toBe(403);
        expect((await chief('PUT', `/api/mail/boxes/${policeBox}`, { signature: 'LSPD – Mission Row' })).status).toBe(200);
        expect((await chief('POST', `/api/mail/boxes/${policeBox}/templates`, { title: 'Eingangsbestätigung', content: 'Ihre Anfrage ist eingegangen.' })).status).toBe(200);
        expect((await lena('GET', `/api/mail/boxes/${policeBox}/settings`)).body.templates.map((t: any) => t.title)).toEqual(['Eingangsbestätigung']);

        // Bürger (Tim, arbeitslos, kein Modul) hat kein Nachrichtenrecht
        expect((await as('tim')('GET', '/api/mail/boxes')).status).toBe(403);
        // Jonas schreibt an das Polizei-Postfach, Lena antwortet aus dem Fraktionspostfach
        const r = await as('jonas')('POST', '/api/mail/threads', { box: (await as('jonas')('GET', '/api/mail/boxes')).body.boxes[1].id, subject: 'Patientenübergabe', recipients: ['police'], content: 'Verletzter bei PLZ 7190.' });
        expect(r.status).toBe(200);
        const list = (await lena('GET', `/api/mail/threads?box=${policeBox}`)).body.items;
        expect(list[0].subject).toBe('Patientenübergabe');
        expect(list[0].unread).toBe(true);
        await lena('POST', `/api/mail/threads/${r.body.id}/messages`, { box: policeBox, content: 'Streife ist unterwegs.' });
        const t = (await as('chief')('GET', `/api/mail/threads/${r.body.id}?box=${policeBox}`)).body;
        expect(t.messages[1].authorName).toBe('Lena Hoffmann (LSPD)');
        expect(t.messages[1].content).toContain('-- \nLSPD – Mission Row');
    });

    it('Rundschreiben an die Fraktion, keine Antwort an alle', async () => {
        expect((await as('lena')('POST', '/api/mail/threads', { box: policeBox, subject: 'R', broadcast: true, content: 'x' })).status).toBe(403);
        const r = await as('chief')('POST', '/api/mail/threads', { box: policeBox, subject: 'Dienstanweisung Weihnachten', broadcast: true, content: 'Urlaubssperre 24.–26.12.' });
        expect(r.status).toBe(200);
        expect(r.body.delivered).toBeGreaterThanOrEqual(2);
        const lt = (await as('lena')('GET', `/api/mail/threads?box=${lenaBox}`)).body.items.find((x: any) => x.id === r.body.id);
        expect(lt.broadcast).toBe(true);
        const t = (await as('lena')('GET', `/api/mail/threads/${r.body.id}?box=${lenaBox}`)).body;
        expect(t.can.reply).toBe(false);
        expect((await as('lena')('POST', `/api/mail/threads/${r.body.id}/messages`, { box: lenaBox, content: 'Nein!' })).status).toBe(400);
    });

    it('Archiv, Wichtig, Suche, Blockieren, Verlassen, Löschen', async () => {
        const lena = as('lena');
        await lena('PATCH', `/api/mail/threads/${thread}`, { box: lenaBox, archived: true, important: true });
        expect((await lena('GET', `/api/mail/threads?box=${lenaBox}`)).body.items.map((x: any) => x.id)).not.toContain(thread);
        expect((await lena('GET', `/api/mail/threads?box=${lenaBox}&folder=archived`)).body.items.map((x: any) => x.id)).toContain(thread);
        expect((await lena('GET', `/api/mail/threads?box=${lenaBox}&folder=important`)).body.items.map((x: any) => x.id)).toEqual([thread]);
        expect((await lena('GET', `/api/mail/threads?box=${lenaBox}&folder=archived&q=Vertretung`)).body.items.map((x: any) => x.id)).toEqual([thread]);

        // Neue Antwort holt die Unterhaltung aus dem Archiv
        await as('jonas')('POST', `/api/mail/threads/${thread}/messages`, { box: (await as('jonas')('GET', '/api/mail/boxes')).body.boxes[0].id, content: 'Ich vertrete.' });
        expect((await lena('GET', `/api/mail/threads?box=${lenaBox}`)).body.items.map((x: any) => x.id)).toContain(thread);

        // Lena blockiert Jonas: neue Unterhaltungen von Jonas kommen nicht an
        await lena('POST', `/api/mail/boxes/${lenaBox}/block`, { address: 'jonas.weber', block: true });
        const jonasBox = (await as('jonas')('GET', '/api/mail/boxes')).body.boxes[0].id;
        const b = await as('jonas')('POST', '/api/mail/threads', { box: jonasBox, subject: 'Spam', recipients: ['lena.hoffmann'], content: 'x' });
        expect(b.body.delivered).toBe(0);
        expect((await lena('GET', `/api/mail/threads?box=${lenaBox}`)).body.items.map((x: any) => x.subject)).not.toContain('Spam');

        // Eigene Nachricht löschen, fremde nicht
        const t = (await lena('GET', `/api/mail/threads/${thread}?box=${lenaBox}`)).body;
        const own = t.messages.find((m: any) => m.authorName === 'Lena Hoffmann');
        const other = t.messages.find((m: any) => m.authorName === 'Konstantin Berger');
        expect(other.canDelete).toBe(false);
        expect(own.canDelete).toBe(true);
        expect((await lena('DELETE', `/api/mail/messages/${other.id}`)).status).toBe(403);
        expect((await lena('DELETE', `/api/mail/messages/${own.id}`)).status).toBe(200);
        expect((await as('chief')('GET', `/api/mail/threads/${thread}?box=${chiefBox}`)).body.messages[0]).toEqual(expect.objectContaining({ deleted: true, content: null }));

        // Verlassen: keine neuen Nachrichten mehr sichtbar
        expect((await lena('POST', `/api/mail/threads/${thread}/leave`, { box: lenaBox })).status).toBe(200);
        await as('chief')('POST', `/api/mail/threads/${thread}/messages`, { box: chiefBox, content: 'Nach dem Verlassen' });
        const after = (await lena('GET', `/api/mail/threads/${thread}?box=${lenaBox}`)).body;
        expect(after.messages.map((m: any) => m.content)).not.toContain('Nach dem Verlassen');
        expect(after.can.reply).toBe(false);
    });
});
