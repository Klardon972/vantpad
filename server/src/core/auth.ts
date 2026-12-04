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
    await pool.query('INSERT INTO vp_sessions (token_hash, account_id, identifier, ingame, expires_at) VALUES (?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? DAY))', [
        sha256(token),
        accountId,
        identifier,
        ingame ? 1 : 0,
        SESSION_DAYS,
    ]);
    await pool.query('UPDATE vp_accounts SET last_login = UTC_TIMESTAMP() WHERE id = ?', [accountId]);
    return token;
}

export interface SessionInfo {
    tokenHash: string;
    accountId: number;
    superadmin: boolean;
    license: string | null;
    username: string | null;
    identifier: string | null;
    ingame: boolean;
}

export async function getSession(ctx: AppContext, req: FastifyRequest): Promise<SessionInfo | null> {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token || !ctx.pool) return null;
    const [rows] = await ctx.pool.query<Row[]>(
        `SELECT s.token_hash, s.account_id, s.identifier, s.ingame, a.superadmin, a.license, a.username
         FROM vp_sessions s JOIN vp_accounts a ON a.id = s.account_id
         WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP()`,
        [sha256(token)],
    );
    const r = rows[0];
    if (!r) return null;
    return {
        tokenHash: String(r.token_hash),
        accountId: Number(r.account_id),
        superadmin: !!r.superadmin,
        license: r.license ?? null,
        username: r.username ?? null,
        identifier: r.identifier ?? null,
        ingame: !!r.ingame,
    };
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
    const access = await resolveAccess(ctx, session.accountId, session.superadmin, session.identifier);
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
