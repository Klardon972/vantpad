import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../core/audit.js';
import { hashPassword, safeEqual, createSession } from '../core/auth.js';
import { buildSuggestions, importFaction, syncWithFramework } from '../core/factions.js';
import { MODULES, PERMISSIONS } from '../core/permissions.js';
import { TEMPLATES } from '../core/templates.js';
import { HttpError, type AppContext } from '../context.js';
import { parseConnectionString, testConnection, type DbConfig, type Row } from '../db/pool.js';
import { runMigrations } from '../db/migrations.js';
import { detectFramework } from '../framework/detect.js';

const TOKEN_FILE = 'setup-token.txt';

/** Einmal-Schlüssel für die Ersteinrichtung. Steht in der Serverkonsole und in setup-token.txt. */
export function ensureSetupToken(): string {
    if (existsSync(TOKEN_FILE)) return readFileSync(TOKEN_FILE, 'utf8').trim();
    const t = randomBytes(9).toString('base64url');
    writeFileSync(TOKEN_FILE, t);
    return t;
}

const dbSchema = z.object({
    host: z.string().min(1),
    port: z.coerce.number().int().min(1).max(65535),
    user: z.string().min(1),
    password: z.string(),
    database: z.string().min(1),
});

export function setupRoutes(app: FastifyInstance, ctx: AppContext) {
    const guard = (req: FastifyRequest) => {
        if (ctx.config.setupComplete) throw new HttpError(409, 'Die Einrichtung ist bereits abgeschlossen.');
        const t = String(req.headers['x-setup-token'] ?? '');
        if (!safeEqual(t, ensureSetupToken())) throw new HttpError(401, 'Der Einrichtungsschlüssel ist falsch.');
    };

    /** Fortschritt aller Schritte, wird von der Oberfläche laufend angezeigt. */
    app.get('/api/setup/status', async () => {
        const status = {
            setupComplete: ctx.config.setupComplete,
            fivem: {
                connected: ctx.fivem.lastSeen != null && Date.now() - ctx.fivem.lastSeen < 60_000,
                framework: ctx.fivem.framework,
                serverName: ctx.fivem.serverName,
                hasConnectionString: !!ctx.fivem.connectionString,
            },
            steps: {
                database: false,
                migrations: false,
                framework: ctx.config.framework,
                factions: 0,
                ranks: 0,
                permissions: 0,
                admin: false,
            },
        };
        if (ctx.pool) {
            try {
                await ctx.pool.query('SELECT 1');
                status.steps.database = true;
                const [m] = await ctx.pool.query<Row[]>("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vp_migrations'");
                if (Number(m[0].n)) {
                    status.steps.migrations = true;
                    const [c] = await ctx.pool.query<Row[]>(
                        'SELECT (SELECT COUNT(*) FROM vp_factions) AS f, (SELECT COUNT(*) FROM vp_ranks) AS r, (SELECT COUNT(*) FROM vp_rank_permissions) AS p, (SELECT COUNT(*) FROM vp_accounts WHERE superadmin = 1) AS a',
                    );
                    status.steps.factions = Number(c[0].f);
                    status.steps.ranks = Number(c[0].r);
                    status.steps.permissions = Number(c[0].p);
                    status.steps.admin = Number(c[0].a) > 0;
                }
            } catch {
                /* Status bleibt false */
            }
        }
        return status;
    });

    app.post('/api/setup/verify', async (req) => {
        guard(req);
        return { ok: true };
    });

    /** Schlägt Verbindungsdaten vor: zuerst aus der server.cfg (über die Resource), sonst übliche Standardwerte. */
    app.get('/api/setup/db/suggest', async (req) => {
        guard(req);
        const candidates: { source: string; cfg: DbConfig }[] = [];
        if (ctx.fivem.connectionString) {
            const p = parseConnectionString(ctx.fivem.connectionString);
            if (p?.database) {
                candidates.push({
                    source: 'server.cfg (mysql_connection_string)',
                    cfg: { host: p.host ?? 'localhost', port: p.port ?? 3306, user: p.user ?? 'root', password: p.password ?? '', database: p.database },
                });
            }
        }
        if (ctx.config.db) candidates.push({ source: 'Gespeicherte Konfiguration', cfg: ctx.config.db });
        for (const c of candidates) {
            const r = await testConnection(c.cfg);
            if (r.ok) return { found: true, source: c.source, cfg: { ...c.cfg, password: c.cfg.password ? '••••••' : '' }, version: r.version };
        }
        return { found: false, cfg: { host: 'localhost', port: 3306, user: 'root', password: '', database: '' } };
    });

    app.post('/api/setup/db', async (req) => {
        guard(req);
        const body = z.object({ useSuggested: z.boolean().optional(), cfg: dbSchema.optional() }).parse(req.body);
        let cfg: DbConfig | undefined = body.cfg;
        if (body.useSuggested) {
            const p = ctx.fivem.connectionString ? parseConnectionString(ctx.fivem.connectionString) : undefined;
            if (p?.database) cfg = { host: p.host ?? 'localhost', port: p.port ?? 3306, user: p.user ?? 'root', password: p.password ?? '', database: p.database };
            else if (ctx.config.db) cfg = ctx.config.db;
        }
        if (!cfg) throw new HttpError(400, 'Keine Verbindungsdaten angegeben.');
        const r = await testConnection(cfg);
        if (!r.ok) throw new HttpError(400, r.error);
        ctx.config.db = cfg;
        ctx.saveConfig();
        await ctx.connect();
        return { ok: true, version: r.version };
    });

    app.post('/api/setup/migrate', async (req) => {
        guard(req);
        const report = await runMigrations(ctx.requirePool());
        return report;
    });

    app.get('/api/setup/detect', async (req) => {
        guard(req);
        const pool = ctx.requirePool();
        const result = await detectFramework(pool, ctx.fivem.framework);
        return result;
    });

    app.post('/api/setup/framework', async (req) => {
        guard(req);
        const { framework } = z.object({ framework: z.enum(['esx', 'qbcore', 'standalone']) }).parse(req.body);
        ctx.config.framework = framework;
        ctx.saveConfig();
        await ctx.reloadAdapter();
        const adapter = ctx.requireAdapter();
        return { ok: true, citizens: await adapter.countCitizens().catch(() => 0) };
    });

    app.get('/api/setup/catalog', async (req) => {
        guard(req);
        return {
            modules: MODULES,
            permissions: PERMISSIONS,
            templates: TEMPLATES.map((t) => ({ id: t.id, label: t.label, color: t.color, modules: t.modules })),
        };
    });

    app.get('/api/setup/factions', async (req) => {
        guard(req);
        return { suggestions: await buildSuggestions(ctx) };
    });

    const importSchema = z.object({
        factions: z.array(
            z.object({
                job: z.string().min(1).max(50),
                label: z.string().min(1).max(100),
                template: z.string(),
                color: z.string().max(16).optional(),
                modules: z.array(z.enum(MODULES.map((m) => m.id) as [string, ...string[]])),
                ranks: z.array(z.object({ grade: z.number().int(), name: z.string(), label: z.string(), perms: z.array(z.string()) })),
            }),
        ),
    });

    app.post('/api/setup/factions', async (req) => {
        guard(req);
        const { factions } = importSchema.parse(req.body);
        const pool = ctx.requirePool();
        const ids: number[] = [];
        for (const f of factions) ids.push(await importFaction(pool, f as any, null, 'system'));
        // Erstabgleich der Mitarbeiter, damit die Personalhistorie sofort einen Startpunkt hat
        const sync = await syncWithFramework(ctx);
        return { imported: ids.length, members: sync.hired };
    });

    app.post('/api/setup/admin', async (req) => {
        guard(req);
        const body = z
            .object({
                username: z.string().min(3).max(32).regex(/^[a-zA-Z0-9_.-]+$/, 'Nur Buchstaben, Zahlen, Punkt, Unterstrich und Bindestrich'),
                password: z.string().min(8, 'Mindestens 8 Zeichen'),
                license: z.string().max(64).optional(),
            })
            .parse(req.body);
        const pool = ctx.requirePool();
        const hash = await hashPassword(body.password);
        const license = body.license?.trim() ? (body.license.startsWith('license:') ? body.license.trim() : `license:${body.license.trim()}`) : null;
        const [ex] = await pool.query<Row[]>('SELECT id FROM vp_accounts WHERE username = ? OR (license IS NOT NULL AND license = ?)', [body.username, license]);
        let id: number;
        if (ex[0]) {
            id = Number(ex[0].id);
            await pool.query('UPDATE vp_accounts SET username = ?, password_hash = ?, license = COALESCE(?, license), superadmin = 1 WHERE id = ?', [body.username, hash, license, id]);
        } else {
            const [res] = await pool.query<any>('INSERT INTO vp_accounts (username, password_hash, license, superadmin) VALUES (?, ?, ?, 1)', [body.username, hash, license]);
            id = Number(res.insertId);
        }
        await audit(pool, { actorType: 'system', action: 'admin.created', targetType: 'account', targetId: id, data: { username: body.username } });
        return { ok: true };
    });

    app.post('/api/setup/finish', async (req) => {
        guard(req);
        const pool = ctx.requirePool();
        const [a] = await pool.query<Row[]>('SELECT id FROM vp_accounts WHERE superadmin = 1 ORDER BY id LIMIT 1');
        if (!a[0]) throw new HttpError(400, 'Lege zuerst ein Administratorkonto an.');
        if (!ctx.config.framework) throw new HttpError(400, 'Wähle zuerst ein Framework.');
        ctx.config.setupComplete = true;
        ctx.saveConfig();
        await audit(pool, { actorType: 'system', action: 'setup.completed', data: { framework: ctx.config.framework } });
        const token = await createSession(ctx, Number(a[0].id), null, false);
        return { ok: true, token, serverToken: ctx.config.serverToken, publicUrl: ctx.config.publicUrl };
    });
}
