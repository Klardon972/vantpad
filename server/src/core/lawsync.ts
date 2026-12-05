/**
 * Automatischer Abgleich des Gesetzbuchs mit der Gesetz-Website (Rechtsinformationssystem Vantage City).
 *
 * Die Website liest alle Gesetze aus einer Datei `data/laws.js` (`const VC_LAWS = [ … ]`). VantPad lädt diese Datei
 * regelmäßig, liest das Feld als JSON (es wird kein fremder Code ausgeführt) und gleicht Vorschrift für Vorschrift ab:
 *  - neue Gesetzbücher und Vorschriften werden übernommen (an der passenden Stelle eingeordnet)
 *  - geänderte Vorschriften werden aktualisiert, Strafenrechner rechnet sofort mit den neuen Werten
 *  - auf der Website entfernte Vorschriften werden entfernt
 * Lokale Änderungen haben Vorrang: Wurde eine Vorschrift in VantPad bearbeitet oder gelöscht, bleibt sie so und wird als
 * „lokal geändert“ gemeldet. Dafür merkt sich jede Vorschrift Herkunft (`source_key`) und zuletzt übernommenen Stand
 * (`source_hash`).
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Pool, Row } from '../db/pool.js';
import { audit } from './audit.js';

export const DEFAULT_LAW_URL = 'https://bundesgericht-vantage.pages.dev/data/laws.js';
const TAGS = ['V', 'C', 'G', 'OWi', 'STR'];

export interface LawSyncSettings {
    enabled: boolean;
    url: string;
    intervalHours: number;
}

export interface LawSyncResult {
    at: string;
    ok: boolean;
    error?: string;
    books: number;
    laws: number;
    addedBooks: number;
    added: number;
    updated: number;
    removed: number;
    unchanged: number;
    /** Lokal geänderte Vorschriften, die nicht überschrieben wurden. */
    kept: { book: string; num: string; title: string; reason: string }[];
    changes: { book: string; num: string; title: string; kind: 'added' | 'updated' | 'removed' }[];
}

const paragraphSchema = z.object({
    num: z.union([z.string(), z.number()]).transform(String),
    title: z.string().default(''),
    tags: z.array(z.string()).optional().default([]),
    text: z.string().optional().default(''),
    penalty: z.string().nullable().optional(),
    consequences: z.string().nullable().optional(),
    note: z.string().nullable().optional(),
    refs: z.array(z.string()).nullable().optional(),
});
const bookSchema = z.object({
    id: z.string().min(1).max(40),
    title: z.string().max(160),
    short: z.string().max(20),
    subtitle: z.string().nullable().optional(),
    desc: z.string().nullable().optional(),
    category: z.string().nullable().optional(),
    authority: z.string().nullable().optional(),
    version: z.string().nullable().optional(),
    chapters: z.array(z.object({ part: z.string().nullable().optional(), title: z.string().nullable().optional(), paragraphs: z.array(paragraphSchema) })),
});
export type RemoteBook = z.infer<typeof bookSchema>;

/** `data/laws.js` lesen, ohne den Code auszuführen: das Array hinter `VC_LAWS =` ist reines JSON. */
export function parseLawsJs(src: string): RemoteBook[] {
    const m = src.search(/VC_LAWS\s*=\s*\[/);
    const trimmed = src.trim();
    let json: string;
    if (m >= 0) {
        const start = src.indexOf('[', m);
        // Ende des Arrays: letzte „]“ vor dem abschließenden Semikolon der Zuweisung
        const end = src.indexOf('];', start);
        const last = end >= 0 ? end : src.lastIndexOf(']');
        json = src.slice(start, last + 1);
    } else if (trimmed.startsWith('[')) {
        json = trimmed; // reine JSON-Datei
    } else {
        throw new Error('In der Datei wurde kein Gesetzesverzeichnis (VC_LAWS) gefunden.');
    }
    let data: unknown;
    try {
        data = JSON.parse(json);
    } catch (e) {
        throw new Error(`Gesetzesverzeichnis ist kein gültiges JSON: ${(e as Error).message}`);
    }
    const parsed = z.array(bookSchema).min(1).safeParse(data);
    if (!parsed.success) throw new Error(`Gesetzesverzeichnis hat ein unerwartetes Format: ${parsed.error.issues[0]?.message ?? ''}`);
    return parsed.data;
}

interface Norm {
    part: string | null;
    chapter: string | null;
    num: string;
    title: string;
    tags: string[];
    text: string;
    penalty: string | null;
    consequences: string | null;
    note: string | null;
    refs: string[];
}

const nz = (v: unknown) => (v == null || v === '' ? null : String(v));
const arr = (v: unknown): string[] => {
    if (v == null) return [];
    const a = typeof v === 'string' ? JSON.parse(v) : v;
    return Array.isArray(a) ? a.map(String) : [];
};

function normRemote(p: RemoteBook['chapters'][number]['paragraphs'][number], ch: RemoteBook['chapters'][number]): Norm {
    return {
        part: nz(ch.part),
        chapter: nz(ch.title),
        num: String(p.num).slice(0, 30),
        title: String(p.title).slice(0, 255),
        tags: (p.tags ?? []).filter((t) => TAGS.includes(t)),
        text: String(p.text ?? ''),
        penalty: nz(p.penalty),
        consequences: nz(p.consequences),
        note: nz(p.note),
        refs: p.refs ?? [],
    };
}

function normRow(r: Row): Norm {
    return {
        part: nz(r.part),
        chapter: nz(r.chapter),
        num: String(r.num),
        title: String(r.title),
        tags: arr(r.tags),
        text: String(r.text ?? ''),
        penalty: nz(r.penalty),
        consequences: nz(r.consequences),
        note: nz(r.note),
        refs: arr(r.refs),
    };
}

const hashOf = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const bookMeta = (b: RemoteBook) => ({
    short: b.short,
    title: b.title,
    subtitle: nz(b.subtitle),
    description: nz(b.desc),
    category: b.category === 'verordnung' ? 'verordnung' : 'gesetz',
    authority: nz(b.authority),
    version: nz(b.version),
});
const bookMetaRow = (r: Row) => ({
    short: String(r.short),
    title: String(r.title),
    subtitle: nz(r.subtitle),
    description: nz(r.description),
    category: String(r.category),
    authority: nz(r.authority),
    version: nz(r.version),
});

/** Vorschriften eines Buchs mit eindeutigen Schlüsseln (Nummern können mehrfach vorkommen, z. B. § 29 BtMG). */
function keyed<T>(slug: string, items: T[], num: (x: T) => string) {
    const seen = new Map<string, number>();
    return items.map((x) => {
        const n = num(x);
        const i = (seen.get(n) ?? 0) + 1;
        seen.set(n, i);
        return { key: `${slug}:${n}#${i}`.slice(0, 80), item: x };
    });
}

export async function getLawSyncSettings(pool: Pool): Promise<LawSyncSettings> {
    const [r] = await pool.query<Row[]>("SELECT v FROM vp_settings WHERE k = 'law_sync'");
    const v = r[0]?.v ? (typeof r[0].v === 'string' ? JSON.parse(r[0].v) : r[0].v) : {};
    return {
        enabled: v.enabled !== false,
        url: typeof v.url === 'string' && v.url ? v.url : DEFAULT_LAW_URL,
        intervalHours: Number(v.intervalHours) > 0 ? Number(v.intervalHours) : 6,
    };
}

export async function setLawSyncSettings(pool: Pool, s: LawSyncSettings) {
    await pool.query("INSERT INTO vp_settings (k, v) VALUES ('law_sync', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [JSON.stringify(s)]);
}

export async function lastLawSync(pool: Pool): Promise<LawSyncResult | null> {
    const [r] = await pool.query<Row[]>("SELECT v FROM vp_settings WHERE k = 'law_sync_status'");
    if (!r[0]?.v) return null;
    return typeof r[0].v === 'string' ? JSON.parse(r[0].v) : r[0].v;
}

/** Datei laden (Zeitlimit, Größenbegrenzung). */
export async function fetchLaws(url: string): Promise<RemoteBook[]> {
    if (!/^https?:\/\//i.test(url)) throw new Error('Adresse muss mit http:// oder https:// beginnen.');
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { accept: 'application/javascript, application/json, text/plain' } });
    if (!res.ok) throw new Error(`Gesetz-Website antwortet mit ${res.status}.`);
    const text = await res.text();
    if (text.length > 20_000_000) throw new Error('Datei ist unerwartet groß.');
    return parseLawsJs(text);
}

/**
 * Abgleich durchführen. `remote` = gelesenes Verzeichnis. Gibt das Ergebnis zurück und speichert es als letzten Stand.
 */
export async function syncLaws(pool: Pool, remote: RemoteBook[], who?: { key: string; name: string }): Promise<LawSyncResult> {
    const actor = who?.name ?? 'Abgleich';
    const out: LawSyncResult = {
        at: new Date().toISOString(),
        ok: true,
        books: remote.length,
        laws: 0,
        addedBooks: 0,
        added: 0,
        updated: 0,
        removed: 0,
        unchanged: 0,
        kept: [],
        changes: [],
    };
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        for (const rb of remote) {
            const meta = bookMeta(rb);
            const metaHash = hashOf(meta);
            // ---------------------------------------------------------------- Gesetzbuch
            const [bk] = await conn.query<Row[]>('SELECT * FROM vp_law_books WHERE slug = ? FOR UPDATE', [rb.id]);
            let book = bk[0];
            if (!book) {
                const [res] = await conn.query<any>(
                    'INSERT INTO vp_law_books (slug, short, title, subtitle, description, category, authority, version, source, source_hash, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(b.sort_order), 0) + 10 FROM vp_law_books b))',
                    [rb.id, meta.short, meta.title, meta.subtitle, meta.description, meta.category, meta.authority, meta.version, 'vantage-city', metaHash],
                );
                out.addedBooks++;
                const [nb] = await conn.query<Row[]>('SELECT * FROM vp_law_books WHERE id = ?', [res.insertId]);
                book = nb[0];
            } else if (book.deleted_at) {
                // lokal gelöscht: nicht wieder anlegen
                out.kept.push({ book: rb.short, num: '', title: rb.title, reason: 'Gesetzbuch wurde in VantPad gelöscht' });
                continue;
            } else {
                const localHash = hashOf(bookMetaRow(book));
                const untouched = !book.source_hash || book.source_hash === localHash;
                if (localHash === metaHash) {
                    if (book.source_hash !== metaHash) await conn.query('UPDATE vp_law_books SET source_hash = ? WHERE id = ?', [metaHash, book.id]);
                } else if (untouched && (book.source_hash || book.source === 'vantage-city')) {
                    await conn.query(
                        'UPDATE vp_law_books SET short = ?, title = ?, subtitle = ?, description = ?, category = ?, authority = ?, version = ?, source_hash = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
                        [meta.short, meta.title, meta.subtitle, meta.description, meta.category, meta.authority, meta.version, metaHash, book.id],
                    );
                }
            }
            const bookId = Number(book.id);

            // ---------------------------------------------------------------- Vorschriften
            const remoteItems = keyed(
                rb.id,
                rb.chapters.flatMap((ch) => ch.paragraphs.map((p) => normRemote(p, ch))),
                (x) => x.num,
            );
            out.laws += remoteItems.length;
            const [rowsAll] = await conn.query<Row[]>('SELECT * FROM vp_laws WHERE book_id = ? ORDER BY sort_order, id FOR UPDATE', [bookId]);
            // Erste Verknüpfung: übernommene Vorschriften ohne Schlüssel in Reihenfolge zuordnen
            const unkeyed = rowsAll.filter((r) => !r.source_key);
            if (unkeyed.length && !rowsAll.some((r) => r.source_key)) {
                const byKey = new Map(remoteItems.map((x) => [x.key, x.item]));
                for (const k of keyed(rb.id, unkeyed, (r) => String(r.num))) {
                    if (!byKey.has(k.key)) continue;
                    const local = normRow(k.item);
                    const remoteHash = hashOf(byKey.get(k.key));
                    // Gleicher Inhalt oder unverändert importiert → gilt als Stand der Website; sonst als lokal geändert
                    const imported = String(k.item.updated_by ?? '') === 'Import';
                    const base = hashOf(local) === remoteHash ? remoteHash : imported ? hashOf(local) : 'lokal';
                    await conn.query('UPDATE vp_laws SET source_key = ?, source_hash = ? WHERE id = ?', [k.key, base, k.item.id]);
                    k.item.source_key = k.key;
                    k.item.source_hash = base;
                }
            }
            const local = new Map<string, Row>();
            for (const r of rowsAll) if (r.source_key) local.set(String(r.source_key), r);

            let prevId: number | null = null;
            for (const { key, item } of remoteItems) {
                const remoteHash = hashOf(item);
                const row = local.get(key);
                if (!row) {
                    // neu: hinter der vorherigen Vorschrift der Website einordnen
                    let sort: number;
                    const prev = prevId != null ? rowsAll.find((r) => Number(r.id) === prevId) : null;
                    if (prev) {
                        sort = Number(prev.sort_order) + 1;
                        await conn.query('UPDATE vp_laws SET sort_order = sort_order + 10 WHERE book_id = ? AND sort_order >= ?', [bookId, sort]);
                        for (const r of rowsAll) if (Number(r.sort_order) >= sort) r.sort_order = Number(r.sort_order) + 10;
                    } else {
                        const [mn] = await conn.query<Row[]>('SELECT COALESCE(MIN(sort_order), 10) - 10 AS n FROM vp_laws WHERE book_id = ?', [bookId]);
                        sort = Number(mn[0].n);
                    }
                    const [res] = await conn.query<any>(
                        'INSERT INTO vp_laws (book_id, part, chapter, num, title, tags, text, penalty, consequences, note, refs, sort_order, updated_by, source_key, source_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                        [bookId, item.part, item.chapter, item.num, item.title, JSON.stringify(item.tags), item.text, item.penalty, item.consequences, item.note, item.refs.length ? JSON.stringify(item.refs) : null, sort, actor, key, remoteHash],
                    );
                    const added = { id: res.insertId, sort_order: sort, source_key: key };
                    rowsAll.push(added as unknown as Row);
                    prevId = Number(res.insertId);
                    out.added++;
                    out.changes.push({ book: rb.short, num: item.num, title: item.title, kind: 'added' });
                    continue;
                }
                prevId = Number(row.id);
                const localHash = hashOf(normRow(row));
                if (row.deleted_at && row.source_hash === 'geloescht') {
                    // vom Abgleich entfernt und auf der Website wieder da → wiederherstellen
                    await conn.query(
                        'UPDATE vp_laws SET deleted_at = NULL, part = ?, chapter = ?, num = ?, title = ?, tags = ?, text = ?, penalty = ?, consequences = ?, note = ?, refs = ?, updated_by = ?, updated_at = UTC_TIMESTAMP(), source_hash = ? WHERE id = ?',
                        [item.part, item.chapter, item.num, item.title, JSON.stringify(item.tags), item.text, item.penalty, item.consequences, item.note, item.refs.length ? JSON.stringify(item.refs) : null, actor, remoteHash, row.id],
                    );
                    out.added++;
                    out.changes.push({ book: rb.short, num: item.num, title: item.title, kind: 'added' });
                    continue;
                }
                if (row.deleted_at) {
                    if (row.source_hash !== remoteHash) {
                        out.kept.push({ book: rb.short, num: item.num, title: item.title, reason: 'in VantPad gelöscht' });
                    }
                    continue;
                }
                if (localHash === remoteHash) {
                    if (row.source_hash !== remoteHash) await conn.query('UPDATE vp_laws SET source_hash = ? WHERE id = ?', [remoteHash, row.id]);
                    out.unchanged++;
                    continue;
                }
                if (row.source_hash !== localHash) {
                    // lokal bearbeitet → nicht überschreiben
                    out.kept.push({ book: rb.short, num: item.num, title: String(row.title), reason: row.source_hash === remoteHash ? 'in VantPad bearbeitet' : 'in VantPad bearbeitet, Website hat eine neue Fassung' });
                    continue;
                }
                await conn.query(
                    'UPDATE vp_laws SET part = ?, chapter = ?, num = ?, title = ?, tags = ?, text = ?, penalty = ?, consequences = ?, note = ?, refs = ?, updated_by = ?, updated_at = UTC_TIMESTAMP(), source_hash = ? WHERE id = ?',
                    [item.part, item.chapter, item.num, item.title, JSON.stringify(item.tags), item.text, item.penalty, item.consequences, item.note, item.refs.length ? JSON.stringify(item.refs) : null, actor, remoteHash, row.id],
                );
                out.updated++;
                out.changes.push({ book: rb.short, num: item.num, title: item.title, kind: 'updated' });
            }
            // Auf der Website entfernt
            const remoteKeys = new Set(remoteItems.map((x) => x.key));
            for (const [key, row] of local) {
                if (remoteKeys.has(key) || row.deleted_at) continue;
                if (hashOf(normRow(row)) !== row.source_hash) {
                    out.kept.push({ book: rb.short, num: String(row.num), title: String(row.title), reason: 'auf der Website entfernt, in VantPad bearbeitet' });
                    continue;
                }
                await conn.query("UPDATE vp_laws SET deleted_at = UTC_TIMESTAMP(), updated_by = ?, source_hash = 'geloescht' WHERE id = ?", [actor, row.id]);
                out.removed++;
                out.changes.push({ book: rb.short, num: String(row.num), title: String(row.title), kind: 'removed' });
            }
        }
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
    out.kept = out.kept.slice(0, 100);
    out.changes = out.changes.slice(0, 200);
    await pool.query("INSERT INTO vp_settings (k, v) VALUES ('law_sync_status', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [JSON.stringify(out)]);
    if (out.added || out.updated || out.removed || out.addedBooks) {
        await audit(pool, {
            actor: who?.key ?? null,
            actorType: who ? 'user' : 'system',
            action: 'laws.synced',
            data: { addedBooks: out.addedBooks, added: out.added, updated: out.updated, removed: out.removed, kept: out.kept.length },
        });
    }
    return out;
}

/** Abgleich mit Laden der Datei; Fehler werden als letzter Stand gespeichert, nicht geworfen. */
export async function runLawSync(pool: Pool, who?: { key: string; name: string }): Promise<LawSyncResult> {
    const s = await getLawSyncSettings(pool);
    try {
        const remote = await fetchLaws(s.url);
        return await syncLaws(pool, remote, who);
    } catch (e) {
        const fail: LawSyncResult = {
            at: new Date().toISOString(),
            ok: false,
            error: (e as Error).message,
            books: 0,
            laws: 0,
            addedBooks: 0,
            added: 0,
            updated: 0,
            removed: 0,
            unchanged: 0,
            kept: [],
            changes: [],
        };
        await pool.query("INSERT INTO vp_settings (k, v) VALUES ('law_sync_status', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [JSON.stringify(fail)]);
        return fail;
    }
}

/** Für den Hintergrundablauf: nur, wenn eingeschaltet und das Intervall abgelaufen ist. */
export async function lawSyncDue(pool: Pool) {
    const s = await getLawSyncSettings(pool);
    if (!s.enabled) return false;
    const last = await lastLawSync(pool);
    if (!last) return true;
    const wait = last.ok ? s.intervalHours * 3600_000 : Math.min(s.intervalHours * 3600_000, 30 * 60_000);
    return Date.now() - new Date(last.at).getTime() >= wait;
}
