import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorKey, actorName, requirePerm, type Access } from '../core/access.js';
import { audit } from '../core/audit.js';
import { authenticate, type SessionInfo } from '../core/auth.js';
import { buildScope, citizenVars, NO_REQUIREMENTS, render, sampleData, TEMPLATE_VARS, vehicleVars, wordCount, type Requirements } from '../core/doctemplate.js';
import { accessSql, effectiveLevel, LEVEL, LEVEL_LABELS, loadEntries, logActivity, notify, saveEntries, toDoc, type AccessEntry, type DocRow } from '../core/documents.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';

const reqSchema = z.object({ min: z.number().int().min(0).max(10), max: z.number().int().min(0).max(10) });
const requirementsSchema = z.object({ citizens: reqSchema, vehicles: reqSchema, documents: reqSchema });
const accessEntrySchema = z.object({
    kind: z.enum(['faction', 'citizen']),
    target: z.string().min(1).max(64),
    minGrade: z.number().int().min(0).max(1000).default(0),
    level: z.number().int().min(0).max(5),
});
const parseJson = <T>(v: unknown, fallback: T): T => (v == null ? fallback : typeof v === 'string' ? JSON.parse(v) : (v as T));

export function documentRoutes(app: FastifyInstance, ctx: AppContext) {
    async function auth(req: FastifyRequest) {
        const { session, access } = await authenticate(ctx, req);
        return { session, access, pool: ctx.requirePool(), key: actorKey(access), name: actorName(access, session.username) };
    }

    async function loadDoc(id: number, includeDeleted = false): Promise<DocRow & { row: Row }> {
        const [r] = await ctx.requirePool().query<Row[]>('SELECT * FROM vp_documents WHERE id = ?', [id]);
        if (!r[0] || (!includeDeleted && r[0].deleted_at)) throw new HttpError(404, 'Dokument nicht gefunden.');
        return { ...toDoc(r[0]), row: r[0] };
    }

    async function levelOf(doc: DocRow, access: Access) {
        return effectiveLevel(doc, await loadEntries(ctx.requirePool(), doc.id), access);
    }

    async function requireLevel(id: number, access: Access, min: number, includeDeleted = false) {
        const doc = await loadDoc(id, includeDeleted);
        const level = await levelOf(doc, access);
        if (level < min) {
            throw new HttpError(level === 0 ? 404 : 403, level === 0 ? 'Dokument nicht gefunden.' : `Dafür brauchst du mindestens die Stufe „${LEVEL_LABELS[min]}“.`);
        }
        return { doc, level };
    }

    async function citizenName(identifier: string) {
        const c = await ctx.adapter?.getCitizen(identifier).catch(() => null);
        return c ? `${c.firstname} ${c.lastname}`.trim() : identifier;
    }

    const idParam = (req: FastifyRequest) => {
        const id = Number((req.params as any).id);
        if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Ungültige ID.');
        return id;
    };

    /** Fraktion, für die Vorlagen/Kategorien verwaltet werden: eigene, oder beim Admin frei wählbar (null = alle). */
    function manageScope(access: Access, requested: number | null | undefined): number | null {
        if (access.superadmin) return requested ?? null;
        requirePerm(access, 'documents.templates');
        if (!access.faction) throw new HttpError(403, 'Du bist in keiner Fraktion.');
        return access.faction.id;
    }
    function canManageItem(access: Access, factionId: number | null) {
        if (access.superadmin) return;
        requirePerm(access, 'documents.templates');
        if (factionId !== access.faction?.id) throw new HttpError(403, 'Das gehört zu einer anderen Fraktion.');
    }

    // ---------------------------------------------------------------- Kategorien

    app.get('/api/documents/categories', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'documents.view');
        const [rows] = await pool.query<Row[]>(
            `SELECT c.*, (SELECT COUNT(*) FROM vp_documents d WHERE d.category_id = c.id AND d.deleted_at IS NULL) AS docs
             FROM vp_doc_categories c WHERE ? OR c.faction_id IS NULL OR c.faction_id = ? ORDER BY c.sort, c.name`,
            [access.superadmin, access.faction?.id ?? -1],
        );
        return rows.map((r) => ({ id: r.id, factionId: r.faction_id, name: r.name, description: r.description, color: r.color, docs: Number(r.docs) }));
    });

    const categorySchema = z.object({
        name: z.string().trim().min(1).max(64),
        description: z.string().max(255).nullable().optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#8b5cf6'),
        factionId: z.number().int().nullable().optional(),
    });

    app.post('/api/documents/categories', async (req) => {
        const { access, pool, key } = await auth(req);
        const body = categorySchema.parse(req.body);
        const factionId = manageScope(access, body.factionId);
        const [res] = await pool.query<any>('INSERT INTO vp_doc_categories (faction_id, name, description, color) VALUES (?, ?, ?, ?)', [
            factionId,
            body.name,
            body.description ?? null,
            body.color,
        ]);
        await audit(pool, { actor: key, actorType: 'user', action: 'document.category_created', targetType: 'doc_category', targetId: res.insertId, factionId, data: body });
        return { id: res.insertId };
    });

    app.patch('/api/documents/categories/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        const id = idParam(req);
        const [r] = await pool.query<Row[]>('SELECT faction_id FROM vp_doc_categories WHERE id = ?', [id]);
        if (!r[0]) throw new HttpError(404, 'Kategorie nicht gefunden.');
        canManageItem(access, r[0].faction_id);
        const body = categorySchema.omit({ factionId: true }).partial().parse(req.body);
        await pool.query('UPDATE vp_doc_categories SET name = COALESCE(?, name), description = ?, color = COALESCE(?, color) WHERE id = ?', [
            body.name ?? null,
            body.description ?? null,
            body.color ?? null,
            id,
        ]);
        await audit(pool, { actor: key, actorType: 'user', action: 'document.category_updated', targetType: 'doc_category', targetId: id, factionId: r[0].faction_id, data: body });
        return { ok: true };
    });

    app.delete('/api/documents/categories/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        const id = idParam(req);
        const [r] = await pool.query<Row[]>('SELECT faction_id, name FROM vp_doc_categories WHERE id = ?', [id]);
        if (!r[0]) throw new HttpError(404, 'Kategorie nicht gefunden.');
        canManageItem(access, r[0].faction_id);
        // Dokumente bleiben erhalten und verlieren nur die Kategorie
        await pool.query('UPDATE vp_documents SET category_id = NULL WHERE category_id = ?', [id]);
        await pool.query('UPDATE vp_doc_templates SET category_id = NULL WHERE category_id = ?', [id]);
        await pool.query('DELETE FROM vp_doc_categories WHERE id = ?', [id]);
        await audit(pool, { actor: key, actorType: 'user', action: 'document.category_deleted', targetType: 'doc_category', targetId: id, factionId: r[0].faction_id, data: { name: r[0].name } });
        return { ok: true };
    });

    // ---------------------------------------------------------------- Vorlagen

    const templateOut = (r: Row) => ({
        id: Number(r.id),
        factionId: r.faction_id == null ? null : Number(r.faction_id),
        categoryId: r.category_id == null ? null : Number(r.category_id),
        title: r.title,
        description: r.description,
        color: r.color,
        contentTitle: r.content_title,
        content: r.content,
        state: r.state,
        requirements: parseJson<Requirements>(r.requirements, NO_REQUIREMENTS),
        defaultAccess: parseJson<AccessEntry[]>(r.default_access, []),
        minGrade: Number(r.min_grade),
        autoCloseDays: r.auto_close_days == null ? null : Number(r.auto_close_days),
        sort: Number(r.sort),
        updatedAt: r.updated_at,
    });

    /** Vorlagen, die der Nutzer verwenden darf (eigene Fraktion ab Mindestrang, plus fraktionsübergreifende). */
    async function usableTemplates(access: Access) {
        const pool = ctx.requirePool();
        const [rows] = await pool.query<Row[]>('SELECT * FROM vp_doc_templates ORDER BY sort, title');
        const grade = access.citizen?.jobGrade ?? -1;
        return rows
            .map(templateOut)
            .filter((t) => access.superadmin || ((t.factionId == null || t.factionId === access.faction?.id) && (t.factionId == null || t.minGrade <= grade)));
    }

    app.get('/api/documents/templates', async (req) => {
        const { access } = await auth(req);
        requirePerm(access, 'documents.view');
        return usableTemplates(access);
    });

    app.get('/api/documents/template-vars', async (req) => {
        await auth(req);
        return TEMPLATE_VARS;
    });

    const templateSchema = z.object({
        title: z.string().trim().min(1).max(120),
        description: z.string().max(255).nullable().optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#8b5cf6'),
        categoryId: z.number().int().nullable().optional(),
        contentTitle: z.string().max(255).default(''),
        content: z.string().max(200_000),
        state: z.string().max(48).default(''),
        requirements: requirementsSchema.default(NO_REQUIREMENTS),
        defaultAccess: z.array(accessEntrySchema).max(50).default([]),
        minGrade: z.number().int().min(0).default(0),
        autoCloseDays: z.number().int().min(1).max(365).nullable().optional(),
        factionId: z.number().int().nullable().optional(),
    });

    function checkRequirements(r: Requirements) {
        for (const k of ['citizens', 'vehicles', 'documents'] as const) {
            if (r[k].max && r[k].min > r[k].max) throw new HttpError(400, `Anforderung ${k}: Minimum ist größer als Maximum.`);
        }
    }

    function meVars(access: Access): Record<string, string> {
        const c = access.citizen;
        return {
            name: c ? `${c.firstname} ${c.lastname}`.trim() : 'Administrator',
            firstname: c?.firstname ?? '',
            lastname: c?.lastname ?? '',
            rank: access.rank?.label ?? '',
            faction: access.faction?.label ?? '',
            phone: c?.phone ?? '',
        };
    }

    app.post('/api/documents/templates/preview', async (req) => {
        const { access } = await auth(req);
        const body = z.object({ contentTitle: z.string().max(255).default(''), content: z.string().max(200_000) }).parse(req.body);
        const scope = buildScope(sampleData(meVars(access)));
        const t = render(body.contentTitle, scope);
        const c = render(body.content, scope);
        return { title: t.text, content: c.text, unknown: [...new Set([...t.unknown, ...c.unknown])] };
    });

    app.post('/api/documents/templates', async (req) => {
        const { access, pool, key } = await auth(req);
        const body = templateSchema.parse(req.body);
        checkRequirements(body.requirements);
        const factionId = manageScope(access, body.factionId);
        const [res] = await pool.query<any>(
            `INSERT INTO vp_doc_templates (faction_id, category_id, title, description, color, content_title, content, state, requirements, default_access, min_grade, auto_close_days, created_by, sort)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(t.sort), 0) + 1 FROM vp_doc_templates t))`,
            [
                factionId,
                body.categoryId ?? null,
                body.title,
                body.description ?? null,
                body.color,
                body.contentTitle,
                body.content,
                body.state,
                JSON.stringify(body.requirements),
                JSON.stringify(body.defaultAccess),
                body.minGrade,
                body.autoCloseDays ?? null,
                key,
            ],
        );
        await audit(pool, { actor: key, actorType: 'user', action: 'document.template_created', targetType: 'doc_template', targetId: res.insertId, factionId, data: { title: body.title } });
        return { id: res.insertId };
    });

    app.put('/api/documents/templates/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        const id = idParam(req);
        const [r] = await pool.query<Row[]>('SELECT faction_id FROM vp_doc_templates WHERE id = ?', [id]);
        if (!r[0]) throw new HttpError(404, 'Vorlage nicht gefunden.');
        canManageItem(access, r[0].faction_id);
        const body = templateSchema.parse(req.body);
        checkRequirements(body.requirements);
        await pool.query(
            `UPDATE vp_doc_templates SET category_id = ?, title = ?, description = ?, color = ?, content_title = ?, content = ?, state = ?, requirements = ?,
             default_access = ?, min_grade = ?, auto_close_days = ? WHERE id = ?`,
            [
                body.categoryId ?? null,
                body.title,
                body.description ?? null,
                body.color,
                body.contentTitle,
                body.content,
                body.state,
                JSON.stringify(body.requirements),
                JSON.stringify(body.defaultAccess),
                body.minGrade,
                body.autoCloseDays ?? null,
                id,
            ],
        );
        await audit(pool, { actor: key, actorType: 'user', action: 'document.template_updated', targetType: 'doc_template', targetId: id, factionId: r[0].faction_id, data: { title: body.title } });
        return { ok: true };
    });

    app.post('/api/documents/templates/:id/move', async (req) => {
        const { access, pool } = await auth(req);
        const id = idParam(req);
        const { dir } = z.object({ dir: z.union([z.literal(-1), z.literal(1)]) }).parse(req.body);
        const list = (await usableTemplates(access)).filter((t) => access.superadmin || t.factionId === access.faction?.id);
        const i = list.findIndex((t) => t.id === id);
        if (i < 0) throw new HttpError(404, 'Vorlage nicht gefunden.');
        canManageItem(access, list[i].factionId);
        const j = i + dir;
        if (j < 0 || j >= list.length) return { ok: true };
        [list[i], list[j]] = [list[j], list[i]];
        for (const [n, t] of list.entries()) await pool.query('UPDATE vp_doc_templates SET sort = ? WHERE id = ?', [n, t.id]);
        return { ok: true };
    });

    app.delete('/api/documents/templates/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        const id = idParam(req);
        const [r] = await pool.query<Row[]>('SELECT faction_id, title FROM vp_doc_templates WHERE id = ?', [id]);
        if (!r[0]) throw new HttpError(404, 'Vorlage nicht gefunden.');
        canManageItem(access, r[0].faction_id);
        await pool.query('UPDATE vp_documents SET template_id = NULL WHERE template_id = ?', [id]);
        await pool.query('DELETE FROM vp_doc_templates WHERE id = ?', [id]);
        await audit(pool, { actor: key, actorType: 'user', action: 'document.template_deleted', targetType: 'doc_template', targetId: id, factionId: r[0].faction_id, data: { title: r[0].title } });
        return { ok: true };
    });

    /** Fraktionen mit Rängen für den Zugriffs-Editor. */
    app.get('/api/documents/access-targets', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'documents.view');
        const [f] = await pool.query<Row[]>('SELECT id, job, label, color FROM vp_factions WHERE enabled = 1 ORDER BY label');
        const [r] = await pool.query<Row[]>('SELECT faction_id, grade, label FROM vp_ranks ORDER BY grade');
        return {
            levels: LEVEL_LABELS,
            factions: f.map((x) => ({
                job: x.job,
                label: x.label,
                color: x.color,
                ranks: r.filter((y) => Number(y.faction_id) === Number(x.id)).map((y) => ({ grade: Number(y.grade), label: y.label })),
            })),
        };
    });

    // ---------------------------------------------------------------- Dokumente: Liste

    const docListOut = (r: Row) => ({
        id: Number(r.id),
        title: r.title,
        state: r.state,
        closed: !!r.closed,
        draft: !!r.draft,
        public: !!r.public,
        creator: r.creator,
        creatorName: r.creator_name,
        creatorJob: r.creator_job,
        factionId: r.faction_id,
        category: r.category_id ? { id: Number(r.category_id), name: r.cat_name, color: r.cat_color } : null,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        comments: Number(r.comments ?? 0),
        deletedAt: r.deleted_at ?? null,
    });

    const LIST_SELECT = `SELECT d.*, c.name AS cat_name, c.color AS cat_color,
        (SELECT COUNT(*) FROM vp_doc_comments k WHERE k.document_id = d.id AND k.deleted_at IS NULL) AS comments
        FROM vp_documents d LEFT JOIN vp_doc_categories c ON c.id = d.category_id`;

    app.get('/api/documents', async (req) => {
        const { access, pool, key } = await auth(req);
        requirePerm(access, 'documents.view');
        const f = z
            .object({
                q: z.string().max(80).default(''),
                category: z.coerce.number().int().optional(),
                creator: z.enum(['me', 'any']).default('any'),
                status: z.enum(['all', 'open', 'closed']).default('all'),
                drafts: z.enum(['all', 'published', 'drafts']).default('published'),
                from: z.string().max(10).optional(),
                to: z.string().max(10).optional(),
                deleted: z.coerce.boolean().default(false),
                page: z.coerce.number().int().min(0).default(0),
            })
            .parse(req.query);
        const acc = accessSql(access);
        const where: string[] = [acc.sql];
        const params: unknown[] = [...acc.params];
        if (f.deleted) {
            // Papierkorb: nur wer löschen darf, nur eigene Fraktion
            if (!access.superadmin) {
                requirePerm(access, 'documents.delete');
                where.push('d.faction_id = ?');
                params.push(access.faction?.id ?? -1);
            }
            where.push('d.deleted_at IS NOT NULL');
        } else where.push('d.deleted_at IS NULL');
        if (f.q.trim()) {
            const t = f.q.trim();
            if (/^#?\d+$/.test(t)) {
                where.push('(d.id = ? OR d.title LIKE ?)');
                params.push(Number(t.replace('#', '')), `%${t}%`);
            } else {
                where.push('(d.title LIKE ? OR d.content LIKE ? OR d.creator_name LIKE ?)');
                params.push(`%${t}%`, `%${t}%`, `%${t}%`);
            }
        }
        if (f.category) {
            where.push('d.category_id = ?');
            params.push(f.category);
        }
        if (f.creator === 'me') {
            where.push('d.creator = ?');
            params.push(key);
        }
        if (f.status !== 'all') where.push(`d.closed = ${f.status === 'closed' ? 1 : 0}`);
        if (f.drafts === 'published') where.push('(d.draft = 0 OR d.creator = ?)'), params.push(key);
        if (f.drafts === 'drafts') where.push('d.draft = 1');
        if (f.from) where.push('d.created_at >= ?'), params.push(f.from);
        if (f.to) where.push('d.created_at < DATE_ADD(?, INTERVAL 1 DAY)'), params.push(f.to);
        const pageSize = 40;
        const [rows] = await pool.query<Row[]>(`${LIST_SELECT} WHERE ${where.join(' AND ')} ORDER BY d.updated_at DESC LIMIT ? OFFSET ?`, [
            ...params,
            pageSize + 1,
            f.page * pageSize,
        ]);
        return { items: rows.slice(0, pageSize).map(docListOut), more: rows.length > pageSize };
    });

    app.get('/api/documents/pins', async (req) => {
        const { access, pool, key } = await auth(req);
        requirePerm(access, 'documents.view');
        const acc = accessSql(access);
        const [rows] = await pool.query<Row[]>(
            `${LIST_SELECT} JOIN vp_doc_pins p ON p.document_id = d.id
             WHERE d.deleted_at IS NULL AND ((p.scope = 'personal' AND p.owner = ?) OR (p.scope = 'faction' AND p.owner = ?)) AND ${acc.sql}
             GROUP BY d.id ORDER BY MAX(p.at) DESC LIMIT 30`,
            [key, String(access.faction?.id ?? -1), ...acc.params],
        );
        return rows.map(docListOut);
    });

    app.get('/api/citizens/:id/documents', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'documents.view');
        const ident = String((req.params as any).id);
        const acc = accessSql(access);
        const [rows] = await pool.query<Row[]>(
            `SELECT d.*, c.name AS cat_name, c.color AS cat_color, GROUP_CONCAT(DISTINCT r.relation) AS relations, 0 AS comments
             FROM vp_doc_relations r JOIN vp_documents d ON d.id = r.document_id LEFT JOIN vp_doc_categories c ON c.id = d.category_id
             WHERE r.kind = 'citizen' AND r.target = ? AND d.deleted_at IS NULL AND ${acc.sql}
             GROUP BY d.id ORDER BY d.created_at DESC LIMIT 100`,
            [ident, ...acc.params],
        );
        return rows.map((r) => ({ ...docListOut(r), relations: String(r.relations ?? '').split(',').filter(Boolean) }));
    });

    app.get('/api/vehicles/:plate/documents', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'documents.view');
        const plate = String((req.params as any).plate);
        const acc = accessSql(access);
        const [rows] = await pool.query<Row[]>(
            `SELECT d.*, c.name AS cat_name, c.color AS cat_color, 0 AS comments
             FROM vp_doc_relations r JOIN vp_documents d ON d.id = r.document_id LEFT JOIN vp_doc_categories c ON c.id = d.category_id
             WHERE r.kind = 'vehicle' AND r.target = ? AND d.deleted_at IS NULL AND ${acc.sql}
             GROUP BY d.id ORDER BY d.created_at DESC LIMIT 100`,
            [plate, ...acc.params],
        );
        return rows.map(docListOut);
    });

    // ---------------------------------------------------------------- Dokument erstellen

    app.post('/api/documents', async (req) => {
        const { access, pool, key, name } = await auth(req);
        requirePerm(access, 'documents.create');
        const body = z
            .object({
                templateId: z.number().int().nullable().optional(),
                citizens: z.array(z.string().min(1).max(64)).max(10).default([]),
                vehicles: z.array(z.string().min(1).max(16)).max(10).default([]),
                documents: z.array(z.number().int()).max(10).default([]),
                title: z.string().max(255).optional(),
                content: z.string().max(500_000).optional(),
                categoryId: z.number().int().nullable().optional(),
            })
            .parse(req.body);

        let tpl: ReturnType<typeof templateOut> | null = null;
        if (body.templateId) {
            tpl = (await usableTemplates(access)).find((t) => t.id === body.templateId) ?? null;
            if (!tpl) throw new HttpError(404, 'Vorlage nicht gefunden oder nicht freigegeben.');
            const label = { citizens: 'Personen', vehicles: 'Fahrzeuge', documents: 'Dokumente' };
            for (const k of ['citizens', 'vehicles', 'documents'] as const) {
                const n = body[k].length;
                const r = tpl.requirements[k];
                if (n < r.min) throw new HttpError(400, `Diese Vorlage braucht mindestens ${r.min} ${label[k]}.`);
                if (r.max && n > r.max) throw new HttpError(400, `Diese Vorlage erlaubt höchstens ${r.max} ${label[k]}.`);
            }
        }

        // Ausgewählte Objekte laden (nur, was der Nutzer auch sehen darf)
        const adapter = ctx.requireAdapter();
        const citizens: Record<string, string>[] = [];
        if (body.citizens.length) requirePerm(access, 'citizens.view');
        for (const id of body.citizens) {
            const c = await adapter.getCitizen(id);
            if (!c) throw new HttpError(400, `Person ${id} nicht gefunden.`);
            const lic = await adapter.licensesOf(id).catch(() => []);
            citizens.push(citizenVars(c, lic.map((l) => l.label)));
        }
        const vehicles: Record<string, string>[] = [];
        if (body.vehicles.length) requirePerm(access, 'vehicles.view');
        for (const plate of body.vehicles) {
            const v = (await adapter.searchVehicles(plate, 5)).find((x) => x.plate.replace(/\s/g, '').toUpperCase() === plate.replace(/\s/g, '').toUpperCase());
            if (!v) throw new HttpError(400, `Fahrzeug ${plate} nicht gefunden.`);
            vehicles.push(vehicleVars(v, v.owner ? await citizenName(v.owner) : null));
        }
        const documents: Record<string, string>[] = [];
        for (const id of body.documents) {
            const { doc } = await requireLevel(id, access, LEVEL.view);
            documents.push({ id: String(doc.id), title: String(doc.row.title) });
        }

        let title = body.title ?? '';
        let content = body.content ?? '';
        let state = '';
        if (tpl) {
            const scope = buildScope({ me: meVars(access), citizens, vehicles, documents });
            title = body.title ?? render(tpl.contentTitle, scope).text;
            content = body.content ?? render(tpl.content, scope).text;
            state = tpl.state;
        }
        title = title.trim() || (tpl ? tpl.title : 'Neues Dokument');

        const [res] = await pool.query<any>(
            `INSERT INTO vp_documents (faction_id, category_id, template_id, title, content, state, draft, creator, creator_name, creator_job, word_count, auto_close_days)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
            [
                access.faction?.id ?? null,
                body.categoryId ?? tpl?.categoryId ?? null,
                tpl?.id ?? null,
                title.slice(0, 255),
                content,
                state,
                key,
                name,
                access.faction?.job ?? null,
                wordCount(content),
                tpl?.autoCloseDays ?? null,
            ],
        );
        const id = Number(res.insertId);

        // Standardzugriff: Vorlage, sonst eigene Fraktion darf ansehen und kommentieren
        const entries: AccessEntry[] = tpl?.defaultAccess.length ? tpl.defaultAccess : access.faction ? [{ kind: 'faction', target: access.faction.job, minGrade: 0, level: LEVEL.comment }] : [];
        await saveEntries(pool, id, entries);

        // Automatik: gewählte Personen/Fahrzeuge als „betrifft“ verknüpfen, Dokumente als Verweis
        for (const c of body.citizens) {
            await pool.query('INSERT IGNORE INTO vp_doc_relations (document_id, kind, target, relation, added_by) VALUES (?, ?, ?, ?, ?)', [id, 'citizen', c, 'targets', key]);
        }
        for (const v of vehicles) {
            await pool.query('INSERT IGNORE INTO vp_doc_relations (document_id, kind, target, relation, added_by) VALUES (?, ?, ?, ?, ?)', [id, 'vehicle', v.plate, 'targets', key]);
        }
        for (const d of body.documents) {
            await pool.query('INSERT IGNORE INTO vp_doc_references (source_id, target_id, kind, added_by) VALUES (?, ?, ?, ?)', [id, d, 'linked', key]);
        }
        await logActivity(pool, id, 'created', key, name, { template: tpl?.title ?? null, citizens: body.citizens.length, vehicles: body.vehicles.length });
        return { id };
    });

    // ---------------------------------------------------------------- Dokument ansehen

    app.get('/api/documents/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        const id = idParam(req);
        const doc = await loadDoc(id, true);
        if (doc.deleted_at && !access.superadmin && !(access.perms.has('documents.delete') && access.faction?.id === doc.faction_id)) {
            throw new HttpError(404, 'Dokument nicht gefunden.');
        }
        const entries = await loadEntries(pool, id);
        const level = doc.deleted_at ? LEVEL.view : effectiveLevel(doc, entries, access);
        if (level === 0) {
            // Kein Zugriff: nur Hinweis, dass Zugriff beantragt werden kann
            if (!access.perms.has('documents.view')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
            const [open] = await pool.query<Row[]>("SELECT id FROM vp_doc_requests WHERE document_id = ? AND requester = ? AND kind = 'access' AND status = 'open'", [id, key]);
            if (doc.draft) throw new HttpError(404, 'Dokument nicht gefunden.');
            return { id, noAccess: true, title: null, accessRequested: !!open[0] };
        }
        const r = doc.row;
        const [cat] = r.category_id ? await pool.query<Row[]>('SELECT id, name, color FROM vp_doc_categories WHERE id = ?', [r.category_id]) : [[]];
        const [rels] = await pool.query<Row[]>('SELECT id, kind, target, relation, added_at FROM vp_doc_relations WHERE document_id = ? ORDER BY added_at', [id]);
        const relations = [];
        for (const x of rels) {
            relations.push({ id: x.id, kind: x.kind, target: x.target, relation: x.relation, name: x.kind === 'citizen' ? await citizenName(String(x.target)) : x.target, addedAt: x.added_at });
        }
        const [refsOut] = await pool.query<Row[]>(
            'SELECT r.id, r.kind, r.target_id AS doc_id, d.title, d.closed, d.deleted_at FROM vp_doc_references r JOIN vp_documents d ON d.id = r.target_id WHERE r.source_id = ?',
            [id],
        );
        const [refsIn] = await pool.query<Row[]>(
            'SELECT r.id, r.kind, r.source_id AS doc_id, d.title, d.closed, d.deleted_at FROM vp_doc_references r JOIN vp_documents d ON d.id = r.source_id WHERE r.target_id = ?',
            [id],
        );
        // Titel verlinkter Dokumente nur zeigen, wenn man sie selbst sehen darf
        const refOut = async (x: Row, dir: 'out' | 'in') => {
            const target = await loadDoc(Number(x.doc_id), true).catch(() => null);
            const visible = target && !target.deleted_at && (await levelOf(target, access)) > 0;
            return { id: x.id, kind: x.kind, dir, docId: Number(x.doc_id), title: visible ? x.title : null, closed: !!x.closed };
        };
        const references = [...(await Promise.all(refsOut.map((x) => refOut(x, 'out')))), ...(await Promise.all(refsIn.map((x) => refOut(x, 'in'))))];
        const [pins] = await pool.query<Row[]>('SELECT scope, owner FROM vp_doc_pins WHERE document_id = ?', [id]);
        const [rem] = await pool.query<Row[]>('SELECT id, remind_at, message FROM vp_doc_reminders WHERE document_id = ? AND identifier = ? AND done = 0', [id, key]);
        const [reqs] = await pool.query<Row[]>(
            "SELECT * FROM vp_doc_requests WHERE document_id = ? AND (status = 'open' OR decided_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)) ORDER BY created_at DESC",
            [id],
        );
        const accessNamed = [];
        for (const e of entries) accessNamed.push({ ...e, name: e.kind === 'citizen' ? await citizenName(e.target) : e.target });
        return {
            id,
            title: r.title,
            content: r.content,
            state: r.state,
            closed: !!r.closed,
            draft: !!r.draft,
            public: !!r.public,
            creator: r.creator,
            creatorName: r.creator_name,
            creatorJob: r.creator_job,
            factionId: r.faction_id,
            templateId: r.template_id,
            autoCloseDays: r.auto_close_days,
            wordCount: Number(r.word_count),
            createdAt: r.created_at,
            updatedAt: r.updated_at,
            closedAt: r.closed_at,
            deletedAt: r.deleted_at,
            category: cat[0] ? { id: Number(cat[0].id), name: cat[0].name, color: cat[0].color } : null,
            level,
            levelLabel: LEVEL_LABELS[level],
            isOwner: r.creator === key,
            can: {
                comment: level >= LEVEL.comment,
                status: level >= LEVEL.status,
                access: level >= LEVEL.access,
                edit: level >= LEVEL.edit,
                delete: access.superadmin || ((r.creator === key || (access.perms.has('documents.delete') && access.faction?.id === doc.faction_id)) && level >= LEVEL.edit),
                takeOwnership: r.creator !== key && (access.superadmin || (access.perms.has('documents.edit_all') && access.faction?.id === doc.faction_id)),
                pinFaction: !!access.faction && (access.superadmin || access.perms.has('documents.pin_faction')),
            },
            access: level >= LEVEL.access ? accessNamed : null,
            relations,
            references,
            pinned: {
                personal: pins.some((p) => p.scope === 'personal' && p.owner === key),
                faction: pins.some((p) => p.scope === 'faction' && p.owner === String(access.faction?.id ?? '')),
            },
            reminder: rem[0] ? { id: rem[0].id, at: rem[0].remind_at, message: rem[0].message } : null,
            requests: reqs
                .filter((x) => level >= LEVEL.access || x.requester === key)
                .map((x) => ({
                    id: x.id,
                    kind: x.kind,
                    requester: x.requester,
                    requesterName: x.requester_name,
                    message: x.message,
                    status: x.status,
                    decidedBy: x.decided_by,
                    decidedReason: x.decided_reason,
                    createdAt: x.created_at,
                    decidedAt: x.decided_at,
                    mine: x.requester === key,
                })),
        };
    });

    // ---------------------------------------------------------------- Bearbeiten & Status

    app.put('/api/documents/:id', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        const { doc } = await requireLevel(id, access, LEVEL.edit);
        const body = z
            .object({
                title: z.string().trim().min(1).max(255),
                content: z.string().max(500_000),
                categoryId: z.number().int().nullable().optional(),
                state: z.string().max(48).optional(),
                draft: z.boolean().optional(),
                public: z.boolean().optional(),
            })
            .parse(req.body);
        const old = doc.row;
        // Nicht mitgeschickte Felder bleiben unverändert
        if (body.categoryId === undefined) body.categoryId = old.category_id ?? null;
        if (body.state === undefined) body.state = old.state ?? '';
        const changes: Record<string, unknown> = {};
        if (old.title !== body.title) changes.title = { from: old.title, to: body.title };
        if (old.content !== body.content) changes.content = { words: wordCount(body.content) - Number(old.word_count) };
        if ((old.state ?? '') !== body.state) changes.state = { from: old.state, to: body.state };
        if ((old.category_id ?? null) !== (body.categoryId ?? null)) changes.category = { from: old.category_id, to: body.categoryId ?? null };
        if (body.public !== undefined && !!old.public !== body.public) changes.public = body.public;
        const wasDraft = !!old.draft;
        const draft = body.draft ?? wasDraft;
        await pool.query(
            'UPDATE vp_documents SET title = ?, content = ?, category_id = ?, state = ?, draft = ?, public = ?, word_count = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
            [body.title, body.content, body.categoryId ?? null, body.state, draft, body.public ?? !!old.public, wordCount(body.content), id],
        );
        if (wasDraft !== draft) await logActivity(pool, id, draft ? 'draft' : 'published', key, name);
        if (Object.keys(changes).length) await logActivity(pool, id, 'updated', key, name, changes);
        // Ersteller über Änderungen anderer informieren
        if (Object.keys(changes).length && old.creator !== key && !draft) {
            await notify(pool, old.creator, 'document.updated', `${name} hat „${body.title}“ geändert`, null, `/documents/${id}`);
        }
        return { ok: true };
    });

    app.post('/api/documents/:id/toggle', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        const { doc } = await requireLevel(id, access, LEVEL.status);
        const { closed } = z.object({ closed: z.boolean() }).parse(req.body);
        if (doc.closed === closed) return { ok: true };
        await pool.query('UPDATE vp_documents SET closed = ?, closed_at = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [closed, closed ? new Date() : null, id]);
        await logActivity(pool, id, closed ? 'closed' : 'opened', key, name);
        if (doc.creator !== key) await notify(pool, doc.creator, 'document.status', `„${doc.row.title}“ wurde ${closed ? 'geschlossen' : 'wieder geöffnet'}`, `von ${name}`, `/documents/${id}`);
        return { ok: true };
    });

    app.delete('/api/documents/:id', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        const { doc } = await requireLevel(id, access, LEVEL.edit);
        const may = access.superadmin || doc.creator === key || (access.perms.has('documents.delete') && access.faction?.id === doc.faction_id);
        if (!may) throw new HttpError(403, 'Nur der Ersteller oder Personen mit „Dokumente löschen“ dürfen das.');
        await pool.query('UPDATE vp_documents SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [id]);
        await logActivity(pool, id, 'deleted', key, name);
        await audit(pool, { actor: key, actorType: 'user', action: 'document.deleted', targetType: 'document', targetId: id, factionId: doc.faction_id, data: { title: doc.row.title } });
        return { ok: true };
    });

    app.post('/api/documents/:id/restore', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        const doc = await loadDoc(id, true);
        if (!access.superadmin && !(access.perms.has('documents.delete') && access.faction?.id === doc.faction_id)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        await pool.query('UPDATE vp_documents SET deleted_at = NULL WHERE id = ?', [id]);
        await logActivity(pool, id, 'restored', key, name);
        await audit(pool, { actor: key, actorType: 'user', action: 'document.restored', targetType: 'document', targetId: id, factionId: doc.faction_id });
        return { ok: true };
    });

    app.post('/api/documents/:id/owner', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        const doc = await loadDoc(id);
        const { identifier } = z.object({ identifier: z.string().min(1).max(64).optional() }).parse(req.body ?? {});
        const target = identifier ?? key;
        const may = access.superadmin || doc.creator === key || (access.perms.has('documents.edit_all') && access.faction?.id === doc.faction_id);
        if (!may) throw new HttpError(403, 'Nur der Besitzer oder Personen mit „Fremde Dokumente bearbeiten“ dürfen den Besitz ändern.');
        const targetName = target === key ? name : await citizenName(target);
        await pool.query('UPDATE vp_documents SET creator = ?, creator_name = ? WHERE id = ?', [target, targetName, id]);
        await logActivity(pool, id, 'owner_changed', key, name, { from: doc.row.creator_name, to: targetName });
        await notify(pool, doc.creator, 'document.owner', `Besitz von „${doc.row.title}“ übertragen`, `Neuer Besitzer: ${targetName}`, `/documents/${id}`);
        if (target !== key) await notify(pool, target, 'document.owner', `Du bist jetzt Besitzer von „${doc.row.title}“`, `von ${name}`, `/documents/${id}`);
        return { ok: true };
    });

    // ---------------------------------------------------------------- Zugriff

    app.put('/api/documents/:id/access', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        const { doc } = await requireLevel(id, access, LEVEL.access);
        const { entries } = z.object({ entries: z.array(accessEntrySchema).max(100) }).parse(req.body);
        const before = await loadEntries(pool, id);
        await saveEntries(pool, id, entries);
        // Selbst-Aussperren verhindern (außer Besitzer/Admin, die immer Zugriff haben)
        if (effectiveLevel(doc, entries, access) < LEVEL.access) {
            await saveEntries(pool, id, before);
            throw new HttpError(400, 'Mit dieser Änderung würdest du dir selbst den Zugriff entziehen.');
        }
        const fmt = (e: AccessEntry) => `${e.kind}:${e.target}:${e.minGrade}:${e.level}`;
        const added = entries.filter((e) => !before.some((b) => fmt(b) === fmt(e)));
        const removed = before.filter((b) => !entries.some((e) => fmt(b) === fmt(e)));
        if (added.length || removed.length) await logActivity(pool, id, 'access_updated', key, name, { added, removed });
        for (const e of added) if (e.kind === 'citizen' && e.level > 0) await notify(pool, e.target, 'document.shared', `${name} hat dir „${doc.row.title}“ freigegeben`, LEVEL_LABELS[e.level], `/documents/${id}`);
        return { ok: true };
    });

    // ---------------------------------------------------------------- Verknüpfungen & Verweise

    app.post('/api/documents/:id/relations', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        await requireLevel(id, access, LEVEL.edit);
        const body = z.object({ kind: z.enum(['citizen', 'vehicle']), target: z.string().min(1).max(64), relation: z.enum(['mentioned', 'targets', 'caused']) }).parse(req.body);
        const adapter = ctx.requireAdapter();
        let label = body.target;
        if (body.kind === 'citizen') {
            requirePerm(access, 'citizens.view');
            const c = await adapter.getCitizen(body.target);
            if (!c) throw new HttpError(400, 'Person nicht gefunden.');
            label = `${c.firstname} ${c.lastname}`;
        } else {
            requirePerm(access, 'vehicles.view');
            const v = (await adapter.searchVehicles(body.target, 5)).find((x) => x.plate.replace(/\s/g, '').toUpperCase() === body.target.replace(/\s/g, '').toUpperCase());
            if (!v) throw new HttpError(400, 'Fahrzeug nicht gefunden.');
            body.target = v.plate;
        }
        const [res] = await pool.query<any>('INSERT IGNORE INTO vp_doc_relations (document_id, kind, target, relation, added_by) VALUES (?, ?, ?, ?, ?)', [
            id,
            body.kind,
            body.target,
            body.relation,
            key,
        ]);
        if (res.affectedRows) await logActivity(pool, id, 'relation_added', key, name, { ...body, name: label });
        return { ok: true };
    });

    app.delete('/api/documents/:id/relations/:relId', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        await requireLevel(id, access, LEVEL.edit);
        const relId = Number((req.params as any).relId);
        const [r] = await pool.query<Row[]>('SELECT * FROM vp_doc_relations WHERE id = ? AND document_id = ?', [relId, id]);
        if (!r[0]) throw new HttpError(404, 'Verknüpfung nicht gefunden.');
        await pool.query('DELETE FROM vp_doc_relations WHERE id = ?', [relId]);
        await logActivity(pool, id, 'relation_removed', key, name, { kind: r[0].kind, target: r[0].target, relation: r[0].relation });
        return { ok: true };
    });

    app.post('/api/documents/:id/references', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        await requireLevel(id, access, LEVEL.edit);
        const body = z.object({ targetId: z.number().int(), kind: z.enum(['linked', 'solves', 'closes', 'deprecates']) }).parse(req.body);
        if (body.targetId === id) throw new HttpError(400, 'Ein Dokument kann nicht auf sich selbst verweisen.');
        const { doc: target } = await requireLevel(body.targetId, access, LEVEL.view);
        const [res] = await pool.query<any>('INSERT IGNORE INTO vp_doc_references (source_id, target_id, kind, added_by) VALUES (?, ?, ?, ?)', [id, body.targetId, body.kind, key]);
        if (res.affectedRows) {
            await logActivity(pool, id, 'reference_added', key, name, { ...body, title: target.row.title });
            // „schließt“ schließt das Zieldokument automatisch, wenn man dort den Status ändern darf
            if (body.kind === 'closes' && !target.closed && (await levelOf(target, access)) >= LEVEL.status) {
                await pool.query('UPDATE vp_documents SET closed = 1, closed_at = UTC_TIMESTAMP() WHERE id = ?', [target.id]);
                await logActivity(pool, target.id, 'closed', key, name, { by: id });
            }
        }
        return { ok: true };
    });

    app.delete('/api/documents/:id/references/:refId', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        await requireLevel(id, access, LEVEL.edit);
        const refId = Number((req.params as any).refId);
        const [r] = await pool.query<Row[]>('SELECT * FROM vp_doc_references WHERE id = ? AND (source_id = ? OR target_id = ?)', [refId, id, id]);
        if (!r[0]) throw new HttpError(404, 'Verweis nicht gefunden.');
        await pool.query('DELETE FROM vp_doc_references WHERE id = ?', [refId]);
        await logActivity(pool, id, 'reference_removed', key, name, { kind: r[0].kind, source: r[0].source_id, target: r[0].target_id });
        return { ok: true };
    });

    // ---------------------------------------------------------------- Kommentare

    app.get('/api/documents/:id/comments', async (req) => {
        const { access, pool, key } = await auth(req);
        const id = idParam(req);
        const { level } = await requireLevel(id, access, LEVEL.view);
        const [rows] = await pool.query<Row[]>('SELECT * FROM vp_doc_comments WHERE document_id = ? AND deleted_at IS NULL ORDER BY created_at', [id]);
        return rows.map((r) => ({
            id: r.id,
            author: r.author,
            authorName: r.author_name,
            content: r.content,
            createdAt: r.created_at,
            editedAt: r.edited_at,
            canEdit: r.author === key,
            canDelete: r.author === key || level >= LEVEL.edit,
        }));
    });

    app.post('/api/documents/:id/comments', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        const { doc } = await requireLevel(id, access, LEVEL.comment);
        const { content } = z.object({ content: z.string().trim().min(1).max(5000) }).parse(req.body);
        const [res] = await pool.query<any>('INSERT INTO vp_doc_comments (document_id, author, author_name, content) VALUES (?, ?, ?, ?)', [id, key, name, content]);
        await logActivity(pool, id, 'comment_added', key, name, { id: res.insertId });
        if (doc.creator !== key) await notify(pool, doc.creator, 'document.comment', `${name} hat „${doc.row.title}“ kommentiert`, content.slice(0, 140), `/documents/${id}`);
        return { id: res.insertId };
    });

    app.patch('/api/documents/:id/comments/:cid', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        await requireLevel(id, access, LEVEL.comment);
        const cid = Number((req.params as any).cid);
        const { content } = z.object({ content: z.string().trim().min(1).max(5000) }).parse(req.body);
        const [r] = await pool.query<Row[]>('SELECT author FROM vp_doc_comments WHERE id = ? AND document_id = ? AND deleted_at IS NULL', [cid, id]);
        if (!r[0]) throw new HttpError(404, 'Kommentar nicht gefunden.');
        if (r[0].author !== key) throw new HttpError(403, 'Nur eigene Kommentare können bearbeitet werden.');
        await pool.query('UPDATE vp_doc_comments SET content = ?, edited_at = UTC_TIMESTAMP() WHERE id = ?', [content, cid]);
        await logActivity(pool, id, 'comment_edited', key, name, { id: cid });
        return { ok: true };
    });

    app.delete('/api/documents/:id/comments/:cid', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        const { level } = await requireLevel(id, access, LEVEL.view);
        const cid = Number((req.params as any).cid);
        const [r] = await pool.query<Row[]>('SELECT author FROM vp_doc_comments WHERE id = ? AND document_id = ? AND deleted_at IS NULL', [cid, id]);
        if (!r[0]) throw new HttpError(404, 'Kommentar nicht gefunden.');
        if (r[0].author !== key && level < LEVEL.edit) throw new HttpError(403, 'Du darfst diesen Kommentar nicht löschen.');
        await pool.query('UPDATE vp_doc_comments SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [cid]);
        await logActivity(pool, id, 'comment_deleted', key, name, { id: cid });
        return { ok: true };
    });

    // ---------------------------------------------------------------- Verlauf, Anheften, Erinnerungen

    app.get('/api/documents/:id/activity', async (req) => {
        const { access, pool } = await auth(req);
        const id = idParam(req);
        await requireLevel(id, access, LEVEL.view, true);
        const [rows] = await pool.query<Row[]>('SELECT * FROM vp_doc_activity WHERE document_id = ? ORDER BY at DESC, id DESC LIMIT 200', [id]);
        return rows.map((r) => ({ id: r.id, type: r.type, actor: r.actor, actorName: r.actor_name, data: parseJson(r.data, null), at: r.at }));
    });

    app.post('/api/documents/:id/pin', async (req) => {
        const { access, pool, key } = await auth(req);
        const id = idParam(req);
        await requireLevel(id, access, LEVEL.view);
        const { scope, on } = z.object({ scope: z.enum(['personal', 'faction']), on: z.boolean() }).parse(req.body);
        let owner = key;
        if (scope === 'faction') {
            if (!access.faction) throw new HttpError(400, 'Du bist in keiner Fraktion.');
            if (!access.superadmin) requirePerm(access, 'documents.pin_faction');
            owner = String(access.faction.id);
        }
        if (on) await pool.query('INSERT IGNORE INTO vp_doc_pins (document_id, scope, owner, pinned_by) VALUES (?, ?, ?, ?)', [id, scope, owner, key]);
        else await pool.query('DELETE FROM vp_doc_pins WHERE document_id = ? AND scope = ? AND owner = ?', [id, scope, owner]);
        return { ok: true };
    });

    app.put('/api/documents/:id/reminder', async (req) => {
        const { access, pool, key } = await auth(req);
        const id = idParam(req);
        await requireLevel(id, access, LEVEL.view);
        if (!access.identifier) throw new HttpError(400, 'Erinnerungen brauchen einen Charakter.');
        const body = z.object({ at: z.coerce.date().nullable(), message: z.string().max(255).optional() }).parse(req.body);
        await pool.query('DELETE FROM vp_doc_reminders WHERE document_id = ? AND identifier = ? AND done = 0', [id, key]);
        if (body.at) {
            if (body.at.getTime() < Date.now() - 60_000) throw new HttpError(400, 'Der Zeitpunkt liegt in der Vergangenheit.');
            await pool.query('INSERT INTO vp_doc_reminders (document_id, identifier, remind_at, message) VALUES (?, ?, ?, ?)', [id, key, body.at, body.message ?? null]);
        }
        return { ok: true };
    });

    // ---------------------------------------------------------------- Anfragen

    const REQ_LABEL: Record<string, string> = {
        access: 'Zugriff',
        closure: 'Schließung',
        opening: 'Wiedereröffnung',
        update: 'Bearbeitungsrecht',
        deletion: 'Löschung',
        owner: 'Besitzübernahme',
    };

    app.post('/api/documents/:id/requests', async (req) => {
        const { access, pool, key, name } = await auth(req);
        requirePerm(access, 'documents.view');
        if (!access.identifier) throw new HttpError(400, 'Anfragen brauchen einen Charakter.');
        const id = idParam(req);
        const doc = await loadDoc(id);
        const body = z.object({ kind: z.enum(['access', 'closure', 'opening', 'update', 'deletion', 'owner']), message: z.string().max(500).optional() }).parse(req.body);
        const level = await levelOf(doc, access);
        if (doc.draft && level < LEVEL.edit) throw new HttpError(404, 'Dokument nicht gefunden.');
        if (body.kind !== 'access' && level < LEVEL.view) throw new HttpError(403, 'Beantrage zuerst Zugriff auf das Dokument.');
        if (body.kind === 'access' && level >= LEVEL.view) throw new HttpError(400, 'Du hast bereits Zugriff.');
        if (body.kind === 'closure' && doc.closed) throw new HttpError(400, 'Das Dokument ist schon geschlossen.');
        if (body.kind === 'opening' && !doc.closed) throw new HttpError(400, 'Das Dokument ist offen.');
        const [dup] = await pool.query<Row[]>("SELECT id FROM vp_doc_requests WHERE document_id = ? AND requester = ? AND kind = ? AND status = 'open'", [id, key, body.kind]);
        if (dup[0]) throw new HttpError(409, 'Du hast diese Anfrage bereits gestellt.');
        const [res] = await pool.query<any>('INSERT INTO vp_doc_requests (document_id, kind, requester, requester_name, message) VALUES (?, ?, ?, ?, ?)', [
            id,
            body.kind,
            key,
            name,
            body.message ?? null,
        ]);
        await logActivity(pool, id, 'request_created', key, name, { kind: body.kind });
        await notify(pool, doc.creator, 'document.request', `Anfrage: ${REQ_LABEL[body.kind]} für „${doc.row.title}“`, `${name}${body.message ? `: ${body.message}` : ''}`, `/documents/${id}`);
        return { id: res.insertId };
    });

    app.post('/api/documents/:id/requests/:rid', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const id = idParam(req);
        const rid = Number((req.params as any).rid);
        const body = z.object({ accept: z.boolean(), reason: z.string().max(500).optional() }).parse(req.body);
        const [rq] = await pool.query<Row[]>("SELECT * FROM vp_doc_requests WHERE id = ? AND document_id = ? AND status = 'open'", [rid, id]);
        if (!rq[0]) throw new HttpError(404, 'Anfrage nicht gefunden oder bereits entschieden.');
        const r = rq[0];
        // Zugriffsanfragen entscheidet, wer Zugriff verwalten darf; alles andere nur mit Bearbeitungsrecht
        const { doc } = await requireLevel(id, access, r.kind === 'access' ? LEVEL.access : LEVEL.edit);
        if (body.accept) {
            const entries = await loadEntries(pool, id);
            const upsert = (level: number) => {
                const e = entries.find((x) => x.kind === 'citizen' && x.target === r.requester);
                if (e) e.level = Math.max(e.level, level);
                else entries.push({ kind: 'citizen', target: String(r.requester), minGrade: 0, level });
            };
            if (r.kind === 'access') upsert(LEVEL.comment);
            if (r.kind === 'update') upsert(LEVEL.edit);
            if (r.kind === 'access' || r.kind === 'update') await saveEntries(pool, id, entries);
            if (r.kind === 'closure') await pool.query('UPDATE vp_documents SET closed = 1, closed_at = UTC_TIMESTAMP() WHERE id = ?', [id]);
            if (r.kind === 'opening') await pool.query('UPDATE vp_documents SET closed = 0, closed_at = NULL WHERE id = ?', [id]);
            if (r.kind === 'deletion') await pool.query('UPDATE vp_documents SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [id]);
            if (r.kind === 'owner') await pool.query('UPDATE vp_documents SET creator = ?, creator_name = ? WHERE id = ?', [r.requester, r.requester_name, id]);
        }
        await pool.query("UPDATE vp_doc_requests SET status = ?, decided_by = ?, decided_reason = ?, decided_at = UTC_TIMESTAMP() WHERE id = ?", [
            body.accept ? 'accepted' : 'declined',
            name,
            body.reason ?? null,
            rid,
        ]);
        await logActivity(pool, id, 'request_decided', key, name, { kind: r.kind, accepted: body.accept, requester: r.requester_name });
        await notify(
            pool,
            r.requester,
            'document.request_decided',
            `${REQ_LABEL[r.kind]} für „${doc.row.title}“ ${body.accept ? 'genehmigt' : 'abgelehnt'}`,
            body.reason ?? `von ${name}`,
            `/documents/${id}`,
        );
        return { ok: true };
    });

    app.delete('/api/documents/:id/requests/:rid', async (req) => {
        const { pool, key, name } = await auth(req);
        const id = idParam(req);
        const rid = Number((req.params as any).rid);
        const [res] = await pool.query<any>("UPDATE vp_doc_requests SET status = 'cancelled', decided_at = UTC_TIMESTAMP() WHERE id = ? AND document_id = ? AND requester = ? AND status = 'open'", [
            rid,
            id,
            key,
        ]);
        if (!res.affectedRows) throw new HttpError(404, 'Anfrage nicht gefunden.');
        await logActivity(pool, id, 'request_cancelled', key, name);
        return { ok: true };
    });

    // ---------------------------------------------------------------- Statistik

    app.get('/api/documents-stats', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'documents.view');
        const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
        const acc = accessSql(access);
        const [byCat] = await pool.query<Row[]>(
            `SELECT COALESCE(c.name, 'Ohne Kategorie') AS name, COALESCE(c.color, '#71717a') AS color, COUNT(*) AS n
             FROM vp_documents d LEFT JOIN vp_doc_categories c ON c.id = d.category_id
             WHERE d.deleted_at IS NULL AND d.draft = 0 AND d.created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) AND ${acc.sql}
             GROUP BY name, color ORDER BY n DESC`,
            [days, ...acc.params],
        );
        const [byDay] = await pool.query<Row[]>(
            `SELECT DATE(d.created_at) AS day, COUNT(*) AS n FROM vp_documents d
             WHERE d.deleted_at IS NULL AND d.draft = 0 AND d.created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) AND ${acc.sql}
             GROUP BY day ORDER BY day`,
            [days, ...acc.params],
        );
        const [byAuthor] = await pool.query<Row[]>(
            `SELECT d.creator_name AS name, COUNT(*) AS n FROM vp_documents d
             WHERE d.deleted_at IS NULL AND d.draft = 0 AND d.created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) AND ${acc.sql}
             GROUP BY d.creator_name ORDER BY n DESC LIMIT 10`,
            [days, ...acc.params],
        );
        const [open] = await pool.query<Row[]>(`SELECT SUM(d.closed = 0) AS open, SUM(d.closed = 1) AS closed FROM vp_documents d WHERE d.deleted_at IS NULL AND d.draft = 0 AND ${acc.sql}`, acc.params);
        return {
            byCategory: byCat.map((r) => ({ name: r.name, color: r.color, n: Number(r.n) })),
            byDay: byDay.map((r) => ({ day: r.day, n: Number(r.n) })),
            byAuthor: byAuthor.map((r) => ({ name: r.name, n: Number(r.n) })),
            open: Number(open[0]?.open ?? 0),
            closed: Number(open[0]?.closed ?? 0),
        };
    });

    void ({} as SessionInfo);
}

/** Benachrichtigungen (vorerst aus Dokumenten; weitere Module schreiben in dieselbe Tabelle). */
export function notificationRoutes(app: FastifyInstance, ctx: AppContext) {
    app.get('/api/notifications', async (req) => {
        const { access } = await authenticate(ctx, req);
        const pool = ctx.requirePool();
        const key = actorKey(access);
        const [rows] = await pool.query<Row[]>('SELECT * FROM vp_notifications WHERE identifier = ? ORDER BY created_at DESC LIMIT 50', [key]);
        const [cnt] = await pool.query<Row[]>('SELECT COUNT(*) AS n FROM vp_notifications WHERE identifier = ? AND read_at IS NULL', [key]);
        return {
            unread: Number(cnt[0].n),
            items: rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, link: r.link, createdAt: r.created_at, read: !!r.read_at })),
        };
    });

    app.post('/api/notifications/read', async (req) => {
        const { access } = await authenticate(ctx, req);
        const { ids } = z.object({ ids: z.array(z.number().int()).max(200).optional() }).parse(req.body ?? {});
        const pool = ctx.requirePool();
        const key = actorKey(access);
        if (ids?.length) await pool.query('UPDATE vp_notifications SET read_at = UTC_TIMESTAMP() WHERE identifier = ? AND id IN (?) AND read_at IS NULL', [key, ids]);
        else await pool.query('UPDATE vp_notifications SET read_at = UTC_TIMESTAMP() WHERE identifier = ? AND read_at IS NULL', [key]);
        return { ok: true };
    });
}
