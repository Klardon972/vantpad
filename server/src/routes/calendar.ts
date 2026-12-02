import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorKey, actorName, type Access } from '../core/access.js';
import { authenticate } from '../core/auth.js';
import { CAL_LEVEL, calendarLevel, ensureFactionCalendars, expand, loadCalAccess, toCalendar, type CalAccessEntry, type CalendarRow } from '../core/calendar.js';
import { notify } from '../core/documents.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';

/** Geburtsdatum aus dem Framework lesen: "1990-04-12", "12/04/1990", "12.04.1990". */
export function parseDob(s: string | null | undefined): { day: number; month: number; year: number } | null {
    if (!s) return null;
    const t = String(s).trim();
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
    if (m) return { year: +m[1], month: +m[2], day: +m[3] };
    m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/.exec(t);
    if (m) return { day: +m[1], month: +m[2], year: +m[3] };
    const d = new Date(t);
    return isNaN(d.getTime()) ? null : { day: d.getUTCDate(), month: d.getUTCMonth() + 1, year: d.getUTCFullYear() };
}

const RSVP = ['yes', 'maybe', 'no'] as const;

export function calendarRoutes(app: FastifyInstance, ctx: AppContext) {
    let ensured = 0;
    async function auth(req: FastifyRequest) {
        const { session, access } = await authenticate(ctx, req);
        const pool = ctx.requirePool();
        // Fraktionskalender bei Bedarf anlegen (z. B. Modul gerade aktiviert), höchstens jede Minute
        if (Date.now() - ensured > 60_000) {
            ensured = Date.now();
            await ensureFactionCalendars(pool);
        }
        return { access, pool, key: actorKey(access), name: actorName(access, session.username) };
    }

    /** Alle Kalender, die die Person sehen darf, mit Stufe. */
    async function visibleCalendars(access: Access, key: string) {
        const pool = ctx.requirePool();
        const fid = access.faction?.id ?? -1;
        const [rows] = await pool.query<Row[]>(
            `SELECT c.* FROM vp_calendars c WHERE c.deleted_at IS NULL AND (? OR c.owner = ? OR c.faction_id = ? OR c.public = 1
             OR EXISTS (SELECT 1 FROM vp_calendar_access x WHERE x.calendar_id = c.id AND ((x.kind = 'citizen' AND x.target = ?) OR (x.kind = 'faction' AND x.target = ?))))
             ORDER BY c.faction_id IS NULL, c.is_default DESC, c.name`,
            [access.superadmin, key, fid, access.identifier ?? '\u0000', access.faction?.job ?? '\u0000'],
        );
        const cals = rows.map(toCalendar);
        const acc = await loadCalAccess(pool, cals.map((c) => c.id));
        const [subs] = await pool.query<Row[]>('SELECT calendar_id, muted FROM vp_calendar_subs WHERE identifier = ?', [key]);
        const sub = new Map(subs.map((s) => [Number(s.calendar_id), !!s.muted]));
        return cals
            .map((c) => {
                const level = calendarLevel(c, acc.get(c.id) ?? [], access);
                // Eigene Fraktion und eigene Kalender sind automatisch abonniert, öffentliche fremde nur auf Wunsch
                const own =
                    c.owner === key ||
                    (c.factionId != null && c.factionId === access.faction?.id) ||
                    (acc.get(c.id) ?? []).some(
                        (e) => e.level > 0 && ((e.kind === 'citizen' && e.target === access.identifier) || (e.kind === 'faction' && e.target === access.faction?.job && (access.citizen?.jobGrade ?? -1) >= e.minGrade)),
                    );
                return { ...c, level, subscribed: own || sub.has(c.id), muted: sub.get(c.id) ?? false, own, access: level >= CAL_LEVEL.manage ? (acc.get(c.id) ?? []) : undefined };
            })
            .filter((c) => c.level > 0);
    }

    async function requireCalendar(id: number, access: Access, min: number) {
        const pool = ctx.requirePool();
        const [r] = await pool.query<Row[]>('SELECT * FROM vp_calendars WHERE id = ? AND deleted_at IS NULL', [id]);
        if (!r[0]) throw new HttpError(404, 'Kalender nicht gefunden.');
        const c = toCalendar(r[0]);
        const level = calendarLevel(c, (await loadCalAccess(pool, [id])).get(id) ?? [], access);
        if (level < 1) throw new HttpError(404, 'Kalender nicht gefunden.');
        if (level < min) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung in diesem Kalender.');
        return { c, level };
    }

    function canUse(access: Access) {
        // Persönliche Kalender darf jeder mit Charakter nutzen; Fraktionskalender brauchen das Modul
        return access.superadmin || !!access.identifier;
    }

    // ---------------------------------------------------------------- Kalender

    app.get('/api/calendars', async (req) => {
        const { access, key } = await auth(req);
        if (!canUse(access)) throw new HttpError(403, 'Dafür brauchst du einen Charakter.');
        const all = await visibleCalendars(access, key);
        return {
            calendars: all,
            can: { createFaction: access.superadmin || (access.perms.has('calendar.manage') && !!access.faction), createPersonal: !!access.identifier },
        };
    });

    const accessSchema = z
        .array(z.object({ kind: z.enum(['faction', 'citizen']), target: z.string().min(1).max(64), minGrade: z.number().int().min(0).default(0), level: z.number().int().min(0).max(4) }))
        .max(50)
        .default([]);
    const calSchema = z.object({
        name: z.string().trim().min(1, 'Bitte einen Namen angeben.').max(80),
        description: z.string().trim().max(500).nullable().optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#8b5cf6'),
        public: z.boolean().default(false),
        closed: z.boolean().default(false),
        faction: z.boolean().default(false),
        access: accessSchema,
    });

    async function saveAccess(id: number, entries: CalAccessEntry[]) {
        const pool = ctx.requirePool();
        await pool.query('DELETE FROM vp_calendar_access WHERE calendar_id = ?', [id]);
        const seen = new Set<string>();
        const rows = entries.filter((e) => !seen.has(`${e.kind}:${e.target}`) && seen.add(`${e.kind}:${e.target}`)).map((e) => [id, e.kind, e.target, e.kind === 'faction' ? e.minGrade : 0, e.level]);
        if (rows.length) await pool.query('INSERT INTO vp_calendar_access (calendar_id, kind, target, min_grade, level) VALUES ?', [rows]);
    }

    app.post('/api/calendars', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const b = calSchema.parse(req.body);
        if (b.faction) {
            if (!access.superadmin && !(access.perms.has('calendar.manage') && access.faction)) throw new HttpError(403, 'Fraktionskalender darf nur die Leitung anlegen.');
            if (!access.faction) throw new HttpError(400, 'Du bist in keiner Fraktion.');
        } else if (!access.identifier) throw new HttpError(400, 'Persönliche Kalender brauchen einen Charakter.');
        const [res] = await pool.query<any>('INSERT INTO vp_calendars (faction_id, owner, name, description, color, public, closed, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
            b.faction ? access.faction!.id : null,
            b.faction ? null : key,
            b.name,
            b.description ?? null,
            b.color,
            b.public,
            b.closed,
            name,
        ]);
        await saveAccess(Number(res.insertId), b.access);
        return { id: Number(res.insertId) };
    });

    app.put('/api/calendars/:id', async (req) => {
        const { access, pool } = await auth(req);
        const { c } = await requireCalendar(Number((req.params as any).id), access, CAL_LEVEL.manage);
        const b = calSchema.parse(req.body);
        await pool.query('UPDATE vp_calendars SET name = ?, description = ?, color = ?, public = ?, closed = ? WHERE id = ?', [b.name, b.description ?? null, b.color, b.public, b.closed, c.id]);
        await saveAccess(c.id, b.access);
        return { ok: true };
    });

    app.delete('/api/calendars/:id', async (req) => {
        const { access, pool } = await auth(req);
        const { c } = await requireCalendar(Number((req.params as any).id), access, CAL_LEVEL.manage);
        if (c.isDefault || c.kind === 'birthdays') throw new HttpError(400, 'Die automatischen Fraktionskalender können nicht gelöscht werden.');
        await pool.query('UPDATE vp_calendars SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [c.id]);
        return { ok: true };
    });

    app.post('/api/calendars/:id/subscribe', async (req) => {
        const { access, pool, key } = await auth(req);
        const { c } = await requireCalendar(Number((req.params as any).id), access, CAL_LEVEL.view);
        const b = z.object({ subscribe: z.boolean(), muted: z.boolean().optional() }).parse(req.body);
        if (b.subscribe) await pool.query('INSERT INTO vp_calendar_subs (calendar_id, identifier, muted) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE muted = VALUES(muted)', [c.id, key, !!b.muted]);
        else await pool.query('DELETE FROM vp_calendar_subs WHERE calendar_id = ? AND identifier = ?', [c.id, key]);
        return { ok: true };
    });

    // ---------------------------------------------------------------- Termine

    function entryOut(e: Row) {
        return {
            id: Number(e.id),
            calendarId: Number(e.calendar_id),
            title: String(e.title),
            content: e.content ?? null,
            location: e.location ?? null,
            startAt: e.start_at,
            endAt: e.end_at,
            allDay: !!e.all_day,
            rsvpOpen: !!e.rsvp_open,
            closed: !!e.closed,
            repeat: e.repeat_every ? { every: e.repeat_every, count: e.repeat_count ?? null, until: e.repeat_until ?? null } : null,
            reminderMinutes: e.reminder_minutes != null ? Number(e.reminder_minutes) : null,
            creator: e.creator ?? null,
            creatorName: e.creator_name ?? null,
        };
    }

    /** Termine im Zeitraum, Serien aufgelöst, plus Geburtstage. */
    app.get('/api/calendar/entries', async (req) => {
        const { access, pool, key } = await auth(req);
        const q = z
            .object({ from: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)), to: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)), calendars: z.string().optional() })
            .parse(req.query);
        const from = new Date(q.from);
        const to = new Date(q.to);
        if (to <= from || to.getTime() - from.getTime() > 100 * 86400_000) throw new HttpError(400, 'Zeitraum ungültig (höchstens 100 Tage).');
        const cals = await visibleCalendars(access, key);
        const wanted = q.calendars ? new Set(q.calendars.split(',').map(Number)) : null;
        const use = cals.filter((c) => (wanted ? wanted.has(c.id) : c.subscribed));
        const normal = use.filter((c) => c.kind === 'normal').map((c) => c.id);
        const items: any[] = [];
        if (normal.length) {
            const [rows] = await pool.query<Row[]>(
                `SELECT * FROM vp_calendar_entries WHERE deleted_at IS NULL AND calendar_id IN (?) AND start_at < ? AND (repeat_every IS NOT NULL OR end_at > ?)`,
                [normal, to, from],
            );
            const ids = rows.map((r) => Number(r.id));
            const [mine] = ids.length ? await pool.query<Row[]>('SELECT entry_id, occurrence, response FROM vp_calendar_rsvp WHERE identifier = ? AND entry_id IN (?)', [key, ids]) : [[] as Row[]];
            for (const e of rows) {
                const base = entryOut(e);
                for (const o of expand({ start: new Date(e.start_at), end: new Date(e.end_at), every: e.repeat_every ?? null, count: e.repeat_count ?? null, until: e.repeat_until ? new Date(e.repeat_until) : null }, from, to)) {
                    const resp = mine.find((m) => Number(m.entry_id) === base.id && m.occurrence === o.key) ?? mine.find((m) => Number(m.entry_id) === base.id && m.occurrence === '');
                    items.push({ ...base, occurrence: o.key, startAt: o.start, endAt: o.end, myRsvp: resp?.response ?? null });
                }
            }
        }
        // Geburtstage der Fraktionsmitglieder
        for (const c of use.filter((x) => x.kind === 'birthdays' && x.factionId != null)) {
            const [f] = await pool.query<Row[]>('SELECT job FROM vp_factions WHERE id = ?', [c.factionId]);
            if (!f[0] || !ctx.adapter) continue;
            const members = await ctx.adapter.listMembers(String(f[0].job));
            for (const m of members) {
                const dob = parseDob(m.dateofbirth);
                if (!dob) continue;
                for (let y = from.getUTCFullYear(); y <= to.getUTCFullYear(); y++) {
                    const day = new Date(Date.UTC(y, dob.month - 1, dob.day));
                    if (day < new Date(from.getTime() - 86400_000) || day >= to) continue;
                    items.push({
                        id: `b:${m.identifier}:${y}`,
                        calendarId: c.id,
                        title: `🎂 ${m.firstname} ${m.lastname} (${y - dob.year})`,
                        startAt: day,
                        endAt: new Date(day.getTime() + 86400_000),
                        allDay: true,
                        birthday: true,
                        identifier: m.identifier,
                        occurrence: '',
                    });
                }
            }
        }
        items.sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());
        return { items, calendars: use.map((c) => ({ id: c.id, name: c.name, color: c.color })) };
    });

    /** Nächste Termine (für Startseite). */
    app.get('/api/calendar/upcoming', async (req) => {
        const { access, pool, key } = await auth(req);
        const cals = (await visibleCalendars(access, key)).filter((c) => c.subscribed && !c.muted && c.kind === 'normal');
        if (!cals.length) return [];
        const now = new Date();
        const to = new Date(now.getTime() + 14 * 86400_000);
        const [rows] = await pool.query<Row[]>(
            'SELECT * FROM vp_calendar_entries WHERE deleted_at IS NULL AND calendar_id IN (?) AND start_at < ? AND (repeat_every IS NOT NULL OR end_at > ?)',
            [cals.map((c) => c.id), to, now],
        );
        const out: any[] = [];
        for (const e of rows)
            for (const o of expand({ start: new Date(e.start_at), end: new Date(e.end_at), every: e.repeat_every ?? null, count: e.repeat_count ?? null, until: e.repeat_until ? new Date(e.repeat_until) : null }, now, to))
                out.push({ ...entryOut(e), occurrence: o.key, startAt: o.start, endAt: o.end, color: cals.find((c) => c.id === Number(e.calendar_id))?.color });
        return out.sort((a, b) => a.startAt.getTime() - b.startAt.getTime()).slice(0, 10);
    });

    async function requireEntry(id: number, access: Access, min: number) {
        const pool = ctx.requirePool();
        const [r] = await pool.query<Row[]>('SELECT * FROM vp_calendar_entries WHERE id = ? AND deleted_at IS NULL', [id]);
        if (!r[0]) throw new HttpError(404, 'Termin nicht gefunden.');
        const key = actorKey(access);
        // Eingeladene sehen den Termin auch ohne Kalenderzugriff
        const [inv] = await pool.query<Row[]>('SELECT 1 FROM vp_calendar_rsvp WHERE entry_id = ? AND identifier = ? LIMIT 1', [id, key]);
        let level = 0;
        let cal: CalendarRow | null = null;
        try {
            const x = await requireCalendar(Number(r[0].calendar_id), access, 1);
            level = x.level;
            cal = x.c;
        } catch {
            /* kein Kalenderzugriff */
        }
        if (inv.length) level = Math.max(level, CAL_LEVEL.view);
        if (r[0].creator === key) level = Math.max(level, CAL_LEVEL.edit);
        if (level < 1) throw new HttpError(404, 'Termin nicht gefunden.');
        if (level < min) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        return { e: r[0], level, cal };
    }

    app.get('/api/calendar/entries/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        const { e, level, cal } = await requireEntry(Number((req.params as any).id), access, 1);
        const [rsvp] = await pool.query<Row[]>('SELECT occurrence, identifier, name, response, updated_at FROM vp_calendar_rsvp WHERE entry_id = ? ORDER BY name', [e.id]);
        return {
            ...entryOut(e),
            calendar: cal ? { id: cal.id, name: cal.name, color: cal.color } : null,
            rsvp: rsvp.map((r) => ({ occurrence: r.occurrence, identifier: r.identifier, name: r.name, response: r.response, at: r.updated_at })),
            mine: rsvp.filter((r) => r.identifier === key).map((r) => ({ occurrence: r.occurrence, response: r.response })),
            can: { edit: level >= CAL_LEVEL.edit, share: level >= CAL_LEVEL.share, rsvp: !!e.rsvp_open && !e.closed && !!access.identifier },
        };
    });

    const entrySchema = z
        .object({
            calendarId: z.number().int(),
            title: z.string().trim().min(1, 'Bitte einen Titel angeben.').max(160),
            content: z.string().max(20000).nullable().optional(),
            location: z.string().trim().max(120).nullable().optional(),
            startAt: z.coerce.date(),
            endAt: z.coerce.date(),
            allDay: z.boolean().default(false),
            rsvpOpen: z.boolean().default(true),
            closed: z.boolean().default(false),
            repeat: z
                .object({ every: z.enum(['day', 'week', 'month', 'year']), count: z.number().int().min(2).max(500).nullable().optional(), until: z.coerce.date().nullable().optional() })
                .nullable()
                .optional(),
            reminderMinutes: z.number().int().min(1).max(10080).nullable().optional(),
            invite: z.array(z.string().min(1).max(64)).max(100).default([]),
        })
        .refine((b) => b.endAt >= b.startAt, { message: 'Das Ende liegt vor dem Beginn.', path: ['endAt'] });

    async function invite(entryId: number, title: string, identifiers: string[], by: string) {
        const pool = ctx.requirePool();
        let n = 0;
        for (const ident of [...new Set(identifiers)]) {
            const c = await ctx.adapter?.getCitizen(ident);
            if (!c) continue;
            const [res] = await pool.query<any>("INSERT IGNORE INTO vp_calendar_rsvp (entry_id, occurrence, identifier, name, response) VALUES (?, '', ?, ?, 'invited')", [
                entryId,
                ident,
                `${c.firstname} ${c.lastname}`,
            ]);
            if (res.affectedRows) {
                n++;
                await notify(pool, ident, 'calendar.invite', `Einladung: ${title}`, `${by} hat dich eingeladen.`, `/calendar?entry=${entryId}`);
            }
        }
        return n;
    }

    app.post('/api/calendar/entries', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const b = entrySchema.parse(req.body);
        const { c } = await requireCalendar(b.calendarId, access, CAL_LEVEL.edit);
        if (c.kind === 'birthdays') throw new HttpError(400, 'Im Geburtstagskalender entstehen Termine automatisch.');
        if (c.closed && !access.superadmin) throw new HttpError(400, 'Der Kalender ist geschlossen.');
        const [res] = await pool.query<any>(
            `INSERT INTO vp_calendar_entries (calendar_id, title, content, location, start_at, end_at, all_day, rsvp_open, closed, repeat_every, repeat_count, repeat_until, reminder_minutes, creator, creator_name)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [c.id, b.title, b.content ?? null, b.location ?? null, b.startAt, b.endAt, b.allDay, b.rsvpOpen, b.closed, b.repeat?.every ?? null, b.repeat?.count ?? null, b.repeat?.until ?? null, b.reminderMinutes ?? null, key, name],
        );
        const id = Number(res.insertId);
        const invited = await invite(id, b.title, b.invite, name);
        return { id, invited };
    });

    app.put('/api/calendar/entries/:id', async (req) => {
        const { access, pool, name } = await auth(req);
        const { e } = await requireEntry(Number((req.params as any).id), access, CAL_LEVEL.edit);
        const b = entrySchema.parse(req.body);
        if (b.calendarId !== Number(e.calendar_id)) await requireCalendar(b.calendarId, access, CAL_LEVEL.edit);
        await pool.query(
            `UPDATE vp_calendar_entries SET calendar_id = ?, title = ?, content = ?, location = ?, start_at = ?, end_at = ?, all_day = ?, rsvp_open = ?, closed = ?, repeat_every = ?, repeat_count = ?, repeat_until = ?, reminder_minutes = ? WHERE id = ?`,
            [b.calendarId, b.title, b.content ?? null, b.location ?? null, b.startAt, b.endAt, b.allDay, b.rsvpOpen, b.closed, b.repeat?.every ?? null, b.repeat?.count ?? null, b.repeat?.until ?? null, b.reminderMinutes ?? null, e.id],
        );
        // Zeit geändert → Erinnerungen neu zulassen, Teilnehmer informieren
        if (new Date(e.start_at).getTime() !== b.startAt.getTime()) {
            await pool.query('DELETE FROM vp_calendar_reminders_sent WHERE entry_id = ?', [e.id]);
            const [ppl] = await pool.query<Row[]>("SELECT DISTINCT identifier FROM vp_calendar_rsvp WHERE entry_id = ? AND response <> 'no'", [e.id]);
            for (const p of ppl) await notify(pool, String(p.identifier), 'calendar.changed', `Termin verschoben: ${b.title}`, `${name} hat die Zeit geändert.`, `/calendar?entry=${e.id}`);
        }
        await invite(Number(e.id), b.title, b.invite, name);
        return { ok: true };
    });

    app.delete('/api/calendar/entries/:id', async (req) => {
        const { access, pool, name } = await auth(req);
        const { e } = await requireEntry(Number((req.params as any).id), access, CAL_LEVEL.edit);
        await pool.query('UPDATE vp_calendar_entries SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [e.id]);
        const [ppl] = await pool.query<Row[]>("SELECT DISTINCT identifier FROM vp_calendar_rsvp WHERE entry_id = ? AND response IN ('yes','maybe','invited')", [e.id]);
        for (const p of ppl) await notify(pool, String(p.identifier), 'calendar.cancelled', `Termin abgesagt: ${e.title}`, `${name} hat den Termin gelöscht.`, null);
        return { ok: true };
    });

    /** Weitere Personen einladen (ab Stufe „einladen“). */
    app.post('/api/calendar/entries/:id/share', async (req) => {
        const { access, name } = await auth(req);
        const { e } = await requireEntry(Number((req.params as any).id), access, CAL_LEVEL.share);
        const { identifiers } = z.object({ identifiers: z.array(z.string().min(1).max(64)).min(1).max(100) }).parse(req.body);
        return { invited: await invite(Number(e.id), String(e.title), identifiers, name) };
    });

    /** Zu-/Absage. occurrence = Termin einer Serie (leer = alle Termine). */
    app.post('/api/calendar/entries/:id/rsvp', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const { e } = await requireEntry(Number((req.params as any).id), access, 1);
        if (!access.identifier) throw new HttpError(400, 'Zusagen geht nur mit Charakter.');
        if (!e.rsvp_open || e.closed) throw new HttpError(400, 'Für diesen Termin sind keine Zusagen möglich.');
        const b = z.object({ response: z.enum(RSVP).nullable(), occurrence: z.string().max(32).default('') }).parse(req.body);
        if (b.occurrence && !e.repeat_every) throw new HttpError(400, 'Der Termin ist keine Serie.');
        if (b.response === null) await pool.query('DELETE FROM vp_calendar_rsvp WHERE entry_id = ? AND occurrence = ? AND identifier = ?', [e.id, b.occurrence, key]);
        else
            await pool.query('INSERT INTO vp_calendar_rsvp (entry_id, occurrence, identifier, name, response) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE response = VALUES(response), name = VALUES(name)', [
                e.id,
                b.occurrence,
                key,
                name,
                b.response,
            ]);
        return { ok: true };
    });
}
