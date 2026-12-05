import type { FastifyInstance, FastifyRequest } from 'fastify';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dataDir } from '../config.js';
import { z } from 'zod';
import { actorKey, actorName, requirePerm, type Access } from '../core/access.js';
import { audit } from '../core/audit.js';
import { authenticate } from '../core/auth.js';
import { logCitizenActivity } from '../core/citizenfile.js';
import { LEVEL, logActivity, saveEntries, type AccessEntry } from '../core/documents.js';
import { lineValues, parsePenalty, totals, type CalcLine, type PenaltyVariant } from '../core/laws.js';
import { getLawSyncSettings, lastLawSync, runLawSync, setLawSyncSettings } from '../core/lawsync.js';
import { HttpError, type AppContext } from '../context.js';
import type { Pool, Row } from '../db/pool.js';

/**
 * Gesetzbuch: Gesetze lesen und durchsuchen, Strafenrechner, Ergebnis als Akteneintrag oder Dokument speichern.
 * Gesetzbücher sind global (wie bei FiveNet), Lesen braucht „laws.view“, Bearbeiten „laws.manage“.
 * Beim ersten Aufruf werden die Gesetze von Vantage City übernommen (server/data/vantage-city-laws.json).
 */

const TAGS = ['V', 'C', 'G', 'OWi', 'STR'] as const;

function json<T>(v: unknown, fallback: T): T {
    if (v == null) return fallback;
    return (typeof v === 'string' ? JSON.parse(v) : v) as T;
}

let seeding: Promise<void> | null = null;

/** Gesetze aus der mitgelieferten Datei übernehmen, wenn die Tabelle noch leer ist (einmalig). */
export async function ensureLaws(pool: Pool) {
    const [c] = await pool.query<Row[]>('SELECT COUNT(*) AS n FROM vp_law_books');
    if (Number(c[0].n) > 0) return;
    seeding ??= (async () => {
        const file = resolve(dataDir(), 'vantage-city-laws.json');
        const data = JSON.parse(readFileSync(file, 'utf8')) as any[];
        const conn = await pool.getConnection();
        try {
            await conn.beginTransaction();
            const [again] = await conn.query<Row[]>('SELECT COUNT(*) AS n FROM vp_law_books FOR UPDATE');
            if (Number(again[0].n) === 0) {
                let bi = 0;
                for (const b of data) {
                    const [res] = await conn.query<any>(
                        'INSERT INTO vp_law_books (slug, short, title, subtitle, description, category, authority, version, source, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                        [b.id, b.short, b.title, b.subtitle ?? null, b.desc ?? null, b.category === 'verordnung' ? 'verordnung' : 'gesetz', b.authority ?? null, b.version ?? null, 'vantage-city', bi++ * 10],
                    );
                    const rows: unknown[][] = [];
                    let pi = 0;
                    for (const ch of b.chapters)
                        for (const p of ch.paragraphs)
                            rows.push([
                                res.insertId,
                                ch.part ?? null,
                                ch.title ?? null,
                                String(p.num),
                                String(p.title),
                                JSON.stringify((p.tags ?? []).filter((t: string) => (TAGS as readonly string[]).includes(t))),
                                String(p.text ?? ''),
                                p.penalty || null,
                                p.consequences || null,
                                p.note || null,
                                p.refs?.length ? JSON.stringify(p.refs) : null,
                                pi++ * 10,
                                'Import',
                            ]);
                    for (let i = 0; i < rows.length; i += 200)
                        await conn.query('INSERT INTO vp_laws (book_id, part, chapter, num, title, tags, text, penalty, consequences, note, refs, sort_order, updated_by) VALUES ?', [rows.slice(i, i + 200)]);
                }
            }
            await conn.commit();
        } catch (e) {
            await conn.rollback();
            throw e;
        } finally {
            conn.release();
            seeding = null;
        }
    })();
    await seeding;
}

interface LawRow {
    id: number;
    bookId: number;
    part: string | null;
    chapter: string | null;
    num: string;
    title: string;
    tags: string[];
    text: string;
    penalty: string | null;
    consequences: string | null;
    note: string | null;
    refs: string[];
    variants: PenaltyVariant[];
}

function toLaw(r: Row): LawRow {
    const tags = json<string[]>(r.tags, []);
    return {
        id: Number(r.id),
        bookId: Number(r.book_id),
        part: r.part ?? null,
        chapter: r.chapter ?? null,
        num: String(r.num),
        title: String(r.title),
        tags,
        text: String(r.text),
        penalty: r.penalty ?? null,
        consequences: r.consequences ?? null,
        note: r.note ?? null,
        refs: json<string[]>(r.refs, []),
        variants: parsePenalty(r.penalty, tags),
    };
}

function toBook(r: Row) {
    return {
        id: Number(r.id),
        slug: String(r.slug),
        short: String(r.short),
        title: String(r.title),
        subtitle: r.subtitle ?? null,
        description: r.description ?? null,
        category: r.category,
        authority: r.authority ?? null,
        version: r.version ?? null,
        laws: r.laws != null ? Number(r.laws) : undefined,
        calculable: r.calculable != null ? Number(r.calculable) : undefined,
    };
}

const money = (n: number) => `$ ${n.toLocaleString('de-DE')}`;

export function lawRoutes(app: FastifyInstance, ctx: AppContext) {
    async function auth(req: FastifyRequest) {
        const { session, access } = await authenticate(ctx, req);
        if (!access.superadmin && !access.perms.has('laws.view')) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const pool = ctx.requirePool();
        await ensureLaws(pool);
        return { access, pool, key: actorKey(access), name: actorName(access, session.username) };
    }
    const canManage = (a: Access) => a.superadmin || a.perms.has('laws.manage');

    // ---------------------------------------------------------------- Lesen

    app.get('/api/laws/books', async (req) => {
        const { access, pool } = await auth(req);
        const [rows] = await pool.query<Row[]>(
            `SELECT b.*, (SELECT COUNT(*) FROM vp_laws l WHERE l.book_id = b.id AND l.deleted_at IS NULL) AS laws
             FROM vp_law_books b WHERE b.deleted_at IS NULL ORDER BY b.sort_order, b.id`,
        );
        // Anzahl Vorschriften mit Strafmaß (für den Rechner)
        const [pen] = await pool.query<Row[]>('SELECT book_id, penalty, tags FROM vp_laws WHERE deleted_at IS NULL AND penalty IS NOT NULL');
        const calc = new Map<number, number>();
        for (const p of pen) if (parsePenalty(p.penalty, json(p.tags, [])).length) calc.set(Number(p.book_id), (calc.get(Number(p.book_id)) ?? 0) + 1);
        return { books: rows.map((r) => ({ ...toBook(r), calculable: calc.get(Number(r.id)) ?? 0 })), can: { manage: canManage(access) } };
    });

    app.get('/api/laws/books/:slug', async (req) => {
        const { access, pool } = await auth(req);
        const p = req.params as { slug: string };
        const [b] = await pool.query<Row[]>('SELECT * FROM vp_law_books WHERE (slug = ? OR id = ?) AND deleted_at IS NULL', [p.slug, Number(p.slug) || 0]);
        if (!b[0]) throw new HttpError(404, 'Gesetzbuch nicht gefunden.');
        const [laws] = await pool.query<Row[]>('SELECT * FROM vp_laws WHERE book_id = ? AND deleted_at IS NULL ORDER BY sort_order, id', [b[0].id]);
        return { book: toBook(b[0]), laws: laws.map(toLaw), can: { manage: canManage(access) } };
    });

    app.get('/api/laws/search', async (req) => {
        const { pool } = await auth(req);
        const q = z.object({ q: z.string().trim().min(1).max(100), book: z.coerce.number().int().optional(), calc: z.coerce.boolean().optional() }).parse(req.query);
        // „§ 223“, „223 StGB“, „StGB 223“ → Paragraph direkt
        const m = q.q.match(/^(?:§+\s*)?(\d+[a-z]?)(?:\s+([A-Za-zÄÖÜäöü]+))?$/) ?? q.q.match(/^([A-Za-zÄÖÜäöü]+)\s+(?:§+\s*)?(\d+[a-z]?)$/);
        const where = ['l.deleted_at IS NULL', 'b.deleted_at IS NULL'];
        const params: unknown[] = [];
        if (q.book) {
            where.push('l.book_id = ?');
            params.push(q.book);
        }
        let order = 'b.sort_order, l.sort_order';
        if (m) {
            const num = /^\d/.test(m[1]) ? m[1] : m[2];
            const short = /^\d/.test(m[1]) ? m[2] : m[1];
            where.push('l.num = ?');
            params.push(num);
            if (short) {
                where.push('b.short = ?');
                params.push(short);
            }
        } else {
            const like = `%${q.q}%`;
            where.push('(l.title LIKE ? OR l.text LIKE ? OR l.penalty LIKE ? OR l.chapter LIKE ?)');
            params.push(like, like, like, like);
            order = `(l.title LIKE ${pool.escape(like)}) DESC, b.sort_order, l.sort_order`;
        }
        const [rows] = await pool.query<Row[]>(
            `SELECT l.*, b.short, b.slug FROM vp_laws l JOIN vp_law_books b ON b.id = l.book_id WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 80`,
            params,
        );
        let out = rows.map((r) => ({ ...toLaw(r), book: { short: r.short, slug: r.slug } }));
        if (q.calc) out = out.filter((l) => l.variants.length);
        return out.slice(0, 50);
    });

    // ---------------------------------------------------------------- Bearbeiten

    const bookSchema = z.object({
        short: z.string().trim().min(1).max(20),
        title: z.string().trim().min(1).max(160),
        subtitle: z.string().trim().max(255).nullable().optional(),
        description: z.string().max(5000).nullable().optional(),
        category: z.enum(['gesetz', 'verordnung']).default('gesetz'),
        authority: z.string().trim().max(160).nullable().optional(),
        version: z.string().trim().max(60).nullable().optional(),
    });

    function slugify(s: string) {
        return (
            s
                .toLowerCase()
                .replace(/ä/g, 'ae')
                .replace(/ö/g, 'oe')
                .replace(/ü/g, 'ue')
                .replace(/ß/g, 'ss')
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-+|-+$/g, '')
                .slice(0, 36) || 'gesetz'
        );
    }

    app.post('/api/laws/books', async (req) => {
        const { access, pool, key } = await auth(req);
        if (!canManage(access)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const b = bookSchema.parse(req.body);
        let slug = slugify(b.short);
        for (let i = 2; ; i++) {
            const [x] = await pool.query<Row[]>('SELECT 1 FROM vp_law_books WHERE slug = ?', [slug]);
            if (!x.length) break;
            slug = `${slugify(b.short)}-${i}`;
        }
        const [mx] = await pool.query<Row[]>('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM vp_law_books');
        const [res] = await pool.query<any>('INSERT INTO vp_law_books (slug, short, title, subtitle, description, category, authority, version, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
            slug,
            b.short,
            b.title,
            b.subtitle ?? null,
            b.description ?? null,
            b.category,
            b.authority ?? null,
            b.version ?? null,
            mx[0].n,
        ]);
        await audit(pool, { actor: key, actorType: 'user', action: 'law_book.created', targetType: 'law_book', targetId: res.insertId, data: { short: b.short } });
        return { id: Number(res.insertId), slug };
    });

    app.put('/api/laws/books/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        if (!canManage(access)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const id = Number((req.params as any).id);
        const b = bookSchema.parse(req.body);
        const [r] = await pool.query<any>(
            'UPDATE vp_law_books SET short = ?, title = ?, subtitle = ?, description = ?, category = ?, authority = ?, version = ?, updated_at = UTC_TIMESTAMP() WHERE id = ? AND deleted_at IS NULL',
            [b.short, b.title, b.subtitle ?? null, b.description ?? null, b.category, b.authority ?? null, b.version ?? null, id],
        );
        if (!r.affectedRows) throw new HttpError(404, 'Gesetzbuch nicht gefunden.');
        await audit(pool, { actor: key, actorType: 'user', action: 'law_book.updated', targetType: 'law_book', targetId: id, data: { short: b.short } });
        return { ok: true };
    });

    app.delete('/api/laws/books/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        if (!canManage(access)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const id = Number((req.params as any).id);
        await pool.query('UPDATE vp_law_books SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [id]);
        await audit(pool, { actor: key, actorType: 'user', action: 'law_book.deleted', targetType: 'law_book', targetId: id });
        return { ok: true };
    });

    const lawSchema = z.object({
        bookId: z.number().int(),
        part: z.string().trim().max(160).nullable().optional(),
        chapter: z.string().trim().max(160).nullable().optional(),
        num: z.string().trim().min(1, 'Bitte eine Paragraphennummer angeben.').max(30),
        title: z.string().trim().min(1, 'Bitte einen Titel angeben.').max(255),
        tags: z.array(z.enum(TAGS)).max(5).default([]),
        text: z.string().min(1, 'Der Gesetzestext fehlt.').max(100_000),
        penalty: z.string().max(20_000).nullable().optional(),
        consequences: z.string().max(5000).nullable().optional(),
        note: z.string().max(5000).nullable().optional(),
        afterId: z.number().int().nullable().optional(),
    });

    /** Vorschau der erkannten Rechenwerte beim Bearbeiten. */
    app.post('/api/laws/parse', async (req) => {
        await auth(req);
        const b = z.object({ penalty: z.string().max(20_000).nullable(), tags: z.array(z.string()).default([]) }).parse(req.body);
        return { variants: parsePenalty(b.penalty, b.tags) };
    });

    app.post('/api/laws', async (req) => {
        const { access, pool, key, name } = await auth(req);
        if (!canManage(access)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const b = lawSchema.parse(req.body);
        const [bk] = await pool.query<Row[]>('SELECT id FROM vp_law_books WHERE id = ? AND deleted_at IS NULL', [b.bookId]);
        if (!bk[0]) throw new HttpError(404, 'Gesetzbuch nicht gefunden.');
        // Einfügen nach einer bestimmten Vorschrift oder am Ende
        let sort: number;
        if (b.afterId) {
            const [a] = await pool.query<Row[]>('SELECT sort_order FROM vp_laws WHERE id = ? AND book_id = ?', [b.afterId, b.bookId]);
            if (!a[0]) throw new HttpError(400, 'Vorschrift für die Position nicht gefunden.');
            sort = Number(a[0].sort_order) + 1;
            await pool.query('UPDATE vp_laws SET sort_order = sort_order + 10 WHERE book_id = ? AND sort_order >= ?', [b.bookId, sort]);
        } else {
            const [mx] = await pool.query<Row[]>('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM vp_laws WHERE book_id = ?', [b.bookId]);
            sort = Number(mx[0].n);
        }
        const [res] = await pool.query<any>(
            'INSERT INTO vp_laws (book_id, part, chapter, num, title, tags, text, penalty, consequences, note, sort_order, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [b.bookId, b.part ?? null, b.chapter ?? null, b.num, b.title, JSON.stringify(b.tags), b.text, b.penalty || null, b.consequences || null, b.note || null, sort, name],
        );
        await audit(pool, { actor: key, actorType: 'user', action: 'law.created', targetType: 'law', targetId: res.insertId, data: { num: b.num, title: b.title } });
        return { id: Number(res.insertId) };
    });

    app.put('/api/laws/:id', async (req) => {
        const { access, pool, key, name } = await auth(req);
        if (!canManage(access)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const id = Number((req.params as any).id);
        const b = lawSchema.parse(req.body);
        const [before] = await pool.query<Row[]>('SELECT * FROM vp_laws WHERE id = ? AND deleted_at IS NULL', [id]);
        if (!before[0]) throw new HttpError(404, 'Vorschrift nicht gefunden.');
        await pool.query(
            'UPDATE vp_laws SET part = ?, chapter = ?, num = ?, title = ?, tags = ?, text = ?, penalty = ?, consequences = ?, note = ?, updated_by = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
            [b.part ?? null, b.chapter ?? null, b.num, b.title, JSON.stringify(b.tags), b.text, b.penalty || null, b.consequences || null, b.note || null, name, id],
        );
        const changed = ['num', 'title', 'text', 'penalty'].filter((k) => String(before[0][k] ?? '') !== String((b as any)[k] ?? ''));
        await audit(pool, { actor: key, actorType: 'user', action: 'law.updated', targetType: 'law', targetId: id, data: { num: b.num, changed, penaltyBefore: changed.includes('penalty') ? before[0].penalty : undefined } });
        return { ok: true };
    });

    app.delete('/api/laws/:id', async (req) => {
        const { access, pool, key } = await auth(req);
        if (!canManage(access)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const id = Number((req.params as any).id);
        await pool.query('UPDATE vp_laws SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [id]);
        await audit(pool, { actor: key, actorType: 'user', action: 'law.deleted', targetType: 'law', targetId: id });
        return { ok: true };
    });

    // ---------------------------------------------------------------- Strafenrechner

    const calcSchema = z.object({
        items: z
            .array(
                z.object({
                    lawId: z.number().int(),
                    variant: z.number().int().min(0).default(0),
                    count: z.number().int().min(1).max(99).default(1),
                    mode: z.enum(['jail', 'fine']).nullable().optional(),
                    jail: z.number().min(0).max(10_000).nullable().optional(),
                }),
            )
            .min(1, 'Bitte mindestens einen Verstoß auswählen.')
            .max(100),
        reduction: z.number().int().min(0).max(100).default(0),
    });

    /** Rechnet serverseitig mit den aktuellen Gesetzen (keine manipulierten Werte aus dem Browser). */
    async function compute(pool: Pool, input: z.infer<typeof calcSchema>) {
        const ids = [...new Set(input.items.map((i) => i.lawId))];
        const [rows] = await pool.query<Row[]>('SELECT l.*, b.short FROM vp_laws l JOIN vp_law_books b ON b.id = l.book_id WHERE l.id IN (?) AND l.deleted_at IS NULL', [ids]);
        const laws = new Map(rows.map((r) => [Number(r.id), { law: toLaw(r), short: String(r.short) }]));
        const lines: (CalcLine & { ref: string; title: string })[] = [];
        for (const it of input.items) {
            const x = laws.get(it.lawId);
            if (!x) throw new HttpError(400, `Vorschrift ${it.lawId} gibt es nicht (mehr).`);
            const v = x.law.variants[it.variant];
            if (!v) throw new HttpError(400, `§ ${x.law.num} ${x.short}: Diese Variante hat kein Strafmaß.`);
            const val = lineValues(v, { ...it, mode: it.mode ?? null, jail: it.jail ?? null });
            lines.push({ lawId: it.lawId, variant: it.variant, label: v.label, count: it.count, ...val, extra: v.extra, ref: `§ ${x.law.num} ${x.short}`, title: x.law.title });
        }
        return { lines, totals: totals(lines, input.reduction), reduction: input.reduction };
    }

    function summary(r: Awaited<ReturnType<typeof compute>>) {
        const t = r.totals;
        const parts: string[] = [];
        if (t.jail) parts.push(`${t.life ? 'lebenslang (' : ''}${t.jail} HE${t.life ? ')' : ''}`);
        if (t.fine) parts.push(money(t.fine));
        if (t.points) parts.push(`${t.points} Punkte`);
        return parts.join(' · ') || 'keine Strafe';
    }

    function markdown(r: Awaited<ReturnType<typeof compute>>, citizen: string | null) {
        const out = ['## Strafenberechnung', ''];
        if (citizen) out.push(`**Betroffene Person:** ${citizen}`, '');
        out.push('| Vorschrift | Anzahl | Haft | Geldstrafe | Punkte |', '|---|---:|---:|---:|---:|');
        for (const l of r.lines) {
            const name = `${l.ref} ${l.title}${l.label ? ` – ${l.label}` : ''}${l.mode === 'fine' ? ' (Geldstrafe statt Haft)' : ''}`;
            out.push(`| ${name.replace(/\|/g, '/')} | ${l.count} | ${l.jail ? `${l.jail * l.count} HE` : '–'} | ${l.fine ? money(l.fine * l.count) : '–'} | ${l.points ? l.points * l.count : '–'} |`);
        }
        const t = r.totals;
        out.push('');
        if (r.reduction) out.push(`Minderung: ${r.reduction} % (vorher ${t.rawJail} HE, ${money(t.rawFine)})`, '');
        out.push(`**Gesamt:** ${summary(r)}`);
        const extras = r.lines.filter((l) => l.extra).map((l) => `- ${l.ref}: ${l.extra}`);
        if (extras.length) out.push('', '**Nebenfolgen:**', ...extras);
        if (t.life) out.push('', '_Lebenslang wird mit 300 HE gerechnet._');
        return out.join('\n');
    }

    app.post('/api/laws/calculate', async (req) => {
        const { pool } = await auth(req);
        const r = await compute(pool, calcSchema.parse(req.body));
        return { ...r, summary: summary(r), markdown: markdown(r, null) };
    });

    /** Ergebnis speichern: in der Bürgerakte (Verlauf, optional Punkte) und/oder als Dokument-Entwurf. */
    app.post('/api/laws/calculate/save', async (req) => {
        const { access, pool, key, name } = await auth(req);
        const b = calcSchema
            .extend({
                citizen: z.string().min(1).max(64).nullable().optional(),
                addPoints: z.boolean().default(false),
                createDocument: z.boolean().default(false),
                note: z.string().trim().max(1000).nullable().optional(),
            })
            .parse(req.body);
        const r = await compute(pool, b);
        let citizenName: string | null = null;
        if (b.citizen) {
            requirePerm(access, 'citizens.view');
            const c = await ctx.requireAdapter().getCitizen(b.citizen);
            if (!c) throw new HttpError(404, 'Person nicht gefunden.');
            citizenName = `${c.firstname} ${c.lastname}`;
        }
        if (b.addPoints && !b.citizen) throw new HttpError(400, 'Für Punkte muss eine Person gewählt sein.');
        if (b.addPoints) requirePerm(access, 'citizens.edit');
        if (b.createDocument) requirePerm(access, 'documents.create');
        if (!b.citizen && !b.createDocument) throw new HttpError(400, 'Bitte eine Person wählen oder ein Dokument erstellen.');

        let documentId: number | null = null;
        const md = markdown(r, citizenName) + (b.note ? `\n\n**Anmerkung:** ${b.note}` : '');
        if (b.createDocument) {
            const title = `Strafenberechnung${citizenName ? ` – ${citizenName}` : ''} (${new Date().toLocaleDateString('de-DE')})`;
            const [res] = await pool.query<any>(
                `INSERT INTO vp_documents (faction_id, title, content, state, draft, creator, creator_name, creator_job, word_count) VALUES (?, ?, ?, '', 1, ?, ?, ?, ?)`,
                [access.faction?.id ?? null, title, md, key, name, access.faction?.job ?? null, md.split(/\s+/).filter(Boolean).length],
            );
            documentId = Number(res.insertId);
            const entries: AccessEntry[] = access.faction ? [{ kind: 'faction', target: access.faction.job, minGrade: 0, level: LEVEL.comment }] : [];
            await saveEntries(pool, documentId, entries);
            if (b.citizen) await pool.query('INSERT IGNORE INTO vp_doc_relations (document_id, kind, target, relation, added_by) VALUES (?, ?, ?, ?, ?)', [documentId, 'citizen', b.citizen, 'targets', key]);
            await logActivity(pool, documentId, 'created', key, name, { source: 'penalty_calculator' });
        }

        const [res] = await pool.query<any>(
            'INSERT INTO vp_penalty_calcs (citizen, citizen_name, document_id, faction_id, lines_json, reduction, jail, fine, points, creator, creator_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [
                b.citizen ?? null,
                citizenName,
                documentId,
                access.faction?.id ?? null,
                JSON.stringify(r.lines.map((l) => ({ lawId: l.lawId, variant: l.variant, ref: l.ref, title: l.title, label: l.label, count: l.count, mode: l.mode, jail: l.jail, fine: l.fine, points: l.points }))),
                r.reduction,
                r.totals.jail,
                r.totals.fine,
                r.totals.points,
                key,
                name,
            ],
        );

        if (b.citizen) {
            await logCitizenActivity(pool, {
                target: b.citizen,
                type: 'penalty',
                actor: key,
                actorName: name,
                factionId: access.faction?.id ?? null,
                reason: b.note ?? null,
                data: { calc: Number(res.insertId), summary: summary(r), laws: r.lines.map((l) => l.ref), document: documentId },
            });
            if (b.addPoints && r.totals.points) {
                const [p] = await pool.query<Row[]>('SELECT traffic_points FROM vp_citizen_props WHERE identifier = ?', [b.citizen]);
                const from = Number(p[0]?.traffic_points ?? 0);
                const to = Math.min(100, from + r.totals.points);
                await pool.query('INSERT INTO vp_citizen_props (identifier, traffic_points) VALUES (?, ?) ON DUPLICATE KEY UPDATE traffic_points = VALUES(traffic_points)', [b.citizen, to]);
                await logCitizenActivity(pool, { target: b.citizen, type: 'points', actor: key, actorName: name, reason: `Strafenrechner: ${r.lines.map((l) => l.ref).join(', ')}`, data: { from, to } });
            }
        }
        return { id: Number(res.insertId), documentId, summary: summary(r) };
    });

    /** Gespeicherte Berechnungen einer Person. */
    app.get('/api/citizens/:id/penalties', async (req) => {
        const { access, pool } = await auth(req);
        requirePerm(access, 'citizens.view');
        const [rows] = await pool.query<Row[]>(
            'SELECT * FROM vp_penalty_calcs WHERE citizen = ? AND (? OR faction_id IS NULL OR faction_id = ?) ORDER BY created_at DESC, id DESC LIMIT 100',
            [(req.params as any).id, access.superadmin, access.faction?.id ?? -1],
        );
        return rows.map((r) => ({
            id: Number(r.id),
            lines: json<any[]>(r.lines_json, []),
            reduction: Number(r.reduction),
            jail: Number(r.jail),
            fine: Number(r.fine),
            points: Number(r.points),
            documentId: r.document_id != null ? Number(r.document_id) : null,
            creatorName: r.creator_name,
            createdAt: r.created_at,
        }));
    });

    /** Häufigste Vorschriften (Statistik). */
    app.get('/api/laws/stats', async (req) => {
        const { access, pool } = await auth(req);
        const [rows] = await pool.query<Row[]>(
            'SELECT lines_json, jail, fine, created_at FROM vp_penalty_calcs WHERE (? OR faction_id = ?) AND created_at > UTC_TIMESTAMP() - INTERVAL 30 DAY',
            [access.superadmin, access.faction?.id ?? -1],
        );
        const top = new Map<string, { ref: string; title: string; n: number }>();
        let jail = 0;
        let fine = 0;
        for (const r of rows) {
            jail += Number(r.jail);
            fine += Number(r.fine);
            for (const l of json<any[]>(r.lines_json, [])) {
                const k = l.ref;
                const t = top.get(k) ?? { ref: l.ref, title: l.title, n: 0 };
                t.n += Number(l.count ?? 1);
                top.set(k, t);
            }
        }
        return { calculations: rows.length, jail, fine, top: [...top.values()].sort((a, b) => b.n - a.n).slice(0, 10) };
    });

    // ---------------------------------------------------------------- Abgleich mit der Gesetz-Website

    app.get('/api/laws/sync', async (req) => {
        const { access, pool } = await auth(req);
        if (!canManage(access)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        return { settings: await getLawSyncSettings(pool), last: await lastLawSync(pool) };
    });

    app.put('/api/laws/sync', async (req) => {
        const { access, pool, key } = await auth(req);
        if (!canManage(access)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const b = z
            .object({
                enabled: z.boolean(),
                url: z.string().trim().url('Bitte eine gültige Adresse angeben.').max(500).regex(/^https?:\/\//i, 'Adresse muss mit http:// oder https:// beginnen.'),
                intervalHours: z.number().min(1).max(168),
            })
            .parse(req.body);
        await setLawSyncSettings(pool, b);
        await audit(pool, { actor: key, actorType: 'user', action: 'laws.sync_settings', data: b });
        return { ok: true };
    });

    /** Jetzt abgleichen. */
    app.post('/api/laws/sync', async (req) => {
        const { access, pool, key, name } = await auth(req);
        if (!canManage(access)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const r = await runLawSync(pool, { key, name });
        if (!r.ok) throw new HttpError(502, r.error ?? 'Abgleich fehlgeschlagen.');
        return r;
    });
}
