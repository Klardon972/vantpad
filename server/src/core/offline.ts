/**
 * Abgleich nach dem Notbetrieb.
 *
 * Im Notbetrieb (VantPad im FiveM-Server) wird jede ändernde Anfrage aus dem Tablet zusätzlich im Journal
 * `vp_offline_journal` festgehalten. Ist der VantPad-Server wieder erreichbar, überträgt die Resource das Journal:
 *  - Gleiche Datenbank (Normalfall): Die Änderungen stehen schon in der Datenbank des Servers. Die Einträge werden nur
 *    als übernommen markiert („shared“), nichts wird doppelt angelegt.
 *  - Andere Datenbank: Die Anfragen werden auf dem VantPad-Server im Namen derselben Person der Reihe nach erneut
 *    ausgeführt. Neu angelegte Einträge bekommen dort eigene Nummern; spätere Anfragen auf dieselben Einträge
 *    (z. B. Dokument 12 im Notbetrieb = Dokument 57 auf dem Server) werden umgeschrieben. Jeder Eintrag wird nur einmal
 *    übernommen (`vp_offline_import`), auch wenn die Übertragung abbricht und wiederholt wird.
 * Dienstzeiten entstehen aus dem Spielerstand und laufen nach dem Zurückschalten automatisch weiter.
 */
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.js';
import type { Row } from '../db/pool.js';
import { audit } from './audit.js';
import { accountForLicense, createSession, sha256 } from './auth.js';

/** Anfragen, die nichts Bleibendes ändern oder nur die eigene Sitzung betreffen. */
const SKIP = /^\/api\/(auth\/(ingame|login|logout|character|superuser|register|reset-password|prefs)|ai\/(settings|test|plan)|notifications\/(read|seen))\b/;

export function isJournaled(method: string, url: string) {
    return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && url.startsWith('/api/') && !SKIP.test(url) && !/^\/api\/(fivem|setup)\b/.test(url);
}

export async function dbInstance(ctx: AppContext): Promise<string> {
    const [r] = await ctx.requirePool().query<Row[]>("SELECT v FROM vp_settings WHERE k = 'db_instance'");
    const v = r[0]?.v;
    return String(typeof v === 'string' && v.startsWith('"') ? JSON.parse(v) : v ?? '');
}

/** Wer stellt die Anfrage? (für das erneute Ausführen im Namen derselben Person) */
async function whoIs(ctx: AppContext, authHeader: string | undefined) {
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return null;
    const [r] = await ctx.requirePool().query<Row[]>(
        'SELECT a.license, s.identifier FROM vp_sessions s JOIN vp_accounts a ON a.id = s.account_id WHERE s.token_hash = ?',
        [sha256(token)],
    );
    return r[0] ? { license: (r[0].license as string | null) ?? null, identifier: (r[0].identifier as string | null) ?? null } : null;
}

/** Ändernde Anfrage im Notbetrieb festhalten (nach erfolgreicher Ausführung). */
export async function journal(ctx: AppContext, method: string, url: string, body: string | null, authHeader: string | undefined, status: number, response: string) {
    if (!isJournaled(method, url) || status >= 400) return;
    const who = await whoIs(ctx, authHeader);
    if (!who?.license) return; // ohne Spielerkonto (z. B. Verwaltungskonto) nichts zu übertragen
    let createdId: string | null = null;
    try {
        const r = JSON.parse(response);
        if (r && (typeof r.id === 'number' || typeof r.id === 'string')) createdId = String(r.id);
    } catch {
        /* keine JSON-Antwort */
    }
    await ctx.requirePool().query('INSERT INTO vp_offline_journal (method, url, body, created_id, license, identifier) VALUES (?, ?, ?, ?, ?, ?)', [
        method,
        url.slice(0, 500),
        body,
        createdId,
        who.license,
        who.identifier,
    ]);
}

export interface JournalEntry {
    id: number;
    method: string;
    url: string;
    body: string | null;
    createdId: string | null;
    license: string;
    identifier: string | null;
    createdAt: string;
}

export async function pendingEntries(ctx: AppContext, limit = 200): Promise<JournalEntry[]> {
    const [rows] = await ctx
        .requirePool()
        .query<Row[]>("SELECT id, method, url, body, created_id, license, identifier, created_at FROM vp_offline_journal WHERE status = 'pending' ORDER BY id LIMIT ?", [limit]);
    return rows.map((r) => ({
        id: Number(r.id),
        method: String(r.method),
        url: String(r.url),
        body: r.body ?? null,
        createdId: r.created_id ?? null,
        license: String(r.license),
        identifier: r.identifier ?? null,
        createdAt: new Date(r.created_at).toISOString(),
    }));
}

export async function markEntries(ctx: AppContext, results: { id: number; status: 'shared' | 'sent' | 'failed'; result?: string }[]) {
    const pool = ctx.requirePool();
    for (const r of results) {
        await pool.query('UPDATE vp_offline_journal SET status = ?, result = ?, done_at = UTC_TIMESTAMP() WHERE id = ?', [r.status, r.result?.slice(0, 500) ?? null, r.id]);
    }
}

export async function journalStats(ctx: AppContext) {
    const [r] = await ctx.requirePool().query<Row[]>('SELECT status, COUNT(*) AS n FROM vp_offline_journal GROUP BY status');
    const out: Record<string, number> = { pending: 0, shared: 0, sent: 0, failed: 0 };
    for (const x of r) out[String(x.status)] = Number(x.n);
    return out;
}

/** Zahl-Abschnitte einer Adresse Schritt für Schritt auf die Nummern des Servers umschreiben (auch verschachtelt). */
export function rewriteIds(url: string, idMap: Map<string, string>) {
    const [path, query] = url.split('?');
    const out: string[] = [];
    for (const seg of path.split('/')) {
        const prefix = out.join('/');
        out.push(/^\d+$/.test(seg) ? (idMap.get(`${prefix}/${seg}`) ?? seg) : seg);
    }
    return out.join('/') + (query != null ? `?${query}` : '');
}

/**
 * Auf dem VantPad-Server: Einträge aus einem Notbetrieb mit eigener Datenbank übernehmen.
 * Führt jede Anfrage im Namen der Person aus (kurzlebige Sitzung) und schreibt IDs angelegter Einträge um.
 */
export async function importEntries(app: FastifyInstance, ctx: AppContext, origin: string, entries: JournalEntry[]) {
    const pool = ctx.requirePool();
    const [maps] = await pool.query<Row[]>('SELECT map_from, map_to FROM vp_offline_import WHERE origin = ? AND map_from IS NOT NULL', [origin]);
    const idMap = new Map<string, string>(maps.map((m) => [String(m.map_from), String(m.map_to)]));
    const sessions = new Map<string, string>();
    const results: { id: number; status: 'sent' | 'failed'; result?: string }[] = [];

    try {
        for (const e of entries) {
            const [done] = await pool.query<Row[]>('SELECT status, result FROM vp_offline_import WHERE origin = ? AND entry_id = ?', [origin, e.id]);
            if (done[0]) {
                results.push({ id: e.id, status: done[0].status === 'failed' ? 'failed' : 'sent', result: done[0].result ?? undefined });
                continue;
            }
            // Pfad umschreiben: /api/documents/12/... → /api/documents/57/... (nur bereits übertragene Neuanlagen)
            const url = rewriteIds(e.url, idMap);
            const key = `${e.license}|${e.identifier ?? ''}`;
            let token = sessions.get(key);
            if (!token) {
                const acc = await accountForLicense(ctx, e.license);
                token = await createSession(ctx, acc.id, e.identifier, true);
                sessions.set(key, token);
            }
            const res = await app.inject({
                method: e.method as any,
                url,
                payload: e.body ?? undefined,
                headers: { authorization: `Bearer ${token}`, ...(e.body ? { 'content-type': 'application/json' } : {}) },
            });
            const ok = res.statusCode < 400;
            let mapFrom: string | null = null;
            let mapTo: string | null = null;
            if (ok && e.method === 'POST' && e.createdId) {
                try {
                    const newId = JSON.parse(res.body)?.id;
                    if (newId != null) {
                        // Basis der Neuanlage = Adresse ohne angehängte Aktion, z. B. POST /api/documents → /api/documents/<id>
                        mapFrom = `${url.split('?')[0]}/${e.createdId}`;
                        mapTo = String(newId);
                        idMap.set(mapFrom, mapTo);
                    }
                } catch {
                    /* ohne ID */
                }
            }
            let result: string | undefined;
            if (!ok) {
                try {
                    result = `${res.statusCode}: ${JSON.parse(res.body)?.error ?? ''}`;
                } catch {
                    result = String(res.statusCode);
                }
            }
            await pool.query('INSERT INTO vp_offline_import (origin, entry_id, status, result, map_from, map_to) VALUES (?, ?, ?, ?, ?, ?)', [
                origin,
                e.id,
                ok ? 'sent' : 'failed',
                result ?? null,
                mapFrom,
                mapTo,
            ]);
            results.push({ id: e.id, status: ok ? 'sent' : 'failed', result });
        }
    } finally {
        for (const t of sessions.values()) await pool.query('DELETE FROM vp_sessions WHERE token_hash = ?', [sha256(t)]);
    }
    const sent = results.filter((r) => r.status === 'sent').length;
    if (entries.length) {
        await audit(pool, {
            actorType: 'fivem',
            action: 'offline.imported',
            data: { origin, entries: entries.length, sent, failed: results.length - sent },
        });
    }
    return results;
}
