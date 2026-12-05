/**
 * VantPad-Notbetrieb im FiveM-Server.
 *
 * Wird als Server-Script der Resource geladen (gebündelt nach resource/vantpad/server/fallback.js).
 * Ist der VantPad-Server nicht erreichbar, startet die Lua-Seite diesen Notbetrieb: Er verbindet sich mit derselben
 * Datenbank (mysql_connection_string aus der server.cfg) und beantwortet die Anfragen selbst – ohne eigenen Port.
 *  - Anfragen der Resource (Spielerstand, Einsätze, Anmeldung):  Ereignis vantpad:fb:req  → vantpad:fb:res
 *  - Anfragen aus dem Tablet (über NUI und Client):              Netzereignis vantpad:fb:api → vantpad:fb:apiRes
 * Kommt der VantPad-Server zurück, schaltet die Resource wieder um; die Hintergrundabläufe wechseln automatisch zurück.
 */
import { buildApp } from './app.js';
import { useInlineConfig } from './config.js';
import { AppContext } from './context.js';
import type { Row } from './db/pool.js';
import { createPool, parseConnectionString } from './db/pool.js';
import { runMigrations } from './db/migrations.js';
import { startBackground } from './runtime.js';
import { audit } from './core/audit.js';
import { buildSuggestions, importFaction, syncWithFramework } from './core/factions.js';
import { dbInstance, journal, journalStats, markEntries, pendingEntries } from './core/offline.js';

declare const on: (name: string, cb: (...args: any[]) => void) => void;
declare const onNet: (name: string, cb: (...args: any[]) => void) => void;
declare const emit: (name: string, ...args: any[]) => void;
declare const emitNet: (name: string, target: number, ...args: any[]) => void;
declare function TriggerLatentClientEvent(name: string, target: number, bps: number, ...args: any[]): void;
declare function GetConvar(name: string, def: string): string;
declare function GetCurrentResourceName(): string;
declare function GetResourcePath(name: string): string;

type App = Awaited<ReturnType<typeof buildApp>>;

let app: App | null = null;
let ctx: AppContext | null = null;
let background: ReturnType<typeof startBackground> | null = null;
let token = '';
let starting: Promise<void> | null = null;

const log = (msg: string) => console.log(`^5[VantPad]^7 ${msg}`);

/**
 * Noch nie eingerichtet (z. B. VantPad-Server nie gestartet)? Dann richtet sich der Notbetrieb selbst ein, ohne Assistent:
 * Tabellen, empfohlene Fraktionen mit Rängen und Rechten aus den Vorlagen, Personal-Erstabgleich.
 * Konten entstehen bei der ersten Anmeldung im Tablet; die Rechte kommen aus Fraktion und Rang im Spiel.
 * Der Einrichtungsassistent auf dem VantPad-Server setzt später einfach darauf auf (Fraktionen sind schon da).
 */
async function autoSetup(c: AppContext) {
    const pool = c.requirePool();
    const [f] = await pool.query<Row[]>('SELECT COUNT(*) AS n FROM vp_factions');
    if (Number(f[0].n) > 0) return;
    const suggestions = (await buildSuggestions(c)).filter((s) => s.recommended);
    for (const s of suggestions) {
        await importFaction(pool, { job: s.job, label: s.label, template: s.template, color: s.color, modules: s.modules, ranks: s.ranks }, null, 'system');
    }
    const sync = await syncWithFramework(c);
    await audit(pool, { actorType: 'system', action: 'setup.auto', data: { mode: 'fivem', factions: suggestions.map((s) => s.job) } });
    log(
        suggestions.length
            ? `Automatisch eingerichtet: ${suggestions.map((s) => s.label).join(', ')} (${sync.hired} Mitarbeiter).`
            : 'Automatisch eingerichtet, aber keine Fraktionsjobs gefunden. Fraktionen später unter Verwaltung anlegen.',
    );
}

async function start(opts: { framework: string; token: string; jobs?: { name: string; label: string; grades: { grade: number; name: string; label: string }[] }[] }) {
    if (app) return;
    const raw = GetConvar('mysql_connection_string', '') || GetConvar('mysql_connection_string_ghmattimysql', '');
    const p = raw ? parseConnectionString(raw) : undefined;
    if (!p?.database) throw new Error('Keine Datenbank in der server.cfg (mysql_connection_string) gefunden.');
    const db = { host: p.host ?? 'localhost', port: p.port ?? 3306, user: p.user ?? 'root', password: p.password ?? '', database: p.database };
    token = opts.token || 'notbetrieb';
    process.env.VANTPAD_DATA = `${GetResourcePath(GetCurrentResourceName())}/server/data`;
    useInlineConfig({
        port: 0,
        publicUrl: '',
        db,
        framework: (['esx', 'qbcore', 'standalone'].includes(opts.framework) ? opts.framework : 'esx') as any,
        serverToken: token,
        setupComplete: true,
    });
    const c = new AppContext();
    await c.connect();
    const pool = c.requirePool();
    const r = await runMigrations(pool);
    if (r.applied.length) log(`Notbetrieb: ${r.applied.length} Migration(en) angewendet.`);
    c.mode = 'fivem';
    if (opts.jobs?.length) c.fivem.jobs = opts.jobs.map((j) => ({ ...j, source: 'fivem' as const }));
    await autoSetup(c);
    const a = await buildApp(c, { webDist: '\u0000' });
    await a.ready();
    ctx = c;
    app = a;
    background = startBackground(c, 'fivem');
}

async function stop() {
    background?.stop();
    background = null;
    const a = app;
    const c = ctx;
    app = null;
    ctx = null;
    await a?.close().catch(() => {});
    await c?.pool?.end().catch(() => {});
}

async function inject(method: string, url: string, body: string | null, headers: Record<string, string>) {
    if (!app) return { status: 503, text: JSON.stringify({ error: 'VantPad-Notbetrieb läuft nicht.' }) };
    const res = await app.inject({
        method: method as any,
        url,
        payload: body ?? undefined,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    });
    return { status: res.statusCode, text: res.body };
}

on('vantpad:fb:start', (opts: Parameters<typeof start>[0]) => {
    starting ??= start(opts)
        .then(() => {
            log('^2Notbetrieb aktiv: VantPad läuft jetzt im FiveM-Server (nur im Spiel erreichbar).^7');
            emit('vantpad:fb:status', true, null);
        })
        .catch((e: Error) => {
            log(`^1Notbetrieb nicht möglich: ${e.message}^7`);
            emit('vantpad:fb:status', false, e.message);
        })
        .finally(() => (starting = null));
});

on('vantpad:fb:stop', () => {
    stop().then(() => log('Notbetrieb beendet, VantPad-Server ist wieder erreichbar.'));
});

/** Anfragen der Resource selbst (Lua → JS im selben Server). */
on('vantpad:fb:req', async (id: number, method: string, path: string, body: string | null) => {
    try {
        const r = await inject(method, path, body, { 'x-vantpad-token': token });
        emit('vantpad:fb:res', id, r.status, r.text);
    } catch (e) {
        emit('vantpad:fb:res', id, 500, JSON.stringify({ error: (e as Error).message }));
    }
});

/** Anfragen aus dem Tablet. Nur normale API, nie Spielserver- oder Einrichtungs-Schnittstellen. */
const inflight = new Map<number, number>();
onNet('vantpad:fb:api', async (id: number, req: { method?: string; url?: string; body?: string | null; auth?: string | null }) => {
    const src = Number((globalThis as any).source);
    const reply = (status: number, text: string) => {
        if (text.length > 16_000) TriggerLatentClientEvent('vantpad:fb:apiRes', src, 250_000, id, status, text);
        else emitNet('vantpad:fb:apiRes', src, id, status, text);
    };
    const url = String(req?.url ?? '');
    const method = String(req?.method ?? 'GET').toUpperCase();
    if (!url.startsWith('/api/') || /^\/api\/(fivem|setup)\b/.test(url) || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
        return reply(403, JSON.stringify({ error: 'Nicht erlaubt.' }));
    }
    const n = inflight.get(src) ?? 0;
    if (n >= 20) return reply(429, JSON.stringify({ error: 'Zu viele Anfragen.' }));
    inflight.set(src, n + 1);
    try {
        const headers: Record<string, string> = {};
        if (req.auth) headers.authorization = String(req.auth).slice(0, 200);
        const reqBody = typeof req.body === 'string' ? req.body : null;
        const r = await inject(method, url, reqBody, headers);
        reply(r.status, r.text);
        // Änderung für die Übertragung an den VantPad-Server festhalten (Fehler hier dürfen das Tablet nicht stören)
        if (ctx) await journal(ctx, method, url, reqBody, headers.authorization, r.status, r.text).catch((e) => log(`Journal: ${(e as Error).message}`));
    } catch (e) {
        reply(500, JSON.stringify({ error: (e as Error).message }));
    } finally {
        inflight.set(src, (inflight.get(src) ?? 1) - 1);
    }
});

/**
 * Übertragung an den VantPad-Server (Lua fragt, sobald der Server wieder erreichbar ist):
 * vantpad:fb:journal  → offene Einträge + Kennung der Datenbank;  vantpad:fb:journalDone → Ergebnis speichern.
 * Läuft auch, wenn der Notbetrieb schon beendet ist (eigene kurze Verbindung).
 */
async function withCtx<T>(fn: (c: AppContext) => Promise<T>): Promise<T> {
    if (ctx) return fn(ctx);
    const raw = GetConvar('mysql_connection_string', '') || GetConvar('mysql_connection_string_ghmattimysql', '');
    const p = raw ? parseConnectionString(raw) : undefined;
    if (!p?.database) throw new Error('Keine Datenbank in der server.cfg.');
    useInlineConfig({
        port: 0,
        publicUrl: '',
        db: { host: p.host ?? 'localhost', port: p.port ?? 3306, user: p.user ?? 'root', password: p.password ?? '', database: p.database },
        framework: 'esx',
        serverToken: token || 'notbetrieb',
        setupComplete: true,
    });
    const c = new AppContext();
    c.pool = createPool(c.config.db!);
    try {
        return await fn(c);
    } finally {
        await c.pool.end().catch(() => {});
    }
}

on('vantpad:fb:journal', (id: number) => {
    withCtx(async (c) => {
        const [t] = await c.requirePool().query<Row[]>("SHOW TABLES LIKE 'vp_offline_journal'");
        if (!t.length) return { instance: '', entries: [] };
        return { instance: await dbInstance(c), entries: await pendingEntries(c) };
    })
        .then((r) => emit('vantpad:fb:journalRes', id, JSON.stringify(r)))
        .catch((e: Error) => emit('vantpad:fb:journalRes', id, JSON.stringify({ error: e.message })));
});

on('vantpad:fb:journalDone', (text: string) => {
    let results: any[] = [];
    try {
        results = JSON.parse(text)?.results ?? [];
    } catch {
        return;
    }
    withCtx(async (c) => {
        await markEntries(c, results);
        return journalStats(c);
    })
        .then((st) => {
            const n = results.length;
            const failed = results.filter((r) => r.status === 'failed').length;
            if (n) log(`Notbetrieb-Daten übertragen: ${n - failed} übernommen${failed ? `, ^3${failed} abgelehnt^7` : ''}${st.pending ? `, ${st.pending} folgen` : ''}.`);
        })
        .catch((e: Error) => log(`^1Übertragung nicht gespeichert: ${e.message}^7`));
});

on('playerDropped', () => inflight.delete(Number((globalThis as any).source)));
