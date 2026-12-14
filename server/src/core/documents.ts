import { publish } from './live.js';
import type { Pool, Row } from '../db/pool.js';
import type { Access } from './access.js';
import { actorKey } from './access.js';

/**
 * Zugriffsstufen auf ein Dokument (wie FiveNet): jede Stufe schließt die niedrigeren ein.
 */
export const LEVEL = { blocked: 0, view: 1, comment: 2, status: 3, access: 4, edit: 5 } as const;
export const LEVEL_LABELS = ['Blockiert', 'Ansehen', 'Kommentieren', 'Status ändern', 'Zugriff verwalten', 'Bearbeiten'];

export interface AccessEntry {
    kind: 'faction' | 'citizen';
    target: string;
    minGrade: number;
    level: number;
}

export interface DocRow {
    id: number;
    faction_id: number | null;
    creator: string;
    draft: boolean;
    public: boolean;
    closed: boolean;
    deleted_at: string | null;
}

export function toDoc(r: Row): DocRow {
    return {
        id: Number(r.id),
        faction_id: r.faction_id == null ? null : Number(r.faction_id),
        creator: String(r.creator),
        draft: !!r.draft,
        public: !!r.public,
        closed: !!r.closed,
        deleted_at: r.deleted_at ?? null,
    };
}

/**
 * Effektive Stufe eines Nutzers auf ein Dokument.
 * Ersteller, Serveradmins und Personen mit „Fremde Dokumente bearbeiten“ (nur eigene Fraktion) haben Vollzugriff.
 * Ein persönlicher „Blockiert“-Eintrag schlägt Fraktionsfreigaben. Entwürfe sieht nur, wer bearbeiten darf.
 */
export function effectiveLevel(doc: DocRow, entries: AccessEntry[], a: Access): number {
    if (a.superadmin) return LEVEL.edit;
    if (!a.perms.has('documents.view')) return 0;
    if (doc.creator === actorKey(a)) return LEVEL.edit;
    if (a.perms.has('documents.edit_all') && doc.faction_id != null && a.faction?.id === doc.faction_id) return LEVEL.edit;
    const own = a.identifier ? entries.find((e) => e.kind === 'citizen' && e.target === a.identifier) : undefined;
    if (own && own.level === 0) return 0;
    let level = own?.level ?? 0;
    const job = a.faction?.job;
    const grade = a.citizen?.jobGrade ?? -1;
    for (const e of entries) if (e.kind === 'faction' && job && e.target === job && e.minGrade <= grade) level = Math.max(level, e.level);
    if (doc.public) level = Math.max(level, LEVEL.view);
    if (doc.draft && level < LEVEL.edit) return 0;
    return level;
}

/**
 * SQL-Bedingung mit denselben Regeln für Listen (gibt Bedingung und Parameter zurück).
 * Muss mit effectiveLevel übereinstimmen – der E2E-Test prüft beide Wege.
 */
export function accessSql(a: Access, alias = 'd'): { sql: string; params: unknown[] } {
    if (a.superadmin) return { sql: '1=1', params: [] };
    if (!a.perms.has('documents.view')) return { sql: '1=0', params: [] };
    const key = actorKey(a);
    const editAll = a.perms.has('documents.edit_all') && a.faction ? a.faction.id : -1;
    const ident = a.identifier ?? '\u0000';
    const job = a.faction?.job ?? '\u0000';
    const grade = a.citizen?.jobGrade ?? -1;
    const sql = `(${alias}.creator = ? OR ${alias}.faction_id = ? OR (
        ${alias}.draft = 0
        AND NOT EXISTS (SELECT 1 FROM vp_doc_access x WHERE x.document_id = ${alias}.id AND x.kind = 'citizen' AND x.target = ? AND x.level = 0)
        AND (${alias}.public = 1
          OR EXISTS (SELECT 1 FROM vp_doc_access x WHERE x.document_id = ${alias}.id AND x.kind = 'citizen' AND x.target = ? AND x.level >= 1)
          OR EXISTS (SELECT 1 FROM vp_doc_access x WHERE x.document_id = ${alias}.id AND x.kind = 'faction' AND x.target = ? AND x.min_grade <= ? AND x.level >= 1))
    ))`;
    return { sql, params: [key, editAll, ident, ident, job, grade] };
}

export async function loadEntries(pool: Pool, docId: number): Promise<AccessEntry[]> {
    const [rows] = await pool.query<Row[]>('SELECT kind, target, min_grade, level FROM vp_doc_access WHERE document_id = ? ORDER BY kind, target', [docId]);
    return rows.map((r) => ({ kind: r.kind, target: String(r.target), minGrade: Number(r.min_grade), level: Number(r.level) }));
}

export async function saveEntries(pool: Pool, docId: number, entries: AccessEntry[]) {
    await pool.query('DELETE FROM vp_doc_access WHERE document_id = ?', [docId]);
    const seen = new Set<string>();
    const rows = entries
        .filter((e) => {
            const k = `${e.kind}:${e.target}`;
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
        })
        .map((e) => [docId, e.kind, e.target, e.kind === 'faction' ? e.minGrade : 0, e.level]);
    if (rows.length) await pool.query('INSERT INTO vp_doc_access (document_id, kind, target, min_grade, level) VALUES ?', [rows]);
}

export async function logActivity(pool: Pool, docId: number, type: string, actor: string | null, actorName: string | null, data?: unknown) {
    await pool.query('INSERT INTO vp_doc_activity (document_id, type, actor, actor_name, data) VALUES (?, ?, ?, ?, ?)', [
        docId,
        type,
        actor,
        actorName,
        data === undefined ? null : JSON.stringify(data),
    ]);
}

export async function notify(pool: Pool, identifier: string | null | undefined, kind: string, title: string, body: string | null, link: string | null) {
    if (!identifier || identifier.startsWith('account:')) return;
    await pool.query('INSERT INTO vp_notifications (identifier, kind, title, body, link) VALUES (?, ?, ?, ?, ?)', [identifier, kind, title.slice(0, 160), body?.slice(0, 500) ?? null, link]);
    publish('notifications', identifier);
}

/**
 * Regelmäßige Abläufe: fällige Erinnerungen als Benachrichtigung zustellen,
 * Dokumente mit „automatisch schließen nach N Tagen ohne Änderung“ schließen.
 */
export async function runDocumentWorkflows(pool: Pool): Promise<{ reminders: number; closed: number }> {
    const [due] = await pool.query<Row[]>(
        `SELECT r.id, r.identifier, r.message, d.id AS doc_id, d.title FROM vp_doc_reminders r JOIN vp_documents d ON d.id = r.document_id
         WHERE r.done = 0 AND r.remind_at <= UTC_TIMESTAMP() AND d.deleted_at IS NULL LIMIT 200`,
    );
    for (const r of due) {
        await notify(pool, r.identifier, 'document.reminder', `Erinnerung: ${r.title}`, r.message ?? null, `/documents/${r.doc_id}`);
        await pool.query('UPDATE vp_doc_reminders SET done = 1 WHERE id = ?', [r.id]);
    }
    const [stale] = await pool.query<Row[]>(
        `SELECT id, creator, title FROM vp_documents WHERE closed = 0 AND draft = 0 AND deleted_at IS NULL AND auto_close_days IS NOT NULL
         AND updated_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL auto_close_days DAY) LIMIT 200`,
    );
    for (const d of stale) {
        await pool.query('UPDATE vp_documents SET closed = 1, closed_at = UTC_TIMESTAMP() WHERE id = ?', [d.id]);
        await logActivity(pool, Number(d.id), 'closed', null, 'Automatik', { reason: 'auto_close' });
        await notify(pool, d.creator, 'document.auto_closed', `Automatisch geschlossen: ${d.title}`, 'Das Dokument wurde wegen Inaktivität geschlossen.', `/documents/${d.id}`);
    }
    return { reminders: due.length, closed: stale.length };
}
