import { argon2Verify, argon2id } from 'hash-wasm';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { AppContext } from '../context.js';
import { HttpError } from '../context.js';
import type { Row } from '../db/pool.js';
import { resolveAccess, type Access } from './access.js';

const SESSION_DAYS = 14;

export function sha256(s: string) {
    return createHash('sha256').update(s).digest('hex');
}

export function newToken() {
    return randomBytes(32).toString('base64url');
}

export function safeEqual(a: string, b: string) {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Argon2id (WASM, kein natives Modul – läuft auch im FiveM-Notbetrieb). Format kompatibel zu node-argon2. */
export async function hashPassword(pw: string) {
    return argon2id({ password: pw, salt: randomBytes(16), parallelism: 4, iterations: 3, memorySize: 65536, hashLength: 32, outputType: 'encoded' });
}

export async function verifyPassword(hash: string, pw: string) {
    try {
        return await argon2Verify({ password: pw, hash });
    } catch {
        return false;
    }
}

export async function createSession(ctx: AppContext, accountId: number, identifier: string | null, ingame: boolean): Promise<string> {
    const pool = ctx.requirePool();
    const token = newToken();
    // Verwaltungskonten (Einrichtung) starten im Superuser-Modus, alle anderen schalten ihn bei Bedarf selbst ein
    await pool.query(
        `INSERT INTO vp_sessions (token_hash, account_id, identifier, ingame, superuser, expires_at)
         VALUES (?, ?, ?, ?, (SELECT superadmin FROM vp_accounts WHERE id = ?), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? DAY))`,
        [sha256(token), accountId, identifier, ingame ? 1 : 0, accountId, SESSION_DAYS],
    );
    await pool.query('UPDATE vp_accounts SET last_login = UTC_TIMESTAMP() WHERE id = ?', [accountId]);
    return token;
}

export interface SessionInfo {
    tokenHash: string;
    accountId: number;
    /** Wirksam volle Rechte: Superuser-Modus ist an und das Konto darf ihn nutzen. */
    superadmin: boolean;
    /** Darf den Superuser-Modus nutzen (Verwaltungskonto oder Spielgruppe wie pl/tl). */
    canSuperuser: boolean;
    /** Superuser-Modus in dieser Sitzung eingeschaltet. */
    superuser: boolean;
    /** Im Superuser-Modus als diese Fraktion / dieser Rang handeln (null = ohne Fraktion). */
    suFaction: number | null;
    suGrade: number | null;
    /** Spielgruppen, die zuletzt im Spiel gesehen wurden. */
    groups: string[];
    license: string | null;
    username: string | null;
    identifier: string | null;
    ingame: boolean;
}

function parseGroups(v: unknown): string[] {
    if (!v) return [];
    const arr = typeof v === 'string' ? JSON.parse(v) : v;
    return Array.isArray(arr) ? arr.map((g) => String(g).toLowerCase()) : [];
}

/** Ob die Spielgruppen eines Kontos zum Superuser-Modus berechtigen (Einstellung superuser_groups, ACE vantpad.superuser). */
export async function groupsAllowSuperuser(ctx: AppContext, groups: string[]): Promise<boolean> {
    if (!groups.length) return false;
    if (groups.includes('ace:vantpad.superuser')) return true;
    const allowed = await superuserGroups(ctx);
    return groups.some((g) => allowed.includes(g));
}

let groupCache: { at: number; list: string[] } | null = null;
export async function superuserGroups(ctx: AppContext): Promise<string[]> {
    if (groupCache && Date.now() - groupCache.at < 30_000) return groupCache.list;
    const [r] = await ctx.requirePool().query<Row[]>("SELECT v FROM vp_settings WHERE k = 'superuser_groups'");
    const list = r[0] ? parseGroups(r[0].v) : [];
    groupCache = { at: Date.now(), list };
    return list;
}
export function clearSuperuserGroupCache() {
    groupCache = null;
}

export async function getSession(ctx: AppContext, req: FastifyRequest): Promise<SessionInfo | null> {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token || !ctx.pool) return null;
    const [rows] = await ctx.pool.query<Row[]>(
        `SELECT s.token_hash, s.account_id, s.identifier, s.ingame, s.superuser, s.su_faction, s.su_grade,
                a.superadmin, a.license, a.username, a.game_groups
         FROM vp_sessions s JOIN vp_accounts a ON a.id = s.account_id
         WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP()`,
        [sha256(token)],
    );
    const r = rows[0];
    if (!r) return null;
    const groups = parseGroups(r.game_groups);
    const canSuperuser = !!r.superadmin || (await groupsAllowSuperuser(ctx, groups));
    const superuser = canSuperuser && !!r.superuser;
    return {
        tokenHash: String(r.token_hash),
        accountId: Number(r.account_id),
        // Bei simuliertem Rang zählt nur dessen Sicht (keine Superuser-Abkürzungen), der Schalter bleibt erreichbar
        superadmin: superuser && !(r.su_faction != null && r.su_grade != null),
        canSuperuser,
        superuser,
        suFaction: superuser && r.su_faction != null ? Number(r.su_faction) : null,
        suGrade: superuser && r.su_grade != null ? Number(r.su_grade) : null,
        groups,
        license: r.license ?? null,
        username: r.username ?? null,
        identifier: r.identifier ?? null,
        ingame: !!r.ingame,
    };
}

/** Spielgruppen eines Kontos speichern (nur bei Änderung schreiben). */
const lastGroups = new Map<string, string>();
export async function rememberGroups(ctx: AppContext, license: string, groups: string[]) {
    const norm = [...new Set(groups.map((g) => g.toLowerCase().trim()).filter(Boolean))].sort().slice(0, 20);
    const key = JSON.stringify(norm);
    if (lastGroups.get(license) === key) return;
    lastGroups.set(license, key);
    await ctx.requirePool().query('UPDATE vp_accounts SET game_groups = ? WHERE license = ?', [key, license]);
}

declare module 'fastify' {
    interface FastifyRequest {
        session?: SessionInfo;
        access?: Access;
    }
}

/** Prüft die Sitzung und berechnet die aktuellen Rechte. */
export async function authenticate(ctx: AppContext, req: FastifyRequest): Promise<{ session: SessionInfo; access: Access }> {
    const session = await getSession(ctx, req);
    if (!session) throw new HttpError(401, 'Bitte melde dich an.');
    const access = await resolveAccess(ctx, session.accountId, session.superadmin, session.identifier, session.suFaction, session.suGrade);
    req.session = session;
    req.access = access;
    return { session, access };
}

/** Findet oder erzeugt das Konto zu einer FiveM-License. */
export async function accountForLicense(ctx: AppContext, license: string): Promise<{ id: number; superadmin: boolean }> {
    const pool = ctx.requirePool();
    const [rows] = await pool.query<Row[]>('SELECT id, superadmin FROM vp_accounts WHERE license = ?', [license]);
    if (rows[0]) return { id: Number(rows[0].id), superadmin: !!rows[0].superadmin };
    const [res] = await pool.query<any>('INSERT INTO vp_accounts (license) VALUES (?)', [license]);
    return { id: Number(res.insertId), superadmin: false };
}
