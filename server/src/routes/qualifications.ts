import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorKey, actorName, parseFaction, type Access, type FactionRow } from '../core/access.js';
import { audit } from '../core/audit.js';
import { authenticate } from '../core/auth.js';
import { HttpError, type AppContext } from '../context.js';
import type { Pool, Row } from '../db/pool.js';

/**
 * Qualifikationen je Fraktion (wie FiveNet): Kürzel, Titel, Beschreibung, Voraussetzungen,
 * Antrag durch Mitglieder, optionale Prüfung (Auswahl automatisch, Freitext von Hand bewertet),
 * Bestehensgrenze, Ablaufdatum und Verlauf.
 *
 * Rechte: „qualifications.view“ ansehen/beantragen/Prüfung ablegen, „qualifications.grant“ vergeben, entziehen,
 * Anträge entscheiden und Prüfungen bewerten, „qualifications.manage“ anlegen, bearbeiten und löschen.
 */

type ExamMode = 'none' | 'request' | 'direct';
type QType = 'single' | 'multi' | 'yesno' | 'text';

interface Ctx {
    access: Access;
    pool: Pool;
    key: string;
    name: string;
    faction: FactionRow;
}

const question = z.object({
    type: z.enum(['single', 'multi', 'yesno', 'text']),
    text: z.string().trim().min(1).max(2000),
    options: z.array(z.string().trim().min(1).max(300)).max(12).optional(),
    /** single: Index, multi: Indizes, yesno: true/false, text: Musterlösung (nur Hinweis für die Bewertung). */
    answer: z.union([z.number().int().min(0), z.array(z.number().int().min(0)), z.boolean(), z.string().max(2000), z.null()]).optional(),
    points: z.number().int().min(0).max(100).default(1),
});

const qualBody = z.object({
    abbreviation: z.string().trim().min(1).max(16),
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).nullish(),
    content: z.string().max(200_000).nullish(),
    examMode: z.enum(['none', 'request', 'direct']).default('none'),
    passPercent: z.number().int().min(0).max(100).default(70),
    timeLimitMin: z.number().int().min(1).max(600).nullish(),
    validDays: z.number().int().min(1).max(3650).nullish(),
    closed: z.boolean().default(false),
    requirements: z.array(z.number().int().positive()).max(20).default([]),
    questions: z.array(question).max(100).optional(),
    faction: z.number().int().positive().optional(),
});

const reasonBody = z.object({ reason: z.string().trim().min(3).max(500) });

function json<T>(v: unknown, fallback: T): T {
    if (v == null) return fallback;
    if (typeof v !== 'string') return v as T;
    // MariaDB liefert JSON als Text, MySQL bereits geparst (dann ist ein String-Wert schon der Inhalt)
    try {
        return JSON.parse(v) as T;
    } catch {
        return v as T;
    }
}

function toQual(r: Row) {
    return {
        id: Number(r.id),
        factionId: Number(r.faction_id),
        abbreviation: String(r.abbreviation),
        title: String(r.title),
        description: r.description ?? null,
        examMode: r.exam_mode as ExamMode,
        passPercent: Number(r.pass_percent),
        timeLimitMin: r.time_limit_min != null ? Number(r.time_limit_min) : null,
        validDays: r.valid_days != null ? Number(r.valid_days) : null,
        closed: !!r.closed,
        createdByName: String(r.created_by_name),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
    };
}

function toQuestion(r: Row, withAnswer: boolean) {
    return {
        id: Number(r.id),
        type: r.type as QType,
        text: String(r.text),
        options: json<string[]>(r.options, []),
        points: Number(r.points),
        ...(withAnswer ? { answer: json<unknown>(r.answer, null) } : {}),
    };
}

/** Punkte einer Antwort für Auswahlfragen; Freitext gibt null (Bewertung von Hand). */
function autoScore(q: { type: QType; points: number; answer: unknown }, given: unknown): number | null {
    if (q.type === 'text') return null;
    if (q.type === 'yesno') return typeof given === 'boolean' && given === q.answer ? q.points : 0;
    if (q.type === 'single') return typeof given === 'number' && given === q.answer ? q.points : 0;
    const want = new Set(Array.isArray(q.answer) ? (q.answer as number[]) : []);
    const got = new Set(Array.isArray(given) ? (given as unknown[]).filter((x): x is number => typeof x === 'number') : []);
    return want.size === got.size && [...want].every((x) => got.has(x)) ? q.points : 0;
}

function toResult(r: Row) {
    const expired = r.expires_at != null && new Date(r.expires_at).getTime() < Date.now();
    return {
        qualificationId: Number(r.qualification_id),
        identifier: String(r.identifier),
        name: String(r.name),
        status: (r.status === 'granted' && expired ? 'expired' : r.status) as 'granted' | 'revoked' | 'expired',
        score: r.score != null ? Number(r.score) : null,
        reason: r.reason ?? null,
        grantedByName: String(r.granted_by_name),
        grantedAt: r.granted_at,
        expiresAt: r.expires_at ?? null,
    };
}

export function qualificationRoutes(app: FastifyInstance, ctx: AppContext) {
    async function auth(req: FastifyRequest): Promise<Ctx> {
        const { session, access } = await authenticate(ctx, req);
        const pool = ctx.requirePool();
        let faction = access.faction;
        const requested = Number((req.query as any)?.faction ?? (req.body as any)?.faction ?? 0);
        if (access.superadmin && requested && requested !== faction?.id) {
            const [f] = await pool.query<Row[]>('SELECT * FROM vp_factions WHERE id = ?', [requested]);
            if (!f[0]) throw new HttpError(404, 'Fraktion nicht gefunden.');
            faction = parseFaction(f[0]);
        }
        if (!faction) throw new HttpError(access.superadmin ? 400 : 403, access.superadmin ? 'Bitte eine Fraktion wählen.' : 'Du bist in keiner Fraktion.');
        if (!access.superadmin && !access.perms.has('qualifications.view')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        return { access, pool, faction, key: actorKey(access), name: actorName(access, session.username) };
    }

    const can = (c: Ctx, perm: string) => c.access.superadmin || c.access.perms.has(perm);
    function need(c: Ctx, perm: string) {
        if (!can(c, perm)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
    }

    async function loadQual(c: Ctx, id: number) {
        const [r] = await c.pool.query<Row[]>('SELECT * FROM vp_qualifications WHERE id = ? AND faction_id = ? AND deleted_at IS NULL', [id, c.faction.id]);
        if (!r[0]) throw new HttpError(404, 'Qualifikation nicht gefunden.');
        return { q: toQual(r[0]), content: r[0].content ?? null };
    }

    async function log(c: Ctx, qid: number, action: string, who: { identifier?: string | null; name?: string | null }, reason?: string | null) {
        await c.pool.query('INSERT INTO vp_qualification_activity (qualification_id, identifier, name, action, actor_name, reason) VALUES (?, ?, ?, ?, ?, ?)', [
            qid,
            who.identifier ?? null,
            who.name ?? null,
            action,
            c.name,
            reason ?? null,
        ]);
    }

    /** IDs der aktuell gültigen Qualifikationen einer Person. */
    async function activeIds(pool: Pool, identifier: string | null): Promise<Set<number>> {
        if (!identifier) return new Set();
        const [r] = await pool.query<Row[]>(
            "SELECT qualification_id FROM vp_qualification_results WHERE identifier = ? AND status = 'granted' AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP())",
            [identifier],
        );
        return new Set(r.map((x) => Number(x.qualification_id)));
    }

    async function requirementsOf(pool: Pool, ids: number[]) {
        const out = new Map<number, { id: number; abbreviation: string; title: string }[]>();
        if (!ids.length) return out;
        const [r] = await pool.query<Row[]>(
            `SELECT r.qualification_id, q.id, q.abbreviation, q.title FROM vp_qualification_requirements r
             JOIN vp_qualifications q ON q.id = r.required_id AND q.deleted_at IS NULL WHERE r.qualification_id IN (?) ORDER BY q.abbreviation`,
            [ids],
        );
        for (const x of r) {
            const k = Number(x.qualification_id);
            if (!out.has(k)) out.set(k, []);
            out.get(k)!.push({ id: Number(x.id), abbreviation: String(x.abbreviation), title: String(x.title) });
        }
        return out;
    }

    async function missingRequirements(c: Ctx, qid: number, identifier: string) {
        const reqs = (await requirementsOf(c.pool, [qid])).get(qid) ?? [];
        const have = await activeIds(c.pool, identifier);
        return reqs.filter((r) => !have.has(r.id));
    }

    /** Person muss aktuell in der Fraktion sein. */
    async function member(c: Ctx, identifier: string) {
        const citizen = await ctx.requireAdapter().getCitizen(identifier);
        const online = ctx.fivem.players.get(identifier);
        const job = online?.job ?? citizen?.job;
        if (!citizen || job !== c.faction.job) throw new HttpError(404, 'Diese Person arbeitet nicht in deiner Fraktion.');
        return { identifier, name: `${citizen.firstname} ${citizen.lastname}`.trim() };
    }

    async function grant(c: Ctx, q: ReturnType<typeof toQual>, who: { identifier: string; name: string }, reason: string, score: number | null, expiresAt?: string | null) {
        const exp = expiresAt !== undefined ? expiresAt : q.validDays ? new Date(Date.now() + q.validDays * 86400000).toISOString() : null;
        await c.pool.query(
            `INSERT INTO vp_qualification_results (qualification_id, identifier, name, status, score, reason, granted_by_name, granted_at, expires_at)
             VALUES (?, ?, ?, 'granted', ?, ?, ?, UTC_TIMESTAMP(), ?)
             ON DUPLICATE KEY UPDATE name = VALUES(name), status = 'granted', score = VALUES(score), reason = VALUES(reason),
                granted_by_name = VALUES(granted_by_name), granted_at = UTC_TIMESTAMP(), expires_at = VALUES(expires_at)`,
            [q.id, who.identifier, who.name, score, reason, c.name, exp ? new Date(exp) : null],
        );
        await c.pool.query("UPDATE vp_qualification_requests SET status = 'completed', decided_at = COALESCE(decided_at, UTC_TIMESTAMP()) WHERE qualification_id = ? AND identifier = ? AND status IN ('pending','accepted')", [q.id, who.identifier]);
        await log(c, q.id, 'granted', who, reason);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'qualification.granted', targetType: 'citizen', targetId: who.identifier, factionId: c.faction.id, data: { qualification: q.abbreviation, reason, score } });
    }

    // ---- Liste mit eigenem Stand
    app.get('/api/qualifications', async (req) => {
        const c = await auth(req);
        const [rows] = await c.pool.query<Row[]>('SELECT * FROM vp_qualifications WHERE faction_id = ? AND deleted_at IS NULL ORDER BY abbreviation', [c.faction.id]);
        const quals = rows.map(toQual);
        const ids = quals.map((q) => q.id);
        const reqs = await requirementsOf(c.pool, ids);
        const me = c.access.identifier;
        const mine = new Map<number, ReturnType<typeof toResult>>();
        const myReq = new Map<number, string>();
        const counts = new Map<number, { holders: number; pending: number; grading: number }>();
        if (ids.length) {
            if (me) {
                const [r] = await c.pool.query<Row[]>('SELECT * FROM vp_qualification_results WHERE identifier = ? AND qualification_id IN (?)', [me, ids]);
                for (const x of r) mine.set(Number(x.qualification_id), toResult(x));
                const [rq] = await c.pool.query<Row[]>("SELECT qualification_id, status FROM vp_qualification_requests WHERE identifier = ? AND qualification_id IN (?) AND status IN ('pending','accepted')", [me, ids]);
                for (const x of rq) myReq.set(Number(x.qualification_id), String(x.status));
            }
            const [h] = await c.pool.query<Row[]>(
                `SELECT q.id,
                    (SELECT COUNT(*) FROM vp_qualification_results r WHERE r.qualification_id = q.id AND r.status = 'granted' AND (r.expires_at IS NULL OR r.expires_at > UTC_TIMESTAMP())) AS holders,
                    (SELECT COUNT(*) FROM vp_qualification_requests r WHERE r.qualification_id = q.id AND r.status = 'pending') AS pending,
                    (SELECT COUNT(*) FROM vp_qualification_attempts a WHERE a.qualification_id = q.id AND a.status = 'grading') AS grading
                 FROM vp_qualifications q WHERE q.id IN (?)`,
                [ids],
            );
            for (const x of h) counts.set(Number(x.id), { holders: Number(x.holders), pending: Number(x.pending), grading: Number(x.grading) });
        }
        const have = await activeIds(c.pool, me);
        return {
            faction: { id: c.faction.id, label: c.faction.label },
            can: { grant: can(c, 'qualifications.grant'), manage: can(c, 'qualifications.manage') },
            items: quals.map((q) => ({
                ...q,
                requirements: reqs.get(q.id) ?? [],
                requirementsMet: (reqs.get(q.id) ?? []).every((r) => have.has(r.id)),
                mine: mine.get(q.id) ?? null,
                myRequest: myReq.get(q.id) ?? null,
                ...counts.get(q.id),
            })),
        };
    });

    // ---- Qualifikationen einer Person (für das Personalprofil)
    app.get('/api/qualifications/person/:identifier', async (req) => {
        const c = await auth(req);
        const id = String((req.params as any).identifier);
        if (id !== c.access.identifier && !can(c, 'staff.view')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const [r] = await c.pool.query<Row[]>(
            `SELECT r.*, q.abbreviation, q.title FROM vp_qualification_results r JOIN vp_qualifications q ON q.id = r.qualification_id AND q.deleted_at IS NULL
             WHERE r.identifier = ? AND q.faction_id = ? ORDER BY q.abbreviation`,
            [id, c.faction.id],
        );
        return { items: r.map((x) => ({ ...toResult(x), abbreviation: String(x.abbreviation), title: String(x.title) })), can: { grant: can(c, 'qualifications.grant') } };
    });

    // ---- Details
    app.get('/api/qualifications/:id', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        const { q, content } = await loadQual(c, id);
        const me = c.access.identifier;
        const grantRight = can(c, 'qualifications.grant');
        const manage = can(c, 'qualifications.manage');
        const reqs = (await requirementsOf(c.pool, [id])).get(id) ?? [];
        const have = await activeIds(c.pool, me);
        const [qs] = await c.pool.query<Row[]>('SELECT * FROM vp_qualification_questions WHERE qualification_id = ? ORDER BY sort, id', [id]);
        let mine = null;
        let myRequest = null;
        let myAttempts: unknown[] = [];
        if (me) {
            const [r] = await c.pool.query<Row[]>('SELECT * FROM vp_qualification_results WHERE qualification_id = ? AND identifier = ?', [id, me]);
            mine = r[0] ? toResult(r[0]) : null;
            const [rq] = await c.pool.query<Row[]>('SELECT * FROM vp_qualification_requests WHERE qualification_id = ? AND identifier = ? ORDER BY id DESC LIMIT 1', [id, me]);
            myRequest = rq[0] ? { id: Number(rq[0].id), status: String(rq[0].status), comment: rq[0].comment ?? null, decisionComment: rq[0].decision_comment ?? null, decidedByName: rq[0].decided_by_name ?? null, createdAt: rq[0].created_at } : null;
            const [at] = await c.pool.query<Row[]>('SELECT id, status, auto_points, manual_points, max_points, started_at, submitted_at FROM vp_qualification_attempts WHERE qualification_id = ? AND identifier = ? ORDER BY id DESC LIMIT 10', [id, me]);
            myAttempts = at.map((a) => ({
                id: Number(a.id),
                status: String(a.status),
                points: Number(a.auto_points) + Number(a.manual_points ?? 0),
                maxPoints: Number(a.max_points),
                startedAt: a.started_at,
                submittedAt: a.submitted_at,
            }));
        }
        const out: Record<string, unknown> = {
            ...q,
            content,
            requirements: reqs.map((r) => ({ ...r, met: have.has(r.id) })),
            questionCount: qs.length,
            maxPoints: qs.reduce((s, x) => s + Number(x.points), 0),
            mine,
            myRequest,
            myAttempts,
            can: { grant: grantRight, manage },
        };
        if (manage) out.questions = qs.map((x) => toQuestion(x, true));
        if (grantRight || manage) {
            const [rq] = await c.pool.query<Row[]>("SELECT * FROM vp_qualification_requests WHERE qualification_id = ? AND status IN ('pending','accepted') ORDER BY created_at", [id]);
            out.requests = rq.map((r) => ({ id: Number(r.id), identifier: String(r.identifier), name: String(r.name), status: String(r.status), comment: r.comment ?? null, createdAt: r.created_at }));
            const [res] = await c.pool.query<Row[]>('SELECT * FROM vp_qualification_results WHERE qualification_id = ? ORDER BY status, name', [id]);
            out.results = res.map(toResult);
            const [at] = await c.pool.query<Row[]>(
                "SELECT id, identifier, name, status, auto_points, manual_points, max_points, submitted_at FROM vp_qualification_attempts WHERE qualification_id = ? AND status <> 'running' ORDER BY id DESC LIMIT 50",
                [id],
            );
            out.attempts = at.map((a) => ({
                id: Number(a.id),
                identifier: String(a.identifier),
                name: String(a.name),
                status: String(a.status),
                points: Number(a.auto_points) + Number(a.manual_points ?? 0),
                maxPoints: Number(a.max_points),
                submittedAt: a.submitted_at,
            }));
            const [act] = await c.pool.query<Row[]>('SELECT * FROM vp_qualification_activity WHERE qualification_id = ? ORDER BY id DESC LIMIT 100', [id]);
            out.activity = act.map((a) => ({ id: Number(a.id), identifier: a.identifier ?? null, name: a.name ?? null, action: String(a.action), actorName: String(a.actor_name), reason: a.reason ?? null, createdAt: a.created_at }));
        }
        return out;
    });

    // ---- Anlegen / Bearbeiten / Löschen
    async function saveRequirements(c: Ctx, id: number, list: number[]) {
        const ids = [...new Set(list)].filter((x) => x !== id);
        if (ids.length) {
            const [ok] = await c.pool.query<Row[]>('SELECT id FROM vp_qualifications WHERE id IN (?) AND faction_id = ? AND deleted_at IS NULL', [ids, c.faction.id]);
            if (ok.length !== ids.length) throw new HttpError(400, 'Unbekannte Voraussetzung.');
            // Keine Kreise: die Voraussetzung darf nicht selbst (indirekt) diese Qualifikation verlangen
            const seen = new Set<number>();
            let frontier = [...ids];
            while (frontier.length) {
                const [r] = await c.pool.query<Row[]>('SELECT required_id FROM vp_qualification_requirements WHERE qualification_id IN (?)', [frontier]);
                frontier = [];
                for (const x of r) {
                    const k = Number(x.required_id);
                    if (k === id) throw new HttpError(400, 'Die Voraussetzungen würden einen Kreis bilden.');
                    if (!seen.has(k)) {
                        seen.add(k);
                        frontier.push(k);
                    }
                }
            }
        }
        await c.pool.query('DELETE FROM vp_qualification_requirements WHERE qualification_id = ?', [id]);
        if (ids.length) await c.pool.query('INSERT INTO vp_qualification_requirements (qualification_id, required_id) VALUES ?', [ids.map((r) => [id, r])]);
    }

    function checkQuestions(list: z.infer<typeof question>[]) {
        for (const [i, q] of list.entries()) {
            const n = i + 1;
            if (q.type === 'single' || q.type === 'multi') {
                const opts = q.options ?? [];
                if (opts.length < 2) throw new HttpError(400, `Frage ${n}: mindestens zwei Antwortmöglichkeiten angeben.`);
                const a = q.type === 'single' ? [q.answer] : q.answer;
                if (!Array.isArray(a) || !a.length || a.some((x) => typeof x !== 'number' || x >= opts.length))
                    throw new HttpError(400, `Frage ${n}: richtige Antwort auswählen.`);
            }
            if (q.type === 'yesno' && typeof q.answer !== 'boolean') throw new HttpError(400, `Frage ${n}: richtige Antwort (Ja/Nein) auswählen.`);
        }
    }

    async function saveQuestions(c: Ctx, id: number, list: z.infer<typeof question>[]) {
        checkQuestions(list);
        await c.pool.query('DELETE FROM vp_qualification_questions WHERE qualification_id = ?', [id]);
        if (!list.length) return;
        await c.pool.query('INSERT INTO vp_qualification_questions (qualification_id, sort, type, text, options, answer, points) VALUES ?', [
            list.map((q, i) => [
                id,
                i * 10,
                q.type,
                q.text,
                q.type === 'single' || q.type === 'multi' ? JSON.stringify(q.options ?? []) : null,
                JSON.stringify(q.answer ?? null),
                q.points,
            ]),
        ]);
    }

    app.post('/api/qualifications', async (req) => {
        const c = await auth(req);
        need(c, 'qualifications.manage');
        const b = qualBody.parse(req.body);
        if (b.questions) checkQuestions(b.questions);
        const [res] = await c.pool.query<any>(
            `INSERT INTO vp_qualifications (faction_id, abbreviation, title, description, content, exam_mode, pass_percent, time_limit_min, valid_days, closed, created_by_name)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [c.faction.id, b.abbreviation, b.title, b.description || null, b.content || null, b.examMode, b.passPercent, b.timeLimitMin ?? null, b.validDays ?? null, b.closed ? 1 : 0, c.name],
        );
        const id = Number(res.insertId);
        await saveRequirements(c, id, b.requirements);
        if (b.questions) await saveQuestions(c, id, b.questions);
        await log(c, id, 'created', {});
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'qualification.created', targetType: 'qualification', targetId: id, factionId: c.faction.id, data: { abbreviation: b.abbreviation } });
        return { id };
    });

    app.put('/api/qualifications/:id', async (req) => {
        const c = await auth(req);
        need(c, 'qualifications.manage');
        const id = Number((req.params as any).id);
        await loadQual(c, id);
        const b = qualBody.parse(req.body);
        if (b.questions) checkQuestions(b.questions);
        await saveRequirements(c, id, b.requirements);
        await c.pool.query(
            'UPDATE vp_qualifications SET abbreviation = ?, title = ?, description = ?, content = ?, exam_mode = ?, pass_percent = ?, time_limit_min = ?, valid_days = ?, closed = ? WHERE id = ?',
            [b.abbreviation, b.title, b.description || null, b.content || null, b.examMode, b.passPercent, b.timeLimitMin ?? null, b.validDays ?? null, b.closed ? 1 : 0, id],
        );
        if (b.questions) await saveQuestions(c, id, b.questions);
        await log(c, id, 'updated', {});
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'qualification.updated', targetType: 'qualification', targetId: id, factionId: c.faction.id, data: { abbreviation: b.abbreviation } });
        return { ok: true };
    });

    app.delete('/api/qualifications/:id', async (req) => {
        const c = await auth(req);
        need(c, 'qualifications.manage');
        const id = Number((req.params as any).id);
        const { q } = await loadQual(c, id);
        await c.pool.query('UPDATE vp_qualifications SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [id]);
        await c.pool.query('DELETE FROM vp_qualification_requirements WHERE required_id = ?', [id]);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'qualification.deleted', targetType: 'qualification', targetId: id, factionId: c.faction.id, data: { abbreviation: q.abbreviation } });
        return { ok: true };
    });

    // ---- Antrag stellen / zurückziehen / entscheiden
    app.post('/api/qualifications/:id/request', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        const { q } = await loadQual(c, id);
        const me = c.access.identifier;
        if (!me) throw new HttpError(400, 'Nur mit einem Charakter möglich.');
        if (q.closed) throw new HttpError(409, 'Für diese Qualifikation werden gerade keine Anträge angenommen.');
        if (q.examMode === 'direct') throw new HttpError(409, 'Für diese Qualifikation ist kein Antrag nötig – die Prüfung kann direkt abgelegt werden.');
        if ((await activeIds(c.pool, me)).has(id)) throw new HttpError(409, 'Du hast diese Qualifikation bereits.');
        const missing = await missingRequirements(c, id, me);
        if (missing.length) throw new HttpError(409, `Es fehlen Voraussetzungen: ${missing.map((m) => m.abbreviation).join(', ')}.`);
        const [open] = await c.pool.query<Row[]>("SELECT id FROM vp_qualification_requests WHERE qualification_id = ? AND identifier = ? AND status IN ('pending','accepted')", [id, me]);
        if (open[0]) throw new HttpError(409, 'Du hast bereits einen offenen Antrag.');
        const b = z.object({ comment: z.string().trim().max(500).nullish() }).parse(req.body ?? {});
        const name = actorName(c.access);
        const [res] = await c.pool.query<any>('INSERT INTO vp_qualification_requests (qualification_id, identifier, name, comment) VALUES (?, ?, ?, ?)', [id, me, name, b.comment || null]);
        await log(c, id, 'requested', { identifier: me, name }, b.comment || null);
        return { id: Number(res.insertId) };
    });

    app.delete('/api/qualifications/:id/request', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        await loadQual(c, id);
        const me = c.access.identifier;
        const [r] = await c.pool.query<any>("UPDATE vp_qualification_requests SET status = 'cancelled', decided_at = UTC_TIMESTAMP() WHERE qualification_id = ? AND identifier = ? AND status = 'pending'", [id, me]);
        if (!r.affectedRows) throw new HttpError(404, 'Kein offener Antrag.');
        await log(c, id, 'request_cancelled', { identifier: me, name: actorName(c.access) });
        return { ok: true };
    });

    app.post('/api/qualifications/:id/requests/:rid/decide', async (req) => {
        const c = await auth(req);
        need(c, 'qualifications.grant');
        const id = Number((req.params as any).id);
        const rid = Number((req.params as any).rid);
        const { q } = await loadQual(c, id);
        const b = z.object({ accept: z.boolean(), comment: z.string().trim().max(500).nullish() }).parse(req.body);
        const [r] = await c.pool.query<Row[]>("SELECT * FROM vp_qualification_requests WHERE id = ? AND qualification_id = ? AND status = 'pending'", [rid, id]);
        if (!r[0]) throw new HttpError(404, 'Antrag nicht gefunden oder schon entschieden.');
        const who = { identifier: String(r[0].identifier), name: String(r[0].name) };
        if (who.identifier === c.access.identifier && !c.access.superadmin) throw new HttpError(403, 'Über den eigenen Antrag kannst du nicht entscheiden.');
        if (!b.accept && !(b.comment && b.comment.length >= 3)) throw new HttpError(400, 'Bitte eine Begründung für die Ablehnung angeben.');
        await c.pool.query('UPDATE vp_qualification_requests SET status = ?, decided_by_name = ?, decision_comment = ?, decided_at = UTC_TIMESTAMP() WHERE id = ?', [
            b.accept ? 'accepted' : 'denied',
            c.name,
            b.comment || null,
            rid,
        ]);
        await log(c, id, b.accept ? 'request_accepted' : 'request_denied', who, b.comment || null);
        // Ohne Prüfung bedeutet Annehmen direkt Vergeben
        if (b.accept && q.examMode === 'none') await grant(c, q, who, b.comment || 'Antrag angenommen', null);
        return { ok: true, granted: b.accept && q.examMode === 'none' };
    });

    // ---- Vergeben / Entziehen von Hand
    app.post('/api/qualifications/:id/grant', async (req) => {
        const c = await auth(req);
        need(c, 'qualifications.grant');
        const id = Number((req.params as any).id);
        const { q } = await loadQual(c, id);
        const b = reasonBody.extend({ identifier: z.string().min(1).max(64), expiresAt: z.string().date().nullish() }).parse(req.body);
        if (b.identifier === c.access.identifier && !c.access.superadmin) throw new HttpError(403, 'Du kannst dir selbst keine Qualifikation vergeben.');
        const who = await member(c, b.identifier);
        const missing = await missingRequirements(c, id, who.identifier);
        if (missing.length) throw new HttpError(409, `Es fehlen Voraussetzungen: ${missing.map((m) => m.abbreviation).join(', ')}.`);
        await grant(c, q, who, b.reason, null, b.expiresAt !== undefined ? (b.expiresAt ? `${b.expiresAt}T23:59:59Z` : null) : undefined);
        return { ok: true };
    });

    app.post('/api/qualifications/:id/revoke', async (req) => {
        const c = await auth(req);
        need(c, 'qualifications.grant');
        const id = Number((req.params as any).id);
        const { q } = await loadQual(c, id);
        const b = reasonBody.extend({ identifier: z.string().min(1).max(64) }).parse(req.body);
        if (b.identifier === c.access.identifier && !c.access.superadmin) throw new HttpError(403, 'Das kannst du bei dir selbst nicht ändern.');
        const [r] = await c.pool.query<Row[]>("SELECT name FROM vp_qualification_results WHERE qualification_id = ? AND identifier = ? AND status = 'granted'", [id, b.identifier]);
        if (!r[0]) throw new HttpError(404, 'Diese Person hat die Qualifikation nicht.');
        await c.pool.query("UPDATE vp_qualification_results SET status = 'revoked', reason = ?, granted_by_name = ?, granted_at = UTC_TIMESTAMP() WHERE qualification_id = ? AND identifier = ?", [b.reason, c.name, id, b.identifier]);
        const who = { identifier: b.identifier, name: String(r[0].name) };
        await log(c, id, 'revoked', who, b.reason);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'qualification.revoked', targetType: 'citizen', targetId: b.identifier, factionId: c.faction.id, data: { qualification: q.abbreviation, reason: b.reason } });
        return { ok: true };
    });

    // ---- Prüfung
    async function runningAttempt(c: Ctx, id: number, identifier: string) {
        const [r] = await c.pool.query<Row[]>("SELECT * FROM vp_qualification_attempts WHERE qualification_id = ? AND identifier = ? AND status = 'running' ORDER BY id DESC LIMIT 1", [id, identifier]);
        return r[0] ?? null;
    }

    async function examView(c: Ctx, q: ReturnType<typeof toQual>, a: Row) {
        const [qs] = await c.pool.query<Row[]>('SELECT * FROM vp_qualification_questions WHERE qualification_id = ? ORDER BY sort, id', [q.id]);
        const started = new Date(a.started_at).getTime();
        return {
            attemptId: Number(a.id),
            qualification: { id: q.id, abbreviation: q.abbreviation, title: q.title, passPercent: q.passPercent },
            startedAt: a.started_at,
            deadline: q.timeLimitMin ? new Date(started + q.timeLimitMin * 60000).toISOString() : null,
            questions: qs.map((x) => toQuestion(x, false)),
            answers: json<Record<string, unknown>>(a.answers, {}),
        };
    }

    app.get('/api/qualifications/:id/exam', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        const { q } = await loadQual(c, id);
        const a = c.access.identifier ? await runningAttempt(c, id, c.access.identifier) : null;
        if (!a) throw new HttpError(404, 'Keine laufende Prüfung.');
        return examView(c, q, a);
    });

    app.post('/api/qualifications/:id/exam/start', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        const { q } = await loadQual(c, id);
        const me = c.access.identifier;
        if (!me) throw new HttpError(400, 'Nur mit einem Charakter möglich.');
        const running = await runningAttempt(c, id, me);
        if (running) return examView(c, q, running);
        if (q.examMode === 'none') throw new HttpError(409, 'Für diese Qualifikation gibt es keine Prüfung.');
        if (q.closed) throw new HttpError(409, 'Die Prüfung ist gerade geschlossen.');
        if ((await activeIds(c.pool, me)).has(id)) throw new HttpError(409, 'Du hast diese Qualifikation bereits.');
        const missing = await missingRequirements(c, id, me);
        if (missing.length) throw new HttpError(409, `Es fehlen Voraussetzungen: ${missing.map((m) => m.abbreviation).join(', ')}.`);
        const [grading] = await c.pool.query<Row[]>("SELECT id FROM vp_qualification_attempts WHERE qualification_id = ? AND identifier = ? AND status = 'grading'", [id, me]);
        if (grading[0]) throw new HttpError(409, 'Deine letzte Prüfung wird noch bewertet.');
        if (q.examMode === 'request') {
            const [ok] = await c.pool.query<Row[]>("SELECT id FROM vp_qualification_requests WHERE qualification_id = ? AND identifier = ? AND status = 'accepted'", [id, me]);
            if (!ok[0]) throw new HttpError(409, 'Die Prüfung ist erst nach einem angenommenen Antrag möglich.');
        }
        const [qs] = await c.pool.query<Row[]>('SELECT points FROM vp_qualification_questions WHERE qualification_id = ?', [id]);
        if (!qs.length) throw new HttpError(409, 'Für diese Prüfung sind noch keine Fragen hinterlegt.');
        const max = qs.reduce((s, x) => s + Number(x.points), 0);
        const name = actorName(c.access);
        const [res] = await c.pool.query<any>('INSERT INTO vp_qualification_attempts (qualification_id, identifier, name, max_points, started_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP())', [id, me, name, max]);
        await log(c, id, 'exam_started', { identifier: me, name });
        const [a] = await c.pool.query<Row[]>('SELECT * FROM vp_qualification_attempts WHERE id = ?', [res.insertId]);
        return examView(c, q, a[0]);
    });

    /** Zwischenspeichern (z. B. bei Verbindungsabbruch) */
    app.put('/api/qualifications/:id/exam', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        await loadQual(c, id);
        const a = c.access.identifier ? await runningAttempt(c, id, c.access.identifier) : null;
        if (!a) throw new HttpError(404, 'Keine laufende Prüfung.');
        const b = z.object({ answers: z.record(z.string(), z.unknown()) }).parse(req.body);
        await c.pool.query('UPDATE vp_qualification_attempts SET answers = ? WHERE id = ?', [JSON.stringify(b.answers), a.id]);
        return { ok: true };
    });

    async function finish(c: Ctx, q: ReturnType<typeof toQual>, attemptId: number) {
        const [a] = await c.pool.query<Row[]>('SELECT * FROM vp_qualification_attempts WHERE id = ?', [attemptId]);
        const total = Number(a[0].auto_points) + Number(a[0].manual_points ?? 0);
        const max = Number(a[0].max_points);
        const percent = max ? (total / max) * 100 : 0;
        const passed = percent >= q.passPercent;
        await c.pool.query('UPDATE vp_qualification_attempts SET status = ? WHERE id = ?', [passed ? 'passed' : 'failed', attemptId]);
        const who = { identifier: String(a[0].identifier), name: String(a[0].name) };
        if (passed) await grant(c, q, who, `Prüfung bestanden (${Math.round(percent)} %)`, Math.round(percent * 10) / 10);
        else {
            await c.pool.query("UPDATE vp_qualification_requests SET status = 'completed' WHERE qualification_id = ? AND identifier = ? AND status = 'accepted'", [q.id, who.identifier]);
            await log(c, q.id, 'exam_failed', who, `${Math.round(percent)} % (benötigt ${q.passPercent} %)`);
        }
        return { status: passed ? 'passed' : 'failed', points: total, maxPoints: max, percent: Math.round(percent * 10) / 10 };
    }

    app.post('/api/qualifications/:id/exam/submit', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        const { q } = await loadQual(c, id);
        const me = c.access.identifier;
        const a = me ? await runningAttempt(c, id, me) : null;
        if (!a) throw new HttpError(404, 'Keine laufende Prüfung.');
        const b = z.object({ answers: z.record(z.string(), z.unknown()) }).parse(req.body);
        const [qs] = await c.pool.query<Row[]>('SELECT * FROM vp_qualification_questions WHERE qualification_id = ? ORDER BY sort, id', [id]);
        const late = q.timeLimitMin ? Date.now() > new Date(a.started_at).getTime() + q.timeLimitMin * 60000 + 120000 : false;
        let auto = 0;
        let manual = false;
        const grading: Record<string, number | null> = {};
        for (const x of qs) {
            const qq = { type: x.type as QType, points: Number(x.points), answer: json<unknown>(x.answer, null) };
            const s = late ? 0 : autoScore(qq, b.answers[String(x.id)]);
            grading[String(x.id)] = s;
            if (s == null) manual = true;
            else auto += s;
        }
        await c.pool.query('UPDATE vp_qualification_attempts SET answers = ?, grading = ?, auto_points = ?, submitted_at = UTC_TIMESTAMP(), status = ? WHERE id = ?', [
            JSON.stringify(b.answers),
            JSON.stringify(grading),
            auto,
            manual && !late ? 'grading' : 'running',
            a.id,
        ]);
        await log(c, id, 'exam_submitted', { identifier: me, name: String(a.name) }, late ? 'Zeit überschritten' : null);
        if (manual && !late) return { status: 'grading', points: auto, maxPoints: Number(a.max_points) };
        return finish(c, q, Number(a.id));
    });

    // ---- Prüfung ansehen und bewerten
    app.get('/api/qualifications/:id/attempts/:aid', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        const aid = Number((req.params as any).aid);
        const { q } = await loadQual(c, id);
        const [a] = await c.pool.query<Row[]>('SELECT * FROM vp_qualification_attempts WHERE id = ? AND qualification_id = ?', [aid, id]);
        if (!a[0]) throw new HttpError(404, 'Prüfung nicht gefunden.');
        const own = String(a[0].identifier) === c.access.identifier;
        const grader = can(c, 'qualifications.grant');
        if (!own && !grader) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        if (a[0].status === 'running') throw new HttpError(409, 'Diese Prüfung läuft noch.');
        const [qs] = await c.pool.query<Row[]>('SELECT * FROM vp_qualification_questions WHERE qualification_id = ? ORDER BY sort, id', [id]);
        const done = a[0].status === 'passed' || a[0].status === 'failed';
        return {
            id: aid,
            qualification: { id: q.id, abbreviation: q.abbreviation, title: q.title, passPercent: q.passPercent },
            identifier: String(a[0].identifier),
            name: String(a[0].name),
            status: String(a[0].status),
            autoPoints: Number(a[0].auto_points),
            manualPoints: a[0].manual_points != null ? Number(a[0].manual_points) : null,
            maxPoints: Number(a[0].max_points),
            gradedByName: a[0].graded_by_name ?? null,
            startedAt: a[0].started_at,
            submittedAt: a[0].submitted_at,
            // Lösungen sieht die bewertende Person; die geprüfte Person erst nach Abschluss
            questions: qs.map((x) => toQuestion(x, grader || done)),
            answers: json<Record<string, unknown>>(a[0].answers, {}),
            grading: json<Record<string, number | null>>(a[0].grading, {}),
            can: { grade: grader && a[0].status === 'grading' && (!own || c.access.superadmin) },
        };
    });

    app.post('/api/qualifications/:id/attempts/:aid/grade', async (req) => {
        const c = await auth(req);
        need(c, 'qualifications.grant');
        const id = Number((req.params as any).id);
        const aid = Number((req.params as any).aid);
        const { q } = await loadQual(c, id);
        const [a] = await c.pool.query<Row[]>("SELECT * FROM vp_qualification_attempts WHERE id = ? AND qualification_id = ? AND status = 'grading'", [aid, id]);
        if (!a[0]) throw new HttpError(404, 'Prüfung nicht gefunden oder schon bewertet.');
        if (String(a[0].identifier) === c.access.identifier && !c.access.superadmin) throw new HttpError(403, 'Die eigene Prüfung kannst du nicht bewerten.');
        const b = z.object({ points: z.record(z.string(), z.number().min(0)) }).parse(req.body);
        const [qs] = await c.pool.query<Row[]>("SELECT id, points FROM vp_qualification_questions WHERE qualification_id = ? AND type = 'text'", [id]);
        const grading = json<Record<string, number | null>>(a[0].grading, {});
        let manual = 0;
        for (const x of qs) {
            const k = String(x.id);
            const p = b.points[k];
            if (p == null) throw new HttpError(400, 'Bitte alle Freitextantworten bewerten.');
            const v = Math.min(p, Number(x.points));
            grading[k] = v;
            manual += v;
        }
        await c.pool.query('UPDATE vp_qualification_attempts SET manual_points = ?, grading = ?, graded_by_name = ?, graded_at = UTC_TIMESTAMP() WHERE id = ?', [manual, JSON.stringify(grading), c.name, aid]);
        await log(c, id, 'exam_graded', { identifier: String(a[0].identifier), name: String(a[0].name) });
        return finish(c, q, aid);
    });
}
