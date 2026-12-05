/**
 * Telefonnummern aus lb-phone.
 *
 * lb-phone speichert Nummern in eigenen Tabellen statt im Framework:
 *  - `phone_phones` (id = Spieler-Kennung, wenn Telefone nicht einzigartig sind; owner_id = erster Besitzer)
 *  - `phone_last_phone` (id = Spieler-Kennung → zuletzt benutzte Nummer, bei einzigartigen Telefonen)
 * Sind diese Tabellen vorhanden, liefert VantPad die Nummer von dort (Vorrang vor `users.phone_number` / charinfo)
 * und findet Bürger auch über ihre lb-phone-Nummer. Es wird nur gelesen, lb-phone selbst bleibt unverändert.
 */
import type { Pool, Row } from '../db/pool.js';
import type { Citizen, FrameworkAdapter } from './types.js';

export function hasLbPhone(cols: Map<string, Set<string>>) {
    const p = cols.get('phone_phones');
    return !!p && p.has('id') && p.has('phone_number');
}

export function withLbPhone(adapter: FrameworkAdapter, pool: Pool, cols: Map<string, Set<string>>): FrameworkAdapter {
    if (!hasLbPhone(cols)) return adapter;
    const hasLast = cols.get('phone_last_phone')?.has('phone_number') ?? false;
    const hasOwner = cols.get('phone_phones')?.has('owner_id') ?? false;
    const hasSeen = cols.get('phone_phones')?.has('last_seen') ?? false;

    /** Nummern für mehrere Kennungen: zuletzt benutztes Telefon > eigenes Telefon > zuerst besessenes Telefon. */
    async function numbersFor(ids: string[]): Promise<Map<string, string>> {
        const out = new Map<string, string>();
        const uniq = [...new Set(ids.filter(Boolean))];
        if (!uniq.length) return out;
        const sources: { sql: string; key: string }[] = [];
        if (hasLast) sources.push({ sql: 'SELECT id AS k, phone_number AS n FROM phone_last_phone WHERE id IN (?)', key: 'k' });
        sources.push({ sql: 'SELECT id AS k, phone_number AS n FROM phone_phones WHERE id IN (?)', key: 'k' });
        if (hasOwner) {
            sources.push({
                sql: `SELECT owner_id AS k, phone_number AS n FROM phone_phones WHERE owner_id IN (?) ORDER BY ${hasSeen ? 'last_seen' : 'phone_number'} ASC`,
                key: 'k',
            });
        }
        for (const s of sources) {
            const missing = uniq.filter((i) => !out.has(i));
            if (!missing.length) break;
            try {
                const [rows] = await pool.query<Row[]>(s.sql, [missing]);
                // bei mehreren Treffern gewinnt der letzte (ORDER BY last_seen ASC → zuletzt benutztes)
                const found = new Map<string, string>();
                for (const r of rows) if (r.n) found.set(String(r.k), String(r.n));
                for (const [k, n] of found) out.set(k, n);
            } catch {
                /* Tabelle nicht lesbar: Framework-Nummer bleibt */
            }
        }
        return out;
    }

    async function enrich<T extends Citizen | null>(list: T[]): Promise<T[]> {
        const nums = await numbersFor(list.filter((c): c is NonNullable<T> => !!c).map((c) => c!.identifier));
        return list.map((c) => (c && nums.has(c.identifier) ? { ...c, phone: nums.get(c.identifier)! } : c));
    }

    /** Kennungen, deren lb-phone-Nummer zur Suche passt (nur bei Suchbegriffen mit Ziffern). */
    async function identifiersByNumber(q: string, limit: number): Promise<string[]> {
        const digits = q.replace(/[^\d]/g, '');
        if (digits.length < 3) return [];
        const term = `%${digits}%`;
        const ids: string[] = [];
        try {
            if (hasLast) {
                const [r] = await pool.query<Row[]>("SELECT id FROM phone_last_phone WHERE REPLACE(REPLACE(phone_number, '-', ''), ' ', '') LIKE ? LIMIT ?", [term, limit]);
                ids.push(...r.map((x) => String(x.id)));
            }
            const [r2] = await pool.query<Row[]>(
                `SELECT id${hasOwner ? ', owner_id' : ''} FROM phone_phones WHERE REPLACE(REPLACE(phone_number, '-', ''), ' ', '') LIKE ? LIMIT ?`,
                [term, limit],
            );
            for (const x of r2) ids.push(String(x.id), ...(hasOwner && x.owner_id ? [String(x.owner_id)] : []));
        } catch {
            return [];
        }
        return [...new Set(ids)];
    }

    return {
        ...adapter,
        async searchCitizens(q, limit) {
            const base = await adapter.searchCitizens(q, limit);
            const extra: Citizen[] = [];
            if (base.length < limit) {
                for (const id of await identifiersByNumber(q, limit)) {
                    if (base.length + extra.length >= limit) break;
                    if (base.some((c) => c.identifier === id) || extra.some((c) => c.identifier === id)) continue;
                    const c = await adapter.getCitizen(id);
                    if (c) extra.push(c);
                }
            }
            return enrich([...base, ...extra]);
        },
        async getCitizen(identifier) {
            return (await enrich([await adapter.getCitizen(identifier)]))[0];
        },
        async listMembers(job) {
            return enrich(await adapter.listMembers(job));
        },
        async charactersOf(license) {
            return enrich(await adapter.charactersOf(license));
        },
    };
}
