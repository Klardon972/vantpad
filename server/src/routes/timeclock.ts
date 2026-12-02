import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorKey, actorName, requirePerm, type Access } from '../core/access.js';
import { audit } from '../core/audit.js';
import { authenticate } from '../core/auth.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';

/**
 * Dienstzeiten: eigene Zeiten (timeclock.own), alle der Fraktion (timeclock.all), Wochen-/Tagesstatistik,
 * inaktive Mitarbeiter, manuelle Nachträge und Korrekturen mit Begründung (nur timeclock.all).
 */
export function timeclockRoutes(app: FastifyInstance, ctx: AppContext) {
    async function auth(req: FastifyRequest) {
        const { session, access } = await authenticate(ctx, req);
        if (!access.faction && !access.superadmin) throw new HttpError(403, 'Du bist in keiner Fraktion.');
        return { access, pool: ctx.requirePool(), key: actorKey(access), name: actorName(access, session.username) };
    }

    /** Fraktion der Anfrage: eigene, beim Admin per ?faction= wählbar. */
    function factionOf(access: Access, q: { faction?: number }) {
        if (access.superadmin && q.faction) return q.faction;
        if (!access.faction) throw new HttpError(400, 'Bitte eine Fraktion wählen.');
        return access.faction.id;
    }

    function scopeFor(access: Access, requested?: string): string | null {
        // null = alle Mitarbeiter; sonst nur diese Person
        if (access.superadmin || access.perms.has('timeclock.all')) return requested ?? null;
        requirePerm(access, 'timeclock.own');
        if (requested && requested !== access.identifier) throw new HttpError(403, 'Du darfst nur deine eigenen Dienstzeiten sehen.');
        return access.identifier ?? '\u0000';
    }

    const rangeSchema = z.object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        user: z.string().max(64).optional(),
        faction: z.coerce.number().int().optional(),
    });
    function range(q: { from?: string; to?: string }) {
        const to = q.to ?? new Date().toISOString().slice(0, 10);
        const from = q.from ?? new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
        if (from > to) throw new HttpError(400, 'Der Beginn liegt nach dem Ende.');
        return { from, to };
    }

    async function names(identifiers: string[]) {
        const out = new Map<string, string>();
        for (const id of identifiers) {
            const c = await ctx.adapter?.getCitizen(id).catch(() => null);
            out.set(id, c ? `${c.firstname} ${c.lastname}` : id);
        }
        return out;
    }

    // Laufende Einträge zählen bis „jetzt“, Einträge werden auf den Zeitraum zugeschnitten
    const SPENT = `TIMESTAMPDIFF(SECOND, GREATEST(t.started_at, ?), LEAST(COALESCE(t.ended_at, UTC_TIMESTAMP()), DATE_ADD(?, INTERVAL 1 DAY)))`;

    /** Zusammenfassung je Mitarbeiter im Zeitraum. */
    app.get('/api/timeclock/summary', async (req) => {
        const { access, pool } = await auth(req);
        const q = rangeSchema.parse(req.query);
        const fid = factionOf(access, q);
        const scope = scopeFor(access, q.user);
        const { from, to } = range(q);
        const [rows] = await pool.query<Row[]>(
            `SELECT t.identifier, SUM(${SPENT}) AS seconds, COUNT(*) AS shifts, MAX(t.ended_at IS NULL) AS active, MAX(COALESCE(t.ended_at, UTC_TIMESTAMP())) AS last
             FROM vp_timeclock t WHERE t.faction_id = ? AND t.started_at < DATE_ADD(?, INTERVAL 1 DAY) AND COALESCE(t.ended_at, UTC_TIMESTAMP()) > ? ${scope ? 'AND t.identifier = ?' : ''}
             GROUP BY t.identifier ORDER BY seconds DESC`,
            [from, to, fid, to, from, ...(scope ? [scope] : [])],
        );
        const n = await names(rows.map((r) => String(r.identifier)));
        // Mitglieder ohne Dienstzeit im Zeitraum auch zeigen (nur bei „alle“)
        let idle: { identifier: string; name: string }[] = [];
        if (!scope) {
            const [m] = await pool.query<Row[]>('SELECT identifier FROM vp_members WHERE faction_id = ? AND left_at IS NULL', [fid]);
            const missing = m.map((x) => String(x.identifier)).filter((id) => !n.has(id));
            const mn = await names(missing);
            idle = missing.map((id) => ({ identifier: id, name: mn.get(id)! }));
        }
        return {
            from,
            to,
            people: rows.map((r) => ({ identifier: r.identifier, name: n.get(String(r.identifier)), seconds: Number(r.seconds), shifts: Number(r.shifts), active: !!Number(r.active), last: r.last })),
            idle,
            total: rows.reduce((a, r) => a + Number(r.seconds), 0),
        };
    });

    /** Stunden pro Tag (für Diagramm). */
    app.get('/api/timeclock/daily', async (req) => {
        const { access, pool } = await auth(req);
        const q = rangeSchema.parse(req.query);
        const fid = factionOf(access, q);
        const scope = scopeFor(access, q.user);
        const { from, to } = range(q);
        // Einträge über Mitternacht werden dem Starttag zugeordnet (wie FiveNet)
        const [rows] = await pool.query<Row[]>(
            `SELECT DATE(t.started_at) AS day, SUM(TIMESTAMPDIFF(SECOND, t.started_at, COALESCE(t.ended_at, UTC_TIMESTAMP()))) AS seconds, COUNT(DISTINCT t.identifier) AS people
             FROM vp_timeclock t WHERE t.faction_id = ? AND t.started_at >= ? AND t.started_at < DATE_ADD(?, INTERVAL 1 DAY) ${scope ? 'AND t.identifier = ?' : ''}
             GROUP BY day ORDER BY day`,
            [fid, from, to, ...(scope ? [scope] : [])],
        );
        return rows.map((r) => ({ day: new Date(r.day).toISOString().slice(0, 10), seconds: Number(r.seconds), people: Number(r.people) }));
    });

    /** Einzelne Einträge (Zeitleiste). */
    app.get('/api/timeclock/entries', async (req) => {
        const { access, pool } = await auth(req);
        const q = rangeSchema.parse(req.query);
        const fid = factionOf(access, q);
        const scope = scopeFor(access, q.user);
        const { from, to } = range(q);
        const [rows] = await pool.query<Row[]>(
            `SELECT t.* FROM vp_timeclock t WHERE t.faction_id = ? AND t.started_at < DATE_ADD(?, INTERVAL 1 DAY) AND COALESCE(t.ended_at, UTC_TIMESTAMP()) > ? ${scope ? 'AND t.identifier = ?' : ''}
             ORDER BY t.started_at DESC LIMIT 500`,
            [fid, to, from, ...(scope ? [scope] : [])],
        );
        const n = await names([...new Set(rows.map((r) => String(r.identifier)))]);
        return rows.map((r) => ({
            id: Number(r.id),
            identifier: r.identifier,
            name: n.get(String(r.identifier)),
            startedAt: r.started_at,
            endedAt: r.ended_at,
            source: r.source,
            endReason: r.end_reason,
            note: r.note,
            createdBy: r.created_by,
        }));
    });

    /** Wochenstatistik einer Person (Summe/Ø/Max pro Kalenderwoche, letzte 8 Wochen). */
    app.get('/api/timeclock/weekly', async (req) => {
        const { access, pool } = await auth(req);
        const q = rangeSchema.parse(req.query);
        const fid = factionOf(access, q);
        const scope = scopeFor(access, q.user ?? access.identifier ?? undefined);
        if (!scope) throw new HttpError(400, 'Bitte eine Person wählen.');
        const [rows] = await pool.query<Row[]>(
            `SELECT YEARWEEK(t.started_at, 3) AS yw, SUM(TIMESTAMPDIFF(SECOND, t.started_at, COALESCE(t.ended_at, UTC_TIMESTAMP()))) AS sum,
                    AVG(TIMESTAMPDIFF(SECOND, t.started_at, COALESCE(t.ended_at, UTC_TIMESTAMP()))) AS avg, MAX(TIMESTAMPDIFF(SECOND, t.started_at, COALESCE(t.ended_at, UTC_TIMESTAMP()))) AS max
             FROM vp_timeclock t WHERE t.faction_id = ? AND t.identifier = ? AND t.started_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 8 WEEK)
             GROUP BY yw ORDER BY yw`,
            [fid, scope],
        );
        return rows.map((r) => ({ year: Math.floor(Number(r.yw) / 100), week: Number(r.yw) % 100, sum: Number(r.sum), avg: Math.round(Number(r.avg)), max: Number(r.max) }));
    });

    /** Mitarbeiter ohne Dienst seit N Tagen. */
    app.get('/api/timeclock/inactive', async (req) => {
        const { access, pool } = await auth(req);
        if (!access.superadmin) requirePerm(access, 'timeclock.all');
        const q = z.object({ days: z.coerce.number().int().min(1).max(60).default(14), faction: z.coerce.number().int().optional() }).parse(req.query);
        const fid = factionOf(access, q);
        const [rows] = await pool.query<Row[]>(
            `SELECT m.identifier, m.grade, m.joined_at, (SELECT MAX(COALESCE(t.ended_at, UTC_TIMESTAMP())) FROM vp_timeclock t WHERE t.faction_id = m.faction_id AND t.identifier = m.identifier) AS last
             FROM vp_members m WHERE m.faction_id = ? AND m.left_at IS NULL HAVING last IS NULL OR last < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) ORDER BY last`,
            [fid, q.days],
        );
        const n = await names(rows.map((r) => String(r.identifier)));
        const [ranks] = await pool.query<Row[]>('SELECT grade, label FROM vp_ranks WHERE faction_id = ?', [fid]);
        const rankOf = (g: number) => [...ranks].filter((r) => Number(r.grade) <= g).sort((a, b) => Number(b.grade) - Number(a.grade))[0]?.label ?? `Stufe ${g}`;
        return rows.map((r) => ({ identifier: r.identifier, name: n.get(String(r.identifier)), rank: rankOf(Number(r.grade)), last: r.last, joinedAt: r.joined_at }));
    });

    // ---------------------------------------------------------------- Korrekturen

    const entrySchema = z.object({
        identifier: z.string().min(1).max(64),
        startedAt: z.coerce.date(),
        endedAt: z.coerce.date(),
        note: z.string().trim().min(3, 'Bitte eine Begründung angeben.').max(255),
        faction: z.number().int().optional(),
    });

    function checkTimes(a: Date, b: Date) {
        if (b <= a) throw new HttpError(400, 'Das Ende muss nach dem Beginn liegen.');
        if (b.getTime() - a.getTime() > 24 * 3600_000) throw new HttpError(400, 'Ein Eintrag darf höchstens 24 Stunden lang sein.');
        if (b.getTime() > Date.now() + 60_000) throw new HttpError(400, 'Einträge in der Zukunft sind nicht möglich.');
    }

    async function checkOverlap(fid: number, ident: string, a: Date, b: Date, exceptId?: number) {
        const [o] = await ctx.requirePool().query<Row[]>(
            'SELECT id FROM vp_timeclock WHERE faction_id = ? AND identifier = ? AND started_at < ? AND COALESCE(ended_at, UTC_TIMESTAMP()) > ? AND id <> ? LIMIT 1',
            [fid, ident, b, a, exceptId ?? 0],
        );
        if (o[0]) throw new HttpError(409, 'Der Zeitraum überschneidet sich mit einem vorhandenen Eintrag.');
    }

    app.post('/api/timeclock/entries', async (req) => {
        const { access, pool, key, name } = await auth(req);
        if (!access.superadmin) requirePerm(access, 'timeclock.all');
        const body = entrySchema.parse(req.body);
        const fid = factionOf(access, { faction: body.faction });
        checkTimes(body.startedAt, body.endedAt);
        await checkOverlap(fid, body.identifier, body.startedAt, body.endedAt);
        const [res] = await pool.query<any>("INSERT INTO vp_timeclock (faction_id, identifier, started_at, ended_at, last_seen, source, end_reason, note, created_by) VALUES (?, ?, ?, ?, ?, 'manual', 'manual', ?, ?)", [
            fid,
            body.identifier,
            body.startedAt,
            body.endedAt,
            body.endedAt,
            body.note,
            name,
        ]);
        await audit(pool, { actor: key, actorType: 'user', action: 'timeclock.added', targetType: 'citizen', targetId: body.identifier, factionId: fid, data: body });
        return { id: res.insertId };
    });

    app.put('/api/timeclock/entries/:id', async (req) => {
        const { access, pool, key, name } = await auth(req);
        if (!access.superadmin) requirePerm(access, 'timeclock.all');
        const id = Number((req.params as any).id);
        const [r] = await pool.query<Row[]>('SELECT * FROM vp_timeclock WHERE id = ?', [id]);
        if (!r[0] || (!access.superadmin && Number(r[0].faction_id) !== access.faction?.id)) throw new HttpError(404, 'Eintrag nicht gefunden.');
        if (!r[0].ended_at) throw new HttpError(400, 'Laufende Dienste können erst nach Dienstende korrigiert werden.');
        const body = entrySchema.omit({ identifier: true, faction: true }).parse(req.body);
        checkTimes(body.startedAt, body.endedAt);
        await checkOverlap(Number(r[0].faction_id), String(r[0].identifier), body.startedAt, body.endedAt, id);
        await pool.query('UPDATE vp_timeclock SET started_at = ?, ended_at = ?, last_seen = ?, note = ?, created_by = ? WHERE id = ?', [body.startedAt, body.endedAt, body.endedAt, body.note, name, id]);
        await audit(pool, {
            actor: key,
            actorType: 'user',
            action: 'timeclock.corrected',
            targetType: 'citizen',
            targetId: r[0].identifier,
            factionId: Number(r[0].faction_id),
            data: { from: { start: r[0].started_at, end: r[0].ended_at }, to: { start: body.startedAt, end: body.endedAt }, note: body.note },
        });
        return { ok: true };
    });

    app.delete('/api/timeclock/entries/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        if (!access.superadmin) requirePerm(access, 'timeclock.all');
        const id = Number((req.params as any).id);
        const { note } = z.object({ note: z.string().trim().min(3, 'Bitte eine Begründung angeben.').max(255) }).parse(req.body ?? {});
        const [r] = await pool.query<Row[]>('SELECT * FROM vp_timeclock WHERE id = ?', [id]);
        if (!r[0] || (!access.superadmin && Number(r[0].faction_id) !== access.faction?.id)) throw new HttpError(404, 'Eintrag nicht gefunden.');
        if (!r[0].ended_at) throw new HttpError(400, 'Laufende Dienste können nicht gelöscht werden.');
        await pool.query('DELETE FROM vp_timeclock WHERE id = ?', [id]);
        await audit(pool, {
            actor: key,
            actorType: 'user',
            action: 'timeclock.deleted',
            targetType: 'citizen',
            targetId: r[0].identifier,
            factionId: Number(r[0].faction_id),
            data: { start: r[0].started_at, end: r[0].ended_at, note },
        });
        return { ok: true };
    });
}
