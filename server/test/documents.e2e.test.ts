/**
 * End-to-End-Test des Dokumente-Moduls gegen eine echte MariaDB (ESX-Beispieldaten).
 * Personen: Konstantin (police 4, Leitung), Lena (police 1), Jonas (ambulance 2), Mia (mechanic 0).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingameToken } from './ingame-helper.js';

const ROOT = resolve(__dirname, '../..');
const DB = { host: '127.0.0.1', port: 3307, user: 'root', password: 'vantpad' };
const NAME = 'vp_e2e_docs';

let app: any;
let ctx: any;
let setupToken: string;
const tok: Record<string, Record<string, string>> = {};

async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: body as any, headers });
    return { status: res.statusCode as number, body: res.json() as any };
}
const as = (who: string) => (method: string, url: string, body?: unknown) => call(method, url, body, tok[who]);

beforeAll(async () => {
    const conn = await mysql.createConnection({ ...DB, multipleStatements: true });
    await conn.query(`DROP DATABASE IF EXISTS ${NAME}; CREATE DATABASE ${NAME}; USE ${NAME};`);
    await conn.query(readFileSync(join(ROOT, 'scripts/fixtures/esx.sql'), 'utf8'));
    await conn.end();

    const dir = mkdtempSync(join(tmpdir(), 'vantpad-docs-'));
    process.env.VANTPAD_CONFIG = join(dir, 'config.json');
    process.chdir(dir);
    const { AppContext } = await import('../src/context.js');
    const { buildApp } = await import('../src/app.js');
    const { ensureSetupToken } = await import('../src/routes/setup.js');
    ctx = new AppContext();
    app = await buildApp(ctx, { webDist: join(dir, 'none') });
    setupToken = ensureSetupToken();

    const s = { 'x-setup-token': setupToken };
    expect((await call('POST', '/api/setup/db', { cfg: { ...DB, database: NAME } }, s)).status).toBe(200);
    await call('POST', '/api/setup/migrate', {}, s);
    await call('POST', '/api/setup/framework', { framework: 'esx' }, s);
    const sug = (await call('GET', '/api/setup/factions', undefined, s)).body.suggestions;
    await call('POST', '/api/setup/factions', { factions: sug.filter((x: any) => x.recommended) }, s);
    await call('POST', '/api/setup/admin', { username: 'admin', password: 'geheim123' }, s);
    await call('POST', '/api/setup/finish', {}, s);

    const sv = { 'x-vantpad-token': ctx.config.serverToken };
    const people: Record<string, string> = { chief: 'aaaa1111', lena: 'bbbb2222', jonas: 'cccc3333', mia: 'dddd4444' };
    for (const [who, h] of Object.entries(people)) {
        tok[who] = { authorization: `Bearer ${await ingameToken(call, sv, `license:${h}`, `char1:${h}`)}` };
    }
    const login = await call('POST', '/api/auth/login', { username: 'admin', password: 'geheim123' });
    tok.admin = { authorization: `Bearer ${login.body.token}` };
});

afterAll(async () => {
    await app?.close();
    await ctx?.pool?.end();
});

describe('Dokumente', () => {
    let categoryId: number;
    let templateId: number;
    let docId: number;

    it('Leitung legt Kategorie und Vorlage an, Vorschau rendert Variablen', async () => {
        const chief = as('chief');
        const c = await chief('POST', '/api/documents/categories', { name: 'Strafanzeigen', color: '#f43f5e' });
        expect(c.status).toBe(200);
        categoryId = c.body.id;

        // Einfacher Beamter darf keine Vorlagen anlegen
        expect((await as('lena')('POST', '/api/documents/categories', { name: 'X' })).status).toBe(403);

        const content = [
            '# Strafanzeige',
            'Aufgenommen von {{me.name}} ({{me.rank}}) am {{date}}.',
            '## Beschuldigte',
            '{{#citizens}}- {{name}}, geb. {{dob}}, Tel. {{phone}}',
            '{{/citizens}}',
            '{{#vehicle}}Fahrzeug: {{vehicle.plate}} ({{vehicle.type}}){{/vehicle}}{{^vehicle}}Kein Fahrzeug beteiligt.{{/vehicle}}',
        ].join('\n');
        const p = await chief('POST', '/api/documents/templates/preview', { contentTitle: 'Anzeige gegen {{citizen.name}}', content });
        expect(p.body.unknown).toEqual([]);
        expect(p.body.title).toBe('Anzeige gegen Mia Hoffmann');
        expect(p.body.content).toContain('Aufgenommen von Konstantin Berger (Polizeipräsident)');
        expect(p.body.content).toContain('- Jonas Weber, geb. 02.11.1988');
        expect(p.body.content).toContain('Fahrzeug: LS 4021 (PKW)');

        // Baustein Strafenrechner: wird zu einem leeren ```strafen-Block, den man im Dokument ausfüllt
        const pen = await chief('POST', '/api/documents/templates/preview', { content: 'Tatvorwurf:\n{{strafenrechner}}' });
        expect(pen.body.unknown).toEqual([]);
        expect(pen.body.content).toContain('```strafen\n{"items":[],"reduction":0}\n```');

        const bad = await chief('POST', '/api/documents/templates/preview', { content: '{{citizen.schuhgroesse}} {{#citizens}}offen' });
        expect(bad.body.unknown).toContain('citizen.schuhgroesse');
        expect(bad.body.unknown.some((u: string) => u.includes('Ende fehlt'))).toBe(true);

        const t = await chief('POST', '/api/documents/templates', {
            title: 'Strafanzeige',
            categoryId,
            contentTitle: 'Anzeige gegen {{citizen.name}}',
            content,
            state: 'In Bearbeitung',
            requirements: { citizens: { min: 1, max: 3 }, vehicles: { min: 0, max: 1 }, documents: { min: 0, max: 0 } },
            autoCloseDays: 14,
        });
        expect(t.status).toBe(200);
        templateId = t.body.id;
        const list = await as('lena')('GET', '/api/documents/templates');
        expect(list.body.map((x: any) => x.id)).toContain(templateId);
        // Andere Fraktion sieht die Vorlage nicht
        expect((await as('jonas')('GET', '/api/documents/templates')).body.map((x: any) => x.id)).not.toContain(templateId);
    });

    it('Beamter erstellt Dokument aus Vorlage – automatisch befüllt und verknüpft', async () => {
        const lena = as('lena');
        const missing = await lena('POST', '/api/documents', { templateId, citizens: [] });
        expect(missing.status).toBe(400);
        expect(missing.body.error).toContain('mindestens 1');

        const r = await lena('POST', '/api/documents', { templateId, citizens: ['char1:dddd4444'], vehicles: ['MIA2000'] });
        expect(r.status).toBe(200);
        docId = r.body.id;
        const d = (await lena('GET', `/api/documents/${docId}`)).body;
        expect(d.title).toBe('Anzeige gegen Mia Schulz');
        expect(d.content).toContain('Aufgenommen von Lena Hoffmann (Polizeimeister)');
        expect(d.content).toContain('- Mia Schulz, geb. 30.06.2000, Tel. 555-0104');
        expect(d.content).toContain('Fahrzeug: MIA 2000 (PKW)');
        expect(d.draft).toBe(true);
        expect(d.state).toBe('In Bearbeitung');
        expect(d.category.name).toBe('Strafanzeigen');
        expect(d.relations.map((x: any) => `${x.kind}:${x.target}:${x.relation}`)).toEqual(['citizen:char1:dddd4444:targets', 'vehicle:MIA 2000:targets']);
        expect(d.can.edit).toBe(true);
    });

    it('Entwürfe sind privat, Veröffentlichen gibt der eigenen Fraktion Zugriff', async () => {
        expect((await as('jonas')('GET', `/api/documents/${docId}`)).status).toBe(404);
        // Leitung mit „Fremde Dokumente bearbeiten“ sieht auch Entwürfe der eigenen Fraktion
        expect((await as('chief')('GET', `/api/documents/${docId}`)).body.level).toBe(5);

        const lena = as('lena');
        const d = (await lena('GET', `/api/documents/${docId}`)).body;
        expect((await lena('PUT', `/api/documents/${docId}`, { title: d.title, content: d.content + '\n\nErgänzung.', categoryId, state: d.state, draft: false })).status).toBe(200);

        const jonas = await as('jonas')('GET', `/api/documents/${docId}`);
        expect(jonas.body.noAccess).toBe(true);
        expect((await as('jonas')('GET', '/api/documents')).body.items.map((x: any) => x.id)).not.toContain(docId);
        expect((await as('mia')('GET', '/api/documents')).body.items.map((x: any) => x.id)).not.toContain(docId);
        const chiefList = (await as('chief')('GET', '/api/documents?q=Schulz')).body.items;
        expect(chiefList.map((x: any) => x.id)).toContain(docId);
    });

    it('Zugriffsanfrage: beantragen, benachrichtigen, genehmigen, kommentieren', async () => {
        const jonas = as('jonas');
        const lena = as('lena');
        expect((await jonas('POST', `/api/documents/${docId}/requests`, { kind: 'access', message: 'Patientin aus dem Einsatz' })).status).toBe(200);
        expect((await jonas('POST', `/api/documents/${docId}/requests`, { kind: 'access' })).status).toBe(409);
        expect((await jonas('GET', `/api/documents/${docId}`)).body.accessRequested).toBe(true);

        const n = (await lena('GET', '/api/notifications')).body;
        expect(n.unread).toBeGreaterThan(0);
        expect(n.items[0].title).toContain('Anfrage: Zugriff');

        const d = (await lena('GET', `/api/documents/${docId}`)).body;
        const req = d.requests.find((x: any) => x.kind === 'access' && x.status === 'open');
        expect((await lena('POST', `/api/documents/${docId}/requests/${req.id}`, { accept: true })).status).toBe(200);

        const after = (await jonas('GET', `/api/documents/${docId}`)).body;
        expect(after.levelLabel).toBe('Kommentieren');
        expect((await jonas('GET', '/api/documents')).body.items.map((x: any) => x.id)).toContain(docId);
        expect((await jonas('GET', '/api/notifications')).body.items[0].title).toContain('genehmigt');

        // Kommentieren erlaubt, Status ändern nicht
        expect((await jonas('POST', `/api/documents/${docId}/comments`, { content: 'Verletzungen dokumentiert.' })).status).toBe(200);
        expect((await jonas('POST', `/api/documents/${docId}/toggle`, { closed: true })).status).toBe(403);
        expect((await jonas('PUT', `/api/documents/${docId}`, { title: 'x', content: 'y' })).status).toBe(403);
        const comments = (await lena('GET', `/api/documents/${docId}/comments`)).body;
        expect(comments).toHaveLength(1);
        expect(comments[0].authorName).toBe('Jonas Weber');
        expect(comments[0].canDelete).toBe(true); // Besitzerin darf moderieren
    });

    it('Persönliche Sperre schlägt Freigaben, Liste und Einzelabruf stimmen überein', async () => {
        const lena = as('lena');
        const d = (await lena('GET', `/api/documents/${docId}`)).body;
        const entries = d.access.map((e: any) => ({ kind: e.kind, target: e.target, minGrade: e.minGrade, level: e.level }));
        const jonasEntry = entries.find((e: any) => e.target === 'char1:cccc3333');
        jonasEntry.level = 0;
        // Fraktionsfreigabe erst ab Rang 3 -> Lena (Rang 1) bleibt als Besitzerin trotzdem drin
        entries.find((e: any) => e.kind === 'faction').minGrade = 3;
        expect((await lena('PUT', `/api/documents/${docId}/access`, { entries })).status).toBe(200);
        expect((await as('jonas')('GET', `/api/documents/${docId}`)).body.noAccess).toBe(true);

        for (const who of ['chief', 'lena', 'jonas', 'mia', 'admin']) {
            const inList = (await as(who)('GET', '/api/documents?drafts=all')).body.items.some((x: any) => x.id === docId);
            const single = (await as(who)('GET', `/api/documents/${docId}`)).body;
            expect(inList, who).toBe(!!single.title);
        }
    });

    it('Bürgerakte zeigt verknüpfte Dokumente, Verlauf protokolliert alles', async () => {
        const lena = as('lena');
        const docs = (await lena('GET', `/api/citizens/${encodeURIComponent('char1:dddd4444')}/documents`)).body;
        expect(docs[0].id).toBe(docId);
        expect(docs[0].relations).toContain('targets');
        expect((await lena('GET', `/api/vehicles/${encodeURIComponent('MIA 2000')}/documents`)).body[0].id).toBe(docId);

        const types = (await lena('GET', `/api/documents/${docId}/activity`)).body.map((a: any) => a.type);
        for (const t of ['created', 'published', 'updated', 'request_created', 'request_decided', 'comment_added', 'access_updated']) expect(types).toContain(t);
    });

    it('Verweis „schließt“ schließt das Zieldokument; Anheften und Erinnerung', async () => {
        const lena = as('lena');
        const r = await lena('POST', '/api/documents', { title: 'Abschlussbericht', content: 'Verfahren eingestellt.' });
        const second = r.body.id;
        expect((await lena('POST', `/api/documents/${second}/references`, { targetId: docId, kind: 'closes' })).status).toBe(200);
        expect((await lena('GET', `/api/documents/${docId}`)).body.closed).toBe(true);
        const refs = (await lena('GET', `/api/documents/${docId}`)).body.references;
        expect(refs[0]).toMatchObject({ dir: 'in', kind: 'closes', docId: second, title: 'Abschlussbericht' });

        expect((await lena('POST', `/api/documents/${docId}/pin`, { scope: 'personal', on: true })).status).toBe(200);
        expect((await lena('POST', `/api/documents/${docId}/pin`, { scope: 'faction', on: true })).status).toBe(403);
        expect((await as('chief')('POST', `/api/documents/${docId}/pin`, { scope: 'faction', on: true })).status).toBe(200);
        expect((await lena('GET', '/api/documents/pins')).body.map((x: any) => x.id)).toEqual([docId]);

        const past = await lena('PUT', `/api/documents/${docId}/reminder`, { at: new Date(Date.now() - 3600_000).toISOString() });
        expect(past.status).toBe(400);
        expect((await lena('PUT', `/api/documents/${docId}/reminder`, { at: new Date(Date.now() + 3600_000).toISOString(), message: 'Akte prüfen' })).status).toBe(200);
        expect((await lena('GET', `/api/documents/${docId}`)).body.reminder.message).toBe('Akte prüfen');
    });

    it('Automatik: fällige Erinnerung wird zugestellt, inaktives Dokument geschlossen', async () => {
        const { runDocumentWorkflows } = await import('../src/core/documents.js');
        const pool = ctx.pool;
        await pool.query('UPDATE vp_doc_reminders SET remind_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE)');
        const lena = as('lena');
        const fresh = (await lena('POST', '/api/documents', { templateId, citizens: ['char1:eeee5555'] })).body.id;
        const d = (await lena('GET', `/api/documents/${fresh}`)).body;
        await lena('PUT', `/api/documents/${fresh}`, { title: d.title, content: d.content, state: '', draft: false });
        await pool.query('UPDATE vp_documents SET updated_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 20 DAY) WHERE id = ?', [fresh]);

        const r = await runDocumentWorkflows(pool);
        expect(r.reminders).toBe(1);
        expect(r.closed).toBe(1);
        expect((await lena('GET', `/api/documents/${fresh}`)).body.closed).toBe(true);
        const titles = (await lena('GET', '/api/notifications')).body.items.map((n: any) => n.title);
        expect(titles.some((t: string) => t.startsWith('Erinnerung:'))).toBe(true);
        expect(titles.some((t: string) => t.startsWith('Automatisch geschlossen'))).toBe(true);
        // Zweiter Lauf tut nichts mehr
        expect(await runDocumentWorkflows(pool)).toEqual({ reminders: 0, closed: 0 });
    });

    it('Löschen, Papierkorb, Wiederherstellen und Besitz übernehmen', async () => {
        const lena = as('lena');
        const chief = as('chief');
        expect((await as('jonas')('DELETE', `/api/documents/${docId}`)).status).toBe(404);
        expect((await lena('DELETE', `/api/documents/${docId}`)).status).toBe(200);
        expect((await lena('GET', `/api/documents/${docId}`)).status).toBe(404);
        expect((await lena('GET', '/api/documents?deleted=true')).status).toBe(403);
        const trash = (await chief('GET', '/api/documents?deleted=true')).body.items;
        expect(trash.map((x: any) => x.id)).toContain(docId);
        expect((await chief('POST', `/api/documents/${docId}/restore`)).status).toBe(200);
        expect((await lena('GET', `/api/documents/${docId}`)).body.title).toBeTruthy();

        expect((await as('jonas')('POST', `/api/documents/${docId}/owner`, {})).status).toBe(403);
        expect((await chief('POST', `/api/documents/${docId}/owner`, {})).status).toBe(200);
        const d = (await chief('GET', `/api/documents/${docId}`)).body;
        expect(d.creatorName).toBe('Konstantin Berger');
        expect(d.isOwner).toBe(true);
    });

    it('Statistik und Benachrichtigungen als gelesen markieren', async () => {
        const chief = as('chief');
        const s = (await chief('GET', '/api/documents-stats?days=30')).body;
        expect(s.byCategory[0]).toMatchObject({ name: 'Strafanzeigen' });
        expect(s.open + s.closed).toBeGreaterThanOrEqual(2);
        const lena = as('lena');
        await lena('POST', '/api/notifications/read', {});
        expect((await lena('GET', '/api/notifications')).body.unread).toBe(0);
    });
});

describe('Bürgerakte', () => {
    const mia = encodeURIComponent('char1:dddd4444');

    it('Fahndung braucht Begründung und Recht, erscheint in Suche und Fahndungsliste', async () => {
        expect((await as('mia')('PUT', `/api/citizens/${mia}/wanted`, { wanted: true, reason: 'Test' })).status).toBe(403);
        expect((await as('lena')('PUT', `/api/citizens/${mia}/wanted`, { wanted: true, reason: '' })).status).toBe(400);
        expect((await as('lena')('PUT', `/api/citizens/${mia}/wanted`, { wanted: true, reason: 'Fahrerflucht', days: 3 })).status).toBe(200);
        const p = (await as('lena')('GET', `/api/citizens/${mia}`)).body;
        expect(p.props).toMatchObject({ wanted: true, wantedReason: 'Fahrerflucht', wantedBy: 'Lena Hoffmann' });
        expect(p.props.wantedUntil).toBeTruthy();
        expect((await as('lena')('GET', '/api/citizens?q=schulz')).body[0].wanted).toBe(true);
        // Behördenübergreifend sichtbar (Rettungsdienst mit Bürgerrecht)
        const list = (await as('jonas')('GET', '/api/wanted')).body;
        expect(list.people.map((x: any) => x.name)).toContain('Mia Schulz');
    });

    it('Punkte addieren, Blutgruppe setzen, Verlauf mit Begründung', async () => {
        const lena = as('lena');
        await lena('PATCH', `/api/citizens/${mia}/props`, { reason: 'Rotlichtverstoß', addPoints: 2 });
        const r = await lena('PATCH', `/api/citizens/${mia}/props`, { reason: 'Geschwindigkeit', addPoints: 1, bloodType: 'AB-' });
        expect(r.body).toMatchObject({ trafficPoints: 3, bloodType: 'AB-' });
        expect((await lena('PATCH', `/api/citizens/${mia}/props`, { reason: 'x', mugshot: 'http://unsicher.de/a.png' })).status).toBe(400);
        const act = (await lena('GET', `/api/citizens/${mia}/activity`)).body;
        expect(act.map((a: any) => a.type)).toEqual(expect.arrayContaining(['wanted_set', 'points', 'blood_type']));
        expect(act.find((a: any) => a.type === 'points').reason).toBe('Geschwindigkeit');
    });

    it('Labels gehören der Fraktion und laufen ab', async () => {
        expect((await as('lena')('POST', '/api/citizen-labels', { name: 'Gefährlich' })).status).toBe(403);
        const l = await as('chief')('POST', '/api/citizen-labels', { name: 'Gefährlich', color: '#f43f5e', defaultDays: 7 });
        expect(l.status).toBe(200);
        expect((await as('lena')('POST', `/api/citizens/${mia}/labels`, { labelId: l.body.id })).status).toBe(200);
        const p = (await as('lena')('GET', `/api/citizens/${mia}`)).body;
        expect(p.labels[0]).toMatchObject({ name: 'Gefährlich' });
        expect(p.labels[0].expiresAt).toBeTruthy();
        // Rettungsdienst sieht LSPD-Labels nicht
        expect((await as('jonas')('GET', `/api/citizens/${mia}`)).body.labels).toEqual([]);
        expect((await as('jonas')('GET', `/api/citizens/${mia}/activity`)).body.some((a: any) => a.type === 'label_added')).toBe(false);

        const { runCitizenWorkflows } = await import('../src/core/citizenfile.js');
        await ctx.pool.query('UPDATE vp_citizen_label_assign SET expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE)');
        await ctx.pool.query("UPDATE vp_citizen_props SET wanted_until = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE identifier = 'char1:dddd4444'");
        expect(await runCitizenWorkflows(ctx.pool)).toEqual({ wanted: 1, vehicles: 0, labels: 1 });
        const after = (await as('lena')('GET', `/api/citizens/${mia}`)).body;
        expect(after.labels).toEqual([]);
        expect(after.props.wanted).toBe(false);
    });

    it('Vermerke: fraktionsintern oder für alle, Löschen nur durch Verfasser/Leitung', async () => {
        const lena = as('lena');
        const a = await lena('POST', `/api/citizens/${mia}/notes`, { content: 'Interner Hinweis' });
        await lena('POST', `/api/citizens/${mia}/notes`, { content: 'Allergisch gegen Penicillin', visibility: 'all' });
        expect((await lena('GET', `/api/citizens/${mia}/notes`)).body).toHaveLength(2);
        const jonasNotes = (await as('jonas')('GET', `/api/citizens/${mia}/notes`)).body;
        expect(jonasNotes.map((n: any) => n.content)).toEqual(['Allergisch gegen Penicillin']);
        expect((await as('jonas')('DELETE', `/api/notes/${a.body.id}`)).status).toBe(403);
        expect((await as('chief')('DELETE', `/api/notes/${a.body.id}`)).status).toBe(200);
    });

    it('Fahrzeug: Detail, Fahndung, Vermerk', async () => {
        const lena = as('lena');
        const plate = encodeURIComponent('MIA2000');
        const d = (await lena('GET', `/api/vehicles/${plate}`)).body;
        expect(d.vehicle.plate).toBe('MIA 2000');
        expect(d.owner.name).toBe('Mia Schulz');
        expect((await lena('PUT', `/api/vehicles/${plate}/wanted`, { wanted: true, reason: 'Gestohlen gemeldet' })).status).toBe(200);
        expect((await lena('GET', '/api/vehicles?q=mia')).body[0].wanted).toBe(true);
        expect((await lena('GET', '/api/wanted')).body.vehicles[0]).toMatchObject({ plate: 'MIA 2000', reason: 'Gestohlen gemeldet' });
        await lena('POST', `/api/vehicles/${encodeURIComponent('MIA 2000')}/notes`, { content: 'Beule hinten links' });
        expect((await lena('GET', `/api/vehicles/${encodeURIComponent('MIA 2000')}/notes`)).body).toHaveLength(1);
        expect((await lena('GET', `/api/vehicles/${encodeURIComponent('MIA 2000')}/activity`)).body.map((a: any) => a.type)).toEqual(['note_added', 'wanted_set']);
    });
});

describe('Dienstzeiten', () => {
    const sv = () => ({ 'x-vantpad-token': ctx.config.serverToken });
    const player = (id: string, job: string, grade: number, onDuty: boolean, source = 1) => ({
        source,
        license: `license:${id}`,
        identifier: `char1:${id}`,
        name: id,
        job,
        grade,
        onDuty,
        x: 0,
        y: 0,
        z: 0,
        heading: 0,
        inVehicle: false,
        hidden: false,
    });

    it('erfasst Dienst automatisch aus dem Spielerstand und beendet ihn bei Dienstende', async () => {
        await call('POST', '/api/fivem/players', { players: [player('bbbb2222', 'police', 1, true), player('dddd4444', 'mechanic', 0, true, 2)] }, sv());
        const [open] = await ctx.pool.query('SELECT identifier, faction_id FROM vp_timeclock WHERE ended_at IS NULL');
        expect(open.map((r: any) => r.identifier).sort()).toEqual(['char1:bbbb2222', 'char1:dddd4444']);
        // Gleicher Stand erneut → keine Doppeleinträge
        await call('POST', '/api/fivem/players', { players: [player('bbbb2222', 'police', 1, true), player('dddd4444', 'mechanic', 0, true, 2)] }, sv());
        expect((await ctx.pool.query('SELECT COUNT(*) AS n FROM vp_timeclock'))[0][0].n).toBe(2);

        // Dienst künstlich 2 Stunden alt machen, dann Dienstende
        await ctx.pool.query("UPDATE vp_timeclock SET started_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 HOUR) WHERE identifier = 'char1:bbbb2222'");
        await call('POST', '/api/fivem/event', { type: 'duty', identifier: 'char1:bbbb2222', job: 'police', onDuty: false }, sv());
        const [rows] = await ctx.pool.query("SELECT end_reason, TIMESTAMPDIFF(MINUTE, started_at, ended_at) AS m FROM vp_timeclock WHERE identifier = 'char1:bbbb2222'");
        expect(rows[0].end_reason).toBe('off_duty');
        expect(rows[0].m).toBeGreaterThanOrEqual(119);

        // Kurzer Dienst (< 1 Minute) wird verworfen
        await call('POST', '/api/fivem/event', { type: 'dropped', identifier: 'char1:dddd4444' }, sv());
        expect((await ctx.pool.query("SELECT COUNT(*) AS n FROM vp_timeclock WHERE identifier = 'char1:dddd4444'"))[0][0].n).toBe(0);
    });

    it('Wächter schließt offene Dienste, wenn der Spielserver verstummt', async () => {
        await call('POST', '/api/fivem/players', { players: [player('aaaa1111', 'police', 4, true)] }, sv());
        await ctx.pool.query("UPDATE vp_timeclock SET started_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR), last_seen = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE) WHERE identifier = 'char1:aaaa1111' AND ended_at IS NULL");
        ctx.fivem.lastSeen = Date.now() - 10 * 60_000;
        expect(await ctx.timeclock.watchdog()).toBe(1);
        const [r] = await ctx.pool.query("SELECT end_reason, TIMESTAMPDIFF(MINUTE, started_at, ended_at) AS m FROM vp_timeclock WHERE identifier = 'char1:aaaa1111'");
        expect(r[0].end_reason).toBe('server_offline');
        expect(r[0].m).toBe(50); // endet beim letzten bekannten Zeitpunkt, nicht jetzt
        ctx.fivem.lastSeen = Date.now();
    });

    it('Rechte: eigene Zeiten vs. alle; Übersicht, Inaktive, Korrektur mit Begründung', async () => {
        const lena = as('lena');
        const chief = as('chief');
        const own = (await lena('GET', '/api/timeclock/summary')).body;
        expect(own.people.map((p: any) => p.identifier)).toEqual(['char1:bbbb2222']);
        expect(own.people[0].seconds).toBeGreaterThanOrEqual(7100);
        expect((await lena('GET', '/api/timeclock/summary?user=char1:aaaa1111')).status).toBe(403);
        expect((await lena('GET', '/api/timeclock/inactive')).status).toBe(403);

        const all = (await chief('GET', '/api/timeclock/summary')).body;
        expect(all.people.map((p: any) => p.identifier).sort()).toEqual(['char1:aaaa1111', 'char1:bbbb2222']);
        const daily = (await chief('GET', '/api/timeclock/daily')).body;
        expect(daily.reduce((a: number, d: any) => a + d.seconds, 0)).toBeGreaterThanOrEqual(2 * 3600 + 50 * 60 - 60); // 2 h Lena + 50 min Konstantin

        // Manueller Nachtrag ohne Begründung abgelehnt, Überschneidung abgelehnt
        const start = new Date(Date.now() - 30 * 3600_000);
        const end = new Date(Date.now() - 28 * 3600_000);
        expect((await chief('POST', '/api/timeclock/entries', { identifier: 'char1:bbbb2222', startedAt: start, endedAt: end, note: '' })).status).toBe(400);
        expect((await chief('POST', '/api/timeclock/entries', { identifier: 'char1:bbbb2222', startedAt: start, endedAt: end, note: 'Streife ohne Tablet' })).status).toBe(200);
        expect((await chief('POST', '/api/timeclock/entries', { identifier: 'char1:bbbb2222', startedAt: start, endedAt: end, note: 'doppelt' })).status).toBe(409);
        expect((await lena('POST', '/api/timeclock/entries', { identifier: 'char1:bbbb2222', startedAt: start, endedAt: end, note: 'selbst' })).status).toBe(403);
        const entries = (await chief('GET', '/api/timeclock/entries?user=char1:bbbb2222&from=' + start.toISOString().slice(0, 10))).body;
        const manual = entries.find((e: any) => e.source === 'manual');
        expect(manual.note).toBe('Streife ohne Tablet');
        expect((await chief('DELETE', `/api/timeclock/entries/${manual.id}`, { note: 'Fehleintrag' })).status).toBe(200);
        const log = (await as('admin')('GET', '/api/audit')).body.map((l: any) => l.action);
        expect(log).toEqual(expect.arrayContaining(['timeclock.added', 'timeclock.deleted']));

        const weekly = (await lena('GET', '/api/timeclock/weekly')).body;
        expect(weekly.length).toBeGreaterThanOrEqual(1);
        // Inaktiv: Mitglieder ohne Dienst in 14 Tagen (z. B. alle außer Konstantin und Lena)
        const inactive = (await chief('GET', '/api/timeclock/inactive?days=14')).body.map((x: any) => x.identifier);
        expect(inactive).not.toContain('char1:bbbb2222');
    });
});
