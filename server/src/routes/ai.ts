import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../core/audit.js';
import { authenticate } from '../core/auth.js';
import { aiActionSchema, getAiSettings, planWithAi, publicAiSettings, saveAiSettings, testAi, type AiSettings } from '../core/ai.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';

/**
 * KI-Assistent für Superuser (Serveradmins bzw. Superuser-Modus):
 *  GET/PUT /api/ai/settings   Dienst, Modell, Schlüssel (Schlüssel wird nie zurückgegeben)
 *  POST    /api/ai/test       Verbindung prüfen
 *  POST    /api/ai/plan       Auftrag → Vorschlag (legt nichts an)
 *  POST    /api/ai/apply      bestätigte Aktionen anlegen – über die normalen Schnittstellen, mit derselben Sitzung
 */
export function aiRoutes(app: FastifyInstance, ctx: AppContext) {
    async function superuser(req: any) {
        const { session, access } = await authenticate(ctx, req);
        if (!access.superadmin) throw new HttpError(403, 'Der KI-Assistent ist nur im Superuser-Modus verfügbar.');
        return { session, access, pool: ctx.requirePool() };
    }

    app.get('/api/ai/settings', async (req) => {
        const { pool } = await superuser(req);
        return publicAiSettings(await getAiSettings(pool));
    });

    const settingsSchema = z.object({
        enabled: z.boolean(),
        provider: z.enum(['anthropic', 'openai']),
        baseUrl: z.string().trim().max(300).refine((v) => !v || /^https?:\/\//.test(v), 'Die Adresse muss mit http:// oder https:// beginnen.').default(''),
        model: z.string().trim().max(120).default(''),
        /** leer/fehlend = bisherigen Schlüssel behalten; clearKey = löschen */
        apiKey: z.string().trim().max(400).optional(),
        clearKey: z.boolean().optional(),
    });
    function merge(cur: AiSettings, b: z.infer<typeof settingsSchema>): AiSettings {
        return { enabled: b.enabled, provider: b.provider, baseUrl: b.baseUrl, model: b.model, apiKey: b.clearKey ? '' : b.apiKey ? b.apiKey : cur.apiKey };
    }

    app.put('/api/ai/settings', async (req) => {
        const { pool, session } = await superuser(req);
        const b = settingsSchema.parse(req.body);
        const next = merge(await getAiSettings(pool), b);
        await saveAiSettings(pool, next);
        await audit(pool, { actor: session.identifier ?? `account:${session.accountId}`, actorType: 'user', action: 'ai.settings_changed', data: { enabled: next.enabled, provider: next.provider, model: next.model, keyChanged: !!b.apiKey || !!b.clearKey } });
        return publicAiSettings(next);
    });

    app.post('/api/ai/test', async (req) => {
        const { pool } = await superuser(req);
        const b = settingsSchema.partial().parse(req.body ?? {});
        const cur = await getAiSettings(pool);
        const s = b.provider ? merge(cur, { ...cur, ...b, enabled: true } as any) : cur;
        return testAi(s);
    });

    async function categoryNames(pool: any, factionId: number | null) {
        const [rows] = await pool.query(
            'SELECT name FROM vp_doc_categories WHERE faction_id IS NULL OR faction_id <=> ? ORDER BY name',
            [factionId],
        );
        return (rows as Row[]).map((r) => String(r.name));
    }

    app.post('/api/ai/plan', async (req) => {
        const { pool, access, session } = await superuser(req);
        const b = z.object({ prompt: z.string().trim().min(3, 'Bitte beschreibe, was die KI erstellen soll.').max(4000), factionId: z.number().int().nullable().optional() }).parse(req.body);
        let faction: string | null = access.faction?.label ?? null;
        let factionId: number | null = access.faction?.id ?? null;
        if (b.factionId !== undefined) {
            factionId = b.factionId;
            if (b.factionId == null) faction = null;
            else {
                const [f] = await pool.query<Row[]>('SELECT label FROM vp_factions WHERE id = ?', [b.factionId]);
                if (!f[0]) throw new HttpError(404, 'Fraktion nicht gefunden.');
                faction = String(f[0].label);
            }
        }
        const plan = await planWithAi(await getAiSettings(pool), b.prompt, { faction, categories: await categoryNames(pool, factionId) });
        await audit(pool, { actor: session.identifier ?? `account:${session.accountId}`, actorType: 'user', action: 'ai.plan', data: { prompt: b.prompt.slice(0, 500), actions: plan.actions.map((a) => a.type) } });
        return plan;
    });

    app.post('/api/ai/apply', async (req) => {
        const { pool, session } = await superuser(req);
        const b = z.object({ actions: z.array(aiActionSchema).min(1).max(10), factionId: z.number().int().nullable().optional() }).parse(req.body);
        const authz = String(req.headers.authorization ?? '');
        const call = async (method: 'POST', url: string, payload: unknown) => {
            const r = await app.inject({ method, url, payload: payload as any, headers: { authorization: authz, 'content-type': 'application/json' } });
            const body = r.body ? JSON.parse(r.body) : {};
            if (r.statusCode >= 400) throw new Error(body.error ?? `Fehler ${r.statusCode}`);
            return body;
        };
        const factionId = b.factionId ?? null;
        // Kategorien zuerst, damit Vorlagen und Dokumente sie per Name finden
        const order = [...b.actions].sort((x, y) => (x.type === 'category' ? -1 : 0) - (y.type === 'category' ? -1 : 0));
        const catId = async (name: string | null | undefined) => {
            if (!name) return null;
            const [r] = await pool.query<Row[]>('SELECT id FROM vp_doc_categories WHERE name = ? AND (faction_id IS NULL OR faction_id <=> ?) ORDER BY faction_id IS NULL LIMIT 1', [name, factionId]);
            return r[0] ? Number(r[0].id) : null;
        };
        const results: { type: string; title: string; ok: boolean; id?: number; link?: string; error?: string }[] = [];
        for (const a of order) {
            const title = a.type === 'category' ? a.name : a.title;
            try {
                if (a.type === 'category') {
                    const existing = await catId(a.name);
                    const id = existing ?? (await call('POST', '/api/documents/categories', { name: a.name, description: a.description ?? null, color: a.color ?? '#8b5cf6', factionId })).id;
                    results.push({ type: a.type, title, ok: true, id, link: '/documents/templates' });
                } else if (a.type === 'template') {
                    const r = await call('POST', '/api/documents/templates', {
                        title: a.title,
                        description: a.description ?? null,
                        color: a.color ?? '#8b5cf6',
                        categoryId: await catId(a.category),
                        contentTitle: a.contentTitle,
                        content: a.content,
                        state: a.state,
                        factionId,
                    });
                    results.push({ type: a.type, title, ok: true, id: r.id, link: '/documents/templates' });
                } else if (a.type === 'wiki') {
                    const r = await call('POST', '/api/wiki/pages', { title: a.title, description: a.description ?? null, content: a.content, draft: true, ...(factionId ? { faction: factionId } : {}) });
                    results.push({ type: a.type, title, ok: true, id: r.id, link: r.id ? `/wiki/${r.id}` : '/wiki' });
                } else {
                    const r = await call('POST', '/api/documents', { title: a.title, content: a.content, categoryId: await catId(a.category) });
                    results.push({ type: a.type, title, ok: true, id: r.id, link: r.id ? `/documents/${r.id}/edit` : '/documents' });
                }
            } catch (e: any) {
                results.push({ type: a.type, title, ok: false, error: e.message });
            }
        }
        await audit(pool, { actor: session.identifier ?? `account:${session.accountId}`, actorType: 'user', action: 'ai.apply', data: { created: results.filter((r) => r.ok).map((r) => `${r.type}:${r.id}`), failed: results.filter((r) => !r.ok).length } });
        return { results };
    });
}
