import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorKey, actorName, parseFaction, type Access, type FactionRow } from '../core/access.js';
import { audit } from '../core/audit.js';
import { authenticate } from '../core/auth.js';
import { citizenNo, ensureCitizenNumbers, identifierByNumber, parseCitizenNo } from '../core/numbers.js';
import { HttpError, type AppContext } from '../context.js';
import type { Pool, Row } from '../db/pool.js';
import type { Citizen } from '../framework/types.js';
import { loadCitizenProps } from './citizenfile.js';

/**
 * Patientenakten (Rettungsdienst): Behandlungen, dauerhafte Angaben (Allergien, Vorerkrankungen, Dauermedikation),
 * Blutgruppe (aus der Bürgerakte) und vertrauliche Vermerke.
 *
 * Sichtbarkeit: Behandlungen und Angaben sehen alle mit „Patientenakten ansehen“ (fraktionsübergreifend, z. B. Klinik und RD);
 * vertrauliche Vermerke nur die eigene Fraktion mit „patients.confidential“.
 */
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', '0+', '0-'] as const;
const SEVERITY = ['minor', 'moderate', 'severe', 'critical'] as const;
const TRANSPORT = ['none', 'hospital', 'refused'] as const;

const text = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));

const treatmentBody = z.object({
    treatedAt: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/)).optional(),
    reason: z.string().trim().min(2, 'Bitte einen Anlass angeben.').max(255),
    location: text(120),
    postal: text(10),
    findings: text(5000),
    measures: text(5000),
    medication: text(2000),
    severity: z.enum(SEVERITY).default('minor'),
    transport: z.enum(TRANSPORT).default('none'),
});

interface Ctx {
    access: Access;
    pool: Pool;
    faction: FactionRow | null;
    key: string;
    name: string;
}

function toSqlDate(v?: string): Date {
    if (!v) return new Date();
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new HttpError(400, 'Ungültiges Datum.');
    return d;
}

function mapTreatment(r: Row) {
    return {
        id: Number(r.id),
        factionId: Number(r.faction_id),
        factionLabel: r.faction_label ?? null,
        identifier: String(r.identifier),
        treatedAt: r.treated_at,
        reason: r.reason,
        location: r.location,
        postal: r.postal,
        findings: r.findings,
        measures: r.measures,
        medication: r.medication,
        severity: r.severity,
        transport: r.transport,
        staffKey: r.staff_key,
        staffName: r.staff_name,
        createdAt: r.created_at,
    };
}

export function patientRoutes(app: FastifyInstance, ctx: AppContext) {
    async function auth(req: FastifyRequest, perm = 'patients.view'): Promise<Ctx> {
        const { session, access } = await authenticate(ctx, req);
        const pool = ctx.requirePool();
        let faction = access.faction;
        const requested = Number((req.query as any)?.faction ?? (req.body as any)?.faction ?? 0);
        if (access.superadmin && requested && requested !== faction?.id) {
            const [f] = await pool.query<Row[]>('SELECT * FROM vp_factions WHERE id = ?', [requested]);
            if (!f[0]) throw new HttpError(404, 'Fraktion nicht gefunden.');
            faction = parseFaction(f[0]);
        }
        if (!access.superadmin && !access.perms.has(perm)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        return { access, pool, faction, key: actorKey(access), name: actorName(access, session.username) };
    }
    const can = (c: Ctx, perm: string) => c.access.superadmin || c.access.perms.has(perm);

    /** Fraktion für neue Einträge: eigene, beim Serveradmin notfalls die erste mit Patientenmodul. */
    async function writeFaction(c: Ctx): Promise<FactionRow> {
        if (c.faction?.modules.includes('patients')) return c.faction;
        if (c.access.superadmin) {
            const [f] = await c.pool.query<Row[]>(`SELECT * FROM vp_factions WHERE enabled = 1 AND JSON_CONTAINS(modules, '"patients"') ORDER BY id LIMIT 1`);
            if (f[0]) return parseFaction(f[0]);
        }
        throw new HttpError(400, 'Bitte eine Fraktion wählen.');
    }

    async function requireCitizen(identifier: string): Promise<Citizen> {
        const c = await ctx.requireAdapter().getCitizen(identifier);
        if (!c) throw new HttpError(404, 'Person nicht gefunden.');
        return c;
    }

    async function citizenList(pool: Pool, list: Citizen[]) {
        const nums = await ensureCitizenNumbers(pool, list.map((c) => c.identifier));
        const ids = list.map((c) => c.identifier);
        const counts = new Map<string, { n: number; last: unknown }>();
        if (ids.length) {
            const [r] = await pool.query<Row[]>(
                'SELECT identifier, COUNT(*) AS n, MAX(treated_at) AS last FROM vp_treatments WHERE deleted_at IS NULL AND identifier IN (?) GROUP BY identifier',
                [ids],
            );
            for (const x of r) counts.set(String(x.identifier), { n: Number(x.n), last: x.last });
        }
        return list.map((c) => ({
            identifier: c.identifier,
            number: nums.has(c.identifier) ? citizenNo(nums.get(c.identifier)!) : null,
            name: `${c.firstname} ${c.lastname}`.trim(),
            dateofbirth: c.dateofbirth,
            sex: c.sex,
            treatments: counts.get(c.identifier)?.n ?? 0,
            lastTreatment: counts.get(c.identifier)?.last ?? null,
        }));
    }

    // Suche nach Name oder Bürgernummer
    app.get('/api/patients', async (req) => {
        const c = await auth(req);
        const q = String((req.query as any)?.q ?? '').trim();
        if (q.length < 2) return { patients: [] };
        const adapter = ctx.requireAdapter();
        const num = parseCitizenNo(q);
        let list: Citizen[];
        if (num != null) {
            const id = await identifierByNumber(c.pool, num);
            const one = id ? await adapter.getCitizen(id) : null;
            list = one ? [one] : [];
        } else list = await adapter.searchCitizens(q, 25);
        return { patients: await citizenList(c.pool, list) };
    });

    // Letzte Behandlungen (alle Fraktionen mit Patientenakten), optional nur eigene
    app.get('/api/patients/recent', async (req) => {
        const c = await auth(req);
        const q = req.query as any;
        const mine = q?.mine === '1' || q?.mine === 'true';
        const limit = Math.min(100, Math.max(1, Number(q?.limit ?? 30)));
        const [rows] = await c.pool.query<Row[]>(
            `SELECT t.*, f.label AS faction_label FROM vp_treatments t JOIN vp_factions f ON f.id = t.faction_id
             WHERE t.deleted_at IS NULL ${mine ? 'AND t.staff_key = ?' : ''} ORDER BY t.treated_at DESC, t.id DESC LIMIT ${limit}`,
            mine ? [c.key] : [],
        );
        const ids = [...new Set(rows.map((r) => String(r.identifier)))];
        const adapter = ctx.requireAdapter();
        const names = new Map<string, string>();
        for (const id of ids) {
            const p = await adapter.getCitizen(id);
            if (p) names.set(id, `${p.firstname} ${p.lastname}`.trim());
        }
        const nums = await ensureCitizenNumbers(c.pool, ids);
        return {
            treatments: rows.map((r) => ({
                ...mapTreatment(r),
                patientName: names.get(String(r.identifier)) ?? 'Unbekannt',
                patientNumber: nums.has(String(r.identifier)) ? citizenNo(nums.get(String(r.identifier))!) : null,
            })),
        };
    });

    // Akte einer Person
    app.get('/api/patients/:id', async (req) => {
        const c = await auth(req);
        const id = String((req.params as any).id);
        const person = await requireCitizen(id);
        const [num] = [(await ensureCitizenNumbers(c.pool, [id])).get(id) ?? null];
        const props = await loadCitizenProps(ctx, id);
        const [p] = await c.pool.query<Row[]>('SELECT * FROM vp_patients WHERE identifier = ?', [id]);
        const [t] = await c.pool.query<Row[]>(
            `SELECT t.*, f.label AS faction_label FROM vp_treatments t JOIN vp_factions f ON f.id = t.faction_id
             WHERE t.identifier = ? AND t.deleted_at IS NULL ORDER BY t.treated_at DESC, t.id DESC LIMIT 200`,
            [id],
        );
        const confidential = can(c, 'patients.confidential');
        let notes: unknown[] | null = null;
        if (confidential) {
            const fid = c.faction?.id ?? -1;
            const [n] = await c.pool.query<Row[]>(
                `SELECT n.*, f.label AS faction_label FROM vp_patient_notes n JOIN vp_factions f ON f.id = n.faction_id
                 WHERE n.identifier = ? AND n.deleted_at IS NULL AND (? OR n.faction_id = ?) ORDER BY n.created_at DESC, n.id DESC`,
                [id, c.access.superadmin, fid],
            );
            notes = n.map((x) => ({ id: Number(x.id), content: x.content, authorKey: x.author_key, authorName: x.author_name, createdAt: x.created_at, factionLabel: x.faction_label }));
        }
        const info = p[0];
        return {
            citizen: {
                identifier: person.identifier,
                number: num != null ? citizenNo(num) : null,
                name: `${person.firstname} ${person.lastname}`.trim(),
                firstname: person.firstname,
                lastname: person.lastname,
                dateofbirth: person.dateofbirth,
                sex: person.sex,
                height: person.height,
                phone: person.phone,
            },
            bloodType: props.bloodType,
            info: {
                allergies: info?.allergies ?? '',
                conditions: info?.conditions ?? '',
                medication: info?.medication ?? '',
                emergencyContact: info?.emergency_contact ?? '',
                updatedBy: info?.updated_by ?? null,
                updatedAt: info?.updated_at ?? null,
            },
            treatments: t.map(mapTreatment),
            notes,
            canEdit: can(c, 'patients.edit'),
            canConfidential: confidential,
        };
    });

    // Dauerhafte Angaben + Blutgruppe
    app.put('/api/patients/:id/info', async (req) => {
        const c = await auth(req, 'patients.edit');
        const id = String((req.params as any).id);
        await requireCitizen(id);
        const body = z
            .object({
                allergies: z.string().trim().max(2000).default(''),
                conditions: z.string().trim().max(2000).default(''),
                medication: z.string().trim().max(2000).default(''),
                emergencyContact: z.string().trim().max(255).default(''),
                bloodType: z.enum(BLOOD).nullable().optional(),
            })
            .parse(req.body);
        await c.pool.query(
            `INSERT INTO vp_patients (identifier, allergies, conditions, medication, emergency_contact, updated_by) VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE allergies = VALUES(allergies), conditions = VALUES(conditions), medication = VALUES(medication),
             emergency_contact = VALUES(emergency_contact), updated_by = VALUES(updated_by)`,
            [id, body.allergies || null, body.conditions || null, body.medication || null, body.emergencyContact || null, c.name],
        );
        if (body.bloodType !== undefined) {
            await c.pool.query(
                'INSERT INTO vp_citizen_props (identifier, blood_type) VALUES (?, ?) ON DUPLICATE KEY UPDATE blood_type = VALUES(blood_type)',
                [id, body.bloodType],
            );
        }
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'patient.info', targetType: 'citizen', targetId: id, factionId: c.faction?.id ?? null });
        return { ok: true };
    });

    // Behandlung eintragen
    app.post('/api/patients/:id/treatments', async (req) => {
        const c = await auth(req, 'patients.edit');
        const id = String((req.params as any).id);
        await requireCitizen(id);
        const b = treatmentBody.parse(req.body);
        const f = await writeFaction(c);
        const [r] = await c.pool.query<any>(
            `INSERT INTO vp_treatments (faction_id, identifier, treated_at, location, postal, reason, findings, measures, medication, severity, transport, staff_key, staff_name)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [f.id, id, toSqlDate(b.treatedAt), b.location, b.postal, b.reason, b.findings, b.measures, b.medication, b.severity, b.transport, c.key, c.name],
        );
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'patient.treatment', targetType: 'citizen', targetId: id, factionId: f.id, data: { treatment: r.insertId } });
        return { id: Number(r.insertId) };
    });

    async function ownTreatment(c: Ctx, tid: number) {
        const [r] = await c.pool.query<Row[]>('SELECT * FROM vp_treatments WHERE id = ? AND deleted_at IS NULL', [tid]);
        const t = r[0];
        if (!t) throw new HttpError(404, 'Behandlung nicht gefunden.');
        // Bearbeiten: eigener Eintrag, oder Leitung (patients.confidential) derselben Fraktion
        const own = t.staff_key === c.key;
        const lead = c.access.superadmin || (c.faction?.id === Number(t.faction_id) && c.access.perms.has('patients.confidential'));
        if (!own && !lead) throw new HttpError(403, 'Nur eigene Behandlungen dürfen geändert werden.');
        return t;
    }

    app.put('/api/patients/treatments/:tid', async (req) => {
        const c = await auth(req, 'patients.edit');
        const tid = Number((req.params as any).tid);
        const t = await ownTreatment(c, tid);
        const b = treatmentBody.parse(req.body);
        await c.pool.query(
            `UPDATE vp_treatments SET treated_at = ?, location = ?, postal = ?, reason = ?, findings = ?, measures = ?, medication = ?, severity = ?, transport = ? WHERE id = ?`,
            [b.treatedAt ? toSqlDate(b.treatedAt) : t.treated_at, b.location, b.postal, b.reason, b.findings, b.measures, b.medication, b.severity, b.transport, tid],
        );
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'patient.treatment_edit', targetType: 'citizen', targetId: t.identifier, factionId: Number(t.faction_id), data: { treatment: tid } });
        return { ok: true };
    });

    app.delete('/api/patients/treatments/:tid', async (req) => {
        const c = await auth(req, 'patients.edit');
        const tid = Number((req.params as any).tid);
        const t = await ownTreatment(c, tid);
        await c.pool.query('UPDATE vp_treatments SET deleted_at = NOW() WHERE id = ?', [tid]);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'patient.treatment_delete', targetType: 'citizen', targetId: t.identifier, factionId: Number(t.faction_id), data: { treatment: tid } });
        return { ok: true };
    });

    // Vertrauliche Vermerke
    app.post('/api/patients/:id/notes', async (req) => {
        const c = await auth(req, 'patients.confidential');
        const id = String((req.params as any).id);
        await requireCitizen(id);
        const { content } = z.object({ content: z.string().trim().min(2, 'Bitte einen Text eingeben.').max(5000) }).parse(req.body);
        const f = await writeFaction(c);
        const [r] = await c.pool.query<any>('INSERT INTO vp_patient_notes (faction_id, identifier, content, author_key, author_name) VALUES (?, ?, ?, ?, ?)', [
            f.id,
            id,
            content,
            c.key,
            c.name,
        ]);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'patient.note', targetType: 'citizen', targetId: id, factionId: f.id });
        return { id: Number(r.insertId) };
    });

    app.delete('/api/patients/notes/:nid', async (req) => {
        const c = await auth(req, 'patients.confidential');
        const nid = Number((req.params as any).nid);
        const [r] = await c.pool.query<Row[]>('SELECT * FROM vp_patient_notes WHERE id = ? AND deleted_at IS NULL', [nid]);
        const n = r[0];
        if (!n || (!c.access.superadmin && Number(n.faction_id) !== c.faction?.id)) throw new HttpError(404, 'Vermerk nicht gefunden.');
        await c.pool.query('UPDATE vp_patient_notes SET deleted_at = NOW() WHERE id = ?', [nid]);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'patient.note_delete', targetType: 'citizen', targetId: n.identifier, factionId: Number(n.faction_id) });
        return { ok: true };
    });
}
