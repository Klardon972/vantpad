import type { AppContext } from '../context.js';
import type { Pool, Row } from '../db/pool.js';

/**
 * Lesbare Nummern: Bürger „Stb-<n>“ (eigene Tabelle vp_citizen_numbers, Framework bleibt unverändert),
 * Dokumente „Dok-<id>“ (direkt die Dokument-ID).
 */
export const citizenNo = (n: number) => `Stb-${n}`;
export const docNo = (id: number) => `Dok-${id}`;

/** "Stb-12", "stb12", "STB 12" → 12 */
export function parseCitizenNo(q: string): number | null {
    const m = /^\s*stb[\s-]*(\d{1,9})\s*$/i.exec(q);
    return m ? Number(m[1]) : null;
}
/** "Dok-5", "dok5", "#5", "5" → 5 */
export function parseDocNo(q: string): number | null {
    const m = /^\s*(?:dok[\s-]*|#)?(\d{1,9})\s*$/i.exec(q);
    return m ? Number(m[1]) : null;
}

/** Nummern für diese Personen vergeben (falls noch keine) und zurückgeben. */
export async function ensureCitizenNumbers(pool: Pool, identifiers: string[]): Promise<Map<string, number>> {
    const ids = [...new Set(identifiers.filter(Boolean))];
    const out = new Map<string, number>();
    if (!ids.length) return out;
    const read = async () => {
        const [rows] = await pool.query<Row[]>('SELECT num, identifier FROM vp_citizen_numbers WHERE identifier IN (?)', [ids]);
        for (const r of rows) out.set(String(r.identifier), Number(r.num));
    };
    await read();
    const missing = ids.filter((i) => !out.has(i));
    if (missing.length) {
        // Nur Fehlende einfügen: INSERT IGNORE verbraucht sonst AUTO_INCREMENT-Werte und erzeugt Lücken
        await insertNumbers(pool, missing);
        await read();
    }
    return out;
}

async function insertNumbers(pool: Pool, ids: string[]): Promise<number> {
    let added = 0;
    for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        const [res] = await pool.query<any>(`INSERT IGNORE INTO vp_citizen_numbers (identifier) VALUES ${chunk.map(() => '(?)').join(',')}`, chunk);
        added += Number(res.affectedRows ?? 0);
    }
    return added;
}

export async function citizenNumber(pool: Pool, identifier: string): Promise<number | null> {
    return (await ensureCitizenNumbers(pool, [identifier])).get(identifier) ?? null;
}

export async function identifierByNumber(pool: Pool, num: number): Promise<string | null> {
    const [r] = await pool.query<Row[]>('SELECT identifier FROM vp_citizen_numbers WHERE num = ?', [num]);
    return r[0] ? String(r[0].identifier) : null;
}

/** Alle Bürger des Frameworks nummerieren (beim Abgleich). Nur neue werden geschrieben. */
export async function numberAllCitizens(ctx: AppContext): Promise<number> {
    const adapter = ctx.adapter;
    if (!adapter) return 0;
    const pool = ctx.requirePool();
    const all = await adapter.listIdentifiers();
    if (!all.length) return 0;
    const [known] = await pool.query<Row[]>('SELECT identifier FROM vp_citizen_numbers');
    const set = new Set(known.map((r) => String(r.identifier)));
    const missing = all.filter((i) => !set.has(i));
    return missing.length ? insertNumbers(pool, missing) : 0;
}
