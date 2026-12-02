import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorKey, actorName, type Access } from '../core/access.js';
import { authenticate } from '../core/auth.js';
import { accessSql, notify } from '../core/documents.js';
import { BOX_LEVEL, boxLevel, ensureFactionBoxes, loadBoxAccess, myBoxes, personalBox, toMailbox, type Mailbox } from '../core/mail.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';

/**
 * Nachrichten: Unterhaltungen zwischen Postfächern (Personen, Fraktionen), Teilnehmer nachträglich hinzufügen,
 * Dokumente anhängen, Rundschreiben an die ganze Fraktion, Vorlagen, Signatur, Blockieren, Archiv, Suche.
 * Empfänger: Adresse ("lena.hoffmann", "police") oder "citizen:<identifier>".
 */
const PAGE = 30;

export function mailRoutes(app: FastifyInstance, ctx: AppContext) {
    async function auth(req: FastifyRequest) {
        const { session, access } = await authenticate(ctx, req);
        if (!access.superadmin && !access.perms.has('mail.use')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        return { access, pool: ctx.requirePool(), key: actorKey(access), name: actorName(access, session.username) };
    }

    async function requireBox(id: number, access: Access, min: number) {
        const pool = ctx.requirePool();
        const [r] = await pool.query<Row[]>('SELECT * FROM vp_mailboxes WHERE id = ?', [id]);
        if (!r[0]) throw new HttpError(404, 'Postfach nicht gefunden.');
        const b = toMailbox(r[0]);
        const level = boxLevel(b, (await loadBoxAccess(pool, [id])).get(id) ?? [], access);
        if (level < 1) throw new HttpError(404, 'Postfach nicht gefunden.');
        if (level < min) throw new HttpError(403, min >= BOX_LEVEL.manage ? 'Nur Verwalter dieses Postfachs dürfen das.' : 'In diesem Postfach darfst du nur lesen.');
        return { box: b, level };
    }

    async function requireThread(threadId: number, boxId: number) {
        const [r] = await ctx.requirePool().query<Row[]>(
            'SELECT t.*, p.unread, p.important, p.archived, p.muted, p.left_at, p.left_msg FROM vp_mail_threads t JOIN vp_mail_participants p ON p.thread_id = t.id AND p.mailbox_id = ? WHERE t.id = ?',
            [boxId, threadId],
        );
        if (!r[0]) throw new HttpError(404, 'Unterhaltung nicht gefunden.');
        return r[0];
    }

    /** Empfänger auflösen. Unbekannte Adressen → Fehler mit Namen. */
    async function resolveRecipients(list: string[]): Promise<Mailbox[]> {
        const pool = ctx.requirePool();
        await ensureFactionBoxes(pool);
        const out: Mailbox[] = [];
        for (const raw of [...new Set(list.map((s) => s.trim()).filter(Boolean))]) {
            let box: Mailbox | null = null;
            if (raw.startsWith('citizen:')) box = await personalBox(ctx, raw.slice(8));
            else {
                const [r] = await pool.query<Row[]>('SELECT * FROM vp_mailboxes WHERE address = ?', [raw.toLowerCase()]);
                box = r[0] ? toMailbox(r[0]) : null;
            }
            if (!box) throw new HttpError(400, `Empfänger „${raw}“ gibt es nicht.`);
            if (box.disabled) throw new HttpError(400, `Das Postfach „${box.label}“ ist deaktiviert.`);
            if (!out.some((b) => b.id === box!.id)) out.push(box);
        }
        return out;
    }

    async function blockedBy(recipientIds: number[], senderId: number) {
        if (!recipientIds.length) return new Set<number>();
        const [r] = await ctx.requirePool().query<Row[]>('SELECT mailbox_id FROM vp_mail_blocks WHERE blocked_id = ? AND mailbox_id IN (?)', [senderId, recipientIds]);
        return new Set(r.map((x) => Number(x.mailbox_id)));
    }

    /** Dokumente als Anhang: nur solche, die der Absender selbst sehen darf. */
    async function checkAttachments(access: Access, ids: number[]) {
        if (!ids.length) return [];
        const a = accessSql(access, 'd');
        const [rows] = await ctx.requirePool().query<Row[]>(`SELECT d.id, d.title FROM vp_documents d WHERE d.id IN (?) AND d.deleted_at IS NULL AND ${a.sql}`, [ids, ...a.params]);
        if (rows.length !== new Set(ids).size) throw new HttpError(400, 'Mindestens ein Dokument gibt es nicht oder du darfst es nicht sehen.');
        return rows.map((r) => ({ id: Number(r.id), title: String(r.title) }));
    }

    /** Neue Nachricht zustellen: ungelesen markieren, aus dem Archiv holen, Inhaber benachrichtigen. */
    async function deliver(threadId: number, subject: string, from: Mailbox, authorName: string, preview: string) {
        const pool = ctx.requirePool();
        await pool.query('UPDATE vp_mail_participants SET unread = 1, archived = 0 WHERE thread_id = ? AND mailbox_id <> ? AND left_at IS NULL', [threadId, from.id]);
        await pool.query('UPDATE vp_mail_participants SET unread = 0 WHERE thread_id = ? AND mailbox_id = ?', [threadId, from.id]);
        await pool.query('UPDATE vp_mail_threads SET last_message_at = UTC_TIMESTAMP() WHERE id = ?', [threadId]);
        const [ps] = await pool.query<Row[]>(
            "SELECT m.identifier FROM vp_mail_participants p JOIN vp_mailboxes m ON m.id = p.mailbox_id WHERE p.thread_id = ? AND p.mailbox_id <> ? AND p.left_at IS NULL AND p.muted = 0 AND m.kind = 'person'",
            [threadId, from.id],
        );
        for (const p of ps) {
            await notify(pool, String(p.identifier), 'mail.new', `Nachricht von ${authorName}`, `${subject}: ${preview.slice(0, 120)}`, `/mail?thread=${threadId}`);
            ctx.queueCommand({ identifier: String(p.identifier), type: 'notify', title: 'Neue Nachricht', text: `${authorName}: ${subject}` });
        }
    }

    async function addMessage(threadId: number, from: Mailbox, key: string, name: string, content: string, attachments: { id: number; title: string }[], system = false) {
        const author = from.kind === 'faction' ? `${name} (${from.label})` : name;
        const body = !system && from.signature ? `${content}\n\n-- \n${from.signature}` : content;
        await ctx.requirePool().query('INSERT INTO vp_mail_messages (thread_id, mailbox_id, author, author_name, content, attachments, system) VALUES (?, ?, ?, ?, ?, ?, ?)', [
            threadId,
            from.id,
            key,
            author,
            body,
            attachments.length ? JSON.stringify(attachments) : null,
            system,
        ]);
        return author;
    }

    // ---------------------------------------------------------------- Postfächer

    app.get('/api/mail/boxes', async (req) => {
        const { access, pool } = await auth(req);
        const boxes = await myBoxes(ctx, access);
        const ids = boxes.map((b) => b.id);
        const [c] = ids.length
            ? await pool.query<Row[]>('SELECT mailbox_id, SUM(unread) AS n FROM vp_mail_participants WHERE mailbox_id IN (?) AND archived = 0 AND left_at IS NULL GROUP BY mailbox_id', [ids])
            : [[] as Row[]];
        return {
            boxes: boxes.map((b) => ({ ...b, unread: Number(c.find((x) => Number(x.mailbox_id) === b.id)?.n ?? 0) })),
            can: { broadcast: access.superadmin || access.perms.has('mail.faction_broadcast') },
        };
    });

    /** Gesamtzahl ungelesener Unterhaltungen (für die Navigation). */
    app.get('/api/mail/unread', async (req) => {
        const { access, pool } = await auth(req);
        const ids = (await myBoxes(ctx, access)).map((b) => b.id);
        if (!ids.length) return { unread: 0 };
        const [c] = await pool.query<Row[]>('SELECT COUNT(*) AS n FROM vp_mail_participants WHERE mailbox_id IN (?) AND unread = 1 AND archived = 0 AND left_at IS NULL', [ids]);
        return { unread: Number(c[0].n) };
    });

    app.get('/api/mail/recipients', async (req) => {
        const { pool } = await auth(req);
        const { q } = z.object({ q: z.string().trim().min(1).max(60) }).parse(req.query);
        await ensureFactionBoxes(pool);
        const [boxes] = await pool.query<Row[]>("SELECT * FROM vp_mailboxes WHERE disabled = 0 AND (address LIKE ? OR label LIKE ?) ORDER BY kind = 'faction' DESC, label LIMIT 10", [
            `%${q}%`,
            `%${q}%`,
        ]);
        const out = boxes.map((r) => ({ value: String(r.address), label: String(r.label), address: String(r.address), kind: r.kind }));
        // Personen, die noch kein Postfach haben, aus dem Framework vorschlagen
        if (ctx.adapter && out.length < 10) {
            const known = new Set(boxes.map((r) => r.identifier).filter(Boolean));
            for (const c of await ctx.adapter.searchCitizens(q, 10 - out.length)) {
                if (known.has(c.identifier)) continue;
                out.push({ value: `citizen:${c.identifier}`, label: `${c.firstname} ${c.lastname}`, address: '', kind: 'person' });
            }
        }
        return out;
    });

    app.put('/api/mail/boxes/:id', async (req) => {
        const { access, pool } = await auth(req);
        const { box } = await requireBox(Number((req.params as any).id), access, BOX_LEVEL.manage);
        const b = z
            .object({
                signature: z.string().max(1000).nullable().optional(),
                label: z.string().trim().min(1).max(120).optional(),
                disabled: z.boolean().optional(),
                access: z
                    .array(z.object({ kind: z.enum(['faction', 'citizen']), target: z.string().min(1).max(64), minGrade: z.number().int().min(0).default(0), level: z.number().int().min(0).max(3) }))
                    .max(50)
                    .optional(),
            })
            .parse(req.body);
        if (box.kind === 'person' && (b.label || b.disabled !== undefined)) throw new HttpError(400, 'Name und Status persönlicher Postfächer werden automatisch gepflegt.');
        await pool.query('UPDATE vp_mailboxes SET signature = ?, label = ?, disabled = ? WHERE id = ?', [
            b.signature !== undefined ? b.signature || null : box.signature,
            b.label ?? box.label,
            b.disabled ?? box.disabled,
            box.id,
        ]);
        if (b.access) {
            await pool.query('DELETE FROM vp_mailbox_access WHERE mailbox_id = ?', [box.id]);
            const rows = b.access.map((e) => [box.id, e.kind, e.target, e.kind === 'faction' ? e.minGrade : 0, e.level]);
            if (rows.length) await pool.query('INSERT INTO vp_mailbox_access (mailbox_id, kind, target, min_grade, level) VALUES ?', [rows]);
        }
        return { ok: true };
    });

    app.get('/api/mail/boxes/:id/settings', async (req) => {
        const { access, pool } = await auth(req);
        const { box, level } = await requireBox(Number((req.params as any).id), access, BOX_LEVEL.read);
        const [t] = await pool.query<Row[]>('SELECT id, title, content FROM vp_mail_templates WHERE mailbox_id = ? ORDER BY title', [box.id]);
        const [bl] = await pool.query<Row[]>('SELECT m.id, m.address, m.label FROM vp_mail_blocks b JOIN vp_mailboxes m ON m.id = b.blocked_id WHERE b.mailbox_id = ?', [box.id]);
        const acc = level >= BOX_LEVEL.manage ? ((await loadBoxAccess(pool, [box.id])).get(box.id) ?? []) : undefined;
        return { box: { ...box, level }, templates: t.map((x) => ({ id: Number(x.id), title: x.title, content: x.content })), blocked: bl.map((x) => ({ id: Number(x.id), address: x.address, label: x.label })), access: acc };
    });

    app.post('/api/mail/boxes/:id/templates', async (req) => {
        const { access, pool } = await auth(req);
        const { box } = await requireBox(Number((req.params as any).id), access, BOX_LEVEL.manage);
        const b = z.object({ id: z.number().int().optional(), title: z.string().trim().min(1).max(100), content: z.string().min(1).max(20000) }).parse(req.body);
        if (b.id) await pool.query('UPDATE vp_mail_templates SET title = ?, content = ? WHERE id = ? AND mailbox_id = ?', [b.title, b.content, b.id, box.id]);
        else await pool.query('INSERT INTO vp_mail_templates (mailbox_id, title, content) VALUES (?, ?, ?)', [box.id, b.title, b.content]);
        return { ok: true };
    });

    app.delete('/api/mail/boxes/:id/templates/:tid', async (req) => {
        const { access, pool } = await auth(req);
        const { box } = await requireBox(Number((req.params as any).id), access, BOX_LEVEL.manage);
        await pool.query('DELETE FROM vp_mail_templates WHERE id = ? AND mailbox_id = ?', [Number((req.params as any).tid), box.id]);
        return { ok: true };
    });

    app.post('/api/mail/boxes/:id/block', async (req) => {
        const { access, pool } = await auth(req);
        const { box } = await requireBox(Number((req.params as any).id), access, BOX_LEVEL.manage);
        const b = z.object({ address: z.string().min(1).max(80), block: z.boolean() }).parse(req.body);
        const [r] = await pool.query<Row[]>('SELECT id FROM vp_mailboxes WHERE address = ?', [b.address]);
        if (!r[0]) throw new HttpError(404, 'Postfach nicht gefunden.');
        if (Number(r[0].id) === box.id) throw new HttpError(400, 'Du kannst dich nicht selbst blockieren.');
        if (b.block) await pool.query('INSERT IGNORE INTO vp_mail_blocks (mailbox_id, blocked_id) VALUES (?, ?)', [box.id, r[0].id]);
        else await pool.query('DELETE FROM vp_mail_blocks WHERE mailbox_id = ? AND blocked_id = ?', [box.id, r[0].id]);
        return { ok: true };
    });

    // ---------------------------------------------------------------- Unterhaltungen

    app.get('/api/mail/threads', async (req) => {
        const { access, pool } = await auth(req);
        const q = z
            .object({ box: z.coerce.number().int(), folder: z.enum(['inbox', 'unread', 'important', 'archived']).default('inbox'), q: z.string().max(100).optional(), page: z.coerce.number().int().min(0).default(0) })
            .parse(req.query);
        const { box } = await requireBox(q.box, access, BOX_LEVEL.read);
        const where = ['p.mailbox_id = ?'];
        const params: unknown[] = [box.id];
        if (q.folder === 'archived') where.push('p.archived = 1');
        else if (q.folder !== 'important') where.push('p.archived = 0'); // Wichtige auch aus dem Archiv zeigen
        if (q.folder === 'unread') where.push('p.unread = 1');
        if (q.folder === 'important') where.push('p.important = 1');
        if (q.q) {
            where.push('(t.subject LIKE ? OR EXISTS (SELECT 1 FROM vp_mail_messages mm WHERE mm.thread_id = t.id AND mm.deleted_at IS NULL AND mm.content LIKE ?))');
            params.push(`%${q.q}%`, `%${q.q}%`);
        }
        const [cnt] = await pool.query<Row[]>(`SELECT COUNT(*) AS n FROM vp_mail_threads t JOIN vp_mail_participants p ON p.thread_id = t.id WHERE ${where.join(' AND ')}`, params);
        const [rows] = await pool.query<Row[]>(
            `SELECT t.*, p.unread, p.important, p.archived, p.muted, p.left_at,
               (SELECT mm.author_name FROM vp_mail_messages mm WHERE mm.thread_id = t.id ORDER BY mm.id DESC LIMIT 1) AS last_author,
               (SELECT LEFT(mm.content, 140) FROM vp_mail_messages mm WHERE mm.thread_id = t.id AND mm.deleted_at IS NULL ORDER BY mm.id DESC LIMIT 1) AS preview,
               (SELECT COUNT(*) FROM vp_mail_messages mm WHERE mm.thread_id = t.id) AS messages
             FROM vp_mail_threads t JOIN vp_mail_participants p ON p.thread_id = t.id WHERE ${where.join(' AND ')}
             ORDER BY t.last_message_at DESC LIMIT ${PAGE} OFFSET ${q.page * PAGE}`,
            params,
        );
        const ids = rows.map((r) => Number(r.id));
        const [parts] = ids.length
            ? await pool.query<Row[]>('SELECT p.thread_id, m.id, m.label, m.address FROM vp_mail_participants p JOIN vp_mailboxes m ON m.id = p.mailbox_id WHERE p.thread_id IN (?) AND p.left_at IS NULL', [ids])
            : [[] as Row[]];
        return {
            total: Number(cnt[0].n),
            items: rows.map((r) => ({
                id: Number(r.id),
                subject: r.subject,
                lastMessageAt: r.last_message_at,
                lastAuthor: r.last_author,
                preview: r.preview,
                messages: Number(r.messages),
                unread: !!r.unread,
                important: !!r.important,
                archived: !!r.archived,
                muted: !!r.muted,
                broadcast: !!r.broadcast,
                left: !!r.left_at,
                participants: parts.filter((p) => Number(p.thread_id) === Number(r.id) && Number(p.id) !== box.id).map((p) => p.label),
            })),
        };
    });

    app.get('/api/mail/threads/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        const { box: boxId } = z.object({ box: z.coerce.number().int() }).parse(req.query);
        const { box, level } = await requireBox(boxId, access, BOX_LEVEL.read);
        const t = await requireThread(Number((req.params as any).id), box.id);
        // Nachrichten nach dem Austritt sieht man nicht mehr
        const [msgs] = await pool.query<Row[]>(`SELECT * FROM vp_mail_messages WHERE thread_id = ? ${t.left_at ? 'AND id <= ?' : ''} ORDER BY id`, t.left_at ? [t.id, Number(t.left_msg ?? 0)] : [t.id]);
        const [parts] = await pool.query<Row[]>('SELECT m.id, m.label, m.address, m.kind, p.left_at FROM vp_mail_participants p JOIN vp_mailboxes m ON m.id = p.mailbox_id WHERE p.thread_id = ? ORDER BY p.added_at', [t.id]);
        // Anhänge: Titel nur, wenn der Leser das Dokument sehen darf
        const docIds = [...new Set(msgs.flatMap((m) => ((typeof m.attachments === 'string' ? JSON.parse(m.attachments) : m.attachments) ?? []).map((a: any) => Number(a.id))))];
        let visible = new Set<number>();
        if (docIds.length) {
            const a = accessSql(access, 'd');
            const [v] = await pool.query<Row[]>(`SELECT d.id FROM vp_documents d WHERE d.id IN (?) AND d.deleted_at IS NULL AND ${a.sql}`, [docIds, ...a.params]);
            visible = new Set(v.map((x) => Number(x.id)));
        }
        if (t.unread) await pool.query('UPDATE vp_mail_participants SET unread = 0 WHERE thread_id = ? AND mailbox_id = ?', [t.id, box.id]);
        const manage = level >= BOX_LEVEL.manage;
        return {
            id: Number(t.id),
            subject: t.subject,
            broadcast: !!t.broadcast,
            important: !!t.important,
            archived: !!t.archived,
            muted: !!t.muted,
            left: !!t.left_at,
            participants: parts.map((p) => ({ id: Number(p.id), label: p.label, address: p.address, kind: p.kind, left: !!p.left_at })),
            messages: msgs.map((m) => ({
                id: Number(m.id),
                mailboxId: Number(m.mailbox_id),
                authorName: m.author_name,
                content: m.deleted_at ? null : m.content,
                deleted: !!m.deleted_at,
                system: !!m.system,
                createdAt: m.created_at,
                attachments: ((typeof m.attachments === 'string' ? JSON.parse(m.attachments) : m.attachments) ?? []).map((a: any) => ({
                    id: Number(a.id),
                    title: visible.has(Number(a.id)) ? a.title : null,
                    visible: visible.has(Number(a.id)),
                })),
                canDelete: !m.deleted_at && !m.system && (m.author === key || (manage && Number(m.mailbox_id) === box.id)),
            })),
            can: {
                reply: level >= BOX_LEVEL.write && !t.left_at && (!t.broadcast || Number(t.creator_mailbox) === box.id),
                addPeople: level >= BOX_LEVEL.write && !t.left_at && !t.broadcast,
            },
        };
    });

    const msgSchema = {
        content: z.string().trim().min(1, 'Die Nachricht ist leer.').max(20000),
        attachments: z.array(z.number().int()).max(10).default([]),
    };

    app.post('/api/mail/threads', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const b = z
            .object({
                box: z.number().int(),
                subject: z.string().trim().min(1, 'Bitte einen Betreff angeben.').max(200),
                recipients: z.array(z.string().max(80)).max(50).default([]),
                broadcast: z.boolean().default(false),
                ...msgSchema,
            })
            .parse(req.body);
        const { box } = await requireBox(b.box, access, BOX_LEVEL.write);
        let recipients: Mailbox[];
        if (b.broadcast) {
            if (!access.superadmin && !access.perms.has('mail.faction_broadcast')) throw new HttpError(403, 'Rundschreiben darf nur die Leitung verschicken.');
            const fid = box.factionId ?? access.faction?.id;
            if (!fid) throw new HttpError(400, 'Rundschreiben gehen nur an eine Fraktion.');
            const [m] = await pool.query<Row[]>('SELECT identifier FROM vp_members WHERE faction_id = ? AND left_at IS NULL', [fid]);
            recipients = [];
            for (const r of m) {
                const pb = await personalBox(ctx, String(r.identifier));
                if (pb && pb.id !== box.id) recipients.push(pb);
            }
            if (!recipients.length) throw new HttpError(400, 'Die Fraktion hat keine Mitglieder.');
        } else {
            recipients = (await resolveRecipients(b.recipients)).filter((r) => r.id !== box.id);
            if (!recipients.length) throw new HttpError(400, 'Bitte mindestens einen Empfänger angeben.');
        }
        const attachments = await checkAttachments(access, b.attachments);
        const blocked = await blockedBy(recipients.map((r) => r.id), box.id);
        const [res] = await pool.query<any>('INSERT INTO vp_mail_threads (subject, creator_mailbox, broadcast) VALUES (?, ?, ?)', [b.subject, box.id, b.broadcast]);
        const id = Number(res.insertId);
        const rows = [[id, box.id, 0], ...recipients.filter((r) => !blocked.has(r.id)).map((r) => [id, r.id, 1])];
        await pool.query('INSERT INTO vp_mail_participants (thread_id, mailbox_id, unread) VALUES ?', [rows]);
        const author = await addMessage(id, box, key, name, b.content, attachments);
        await deliver(id, b.subject, box, author, b.content);
        return { id, delivered: rows.length - 1 };
    });

    app.post('/api/mail/threads/:id/messages', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const b = z.object({ box: z.number().int(), add: z.array(z.string().max(80)).max(20).default([]), ...msgSchema }).parse(req.body);
        const { box } = await requireBox(b.box, access, BOX_LEVEL.write);
        const t = await requireThread(Number((req.params as any).id), box.id);
        if (t.left_at) throw new HttpError(400, 'Du hast die Unterhaltung verlassen.');
        if (t.broadcast && Number(t.creator_mailbox) !== box.id) throw new HttpError(400, 'Auf Rundschreiben kann man nicht allen antworten. Schreib dem Absender direkt.');
        const attachments = await checkAttachments(access, b.attachments);
        if (b.add.length) {
            if (t.broadcast) throw new HttpError(400, 'Zu Rundschreiben kann man niemanden hinzufügen.');
            const add = await resolveRecipients(b.add);
            const blocked = await blockedBy(add.map((r) => r.id), box.id);
            const names: string[] = [];
            for (const r of add) {
                if (blocked.has(r.id)) continue;
                const [res] = await pool.query<any>('INSERT INTO vp_mail_participants (thread_id, mailbox_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE left_at = NULL, left_msg = NULL', [t.id, r.id]);
                if (res.affectedRows) names.push(r.label);
            }
            if (names.length) await addMessage(Number(t.id), box, key, name, `${name} hat ${names.join(', ')} hinzugefügt.`, [], true);
        }
        const author = await addMessage(Number(t.id), box, key, name, b.content, attachments);
        await deliver(Number(t.id), String(t.subject), box, author, b.content);
        return { ok: true };
    });

    app.patch('/api/mail/threads/:id', async (req) => {
        const { access, pool } = await auth(req);
        const b = z.object({ box: z.number().int(), unread: z.boolean().optional(), important: z.boolean().optional(), archived: z.boolean().optional(), muted: z.boolean().optional() }).parse(req.body);
        const { box } = await requireBox(b.box, access, BOX_LEVEL.read);
        const t = await requireThread(Number((req.params as any).id), box.id);
        await pool.query('UPDATE vp_mail_participants SET unread = ?, important = ?, archived = ?, muted = ? WHERE thread_id = ? AND mailbox_id = ?', [
            b.unread ?? !!t.unread,
            b.important ?? !!t.important,
            b.archived ?? !!t.archived,
            b.muted ?? !!t.muted,
            t.id,
            box.id,
        ]);
        return { ok: true };
    });

    app.post('/api/mail/threads/:id/leave', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const { box: boxId } = z.object({ box: z.number().int() }).parse(req.body);
        const { box } = await requireBox(boxId, access, BOX_LEVEL.write);
        const t = await requireThread(Number((req.params as any).id), box.id);
        if (t.left_at) return { ok: true };
        await addMessage(Number(t.id), box, key, name, `${box.label} hat die Unterhaltung verlassen.`, [], true);
        await pool.query('UPDATE vp_mail_participants SET left_at = UTC_TIMESTAMP(), left_msg = (SELECT MAX(id) FROM vp_mail_messages WHERE thread_id = ?), archived = 1, unread = 0 WHERE thread_id = ? AND mailbox_id = ?', [t.id, t.id, box.id]);
        return { ok: true };
    });

    /** Eigene Nachricht zurückziehen (Verwalter des Postfachs: jede Nachricht aus diesem Postfach). */
    app.delete('/api/mail/messages/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        const [r] = await pool.query<Row[]>('SELECT * FROM vp_mail_messages WHERE id = ? AND deleted_at IS NULL', [Number((req.params as any).id)]);
        if (!r[0]) throw new HttpError(404, 'Nachricht nicht gefunden.');
        let level = 0;
        if (r[0].author !== key) {
            const id = Number(r[0].mailbox_id);
            const [b] = await pool.query<Row[]>('SELECT * FROM vp_mailboxes WHERE id = ?', [id]);
            if (b[0]) level = boxLevel(toMailbox(b[0]), (await loadBoxAccess(pool, [id])).get(id) ?? [], access);
        }
        if (r[0].author !== key && level < BOX_LEVEL.manage) throw new HttpError(403, 'Du kannst nur deine eigenen Nachrichten löschen.');
        if (r[0].system) throw new HttpError(400, 'Hinweise können nicht gelöscht werden.');
        await pool.query('UPDATE vp_mail_messages SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [r[0].id]);
        return { ok: true };
    });
}
