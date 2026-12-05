import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorKey, actorName, parseFaction, requirePerm, type Access, type FactionRow } from '../core/access.js';
import { audit } from '../core/audit.js';
import { authenticate } from '../core/auth.js';
import { notify } from '../core/documents.js';
import { INITIAL_IMPORT } from '../core/factions.js';
import { citizenNumber, ensureCitizenNumbers } from '../core/numbers.js';
import { HttpError, type AppContext } from '../context.js';
import type { Pool, Row } from '../db/pool.js';
import type { Citizen } from '../framework/types.js';
import { emdChannels, emdControl, emdVehicles, getEmdState } from '../core/integrations.js';

/**
 * Personal: Übersicht mit Tagesmeldung und Funkfrequenz, Kollegenliste und -profil, Abwesenheiten (Selbstverwaltung),
 * Notizen, Namenszusätze, Kollegen-Labels, Kollegenaktivität, Führungsregister, Einstellen/Befördern/Entlassen, Statistik.
 *
 * Rangregel für alles, was andere betrifft: nur Kollegen mit niedrigerem Rang (Serveradmins ausgenommen).
 * Einstellen/Befördern schreibt den Job in die Framework-Datenbank und setzt ihn bei Online-Spielern zusätzlich im Spiel.
 */

const CONDUCT_TYPES = ['neutral', 'positive', 'negative', 'warning', 'suspension', 'note'] as const;
const ACTIVITY_KINDS = ['hired', 'left', 'promoted', 'demoted', 'absence', 'note', 'labels', 'name'] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);
const reason = z.string().trim().min(3, 'Bitte eine Begründung angeben (mindestens 3 Zeichen).').max(255);

interface Ctx {
    access: Access;
    pool: Pool;
    faction: FactionRow;
    key: string;
    name: string;
    /** Rang der handelnden Person in dieser Fraktion (Serveradmin: unbegrenzt). */
    grade: number;
}

function day(v: unknown): string | null {
    if (v == null) return null;
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return String(v).slice(0, 10);
}

export function staffRoutes(app: FastifyInstance, ctx: AppContext) {
    async function auth(req: FastifyRequest, factionParam?: number): Promise<Ctx> {
        const { session, access } = await authenticate(ctx, req);
        const pool = ctx.requirePool();
        let faction = access.faction;
        const requested = factionParam ?? Number((req.query as any)?.faction ?? (req.body as any)?.faction ?? 0);
        if (access.superadmin && requested && requested !== faction?.id) {
            const [f] = await pool.query<Row[]>('SELECT * FROM vp_factions WHERE id = ?', [requested]);
            if (!f[0]) throw new HttpError(404, 'Fraktion nicht gefunden.');
            faction = parseFaction(f[0]);
        }
        if (!faction) throw new HttpError(access.superadmin ? 400 : 403, access.superadmin ? 'Bitte eine Fraktion wählen.' : 'Du bist in keiner Fraktion.');
        if (!access.superadmin) requirePerm(access, 'staff.view');
        const own = access.faction?.id === faction.id && access.citizen ? access.citizen.jobGrade : -1;
        return { access, pool, faction, key: actorKey(access), name: actorName(access, session.username), grade: access.superadmin ? Infinity : own };
    }

    const can = (c: Ctx, perm: string) => c.access.superadmin || c.access.perms.has(perm);
    function need(c: Ctx, perm: string) {
        if (!can(c, perm)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
    }

    async function ranks(pool: Pool, fid: number) {
        const [r] = await pool.query<Row[]>('SELECT grade, label FROM vp_ranks WHERE faction_id = ? ORDER BY grade', [fid]);
        const list = r.map((x) => ({ grade: Number(x.grade), label: String(x.label) }));
        const label = (g: number | null | undefined) => (g == null ? null : ([...list].reverse().find((x) => x.grade <= g)?.label ?? `Stufe ${g}`));
        return { list, label };
    }

    function settingsOf(f: FactionRow) {
        const s = f.settings as any;
        return {
            motd: (s.motd as string) ?? '',
            motdBy: (s.motdBy as string) ?? null,
            motdAt: (s.motdAt as string) ?? null,
            radio: (s.radio as string) ?? '',
            absencePastDays: Number(s.absencePastDays ?? 7),
            absenceFutureDays: Number(s.absenceFutureDays ?? 90),
        };
    }

    async function saveSettings(pool: Pool, f: FactionRow, patch: Record<string, unknown>) {
        const next = { ...(f.settings as object), ...patch };
        await pool.query('UPDATE vp_factions SET settings = ? WHERE id = ?', [JSON.stringify(next), f.id]);
        f.settings = next;
    }

    /** Zielperson: aktueller Mitarbeiter der Fraktion (Framework ist maßgeblich), bei `allowFormer` auch ehemalige. */
    async function target(c: Ctx, identifier: string, allowFormer = false) {
        const citizen = await ctx.requireAdapter().getCitizen(identifier);
        const online = ctx.fivem.players.get(identifier);
        const job = online?.job ?? citizen?.job;
        const grade = online?.grade ?? citizen?.jobGrade ?? 0;
        const current = !!citizen && job === c.faction.job;
        if (!current) {
            const [m] = await c.pool.query<Row[]>('SELECT identifier FROM vp_members WHERE faction_id = ? AND identifier = ?', [c.faction.id, identifier]);
            if (!allowFormer || !m[0]) throw new HttpError(404, 'Diese Person arbeitet nicht in deiner Fraktion.');
        }
        return { identifier, citizen, current, grade, self: identifier === c.access.identifier };
    }

    /** Andere nur bei niedrigerem Rang bearbeiten. */
    function requireLower(c: Ctx, t: { grade: number; self: boolean }) {
        if (t.self) throw new HttpError(403, 'Das kannst du bei dir selbst nicht ändern.');
        if (!(t.grade < c.grade)) throw new HttpError(403, 'Das geht nur bei Kollegen mit niedrigerem Rang.');
    }

    async function history(c: Ctx, identifier: string, kind: (typeof ACTIVITY_KINDS)[number], d: { oldGrade?: number | null; newGrade?: number | null; text?: string | null; reason?: string | null }) {
        await c.pool.query(
            "INSERT INTO vp_member_history (faction_id, identifier, kind, old_grade, new_grade, text, reason, actor, actor_name, actor_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'user')",
            [c.faction.id, identifier, kind, d.oldGrade ?? null, d.newGrade ?? null, d.text ?? null, d.reason ?? null, c.key, c.name],
        );
    }

    /** Benachrichtigung im Tablet und – wenn online – im Spiel. */
    async function tell(c: Ctx, identifier: string, title: string, body: string) {
        if (identifier === c.access.identifier) return;
        await notify(c.pool, identifier, 'staff', title, body, '/staff/me');
        ctx.queueCommand({ identifier, type: 'notify', title: 'VantPad', text: `${title}: ${body}` });
    }

    const displayName = (ci: Citizen | null, p?: Row, fallback = '') => {
        const base = ci ? `${ci.firstname} ${ci.lastname}`.trim() : fallback;
        return [p?.name_prefix, base, p?.name_suffix].filter(Boolean).join(' ');
    };

    async function propsOf(pool: Pool, fid: number, ids: string[]) {
        if (!ids.length) return { props: new Map<string, Row>(), labels: new Map<string, number[]>() };
        const [p] = await pool.query<Row[]>('SELECT * FROM vp_member_props WHERE faction_id = ? AND identifier IN (?)', [fid, ids]);
        const [l] = await pool.query<Row[]>(
            'SELECT ml.identifier, ml.label_id FROM vp_member_labels ml JOIN vp_colleague_labels cl ON cl.id = ml.label_id WHERE cl.faction_id = ? AND ml.identifier IN (?) ORDER BY cl.sort, cl.name',
            [fid, ids],
        );
        const labels = new Map<string, number[]>();
        for (const r of l) labels.set(String(r.identifier), [...(labels.get(String(r.identifier)) ?? []), Number(r.label_id)]);
        return { props: new Map(p.map((r) => [String(r.identifier), r])), labels };
    }

    const absentNow = (p?: Row) => {
        if (!p?.absence_from || !p.absence_to) return false;
        const t = today();
        return day(p.absence_from)! <= t && day(p.absence_to)! >= t;
    };

    async function labelList(pool: Pool, fid: number) {
        const [rows] = await pool.query<Row[]>(
            `SELECT cl.id, cl.name, cl.color, cl.sort, (SELECT COUNT(*) FROM vp_member_labels ml WHERE ml.label_id = cl.id) AS members
             FROM vp_colleague_labels cl WHERE cl.faction_id = ? ORDER BY cl.sort, cl.name`,
            [fid],
        );
        return rows.map((r) => ({ id: Number(r.id), name: String(r.name), color: String(r.color), members: Number(r.members) }));
    }

    /** Dienstnummer: Ziffern, Buchstaben, Bindestrich, Punkt, Schrägstrich; in der Fraktion eindeutig. */
    const serviceNo = z
        .string()
        .trim()
        .max(20)
        .regex(/^[0-9A-Za-zÄÖÜäöü\-./ ]*$/, 'Die Dienstnummer darf nur Buchstaben, Ziffern und - . / enthalten.');

    async function serviceNoOwner(pool: Pool, fid: number, no: string) {
        const [r] = await pool.query<Row[]>('SELECT identifier FROM vp_members WHERE faction_id = ? AND service_no = ? AND left_at IS NULL', [fid, no]);
        return r[0] ? String(r[0].identifier) : null;
    }

    /** Vorschlag: nächste freie Nummer nach der höchsten rein numerischen. */
    async function nextServiceNo(pool: Pool, fid: number) {
        const [r] = await pool.query<Row[]>("SELECT MAX(CAST(service_no AS UNSIGNED)) AS n FROM vp_members WHERE faction_id = ? AND service_no REGEXP '^[0-9]+$'", [fid]);
        const n = Number(r[0]?.n ?? 0) + 1;
        return String(n).padStart(3, '0');
    }

    /** Ehemalige mit derselben Nummer geben sie frei, damit sie neu vergeben werden kann. */
    async function setServiceNo(pool: Pool, fid: number, identifier: string, no: string | null) {
        if (no) await pool.query('UPDATE vp_members SET service_no = NULL WHERE faction_id = ? AND service_no = ? AND left_at IS NOT NULL', [fid, no]);
        await pool.query('UPDATE vp_members SET service_no = ? WHERE faction_id = ? AND identifier = ?', [no, fid, identifier]);
    }

    function permsOf(c: Ctx) {
        return {
            motd: can(c, 'staff.motd'),
            notes: can(c, 'staff.notes'),
            labels: can(c, 'staff.labels'),
            absences: can(c, 'staff.absences'),
            conduct: can(c, 'staff.conduct'),
            hire: can(c, 'staff.hire'),
            promote: can(c, 'staff.promote'),
            settings: can(c, 'faction.settings'),
            timeclock: can(c, 'timeclock.all'),
        };
    }

    // ------------------------------------------------------------------ Übersicht

    app.get('/api/staff/overview', async (req) => {
        const c = await auth(req);
        const s = settingsOf(c.faction);
        const members = await ctx.requireAdapter().listMembers(c.faction.job);
        const ids = members.map((m) => m.identifier);
        const { props } = await propsOf(c.pool, c.faction.id, ids);
        const online = [...ctx.fivem.players.values()].filter((p) => p.job === c.faction.job);
        const r = await ranks(c.pool, c.faction.id);
        const absent = members
            .filter((m) => absentNow(props.get(m.identifier)))
            .map((m) => {
                const p = props.get(m.identifier)!;
                return { identifier: m.identifier, name: displayName(m, p), rank: r.label(m.jobGrade), to: day(p.absence_to), reason: p.absence_reason };
            });
        const upcoming = members
            .map((m) => ({ m, p: props.get(m.identifier) }))
            .filter(({ p }) => p?.absence_from && day(p.absence_from)! > today() && day(p.absence_from)! <= addDays(today(), 14))
            .map(({ m, p }) => ({ identifier: m.identifier, name: displayName(m, p), from: day(p!.absence_from), to: day(p!.absence_to) }));
        const mine = c.access.identifier ? props.get(c.access.identifier) : undefined;
        return {
            faction: { id: c.faction.id, label: c.faction.label, color: c.faction.color },
            ...s,
            counts: { members: members.length, online: online.length, onDuty: online.filter((p) => p.onDuty).length, absent: absent.length },
            absent,
            upcoming,
            me: c.access.identifier && members.some((m) => m.identifier === c.access.identifier)
                ? { identifier: c.access.identifier, online: ctx.fivem.players.has(c.access.identifier), absenceFrom: day(mine?.absence_from), absenceTo: day(mine?.absence_to), absenceReason: mine?.absence_reason ?? null }
                : null,
            can: permsOf(c),
            // Emergency Dispatch: wer gerade auf welchem Funkkanal ist (null = Emergency Dispatch meldet nichts)
            emdRadio: getEmdState(ctx)
                ? (() => {
                      const jobs = new Set([c.faction.job]);
                      const vehicles = emdVehicles(ctx, jobs);
                      const control = emdControl(ctx, jobs);
                      return { channels: emdChannels(vehicles, control), vehicles, control };
                  })()
                : null,
        };
    });

    app.put('/api/staff/motd', async (req) => {
        const c = await auth(req);
        need(c, 'staff.motd');
        const b = z.object({ motd: z.string().max(2000).optional(), radio: z.string().trim().max(20).regex(/^[0-9A-Za-z.,\- ]*$/, 'Ungültige Funkfrequenz.').optional() }).parse(req.body);
        const patch: Record<string, unknown> = {};
        if (b.motd !== undefined) Object.assign(patch, { motd: b.motd.trim(), motdBy: c.name, motdAt: new Date().toISOString() });
        if (b.radio !== undefined) patch.radio = b.radio;
        await saveSettings(c.pool, c.faction, patch);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'staff.motd_changed', targetType: 'faction', targetId: c.faction.id, factionId: c.faction.id, data: b });
        return settingsOf(c.faction);
    });

    app.put('/api/staff/settings', async (req) => {
        const c = await auth(req);
        need(c, 'faction.settings');
        const b = z.object({ absencePastDays: z.number().int().min(0).max(90), absenceFutureDays: z.number().int().min(1).max(365) }).parse(req.body);
        await saveSettings(c.pool, c.faction, b);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'staff.settings_changed', targetType: 'faction', targetId: c.faction.id, factionId: c.faction.id, data: b });
        return settingsOf(c.faction);
    });

    /** Funkfrequenz der Fraktion im Spiel beitreten. */
    app.post('/api/staff/radio/join', async (req) => {
        const c = await auth(req);
        const s = settingsOf(c.faction);
        if (!s.radio) throw new HttpError(400, 'Für deine Fraktion ist keine Funkfrequenz eingetragen.');
        if (!c.access.identifier || !ctx.fivem.players.has(c.access.identifier)) throw new HttpError(409, 'Du bist gerade nicht im Spiel.');
        ctx.queueCommand({ identifier: c.access.identifier, type: 'radio', frequency: s.radio });
        return { ok: true, frequency: s.radio };
    });

    // ------------------------------------------------------------------ Kollegen

    app.get('/api/staff/colleagues', async (req) => {
        const c = await auth(req);
        const q = z
            .object({ search: z.string().max(80).optional(), label: z.coerce.number().int().optional(), absent: z.enum(['1', '0']).optional(), online: z.enum(['1', '0']).optional() })
            .parse(req.query);
        const members = await ctx.requireAdapter().listMembers(c.faction.job);
        const { props, labels } = await propsOf(c.pool, c.faction.id, members.map((m) => m.identifier));
        const [joined] = await c.pool.query<Row[]>('SELECT identifier, joined_at, service_no FROM vp_members WHERE faction_id = ? AND left_at IS NULL', [c.faction.id]);
        const joinedAt = new Map(joined.map((j) => [String(j.identifier), j.joined_at]));
        const serviceNos = new Map(joined.filter((j) => j.service_no).map((j) => [String(j.identifier), String(j.service_no)]));
        const nums = await ensureCitizenNumbers(c.pool, members.map((m) => m.identifier));
        const r = await ranks(c.pool, c.faction.id);
        const notes = can(c, 'staff.notes');
        const t = q.search?.trim().toLowerCase();
        const out = members
            .map((m) => {
                const p = props.get(m.identifier);
                const pl = ctx.fivem.players.get(m.identifier);
                return {
                    identifier: m.identifier,
                    num: nums.get(m.identifier) ?? null,
                    serviceNo: serviceNos.get(m.identifier) ?? null,
                    name: displayName(m, p),
                    firstname: m.firstname,
                    lastname: m.lastname,
                    prefix: p?.name_prefix ?? null,
                    suffix: p?.name_suffix ?? null,
                    dateofbirth: m.dateofbirth,
                    phone: m.phone,
                    grade: pl?.job === c.faction.job ? pl.grade : m.jobGrade,
                    rank: r.label(pl?.job === c.faction.job ? pl.grade : m.jobGrade),
                    online: !!pl,
                    onDuty: pl?.onDuty ?? false,
                    joinedAt: joinedAt.get(m.identifier) ?? null,
                    labels: labels.get(m.identifier) ?? [],
                    absent: absentNow(p),
                    absenceFrom: day(p?.absence_from),
                    absenceTo: day(p?.absence_to),
                    absenceReason: p?.absence_reason ?? null,
                    note: notes ? (p?.note ?? null) : undefined,
                };
            })
            .filter((m) => !t || `${m.name} ${m.rank} ${m.phone ?? ''} ${m.serviceNo ?? ''}`.toLowerCase().includes(t))
            .filter((m) => !q.label || m.labels.includes(q.label))
            .filter((m) => q.absent === undefined || m.absent === (q.absent === '1'))
            .filter((m) => q.online === undefined || m.online === (q.online === '1'))
            .sort((a, b) => b.grade - a.grade || a.lastname.localeCompare(b.lastname));
        return { colleagues: out, labels: await labelList(c.pool, c.faction.id), ranks: r.list, can: permsOf(c), myGrade: Number.isFinite(c.grade) ? c.grade : null, nextServiceNo: await nextServiceNo(c.pool, c.faction.id) };
    });

    app.get('/api/staff/colleagues/:identifier', async (req) => {
        const c = await auth(req);
        const id = String((req.params as any).identifier);
        const t = await target(c, id, true);
        const { props, labels } = await propsOf(c.pool, c.faction.id, [id]);
        const p = props.get(id);
        const [m] = await c.pool.query<Row[]>('SELECT joined_at, left_at, grade, service_no FROM vp_members WHERE faction_id = ? AND identifier = ?', [c.faction.id, id]);
        const r = await ranks(c.pool, c.faction.id);
        const pl = ctx.fivem.players.get(id);
        const grade = t.current ? t.grade : Number(m[0]?.grade ?? 0);
        const editable = (t.current && !t.self && grade < c.grade) || (t.self && c.access.superadmin);
        let timeclock = null;
        if (t.self || can(c, 'timeclock.all')) {
            const [tc] = await c.pool.query<Row[]>(
                `SELECT COALESCE(SUM(TIMESTAMPDIFF(SECOND, GREATEST(started_at, DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY)), COALESCE(ended_at, UTC_TIMESTAMP()))), 0) AS s30,
                        COUNT(*) AS shifts, MAX(COALESCE(ended_at, UTC_TIMESTAMP())) AS last
                 FROM vp_timeclock WHERE faction_id = ? AND identifier = ? AND COALESCE(ended_at, UTC_TIMESTAMP()) > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY)`,
                [c.faction.id, id],
            );
            const [last] = await c.pool.query<Row[]>('SELECT MAX(COALESCE(ended_at, UTC_TIMESTAMP())) AS last FROM vp_timeclock WHERE faction_id = ? AND identifier = ?', [c.faction.id, id]);
            timeclock = { seconds30: Number(tc[0].s30), shifts30: Number(tc[0].shifts), last: last[0]?.last ?? null };
        }
        let conduct = null;
        if (can(c, 'staff.conduct')) {
            const [cc] = await c.pool.query<Row[]>(
                `SELECT type, COUNT(*) AS n FROM vp_conduct WHERE faction_id = ? AND identifier = ? AND deleted_at IS NULL AND draft = 0 AND (expires_at IS NULL OR expires_at >= CURRENT_DATE) GROUP BY type`,
                [c.faction.id, id],
            );
            conduct = Object.fromEntries(cc.map((x) => [x.type, Number(x.n)]));
        }
        return {
            identifier: id,
            num: await citizenNumber(c.pool, id),
            serviceNo: m[0]?.service_no ?? null,
            name: displayName(t.citizen, p, id),
            firstname: t.citizen?.firstname ?? '',
            lastname: t.citizen?.lastname ?? '',
            prefix: p?.name_prefix ?? null,
            suffix: p?.name_suffix ?? null,
            dateofbirth: t.citizen?.dateofbirth ?? null,
            phone: t.citizen?.phone ?? null,
            current: t.current,
            self: t.self,
            grade,
            rank: r.label(grade),
            online: !!pl,
            onDuty: pl?.onDuty ?? false,
            joinedAt: m[0]?.joined_at ?? null,
            leftAt: t.current ? null : (m[0]?.left_at ?? null),
            labels: labels.get(id) ?? [],
            absent: absentNow(p),
            absenceFrom: day(p?.absence_from),
            absenceTo: day(p?.absence_to),
            absenceReason: p?.absence_reason ?? null,
            note: can(c, 'staff.notes') ? (p?.note ?? null) : undefined,
            timeclock,
            conduct,
            ranks: r.list,
            allLabels: await labelList(c.pool, c.faction.id),
            absenceWindow: { min: addDays(today(), -settingsOf(c.faction).absencePastDays), max: addDays(today(), settingsOf(c.faction).absenceFutureDays) },
            can: { ...permsOf(c), editable, myGrade: Number.isFinite(c.grade) ? c.grade : null },
        };
    });

    async function upsertProps(c: Ctx, id: string, patch: Record<string, unknown>) {
        const cols = Object.keys(patch);
        await c.pool.query(
            `INSERT INTO vp_member_props (faction_id, identifier, ${cols.join(', ')}) VALUES (?, ?, ${cols.map(() => '?').join(', ')})
             ON DUPLICATE KEY UPDATE ${cols.map((k) => `${k} = VALUES(${k})`).join(', ')}`,
            [c.faction.id, id, ...Object.values(patch)],
        );
    }

    /** Abwesenheit: selbst innerhalb der erlaubten Tage, für andere mit „staff.absences“. */
    app.put('/api/staff/colleagues/:identifier/absence', async (req) => {
        const c = await auth(req);
        const id = String((req.params as any).identifier);
        const t = await target(c, id);
        const b = z
            .object({ from: z.string().regex(DAY).nullable(), to: z.string().regex(DAY).nullable(), reason: z.string().trim().max(255).optional() })
            .parse(req.body);
        if (!t.self) {
            need(c, 'staff.absences');
            requireLower(c, t);
        }
        const clear = !b.from || !b.to;
        if (!clear) {
            if (b.to! < b.from!) throw new HttpError(400, 'Das Ende liegt vor dem Beginn.');
            if (!b.reason || b.reason.length < 3) throw new HttpError(400, 'Bitte einen Grund angeben (mindestens 3 Zeichen).');
            const s = settingsOf(c.faction);
            // Grenzen gelten für die Selbstverwaltung; Vorgesetzte mit Recht dürfen frei eintragen
            if (t.self && !can(c, 'staff.absences')) {
                if (b.from! < addDays(today(), -s.absencePastDays)) throw new HttpError(400, `Du kannst höchstens ${s.absencePastDays} Tage rückwirkend eintragen.`);
                if (b.to! > addDays(today(), s.absenceFutureDays)) throw new HttpError(400, `Du kannst höchstens ${s.absenceFutureDays} Tage im Voraus eintragen.`);
            }
        }
        await upsertProps(c, id, clear ? { absence_from: null, absence_to: null, absence_reason: null } : { absence_from: b.from, absence_to: b.to, absence_reason: b.reason });
        const fmt = (d: string) => d.split('-').reverse().join('.');
        const text = clear ? 'Abwesenheit entfernt' : `${fmt(b.from!)} – ${fmt(b.to!)}`;
        await history(c, id, 'absence', { text, reason: clear ? null : b.reason });
        if (!t.self) await tell(c, id, clear ? 'Abwesenheit entfernt' : 'Abwesenheit eingetragen', `${c.name}: ${text}`);
        return { ok: true };
    });

    app.put('/api/staff/colleagues/:identifier/note', async (req) => {
        const c = await auth(req);
        need(c, 'staff.notes');
        const id = String((req.params as any).identifier);
        const t = await target(c, id);
        requireLower(c, t);
        const b = z.object({ note: z.string().max(5000), reason }).parse(req.body);
        await upsertProps(c, id, { note: b.note.trim() || null });
        await history(c, id, 'note', { text: b.note.trim() || null, reason: b.reason });
        return { ok: true };
    });

    app.put('/api/staff/colleagues/:identifier/name', async (req) => {
        const c = await auth(req);
        need(c, 'staff.labels');
        const id = String((req.params as any).identifier);
        const t = await target(c, id);
        requireLower(c, t);
        const b = z.object({ prefix: z.string().trim().max(30), suffix: z.string().trim().max(30), reason }).parse(req.body);
        await upsertProps(c, id, { name_prefix: b.prefix || null, name_suffix: b.suffix || null });
        await history(c, id, 'name', { text: [b.prefix, '…', b.suffix].filter(Boolean).join(' '), reason: b.reason });
        return { ok: true };
    });

    app.put('/api/staff/colleagues/:identifier/labels', async (req) => {
        const c = await auth(req);
        need(c, 'staff.labels');
        const id = String((req.params as any).identifier);
        const t = await target(c, id);
        requireLower(c, t);
        const b = z.object({ labelIds: z.array(z.number().int()).max(30), reason }).parse(req.body);
        const all = await labelList(c.pool, c.faction.id);
        const valid = b.labelIds.filter((x) => all.some((l) => l.id === x));
        await c.pool.query('DELETE ml FROM vp_member_labels ml JOIN vp_colleague_labels cl ON cl.id = ml.label_id WHERE cl.faction_id = ? AND ml.identifier = ?', [c.faction.id, id]);
        if (valid.length) await c.pool.query('INSERT INTO vp_member_labels (label_id, identifier) VALUES ?', [valid.map((l) => [l, id])]);
        await history(c, id, 'labels', { text: all.filter((l) => valid.includes(l.id)).map((l) => l.name).join(', ') || 'keine', reason: b.reason });
        return { ok: true };
    });

    /** Ist die Dienstnummer frei? (für die Prüfung schon beim Tippen) */
    app.get('/api/staff/service-no', async (req) => {
        const c = await auth(req);
        const q = z.object({ no: serviceNo, except: z.string().max(64).optional() }).parse(req.query);
        if (!q.no) return { free: false, next: await nextServiceNo(c.pool, c.faction.id) };
        const owner = await serviceNoOwner(c.pool, c.faction.id, q.no);
        let takenBy: string | null = null;
        if (owner && owner !== q.except) {
            const ci = await ctx.requireAdapter().getCitizen(owner).catch(() => null);
            takenBy = ci ? `${ci.firstname} ${ci.lastname}` : owner;
        }
        return { free: !takenBy, takenBy, next: await nextServiceNo(c.pool, c.faction.id) };
    });

    app.put('/api/staff/colleagues/:identifier/service-no', async (req) => {
        const c = await auth(req);
        need(c, 'staff.labels');
        const id = String((req.params as any).identifier);
        const t = await target(c, id);
        if (!t.self || !c.access.superadmin) requireLower(c, t);
        const b = z.object({ serviceNo, reason }).parse(req.body);
        const no = b.serviceNo || null;
        if (no) {
            const owner = await serviceNoOwner(c.pool, c.faction.id, no);
            if (owner && owner !== id) throw new HttpError(409, `Die Dienstnummer ${no} ist schon vergeben.`);
        }
        await setServiceNo(c.pool, c.faction.id, id, no);
        await history(c, id, 'name', { text: no ? `Dienstnummer ${no}` : 'Dienstnummer entfernt', reason: b.reason });
        return { ok: true, serviceNo: no };
    });

    // ------------------------------------------------------------------ Einstellen, Befördern, Entlassen

    async function applyJob(c: Ctx, id: string, job: string, grade: number) {
        const adapter = ctx.requireAdapter();
        const jobs = await adapter.listJobs();
        const j = jobs.find((x) => x.name === job);
        const labels = { job: j?.label ?? job, grade: j?.grades.find((g) => g.grade === grade)?.label ?? String(grade) };
        // Datenbank immer schreiben (offline sofort wirksam), online zusätzlich im Spiel setzen, damit das Framework es mitbekommt
        const ok = await adapter.setJob(id, job, grade, labels);
        if (!ok) throw new HttpError(404, 'Charakter nicht gefunden.');
        const online = ctx.fivem.players.get(id);
        if (online) {
            ctx.queueCommand({ identifier: id, type: 'setjob', job, grade });
            // Sofort übernehmen; die Resource bestätigt den Wechsel anschließend über das Job-Ereignis
            online.job = job;
            online.grade = grade;
        }
        return !!online;
    }

    async function checkGrade(c: Ctx, grade: number) {
        const r = await ranks(c.pool, c.faction.id);
        if (!r.list.some((x) => x.grade === grade)) throw new HttpError(400, 'Diesen Rang gibt es in der Fraktion nicht.');
        if (!(grade < c.grade)) throw new HttpError(403, 'Du kannst höchstens bis unter deinen eigenen Rang vergeben.');
        return r;
    }

    app.post('/api/staff/hire', async (req) => {
        const c = await auth(req);
        need(c, 'staff.hire');
        const b = z.object({ identifier: z.string().min(1).max(64), grade: z.number().int(), reason, serviceNo: serviceNo.optional(), labelIds: z.array(z.number().int()).max(30).optional() }).parse(req.body);
        const r = await checkGrade(c, b.grade);
        if (b.labelIds?.length && !can(c, 'staff.labels')) throw new HttpError(403, 'Für Labels fehlt dir die Berechtigung.');
        const no = b.serviceNo || null;
        if (no) {
            const owner = await serviceNoOwner(c.pool, c.faction.id, no);
            if (owner && owner !== b.identifier) throw new HttpError(409, `Die Dienstnummer ${no} ist schon vergeben.`);
        }
        const citizen = await ctx.requireAdapter().getCitizen(b.identifier);
        if (!citizen) throw new HttpError(404, 'Charakter nicht gefunden.');
        const job = ctx.fivem.players.get(b.identifier)?.job ?? citizen.job;
        if (job === c.faction.job) throw new HttpError(409, 'Diese Person arbeitet bereits in deiner Fraktion.');
        const [other] = await c.pool.query<Row[]>('SELECT label FROM vp_factions WHERE job = ? AND enabled = 1', [job]);
        if (other[0]) throw new HttpError(409, `Diese Person arbeitet bei „${other[0].label}“ und muss dort zuerst entlassen werden.`);
        const online = await applyJob(c, b.identifier, c.faction.job, b.grade);
        await c.pool.query(
            'INSERT INTO vp_members (faction_id, identifier, grade) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE grade = VALUES(grade), left_at = NULL, joined_at = CURRENT_TIMESTAMP',
            [c.faction.id, b.identifier, b.grade],
        );
        if (no) await setServiceNo(c.pool, c.faction.id, b.identifier, no);
        if (b.labelIds?.length) {
            const all = await labelList(c.pool, c.faction.id);
            const valid = b.labelIds.filter((x) => all.some((l) => l.id === x));
            if (valid.length) await c.pool.query('INSERT IGNORE INTO vp_member_labels (label_id, identifier) VALUES ?', [valid.map((l) => [l, b.identifier])]);
        }
        await history(c, b.identifier, 'hired', { newGrade: b.grade, reason: b.reason, text: no ? `Dienstnummer ${no}` : null });
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'staff.hired', targetType: 'citizen', targetId: b.identifier, factionId: c.faction.id, data: { grade: b.grade, reason: b.reason, serviceNo: no } });
        await tell(c, b.identifier, `Eingestellt bei ${c.faction.label}`, `Rang: ${r.label(b.grade)}${no ? ` · Dienstnummer ${no}` : ''}`);
        return { ok: true, online, serviceNo: no };
    });

    app.post('/api/staff/colleagues/:identifier/grade', async (req) => {
        const c = await auth(req);
        need(c, 'staff.promote');
        const id = String((req.params as any).identifier);
        const t = await target(c, id);
        requireLower(c, t);
        const b = z.object({ grade: z.number().int(), reason }).parse(req.body);
        const r = await checkGrade(c, b.grade);
        if (b.grade === t.grade) throw new HttpError(400, 'Die Person hat diesen Rang bereits.');
        const online = await applyJob(c, id, c.faction.job, b.grade);
        await c.pool.query('UPDATE vp_members SET grade = ? WHERE faction_id = ? AND identifier = ?', [b.grade, c.faction.id, id]);
        const kind = b.grade > t.grade ? 'promoted' : 'demoted';
        await history(c, id, kind, { oldGrade: t.grade, newGrade: b.grade, reason: b.reason });
        await audit(c.pool, { actor: c.key, actorType: 'user', action: `staff.${kind}`, targetType: 'citizen', targetId: id, factionId: c.faction.id, data: { from: t.grade, to: b.grade, reason: b.reason } });
        await tell(c, id, kind === 'promoted' ? 'Beförderung' : 'Rangänderung', `Neuer Rang: ${r.label(b.grade)}`);
        return { ok: true, online };
    });

    app.post('/api/staff/colleagues/:identifier/fire', async (req) => {
        const c = await auth(req);
        need(c, 'staff.hire');
        const id = String((req.params as any).identifier);
        const t = await target(c, id);
        requireLower(c, t);
        const b = z.object({ reason }).parse(req.body);
        const jobs = await ctx.requireAdapter().listJobs();
        const none = jobs.find((j) => /^(unemployed|arbeitslos|civ|civilian|none)$/i.test(j.name));
        const online = await applyJob(c, id, none?.name ?? 'unemployed', none?.grades[0]?.grade ?? 0);
        await c.pool.query('UPDATE vp_members SET left_at = CURRENT_TIMESTAMP, service_no = NULL WHERE faction_id = ? AND identifier = ?', [c.faction.id, id]);
        await history(c, id, 'left', { oldGrade: t.grade, reason: b.reason });
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'staff.fired', targetType: 'citizen', targetId: id, factionId: c.faction.id, data: { grade: t.grade, reason: b.reason } });
        await tell(c, id, `Entlassen bei ${c.faction.label}`, b.reason);
        return { ok: true, online };
    });

    // ------------------------------------------------------------------ Aktivität

    app.get('/api/staff/activity', async (req) => {
        const c = await auth(req);
        const q = z
            .object({
                user: z.string().max(64).optional(),
                kinds: z.string().optional(),
                from: z.string().regex(DAY).optional(),
                to: z.string().regex(DAY).optional(),
                before: z.coerce.number().int().optional(),
                limit: z.coerce.number().int().min(1).max(200).default(50),
            })
            .parse(req.query);
        // Notizen nur mit Notizrecht, Labels/Namen nur mit Labelrecht
        let kinds: string[] = q.kinds ? q.kinds.split(',').filter((k) => (ACTIVITY_KINDS as readonly string[]).includes(k)) : [...ACTIVITY_KINDS];
        if (!can(c, 'staff.notes')) kinds = kinds.filter((k) => k !== 'note');
        if (!can(c, 'staff.labels')) kinds = kinds.filter((k) => k !== 'labels' && k !== 'name');
        if (!kinds.length) return { items: [], more: false };
        const where = ['faction_id = ?', 'kind IN (?)'];
        const vals: unknown[] = [c.faction.id, kinds];
        if (q.user) where.push('identifier = ?'), vals.push(q.user);
        if (q.from) where.push('at >= ?'), vals.push(q.from);
        if (q.to) where.push('at < DATE_ADD(?, INTERVAL 1 DAY)'), vals.push(q.to);
        if (q.before) where.push('id < ?'), vals.push(q.before);
        const [rows] = await c.pool.query<Row[]>(`SELECT * FROM vp_member_history WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`, [...vals, q.limit + 1]);
        const r = await ranks(c.pool, c.faction.id);
        const names = new Map<string, string>();
        for (const id of new Set(rows.slice(0, q.limit).map((x) => String(x.identifier)))) {
            const ci = await ctx.adapter?.getCitizen(id).catch(() => null);
            names.set(id, ci ? `${ci.firstname} ${ci.lastname}` : id);
        }
        return {
            items: rows.slice(0, q.limit).map((x) => ({
                id: Number(x.id),
                at: x.at,
                kind: x.kind,
                identifier: x.identifier,
                name: names.get(String(x.identifier)),
                oldGrade: x.old_grade,
                newGrade: x.new_grade,
                oldRank: r.label(x.old_grade),
                newRank: r.label(x.new_grade),
                text: x.text,
                reason: x.reason,
                actor: x.actor_name ?? (x.actor_type === 'automation' ? 'Automatik' : x.actor_type === 'fivem' ? 'Spielserver' : x.actor),
                actorType: x.actor_type,
            })),
            more: rows.length > q.limit,
        };
    });

    // ------------------------------------------------------------------ Labels

    app.get('/api/staff/labels', async (req) => {
        const c = await auth(req);
        return { labels: await labelList(c.pool, c.faction.id), can: permsOf(c) };
    });

    const labelSchema = z.object({ name: z.string().trim().min(1).max(50), color: z.string().regex(/^#[0-9a-fA-F]{6}$/) });

    app.post('/api/staff/labels', async (req) => {
        const c = await auth(req);
        need(c, 'staff.labels');
        const b = labelSchema.parse(req.body);
        const [max] = await c.pool.query<Row[]>('SELECT COALESCE(MAX(sort), 0) AS m FROM vp_colleague_labels WHERE faction_id = ?', [c.faction.id]);
        try {
            const [r] = await c.pool.query<any>('INSERT INTO vp_colleague_labels (faction_id, name, color, sort) VALUES (?, ?, ?, ?)', [c.faction.id, b.name, b.color, Number(max[0].m) + 1]);
            await audit(c.pool, { actor: c.key, actorType: 'user', action: 'staff.label_created', targetType: 'label', targetId: r.insertId, factionId: c.faction.id, data: b });
            return { id: r.insertId };
        } catch (e: any) {
            if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'Ein Label mit diesem Namen gibt es schon.');
            throw e;
        }
    });

    async function ownLabel(c: Ctx, id: number) {
        const [l] = await c.pool.query<Row[]>('SELECT * FROM vp_colleague_labels WHERE id = ? AND faction_id = ?', [id, c.faction.id]);
        if (!l[0]) throw new HttpError(404, 'Label nicht gefunden.');
        return l[0];
    }

    app.put('/api/staff/labels/order', async (req) => {
        const c = await auth(req);
        need(c, 'staff.labels');
        const b = z.object({ ids: z.array(z.number().int()).max(200) }).parse(req.body);
        for (const [i, id] of b.ids.entries()) await c.pool.query('UPDATE vp_colleague_labels SET sort = ? WHERE id = ? AND faction_id = ?', [i + 1, id, c.faction.id]);
        return { ok: true };
    });

    app.put('/api/staff/labels/:id', async (req) => {
        const c = await auth(req);
        need(c, 'staff.labels');
        const id = Number((req.params as any).id);
        await ownLabel(c, id);
        const b = labelSchema.parse(req.body);
        try {
            await c.pool.query('UPDATE vp_colleague_labels SET name = ?, color = ? WHERE id = ?', [b.name, b.color, id]);
        } catch (e: any) {
            if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'Ein Label mit diesem Namen gibt es schon.');
            throw e;
        }
        return { ok: true };
    });

    app.delete('/api/staff/labels/:id', async (req) => {
        const c = await auth(req);
        need(c, 'staff.labels');
        const id = Number((req.params as any).id);
        const l = await ownLabel(c, id);
        await c.pool.query('DELETE FROM vp_colleague_labels WHERE id = ?', [id]);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'staff.label_deleted', targetType: 'label', targetId: id, factionId: c.faction.id, data: { name: l.name } });
        return { ok: true };
    });

    // ------------------------------------------------------------------ Führungsregister

    function conductOut(r: Row, names: Map<string, string>) {
        return {
            id: Number(r.id),
            identifier: r.identifier,
            name: names.get(String(r.identifier)) ?? r.identifier,
            type: r.type,
            message: r.message,
            expiresAt: day(r.expires_at),
            expired: !!r.expires_at && day(r.expires_at)! < today(),
            draft: !!r.draft,
            creator: r.creator,
            creatorName: r.creator_name,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
            deletedAt: r.deleted_at,
        };
    }

    app.get('/api/staff/conduct', async (req) => {
        const c = await auth(req);
        need(c, 'staff.conduct');
        const q = z
            .object({ user: z.string().max(64).optional(), types: z.string().optional(), expired: z.enum(['1', '0']).optional(), deleted: z.enum(['1', '0']).optional() })
            .parse(req.query);
        const where = ['faction_id = ?', '(draft = 0 OR creator = ?)'];
        const vals: unknown[] = [c.faction.id, c.key];
        if (q.user) where.push('identifier = ?'), vals.push(q.user);
        const types = q.types?.split(',').filter((t) => (CONDUCT_TYPES as readonly string[]).includes(t));
        if (types?.length) where.push('type IN (?)'), vals.push(types);
        if (q.expired !== '1') where.push('(expires_at IS NULL OR expires_at >= CURRENT_DATE)');
        where.push(q.deleted === '1' ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL');
        const [rows] = await c.pool.query<Row[]>(`SELECT * FROM vp_conduct WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT 300`, vals);
        const names = new Map<string, string>();
        for (const id of new Set(rows.map((r) => String(r.identifier)))) {
            const ci = await ctx.adapter?.getCitizen(id).catch(() => null);
            names.set(id, ci ? `${ci.firstname} ${ci.lastname}` : id);
        }
        return rows.map((r) => conductOut(r, names));
    });

    const conductSchema = z.object({
        type: z.enum(CONDUCT_TYPES),
        message: z.string().trim().min(3, 'Bitte einen Text angeben.').max(10000),
        expiresAt: z.string().regex(DAY).nullable().optional(),
        draft: z.boolean().default(false),
    });

    app.post('/api/staff/conduct', async (req) => {
        const c = await auth(req);
        need(c, 'staff.conduct');
        const b = conductSchema.extend({ identifier: z.string().min(1).max(64) }).parse(req.body);
        const t = await target(c, b.identifier, true);
        requireLower(c, t);
        const [r] = await c.pool.query<any>(
            'INSERT INTO vp_conduct (faction_id, identifier, type, message, expires_at, draft, creator, creator_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [c.faction.id, b.identifier, b.type, b.message, b.expiresAt ?? null, Number(b.draft), c.key, c.name],
        );
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'staff.conduct_created', targetType: 'citizen', targetId: b.identifier, factionId: c.faction.id, data: { id: r.insertId, type: b.type, draft: b.draft } });
        return { id: r.insertId };
    });

    async function ownConduct(c: Ctx, id: number) {
        const [rows] = await c.pool.query<Row[]>('SELECT * FROM vp_conduct WHERE id = ? AND faction_id = ?', [id, c.faction.id]);
        const r = rows[0];
        if (!r || (r.draft && r.creator !== c.key && !c.access.superadmin)) throw new HttpError(404, 'Eintrag nicht gefunden.');
        // Nur bei niedrigerem Rang (ehemalige Mitarbeiter: Rang beim Austritt)
        const t = await target(c, String(r.identifier), true);
        if (!t.current) {
            const [m] = await c.pool.query<Row[]>('SELECT grade FROM vp_members WHERE faction_id = ? AND identifier = ?', [c.faction.id, r.identifier]);
            t.grade = Number(m[0]?.grade ?? 0);
        }
        requireLower(c, t);
        return r;
    }

    app.put('/api/staff/conduct/:id', async (req) => {
        const c = await auth(req);
        need(c, 'staff.conduct');
        const id = Number((req.params as any).id);
        const r = await ownConduct(c, id);
        if (r.deleted_at) throw new HttpError(409, 'Gelöschte Einträge zuerst wiederherstellen.');
        const b = conductSchema.parse(req.body);
        // Einmal veröffentlicht, bleibt ein Eintrag veröffentlicht
        await c.pool.query('UPDATE vp_conduct SET type = ?, message = ?, expires_at = ?, draft = ? WHERE id = ?', [b.type, b.message, b.expiresAt ?? null, Number(r.draft && b.draft), id]);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'staff.conduct_updated', targetType: 'citizen', targetId: r.identifier, factionId: c.faction.id, data: { id, type: b.type } });
        return { ok: true };
    });

    app.delete('/api/staff/conduct/:id', async (req) => {
        const c = await auth(req);
        need(c, 'staff.conduct');
        const id = Number((req.params as any).id);
        const r = await ownConduct(c, id);
        if (r.draft) await c.pool.query('DELETE FROM vp_conduct WHERE id = ?', [id]);
        else await c.pool.query('UPDATE vp_conduct SET deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ?', [c.key, id]);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'staff.conduct_deleted', targetType: 'citizen', targetId: r.identifier, factionId: c.faction.id, data: { id, type: r.type } });
        return { ok: true };
    });

    app.post('/api/staff/conduct/:id/restore', async (req) => {
        const c = await auth(req);
        need(c, 'staff.conduct');
        const id = Number((req.params as any).id);
        const r = await ownConduct(c, id);
        if (!r.deleted_at) return { ok: true };
        await c.pool.query('UPDATE vp_conduct SET deleted_at = NULL, deleted_by = NULL WHERE id = ?', [id]);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'staff.conduct_restored', targetType: 'citizen', targetId: r.identifier, factionId: c.faction.id, data: { id } });
        return { ok: true };
    });

    // ------------------------------------------------------------------ Statistik

    app.get('/api/staff/stats', async (req) => {
        const c = await auth(req);
        const q = z.object({ days: z.coerce.number().int().min(7).max(365).default(90) }).parse(req.query);
        const members = await ctx.requireAdapter().listMembers(c.faction.job);
        const r = await ranks(c.pool, c.faction.id);
        // Verlauf rückwärts aus der Personalhistorie rekonstruieren: heute bekannt, jeder Eintritt/Austritt verschiebt den Stand
        const [h] = await c.pool.query<Row[]>(
            "SELECT DATE(at) AS d, SUM(kind = 'hired') AS hired, SUM(kind = 'left') AS left_ FROM vp_member_history WHERE faction_id = ? AND kind IN ('hired','left') AND NOT (text <=> ?) AND at >= DATE_SUB(CURRENT_DATE, INTERVAL ? DAY) GROUP BY DATE(at)",
            [c.faction.id, INITIAL_IMPORT, q.days],
        );
        const byDay = new Map(h.map((x) => [day(x.d)!, { hired: Number(x.hired), left: Number(x.left_) }]));
        const series: { day: string; count: number; hired: number; left: number }[] = [];
        let count = members.length;
        for (let i = 0; i < q.days; i++) {
            const d = addDays(today(), -i);
            const e = byDay.get(d) ?? { hired: 0, left: 0 };
            series.push({ day: d, count, ...e });
            count = count - e.hired + e.left;
        }
        series.reverse();
        const byRank = r.list.map((x) => ({ grade: x.grade, rank: x.label, count: members.filter((m) => m.jobGrade === x.grade).length }));
        const [changes] = await c.pool.query<Row[]>(
            "SELECT kind, COUNT(*) AS n FROM vp_member_history WHERE faction_id = ? AND kind IN ('hired','left','promoted','demoted') AND NOT (text <=> ?) AND at >= DATE_SUB(CURRENT_DATE, INTERVAL ? DAY) GROUP BY kind",
            [c.faction.id, INITIAL_IMPORT, q.days],
        );
        return {
            series,
            byRank,
            labels: await labelList(c.pool, c.faction.id),
            changes: Object.fromEntries(changes.map((x) => [x.kind, Number(x.n)])),
        };
    });
}
