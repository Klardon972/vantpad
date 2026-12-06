import { randomInt } from 'node:crypto';
import type { AppContext } from '../context.js';
import { HttpError } from '../context.js';
import type { Row } from '../db/pool.js';
import { sha256 } from './auth.js';

/**
 * Konto-Tokens aus dem Spiel (/vantpad): zum Registrieren und zum Zurücksetzen des Passworts.
 * Gut abtippbar (keine 0/O, 1/I), 12 Zeichen in Dreiergruppen à 4, 30 Minuten gültig, nur einmal verwendbar.
 * Gespeichert wird nur der Hash.
 */
export type AccountTokenKind = 'register' | 'reset';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ACCOUNT_TOKEN_MINUTES = 30;

export const normalizeToken = (t: string) => t.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function newAccountToken() {
    let s = '';
    for (let i = 0; i < 12; i++) s += ALPHABET[randomInt(ALPHABET.length)];
    return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

export async function createAccountToken(ctx: AppContext, accountId: number, kind: AccountTokenKind) {
    const pool = ctx.requirePool();
    const token = newAccountToken();
    // Pro Konto und Art gilt immer nur der neueste Token
    await pool.query('DELETE FROM vp_account_tokens WHERE (account_id = ? AND kind = ?) OR expires_at < UTC_TIMESTAMP()', [accountId, kind]);
    await pool.query('INSERT INTO vp_account_tokens (token_hash, account_id, kind, expires_at) VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE))', [
        sha256(normalizeToken(token)),
        accountId,
        kind,
        ACCOUNT_TOKEN_MINUTES,
    ]);
    return token;
}

/** Prüft einen Token, ohne ihn zu verbrauchen (damit ein Tippfehler beim Benutzernamen ihn nicht kostet). */
export async function checkAccountToken(ctx: AppContext, token: string, kind: AccountTokenKind) {
    const pool = ctx.requirePool();
    const hash = sha256(normalizeToken(token));
    const [rows] = await pool.query<Row[]>(
        `SELECT t.account_id, a.username FROM vp_account_tokens t JOIN vp_accounts a ON a.id = t.account_id
         WHERE t.token_hash = ? AND t.kind = ? AND t.expires_at > UTC_TIMESTAMP()`,
        [hash, kind],
    );
    const r = rows[0];
    if (!r) {
        throw new HttpError(
            400,
            kind === 'register'
                ? 'Der Token ist ungültig oder abgelaufen. Gib im Spiel /vantpad ein, um einen neuen zu bekommen.'
                : 'Der Token ist ungültig oder abgelaufen. Gib im Spiel /vantpad ein und wähle „Passwort vergessen“.',
        );
    }
    return { hash, accountId: Number(r.account_id), username: (r.username as string) ?? null };
}

export async function dropAccountToken(ctx: AppContext, hash: string) {
    await ctx.requirePool().query('DELETE FROM vp_account_tokens WHERE token_hash = ?', [hash]);
}
