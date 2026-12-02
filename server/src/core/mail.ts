import type { AppContext } from '../context.js';
import type { Pool, Row } from '../db/pool.js';
import { actorKey, type Access } from './access.js';

/**
 * Nachrichten: Postfächer für Personen (automatisch je Charakter) und Fraktionen (automatisch je Fraktion mit Modul „Nachrichten“).
 * Stufen: 0 blockiert, 1 lesen, 2 schreiben, 3 verwalten.
 */
export const BOX_LEVEL = { blocked: 0, read: 1, write: 2, manage: 3 } as const;

export interface Mailbox {
    id: number;
    address: string;
    label: string;
    kind: 'person' | 'faction';
    identifier: string | null;
    factionId: number | null;
    signature: string | null;
    disabled: boolean;
}

export interface BoxAccessEntry {
    kind: 'faction' | 'citizen';
    target: string;
    minGrade: number;
    level: number;
}

export function toMailbox(r: Row): Mailbox {
    return {
        id: Number(r.id),
        address: String(r.address),
        label: String(r.label),
        kind: r.kind,
        identifier: r.identifier ?? null,
        factionId: r.faction_id != null ? Number(r.faction_id) : null,
        signature: r.signature ?? null,
        disabled: !!r.disabled,
    };
}

function slug(s: string) {
    return s
        .toLowerCase()
        .replace(/ä/g, 'ae')
        .replace(/ö/g, 'oe')
        .replace(/ü/g, 'ue')
        .replace(/ß/g, 'ss')
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '.')
        .replace(/^\.+|\.+$/g, '')
        .slice(0, 60);
}

async function freeAddress(pool: Pool, base: string) {
    const b = base || 'postfach';
    for (let i = 0; i < 100; i++) {
        const a = i ? `${b}${i + 1}` : b;
        const [r] = await pool.query<Row[]>('SELECT 1 FROM vp_mailboxes WHERE address = ?', [a]);
        if (!r.length) return a;
    }
    return `${b}.${Date.now()}`;
}

/** Persönliches Postfach eines Charakters (wird bei Bedarf angelegt, Name bleibt aktuell). */
export async function personalBox(ctx: AppContext, identifier: string): Promise<Mailbox | null> {
    const pool = ctx.requirePool();
    const [r] = await pool.query<Row[]>('SELECT * FROM vp_mailboxes WHERE identifier = ?', [identifier]);
    const c = await ctx.adapter?.getCitizen(identifier);
    if (r[0]) {
        const box = toMailbox(r[0]);
        const label = c ? `${c.firstname} ${c.lastname}` : null;
        if (label && label !== box.label) {
            await pool.query('UPDATE vp_mailboxes SET label = ? WHERE id = ?', [label, box.id]);
            box.label = label;
        }
        return box;
    }
    if (!c) return null;
    const address = await freeAddress(pool, slug(`${c.firstname}.${c.lastname}`));
    try {
        await pool.query("INSERT INTO vp_mailboxes (address, label, kind, identifier) VALUES (?, ?, 'person', ?)", [address, `${c.firstname} ${c.lastname}`, identifier]);
    } catch (e: any) {
        if (e.code !== 'ER_DUP_ENTRY') throw e;
    }
    const [n] = await pool.query<Row[]>('SELECT * FROM vp_mailboxes WHERE identifier = ?', [identifier]);
    return toMailbox(n[0]);
}

/** Fraktionspostfächer für alle Fraktionen mit Modul „Nachrichten“ anlegen. */
export async function ensureFactionBoxes(pool: Pool) {
    const [f] = await pool.query<Row[]>(
        'SELECT f.id, f.job, f.label, f.modules, m.id AS box FROM vp_factions f LEFT JOIN vp_mailboxes m ON m.faction_id = f.id WHERE f.enabled = 1',
    );
    for (const r of f) {
        const mods: string[] = typeof r.modules === 'string' ? JSON.parse(r.modules) : r.modules;
        if (!mods.includes('mail') || r.box) continue;
        const address = await freeAddress(pool, slug(String(r.job)));
        await pool.query("INSERT IGNORE INTO vp_mailboxes (address, label, kind, faction_id) VALUES (?, ?, 'faction', ?)", [address, r.label, r.id]);
    }
}

export async function loadBoxAccess(pool: Pool, ids: number[]) {
    const out = new Map<number, BoxAccessEntry[]>();
    if (!ids.length) return out;
    const [rows] = await pool.query<Row[]>('SELECT * FROM vp_mailbox_access WHERE mailbox_id IN (?)', [ids]);
    for (const r of rows) {
        const id = Number(r.mailbox_id);
        if (!out.has(id)) out.set(id, []);
        out.get(id)!.push({ kind: r.kind, target: String(r.target), minGrade: Number(r.min_grade), level: Number(r.level) });
    }
    return out;
}

export function boxLevel(b: Mailbox, entries: BoxAccessEntry[], a: Access): number {
    if (b.kind === 'person') {
        if (b.identifier && b.identifier === a.identifier) return a.perms.has('mail.use') || a.superadmin ? BOX_LEVEL.manage : BOX_LEVEL.read;
        // Fremde persönliche Postfächer nur über ausdrückliche Freigabe (z. B. Vertretung)
    }
    if (a.superadmin && b.kind === 'faction') return BOX_LEVEL.manage;
    const personal = entries.find((e) => e.kind === 'citizen' && e.target === a.identifier);
    if (personal && personal.level === 0) return 0;
    let level = 0;
    if (b.kind === 'faction' && b.factionId === a.faction?.id) {
        if (a.perms.has('mail.manage')) level = BOX_LEVEL.manage;
        else if (a.perms.has('mail.use')) level = BOX_LEVEL.write;
    }
    if (personal) level = Math.max(level, personal.level);
    for (const e of entries) if (e.kind === 'faction' && e.target === a.faction?.job && (a.citizen?.jobGrade ?? -1) >= e.minGrade) level = Math.max(level, e.level);
    if (b.disabled) level = Math.min(level, BOX_LEVEL.read);
    return level;
}

/** Alle Postfächer, auf die die Person Zugriff hat (eigenes zuerst). */
export async function myBoxes(ctx: AppContext, a: Access): Promise<(Mailbox & { level: number })[]> {
    const pool = ctx.requirePool();
    await ensureFactionBoxes(pool);
    if (a.identifier && (a.perms.has('mail.use') || a.superadmin)) await personalBox(ctx, a.identifier);
    const [rows] = await pool.query<Row[]>(
        `SELECT m.* FROM vp_mailboxes m WHERE m.identifier = ? OR (m.kind = 'faction' AND (? OR m.faction_id = ?))
         OR EXISTS (SELECT 1 FROM vp_mailbox_access x WHERE x.mailbox_id = m.id AND ((x.kind = 'citizen' AND x.target = ?) OR (x.kind = 'faction' AND x.target = ?)))
         ORDER BY m.kind = 'person' DESC, m.label`,
        [a.identifier ?? '\u0000', a.superadmin, a.faction?.id ?? -1, a.identifier ?? '\u0000', a.faction?.job ?? '\u0000'],
    );
    const boxes = rows.map(toMailbox);
    const acc = await loadBoxAccess(pool, boxes.map((b) => b.id));
    return boxes.map((b) => ({ ...b, level: boxLevel(b, acc.get(b.id) ?? [], a) })).filter((b) => b.level > 0);
}

/** Wer bei einem Postfach benachrichtigt wird: Inhaber bzw. bei Fraktionspostfächern niemand einzeln (Zähler genügt). */
export function boxOwner(b: Mailbox): string | null {
    return b.kind === 'person' ? b.identifier : null;
}

export { actorKey };
