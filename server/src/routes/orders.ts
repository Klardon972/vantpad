import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorKey, actorName, parseFaction, type Access, type FactionRow } from '../core/access.js';
import { audit } from '../core/audit.js';
import { authenticate } from '../core/auth.js';
import { HttpError, type AppContext } from '../context.js';
import type { Pool, Row } from '../db/pool.js';

/**
 * Aufträge je Fraktion (Werkstatt, Händler, Dienstleister): Kunde, Fahrzeug, Positionen mit Summe,
 * Status (offen → in Arbeit → fertig → bezahlt, oder storniert), Zuständige, Fälligkeit, Kommentare, Verlauf.
 *
 * Rechte: orders.view sehen, orders.edit anlegen/bearbeiten/Status ändern, orders.manage löschen und Umsatzstatistik.
 */
export const ORDER_STATUS = ['open', 'in_progress', 'done', 'paid', 'cancelled'] as const;
const STATUS_LABEL: Record<string, string> = { open: 'Offen', in_progress: 'In Arbeit', done: 'Fertig', paid: 'Bezahlt', cancelled: 'Storniert' };
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const opt = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));

const itemSchema = z.object({
    label: z.string().trim().min(1, 'Bezeichnung fehlt.').max(150),
    qty: z.coerce.number().min(0).max(100000).default(1),
    price: z.coerce.number().min(0).max(100000000).default(0),
});

const orderBody = z.object({
    title: z.string().trim().min(2, 'Bitte einen Titel angeben.').max(150),
    description: opt(5000),
    customerIdentifier: opt(64),
    customerName: opt(120),
    plate: opt(16),
    assignee: opt(64),
    dueDate: z.string().regex(DAY).nullable().optional().or(z.literal('')).transform((v) => (v ? v : null)),
    items: z.array(itemSchema).max(100).default([]),
});

interface Ctx {
    access: Access;
    pool: Pool;
    faction: FactionRow;
    key: string;
    name: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const totalOf = (items: { qty: number; price: number }[]) => round2(items.reduce((s, i) => s + i.qty * i.price, 0));

function day(v: unknown): string | null {
    if (v == null) return null;
    if (v instanceof Date) {
        const d = new Date(v.getTime() - v.getTimezoneOffset() * 60000);
        return d.toISOString().slice(0, 10);
    }
    return String(v).slice(0, 10);
}

function mapOrder(r: Row) {
    return {
        id: Number(r.id),
        factionId: Number(r.faction_id),
        title: r.title,
        description: r.description,
        customerIdentifier: r.customer_identifier,
        customerName: r.customer_name,
        plate: r.plate,
        status: r.status as (typeof ORDER_STATUS)[number],
        assignee: r.assignee,
        assigneeName: r.assignee_name,
        dueDate: day(r.due_date),
        total: Number(r.total),
        creator: r.creator,
        creatorName: r.creator_name,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        paidAt: r.paid_at,
        itemCount: r.item_count != null ? Number(r.item_count) : undefined,
        commentCount: r.comment_count != null ? Number(r.comment_count) : undefined,
    };
}

export function orderRoutes(app: FastifyInstance, ctx: AppContext) {
    async function auth(req: FastifyRequest, perm = 'orders.view'): Promise<Ctx> {
        const { session, access } = await authenticate(ctx, req);
        const pool = ctx.requirePool();
        let faction = access.faction;
        const requested = Number((req.query as any)?.faction ?? (req.body as any)?.faction ?? 0);
        if (access.superadmin && requested && requested !== faction?.id) {
            const [f] = await pool.query<Row[]>('SELECT * FROM vp_factions WHERE id = ?', [requested]);
            if (!f[0]) throw new HttpError(404, 'Fraktion nicht gefunden.');
            faction = parseFaction(f[0]);
        }
        // Serveradmin ohne Fraktion mit Auftragsmodul: erste Fraktion mit Aufträgen anzeigen
        if (access.superadmin && !requested && !faction?.modules.includes('orders')) {
            const [f] = await pool.query<Row[]>(`SELECT * FROM vp_factions WHERE enabled = 1 AND JSON_CONTAINS(modules, '"orders"') ORDER BY id LIMIT 1`);
            if (f[0]) faction = parseFaction(f[0]);
        }
        if (!faction) throw new HttpError(access.superadmin ? 400 : 403, access.superadmin ? 'Bitte eine Fraktion wählen.' : 'Du bist in keiner Fraktion.');
        if (!access.superadmin && !access.perms.has(perm)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        return { access, pool, faction, key: actorKey(access), name: actorName(access, session.username) };
    }
    const can = (c: Ctx, perm: string) => c.access.superadmin || c.access.perms.has(perm);

    async function loadOrder(c: Ctx, id: number) {
        const [r] = await c.pool.query<Row[]>('SELECT * FROM vp_orders WHERE id = ? AND faction_id = ? AND deleted_at IS NULL', [id, c.faction.id]);
        if (!r[0]) throw new HttpError(404, 'Auftrag nicht gefunden.');
        return r[0];
    }

    async function log(pool: Pool, orderId: number, kind: string, text: string | null, c: Ctx) {
        await pool.query('INSERT INTO vp_order_activity (order_id, kind, text, actor, actor_name) VALUES (?, ?, ?, ?, ?)', [orderId, kind, text, c.key, c.name]);
    }

    /** Name des Zuständigen aus der Mitgliederliste der Fraktion (nur Mitglieder dürfen zugewiesen werden). */
    async function memberName(c: Ctx, identifier: string | null): Promise<string | null> {
        if (!identifier) return null;
        const m = (await ctx.requireAdapter().listMembers(c.faction.job)).find((x) => x.identifier === identifier);
        if (!m) throw new HttpError(400, 'Zuständige Person ist kein Mitglied der Fraktion.');
        return `${m.firstname} ${m.lastname}`.trim();
    }

    async function customer(identifier: string | null, name: string | null) {
        if (!identifier) return { identifier: null, name };
        const p = await ctx.requireAdapter().getCitizen(identifier);
        if (!p) throw new HttpError(400, 'Kunde nicht gefunden.');
        return { identifier, name: `${p.firstname} ${p.lastname}`.trim() };
    }

    async function saveItems(pool: Pool, orderId: number, items: z.infer<typeof itemSchema>[]) {
        await pool.query('DELETE FROM vp_order_items WHERE order_id = ?', [orderId]);
        if (items.length)
            await pool.query(
                `INSERT INTO vp_order_items (order_id, label, qty, price, sort) VALUES ${items.map(() => '(?, ?, ?, ?, ?)').join(',')}`,
                items.flatMap((i, n) => [orderId, i.label, i.qty, i.price, n]),
            );
    }

    // Übersicht (Board): alle nicht gelöschten Aufträge, bezahlte/stornierte nur der letzten 14 Tage (außer ?all=1)
    app.get('/api/orders', async (req) => {
        const c = await auth(req);
        const q = req.query as any;
        const where = ['o.faction_id = ?', 'o.deleted_at IS NULL'];
        const args: unknown[] = [c.faction.id];
        if (q?.mine === '1' || q?.mine === 'true') {
            where.push('(o.assignee = ? OR (o.assignee IS NULL AND o.creator = ?))');
            args.push(c.key, c.key);
        }
        if (q?.status && (ORDER_STATUS as readonly string[]).includes(q.status)) {
            where.push('o.status = ?');
            args.push(q.status);
        }
        if (!(q?.all === '1' || q?.all === 'true')) where.push(`(o.status IN ('open','in_progress','done') OR o.updated_at >= NOW() - INTERVAL 14 DAY)`);
        const search = String(q?.q ?? '').trim();
        if (search) {
            where.push('(o.title LIKE ? OR o.customer_name LIKE ? OR o.plate LIKE ? OR o.id = ?)');
            const like = `%${search}%`;
            args.push(like, like, like, Number(search.replace(/^#/, '')) || 0);
        }
        const [rows] = await c.pool.query<Row[]>(
            `SELECT o.*, (SELECT COUNT(*) FROM vp_order_items i WHERE i.order_id = o.id) AS item_count,
                (SELECT COUNT(*) FROM vp_order_activity a WHERE a.order_id = o.id AND a.kind = 'comment') AS comment_count
             FROM vp_orders o WHERE ${where.join(' AND ')}
             ORDER BY FIELD(o.status, 'in_progress', 'open', 'done', 'paid', 'cancelled'), o.due_date IS NULL, o.due_date, o.updated_at DESC LIMIT 500`,
            args,
        );
        return {
            orders: rows.map(mapOrder),
            statuses: ORDER_STATUS.map((id) => ({ id, label: STATUS_LABEL[id] })),
            canEdit: can(c, 'orders.edit'),
            canManage: can(c, 'orders.manage'),
            me: c.key,
            faction: { id: c.faction.id, label: c.faction.label },
        };
    });

    // Mitglieder für die Zuweisung
    app.get('/api/orders/members', async (req) => {
        const c = await auth(req);
        const list = await ctx.requireAdapter().listMembers(c.faction.job);
        return { members: list.map((m) => ({ identifier: m.identifier, name: `${m.firstname} ${m.lastname}`.trim(), grade: m.jobGrade })).sort((a, b) => a.name.localeCompare(b.name)) };
    });

    // Umsatz: bezahlte Aufträge je Woche und je Zuständigem
    app.get('/api/orders/stats', async (req) => {
        const c = await auth(req, 'orders.manage');
        const weeks = Math.min(52, Math.max(1, Number((req.query as any)?.weeks ?? 8)));
        const [byWeek] = await c.pool.query<Row[]>(
            `SELECT DATE_FORMAT(DATE_SUB(DATE(paid_at), INTERVAL WEEKDAY(paid_at) DAY), '%Y-%m-%d') AS week, COUNT(*) AS n, SUM(total) AS revenue
             FROM vp_orders WHERE faction_id = ? AND deleted_at IS NULL AND status = 'paid' AND paid_at >= DATE_SUB(CURDATE(), INTERVAL ? WEEK)
             GROUP BY week ORDER BY week`,
            [c.faction.id, weeks],
        );
        const [byMember] = await c.pool.query<Row[]>(
            `SELECT COALESCE(assignee, creator) AS member, COALESCE(MAX(assignee_name), MAX(creator_name)) AS name, COUNT(*) AS n, SUM(total) AS revenue
             FROM vp_orders WHERE faction_id = ? AND deleted_at IS NULL AND status = 'paid' AND paid_at >= DATE_SUB(CURDATE(), INTERVAL ? WEEK)
             GROUP BY member ORDER BY revenue DESC`,
            [c.faction.id, weeks],
        );
        const [open] = await c.pool.query<Row[]>(
            `SELECT status, COUNT(*) AS n, SUM(total) AS value FROM vp_orders WHERE faction_id = ? AND deleted_at IS NULL GROUP BY status`,
            [c.faction.id],
        );
        return {
            weeks,
            byWeek: byWeek.map((r) => ({ week: String(r.week), count: Number(r.n), revenue: Number(r.revenue ?? 0) })),
            byMember: byMember.map((r) => ({ member: r.member, name: r.name, count: Number(r.n), revenue: Number(r.revenue ?? 0) })),
            byStatus: open.map((r) => ({ status: r.status, count: Number(r.n), value: Number(r.value ?? 0) })),
            total: round2(byWeek.reduce((s, r) => s + Number(r.revenue ?? 0), 0)),
        };
    });

    app.get('/api/orders/:id', async (req) => {
        const c = await auth(req);
        const o = await loadOrder(c, Number((req.params as any).id));
        const [items] = await c.pool.query<Row[]>('SELECT * FROM vp_order_items WHERE order_id = ? ORDER BY sort, id', [o.id]);
        const [act] = await c.pool.query<Row[]>('SELECT * FROM vp_order_activity WHERE order_id = ? ORDER BY at, id', [o.id]);
        return {
            order: mapOrder(o),
            items: items.map((i) => ({ id: Number(i.id), label: i.label, qty: Number(i.qty), price: Number(i.price) })),
            activity: act.map((a) => ({ id: Number(a.id), kind: a.kind, text: a.text, actor: a.actor, actorName: a.actor_name, at: a.at })),
            canEdit: can(c, 'orders.edit'),
            canManage: can(c, 'orders.manage'),
        };
    });

    app.post('/api/orders', async (req) => {
        const c = await auth(req, 'orders.edit');
        const b = orderBody.parse(req.body);
        const cust = await customer(b.customerIdentifier, b.customerName);
        const assigneeName = await memberName(c, b.assignee);
        const [r] = await c.pool.query<any>(
            `INSERT INTO vp_orders (faction_id, title, description, customer_identifier, customer_name, plate, assignee, assignee_name, due_date, total, creator, creator_name)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [c.faction.id, b.title, b.description, cust.identifier, cust.name, b.plate?.toUpperCase() ?? null, b.assignee, assigneeName, b.dueDate, totalOf(b.items), c.key, c.name],
        );
        const id = Number(r.insertId);
        await saveItems(c.pool, id, b.items);
        await log(c.pool, id, 'created', null, c);
        if (assigneeName) await log(c.pool, id, 'assigned', assigneeName, c);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'order.create', targetType: 'order', targetId: id, factionId: c.faction.id });
        return { id };
    });

    app.put('/api/orders/:id', async (req) => {
        const c = await auth(req, 'orders.edit');
        const o = await loadOrder(c, Number((req.params as any).id));
        if (o.status === 'paid' && !can(c, 'orders.manage')) throw new HttpError(403, 'Bezahlte Aufträge kann nur die Leitung ändern.');
        const b = orderBody.parse(req.body);
        const cust = await customer(b.customerIdentifier, b.customerName);
        const assigneeName = b.assignee === o.assignee ? o.assignee_name : await memberName(c, b.assignee);
        await c.pool.query(
            `UPDATE vp_orders SET title = ?, description = ?, customer_identifier = ?, customer_name = ?, plate = ?, assignee = ?, assignee_name = ?, due_date = ?, total = ? WHERE id = ?`,
            [b.title, b.description, cust.identifier, cust.name, b.plate?.toUpperCase() ?? null, b.assignee, assigneeName, b.dueDate, totalOf(b.items), o.id],
        );
        await saveItems(c.pool, o.id, b.items);
        await log(c.pool, o.id, 'edited', null, c);
        if (b.assignee !== o.assignee) await log(c.pool, o.id, 'assigned', assigneeName ?? 'niemand', c);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'order.edit', targetType: 'order', targetId: o.id, factionId: c.faction.id });
        return { ok: true };
    });

    app.post('/api/orders/:id/status', async (req) => {
        const c = await auth(req, 'orders.edit');
        const o = await loadOrder(c, Number((req.params as any).id));
        const { status } = z.object({ status: z.enum(ORDER_STATUS) }).parse(req.body);
        if (status === o.status) return { ok: true };
        if (o.status === 'paid' && !can(c, 'orders.manage')) throw new HttpError(403, 'Bezahlte Aufträge kann nur die Leitung wieder öffnen.');
        await c.pool.query(`UPDATE vp_orders SET status = ?, paid_at = ${status === 'paid' ? 'NOW()' : 'NULL'} WHERE id = ?`, [status, o.id]);
        await log(c.pool, o.id, 'status', `${STATUS_LABEL[o.status]} → ${STATUS_LABEL[status]}`, c);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'order.status', targetType: 'order', targetId: o.id, factionId: c.faction.id, data: { from: o.status, to: status } });
        return { ok: true };
    });

    // Übernehmen: sich selbst zuweisen
    app.post('/api/orders/:id/claim', async (req) => {
        const c = await auth(req, 'orders.edit');
        const o = await loadOrder(c, Number((req.params as any).id));
        await c.pool.query('UPDATE vp_orders SET assignee = ?, assignee_name = ? WHERE id = ?', [c.key, c.name, o.id]);
        await log(c.pool, o.id, 'assigned', c.name, c);
        return { ok: true };
    });

    app.post('/api/orders/:id/comments', async (req) => {
        const c = await auth(req);
        const o = await loadOrder(c, Number((req.params as any).id));
        const { text } = z.object({ text: z.string().trim().min(1, 'Bitte einen Kommentar eingeben.').max(2000) }).parse(req.body);
        await log(c.pool, o.id, 'comment', text, c);
        await c.pool.query('UPDATE vp_orders SET updated_at = NOW() WHERE id = ?', [o.id]);
        return { ok: true };
    });

    app.delete('/api/orders/:id', async (req) => {
        const c = await auth(req, 'orders.manage');
        const o = await loadOrder(c, Number((req.params as any).id));
        await c.pool.query('UPDATE vp_orders SET deleted_at = NOW() WHERE id = ?', [o.id]);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'order.delete', targetType: 'order', targetId: o.id, factionId: c.faction.id, data: { title: o.title } });
        return { ok: true };
    });
}
