import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorKey, actorName, type Access } from '../core/access.js';
import { audit } from '../core/audit.js';
import { authenticate } from '../core/auth.js';
import { HttpError, type AppContext } from '../context.js';
import type { Pool, Row } from '../db/pool.js';

/**
 * Wiki je Fraktion (wie FiveNet): Seitenbaum, Markdown, Versionen mit Wiederherstellen, Startseite,
 * Zugriff ab Rang, öffentliche Seiten für alle Fraktionen, Volltextsuche.
 *
 * Lesen: eigene Fraktion mit „wiki.view“ (ab Mindestrang), öffentliche Seiten anderer Fraktionen für alle Angemeldeten.
 * Schreiben: „wiki.edit“ in der eigenen Fraktion. Startseite, Zugriff, Löschen: „wiki.manage“.
 */

interface Ctx {
    access: Access;
    pool: Pool;
    key: string;
    name: string;
    /** Eigene Fraktion (bzw. die des Superusers); null bei Serveradmins ohne Fraktion. */
    factionId: number | null;
    grade: number;
}

const pageBody = z.object({
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(255).nullish(),
    content: z.string().max(500_000).default(''),
    parentId: z.number().int().positive().nullish(),
    public: z.boolean().optional(),
    minGrade: z.number().int().min(0).max(1000).nullish(),
    startpage: z.boolean().optional(),
    draft: z.boolean().optional(),
    sort: z.number().int().min(-10000).max(10000).optional(),
    note: z.string().trim().max(255).nullish(),
    /** Nur Serveradmins ohne Fraktion: Zielfraktion einer neuen Seite. */
    faction: z.number().int().positive().optional(),
});

function toPage(r: Row) {
    return {
        id: Number(r.id),
        factionId: Number(r.faction_id),
        parentId: r.parent_id != null ? Number(r.parent_id) : null,
        title: String(r.title),
        description: r.description ?? null,
        public: !!r.public,
        minGrade: r.min_grade != null ? Number(r.min_grade) : null,
        startpage: !!r.startpage,
        draft: !!r.draft,
        sort: Number(r.sort),
        creatorName: String(r.creator_name),
        updatedByName: r.updated_by_name ?? null,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
    };
}

export function wikiRoutes(app: FastifyInstance, ctx: AppContext) {
    async function auth(req: FastifyRequest): Promise<Ctx> {
        const { session, access } = await authenticate(ctx, req);
        const pool = ctx.requirePool();
        const factionId = access.faction?.id ?? null;
        const grade = access.superadmin && !access.faction ? Infinity : (access.rank?.grade ?? access.citizen?.jobGrade ?? -1);
        return { access, pool, key: actorKey(access), name: actorName(access, session.username), factionId, grade };
    }

    const has = (c: Ctx, perm: string) => c.access.superadmin || c.access.perms.has(perm);
    /** Darf die Seiten dieser Fraktion bearbeiten bzw. verwalten? */
    const mayEdit = (c: Ctx, factionId: number) => (c.access.superadmin && !c.factionId) || (c.factionId === factionId && has(c, 'wiki.edit'));
    const mayManage = (c: Ctx, factionId: number) => (c.access.superadmin && !c.factionId) || (c.factionId === factionId && has(c, 'wiki.manage'));

    /** Sichtbarkeit einer Seite für die Person. */
    function visible(c: Ctx, p: ReturnType<typeof toPage>) {
        if (c.access.superadmin && !c.factionId) return true;
        if (p.factionId === c.factionId && has(c, 'wiki.view')) {
            if (p.draft && !mayEdit(c, p.factionId)) return false;
            if (p.minGrade != null && c.grade < p.minGrade && !mayManage(c, p.factionId)) return false;
            return true;
        }
        return p.public && !p.draft;
    }

    /** SQL-Vorfilter (grob, die genaue Prüfung macht visible()). */
    function scope(c: Ctx): [string, unknown[]] {
        if (c.access.superadmin && !c.factionId) return ['p.deleted_at IS NULL', []];
        if (c.factionId && has(c, 'wiki.view')) return ['p.deleted_at IS NULL AND (p.faction_id = ? OR (p.public = 1 AND p.draft = 0))', [c.factionId]];
        return ['p.deleted_at IS NULL AND p.public = 1 AND p.draft = 0', []];
    }

    async function loadPage(c: Ctx, id: number) {
        const [r] = await c.pool.query<Row[]>('SELECT * FROM vp_wiki_pages WHERE id = ? AND deleted_at IS NULL', [id]);
        if (!r[0]) throw new HttpError(404, 'Seite nicht gefunden.');
        const p = toPage(r[0]);
        if (!visible(c, p)) throw new HttpError(403, 'Diese Seite ist für dich nicht freigegeben.');
        return { page: p, content: String(r[0].content) };
    }

    /** Elternseite prüfen: gleiche Fraktion, existiert, keine Schleife. */
    async function checkParent(c: Ctx, factionId: number, parentId: number | null | undefined, selfId?: number) {
        if (!parentId) return null;
        let cur: number | null = parentId;
        for (let i = 0; cur && i < 50; i++) {
            if (cur === selfId) throw new HttpError(400, 'Eine Seite kann nicht unter sich selbst liegen.');
            const [r]: [Row[], unknown] = await c.pool.query<Row[]>('SELECT faction_id, parent_id FROM vp_wiki_pages WHERE id = ? AND deleted_at IS NULL', [cur]);
            if (!r[0]) throw new HttpError(400, 'Übergeordnete Seite nicht gefunden.');
            if (Number(r[0].faction_id) !== factionId) throw new HttpError(400, 'Die übergeordnete Seite gehört zu einer anderen Fraktion.');
            cur = r[0].parent_id != null ? Number(r[0].parent_id) : null;
        }
        return parentId;
    }

    async function saveVersion(c: Ctx, pageId: number, title: string, description: string | null, content: string, note: string | null) {
        await c.pool.query('INSERT INTO vp_wiki_versions (page_id, title, description, content, author, author_name, note) VALUES (?, ?, ?, ?, ?, ?, ?)', [
            pageId,
            title,
            description,
            content,
            c.key,
            c.name,
            note,
        ]);
    }

    // ---- Übersicht: alle sichtbaren Seiten (ohne Inhalt) als Grundlage für den Baum
    app.get('/api/wiki', async (req) => {
        const c = await auth(req);
        const [w, args] = scope(c);
        const [rows] = await c.pool.query<Row[]>(
            `SELECT p.id, p.faction_id, p.parent_id, p.title, p.description, p.public, p.min_grade, p.startpage, p.draft, p.sort, p.creator_name, p.updated_by_name, p.created_at, p.updated_at
             FROM vp_wiki_pages p WHERE ${w} ORDER BY p.sort, p.title`,
            args,
        );
        const pages = rows.map(toPage).filter((p) => visible(c, p));
        const ids = [...new Set([...pages.map((p) => p.factionId), ...(c.factionId ? [c.factionId] : [])])];
        const [f] = ids.length
            ? await c.pool.query<Row[]>('SELECT id, label, short_label, color FROM vp_factions WHERE id IN (?) ORDER BY label', [ids])
            : [[] as Row[]];
        // Seiten, deren Elternseite nicht sichtbar ist, erscheinen auf oberster Ebene
        const visibleIds = new Set(pages.map((p) => p.id));
        for (const p of pages) if (p.parentId && !visibleIds.has(p.parentId)) p.parentId = null;
        return {
            ownFaction: c.factionId,
            factions: f.map((x) => ({ id: Number(x.id), label: String(x.label), short: x.short_label ?? null, color: String(x.color), own: Number(x.id) === c.factionId })),
            pages,
            can: { edit: c.factionId ? mayEdit(c, c.factionId) : c.access.superadmin, manage: c.factionId ? mayManage(c, c.factionId) : c.access.superadmin },
        };
    });

    // ---- Volltextsuche in Titel, Beschreibung und Inhalt
    app.get('/api/wiki/search', async (req) => {
        const c = await auth(req);
        const { q } = z.object({ q: z.string().trim().min(2).max(100) }).parse(req.query);
        const [w, args] = scope(c);
        const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
        const [rows] = await c.pool.query<Row[]>(
            `SELECT p.* FROM vp_wiki_pages p WHERE ${w} AND (p.title LIKE ? OR p.description LIKE ? OR p.content LIKE ?)
             ORDER BY (p.title LIKE ?) DESC, p.updated_at DESC LIMIT 60`,
            [...args, like, like, like, like],
        );
        const lower = q.toLowerCase();
        return rows
            .map((r) => ({ page: toPage(r), content: String(r.content) }))
            .filter((x) => visible(c, x.page))
            .slice(0, 30)
            .map(({ page, content }) => {
                const i = content.toLowerCase().indexOf(lower);
                const snippet = i < 0 ? content.slice(0, 160) : `${i > 60 ? '…' : ''}${content.slice(Math.max(0, i - 60), i + 100)}${i + 100 < content.length ? '…' : ''}`;
                return { ...page, snippet: snippet.replace(/[#*_>`|[\]]/g, '').replace(/\s+/g, ' ').trim() };
            });
    });

    // ---- Einzelne Seite mit Pfad und Unterseiten
    app.get('/api/wiki/pages/:id', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        const { page, content } = await loadPage(c, id);
        const path: { id: number; title: string }[] = [];
        let cur = page.parentId;
        for (let i = 0; cur && i < 20; i++) {
            const [r]: [Row[], unknown] = await c.pool.query<Row[]>('SELECT * FROM vp_wiki_pages WHERE id = ? AND deleted_at IS NULL', [cur]);
            if (!r[0] || !visible(c, toPage(r[0]))) break;
            path.unshift({ id: Number(r[0].id), title: String(r[0].title) });
            cur = r[0].parent_id != null ? Number(r[0].parent_id) : null;
        }
        const [ch] = await c.pool.query<Row[]>('SELECT * FROM vp_wiki_pages WHERE parent_id = ? AND deleted_at IS NULL ORDER BY sort, title', [id]);
        const [f] = await c.pool.query<Row[]>('SELECT id, label, color FROM vp_factions WHERE id = ?', [page.factionId]);
        const [v] = await c.pool.query<Row[]>('SELECT COUNT(*) AS n FROM vp_wiki_versions WHERE page_id = ?', [id]);
        return {
            ...page,
            content,
            faction: f[0] ? { id: Number(f[0].id), label: String(f[0].label), color: String(f[0].color) } : null,
            path,
            children: ch.map(toPage).filter((p) => visible(c, p)).map((p) => ({ id: p.id, title: p.title, description: p.description })),
            versions: Number(v[0].n),
            can: { edit: mayEdit(c, page.factionId), manage: mayManage(c, page.factionId) },
        };
    });

    // ---- Neue Seite
    app.post('/api/wiki/pages', async (req) => {
        const c = await auth(req);
        const b = pageBody.parse(req.body);
        const factionId = c.factionId ?? (c.access.superadmin ? b.faction : undefined);
        if (!factionId) throw new HttpError(c.access.superadmin ? 400 : 403, c.access.superadmin ? 'Bitte eine Fraktion wählen.' : 'Du bist in keiner Fraktion.');
        if (!mayEdit(c, factionId)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const manage = mayManage(c, factionId);
        if (!manage && (b.public || b.minGrade != null || b.startpage)) throw new HttpError(403, 'Zugriff und Startseite darf nur die Wiki-Verwaltung festlegen.');
        const parentId = await checkParent(c, factionId, b.parentId);
        if (b.startpage) await c.pool.query('UPDATE vp_wiki_pages SET startpage = 0 WHERE faction_id = ?', [factionId]);
        const [res] = await c.pool.query<any>(
            `INSERT INTO vp_wiki_pages (faction_id, parent_id, title, description, content, public, min_grade, startpage, draft, sort, creator, creator_name, updated_by_name)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [factionId, parentId, b.title, b.description || null, b.content, b.public ? 1 : 0, b.minGrade ?? null, b.startpage ? 1 : 0, b.draft ? 1 : 0, b.sort ?? 0, c.key, c.name, c.name],
        );
        await saveVersion(c, res.insertId, b.title, b.description || null, b.content, b.note || 'Erstellt');
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'wiki.page_created', targetType: 'wiki', targetId: res.insertId, factionId, data: { title: b.title } });
        return { id: Number(res.insertId) };
    });

    // ---- Seite speichern (jede Speicherung ist eine Version)
    app.put('/api/wiki/pages/:id', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        const { page, content } = await loadPage(c, id);
        if (!mayEdit(c, page.factionId)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const b = pageBody.parse(req.body);
        const manage = mayManage(c, page.factionId);
        const pub = manage && b.public !== undefined ? b.public : page.public;
        const minGrade = manage && b.minGrade !== undefined ? (b.minGrade ?? null) : page.minGrade;
        const start = manage && b.startpage !== undefined ? b.startpage : page.startpage;
        if (!manage && ((b.public !== undefined && b.public !== page.public) || (b.minGrade !== undefined && (b.minGrade ?? null) !== page.minGrade) || (b.startpage !== undefined && b.startpage !== page.startpage)))
            throw new HttpError(403, 'Zugriff und Startseite darf nur die Wiki-Verwaltung ändern.');
        const parentId = b.parentId !== undefined ? await checkParent(c, page.factionId, b.parentId, id) : page.parentId;
        if (start && !page.startpage) await c.pool.query('UPDATE vp_wiki_pages SET startpage = 0 WHERE faction_id = ?', [page.factionId]);
        await c.pool.query(
            'UPDATE vp_wiki_pages SET parent_id = ?, title = ?, description = ?, content = ?, public = ?, min_grade = ?, startpage = ?, draft = ?, sort = ?, updated_by_name = ? WHERE id = ?',
            [parentId, b.title, b.description || null, b.content, pub ? 1 : 0, minGrade, start ? 1 : 0, (b.draft ?? page.draft) ? 1 : 0, b.sort ?? page.sort, c.name, id],
        );
        const changed = b.title !== page.title || b.content !== content || (b.description || null) !== page.description;
        if (changed) await saveVersion(c, id, b.title, b.description || null, b.content, b.note || null);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'wiki.page_updated', targetType: 'wiki', targetId: id, factionId: page.factionId, data: { title: b.title } });
        return { ok: true };
    });

    // ---- Löschen (Unterseiten rücken eine Ebene nach oben)
    app.delete('/api/wiki/pages/:id', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        const { page } = await loadPage(c, id);
        if (!mayManage(c, page.factionId)) throw new HttpError(403, 'Seiten löschen darf nur die Wiki-Verwaltung.');
        await c.pool.query('UPDATE vp_wiki_pages SET parent_id = ? WHERE parent_id = ? AND deleted_at IS NULL', [page.parentId, id]);
        await c.pool.query('UPDATE vp_wiki_pages SET deleted_at = CURRENT_TIMESTAMP, startpage = 0 WHERE id = ?', [id]);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'wiki.page_deleted', targetType: 'wiki', targetId: id, factionId: page.factionId, data: { title: page.title } });
        return { ok: true };
    });

    // ---- Versionen
    app.get('/api/wiki/pages/:id/versions', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        await loadPage(c, id);
        const [rows] = await c.pool.query<Row[]>(
            'SELECT id, title, author_name, note, created_at, CHAR_LENGTH(content) AS len FROM vp_wiki_versions WHERE page_id = ? ORDER BY id DESC LIMIT 200',
            [id],
        );
        return rows.map((r) => ({ id: Number(r.id), title: String(r.title), authorName: String(r.author_name), note: r.note ?? null, createdAt: r.created_at, length: Number(r.len) }));
    });

    app.get('/api/wiki/pages/:id/versions/:vid', async (req) => {
        const c = await auth(req);
        const { id, vid } = req.params as any;
        await loadPage(c, Number(id));
        const [r] = await c.pool.query<Row[]>('SELECT * FROM vp_wiki_versions WHERE id = ? AND page_id = ?', [Number(vid), Number(id)]);
        if (!r[0]) throw new HttpError(404, 'Version nicht gefunden.');
        return { id: Number(r[0].id), title: String(r[0].title), description: r[0].description ?? null, content: String(r[0].content), authorName: String(r[0].author_name), note: r[0].note ?? null, createdAt: r[0].created_at };
    });

    app.post('/api/wiki/pages/:id/versions/:vid/restore', async (req) => {
        const c = await auth(req);
        const id = Number((req.params as any).id);
        const vid = Number((req.params as any).vid);
        const { page } = await loadPage(c, id);
        if (!mayEdit(c, page.factionId)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
        const [r] = await c.pool.query<Row[]>('SELECT * FROM vp_wiki_versions WHERE id = ? AND page_id = ?', [vid, id]);
        if (!r[0]) throw new HttpError(404, 'Version nicht gefunden.');
        await c.pool.query('UPDATE vp_wiki_pages SET title = ?, description = ?, content = ?, updated_by_name = ? WHERE id = ?', [r[0].title, r[0].description ?? null, r[0].content, c.name, id]);
        const when = new Date(r[0].created_at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
        await saveVersion(c, id, String(r[0].title), r[0].description ?? null, String(r[0].content), `Wiederhergestellt: Version vom ${when}`);
        await audit(c.pool, { actor: c.key, actorType: 'user', action: 'wiki.page_restored', targetType: 'wiki', targetId: id, factionId: page.factionId, data: { version: vid } });
        return { ok: true };
    });
}
