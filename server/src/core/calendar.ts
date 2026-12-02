import type { AppContext } from '../context.js';
import type { Pool, Row } from '../db/pool.js';
import { actorKey, type Access } from './access.js';
import { notify } from './documents.js';

/**
 * Kalender: Fraktionskalender (automatisch angelegt), persönliche Kalender, Geburtstagskalender je Fraktion,
 * Termine mit Wiederholung, Einladungen und Zu-/Absagen je Termin einer Serie, Erinnerungen.
 *
 * Stufen: 0 blockiert, 1 ansehen, 2 einladen/teilen, 3 Termine bearbeiten, 4 verwalten.
 */
export const CAL_LEVEL = { blocked: 0, view: 1, share: 2, edit: 3, manage: 4 } as const;

export interface CalendarRow {
    id: number;
    factionId: number | null;
    owner: string | null;
    kind: 'normal' | 'birthdays';
    name: string;
    description: string | null;
    color: string;
    public: boolean;
    closed: boolean;
    isDefault: boolean;
}

export interface CalAccessEntry {
    kind: 'faction' | 'citizen';
    target: string;
    minGrade: number;
    level: number;
}

export function toCalendar(r: Row): CalendarRow {
    return {
        id: Number(r.id),
        factionId: r.faction_id != null ? Number(r.faction_id) : null,
        owner: r.owner ?? null,
        kind: r.kind,
        name: String(r.name),
        description: r.description ?? null,
        color: String(r.color),
        public: !!r.public,
        closed: !!r.closed,
        isDefault: !!r.is_default,
    };
}

/** Effektive Stufe einer Person für einen Kalender. */
export function calendarLevel(c: CalendarRow, entries: CalAccessEntry[], a: Access): number {
    if (a.superadmin) return CAL_LEVEL.manage;
    const key = actorKey(a);
    if (c.owner && c.owner === key) return CAL_LEVEL.manage;
    const personal = entries.find((e) => e.kind === 'citizen' && e.target === a.identifier);
    if (personal && personal.level === 0) return 0;
    let level = 0;
    if (c.factionId != null && a.faction?.id === c.factionId) {
        if (a.perms.has('calendar.manage')) level = CAL_LEVEL.manage;
        else if (a.perms.has('calendar.view')) level = CAL_LEVEL.view;
    }
    if (personal) level = Math.max(level, personal.level);
    for (const e of entries) {
        if (e.kind === 'faction' && e.target === a.faction?.job && (a.citizen?.jobGrade ?? -1) >= e.minGrade) level = Math.max(level, e.level);
    }
    if (c.public) level = Math.max(level, CAL_LEVEL.view);
    // Geburtstagskalender ist rein automatisch
    if (c.kind === 'birthdays') level = Math.min(level, a.perms.has('calendar.manage') || a.superadmin ? CAL_LEVEL.manage : CAL_LEVEL.view);
    return level;
}

export async function loadCalAccess(pool: Pool, ids: number[]): Promise<Map<number, CalAccessEntry[]>> {
    const out = new Map<number, CalAccessEntry[]>();
    if (!ids.length) return out;
    const [rows] = await pool.query<Row[]>('SELECT * FROM vp_calendar_access WHERE calendar_id IN (?)', [ids]);
    for (const r of rows) {
        const id = Number(r.calendar_id);
        if (!out.has(id)) out.set(id, []);
        out.get(id)!.push({ kind: r.kind, target: String(r.target), minGrade: Number(r.min_grade), level: Number(r.level) });
    }
    return out;
}

/** Legt fehlende Fraktionskalender (Termine + Geburtstage) für Fraktionen mit Modul „Kalender“ an. */
export async function ensureFactionCalendars(pool: Pool) {
    const [f] = await pool.query<Row[]>('SELECT id, label, color, modules FROM vp_factions WHERE enabled = 1');
    for (const r of f) {
        const mods: string[] = typeof r.modules === 'string' ? JSON.parse(r.modules) : r.modules;
        if (!mods.includes('calendar')) continue;
        const [have] = await pool.query<Row[]>('SELECT kind FROM vp_calendars WHERE faction_id = ? AND (is_default = 1 OR kind = ?)', [r.id, 'birthdays']);
        const kinds = new Set(have.map((x) => (x.kind === 'birthdays' ? 'b' : 'd')));
        if (!kinds.has('d'))
            await pool.query("INSERT INTO vp_calendars (faction_id, name, color, is_default, created_by) VALUES (?, ?, ?, 1, 'Automatik')", [r.id, `${r.label} – Termine`, r.color]);
        if (!kinds.has('b'))
            await pool.query("INSERT INTO vp_calendars (faction_id, kind, name, color, created_by) VALUES (?, 'birthdays', ?, '#f59e0b', 'Automatik')", [r.id, `${r.label} – Geburtstage`]);
    }
}

// ---------------------------------------------------------------- Wiederholung

export type Repeat = 'day' | 'week' | 'month' | 'year';

function addStep(d: Date, every: Repeat, n: number): Date {
    const x = new Date(d.getTime());
    if (every === 'day') x.setUTCDate(x.getUTCDate() + n);
    else if (every === 'week') x.setUTCDate(x.getUTCDate() + 7 * n);
    else if (every === 'month') x.setUTCMonth(x.getUTCMonth() + n);
    else x.setUTCFullYear(x.getUTCFullYear() + n);
    return x;
}

export const occurrenceKey = (d: Date) => d.toISOString().slice(0, 16);

/** Alle Vorkommen eines Termins, die den Zeitraum [from, to) berühren. */
export function expand(e: { start: Date; end: Date; every: Repeat | null; count: number | null; until: Date | null }, from: Date, to: Date) {
    const dur = e.end.getTime() - e.start.getTime();
    const out: { start: Date; end: Date; key: string }[] = [];
    if (!e.every) {
        if (e.start < to && new Date(e.start.getTime() + dur) > from) out.push({ start: e.start, end: e.end, key: '' });
        return out;
    }
    for (let i = 0; i < 2000; i++) {
        if (e.count && i >= e.count) break;
        const s = addStep(e.start, e.every, i);
        if (e.until && s > e.until) break;
        if (s >= to) break;
        const en = new Date(s.getTime() + dur);
        if (en > from) out.push({ start: s, end: en, key: occurrenceKey(s) });
    }
    return out;
}

// ---------------------------------------------------------------- Erinnerungen

/**
 * Schickt Erinnerungen X Minuten vor Beginn an alle Zugesagten/Eingeladenen und den Ersteller
 * (Benachrichtigung in VantPad und Hinweis im Spiel). Jedes Vorkommen nur einmal.
 */
export async function runCalendarReminders(ctx: AppContext): Promise<number> {
    const pool = ctx.requirePool();
    const now = new Date();
    const horizon = new Date(now.getTime() + 7 * 86400_000);
    const [rows] = await pool.query<Row[]>(
        `SELECT e.* FROM vp_calendar_entries e JOIN vp_calendars c ON c.id = e.calendar_id
         WHERE e.deleted_at IS NULL AND c.deleted_at IS NULL AND e.reminder_minutes IS NOT NULL
         AND (e.repeat_every IS NOT NULL OR e.start_at BETWEEN UTC_TIMESTAMP() AND DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY))`,
    );
    let sent = 0;
    for (const e of rows) {
        const occ = expand(
            { start: new Date(e.start_at), end: new Date(e.end_at), every: e.repeat_every ?? null, count: e.repeat_count ?? null, until: e.repeat_until ? new Date(e.repeat_until) : null },
            now,
            horizon,
        );
        for (const o of occ) {
            const due = o.start.getTime() - Number(e.reminder_minutes) * 60_000;
            if (due > now.getTime() || o.start <= now) continue;
            const key = o.key || 'single';
            const [res] = await pool.query<any>('INSERT IGNORE INTO vp_calendar_reminders_sent (entry_id, occurrence) VALUES (?, ?)', [e.id, key]);
            if (!res.affectedRows) continue;
            const [people] = await pool.query<Row[]>(
                "SELECT DISTINCT identifier FROM vp_calendar_rsvp WHERE entry_id = ? AND (occurrence = '' OR occurrence = ?) AND response IN ('invited','yes','maybe')",
                [e.id, o.key],
            );
            const [no] = await pool.query<Row[]>("SELECT identifier FROM vp_calendar_rsvp WHERE entry_id = ? AND occurrence = ? AND response = 'no'", [e.id, o.key]);
            const declined = new Set(no.map((r) => String(r.identifier)));
            const targets = new Set(people.map((r) => String(r.identifier)).filter((i) => !declined.has(i)));
            if (e.creator) targets.add(String(e.creator));
            const when = o.start.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Berlin' });
            for (const ident of targets) {
                await notify(pool, ident, 'calendar.reminder', `Termin: ${e.title}`, `Beginnt ${when}${e.location ? ` · ${e.location}` : ''}`, `/calendar?entry=${e.id}`);
                ctx.queueCommand({ identifier: ident, type: 'notify', title: 'Termin', text: `${e.title} – ${when}` });
            }
            sent++;
        }
    }
    return sent;
}
