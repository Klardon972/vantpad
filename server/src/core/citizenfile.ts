import type { Pool, Row } from '../db/pool.js';

/** Eintrag im Verlauf einer Person bzw. eines Fahrzeugs. factionId = nur für diese Fraktion sichtbar (null = alle). */
export async function logCitizenActivity(
    pool: Pool,
    e: { kind?: 'citizen' | 'vehicle'; target: string; type: string; actor?: string | null; actorName?: string | null; factionId?: number | null; reason?: string | null; data?: unknown },
) {
    await pool.query('INSERT INTO vp_citizen_activity (kind, target, type, actor, actor_name, faction_id, reason, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
        e.kind ?? 'citizen',
        e.target,
        e.type,
        e.actor ?? null,
        e.actorName ?? null,
        e.factionId ?? null,
        e.reason ?? null,
        e.data === undefined ? null : JSON.stringify(e.data),
    ]);
}

/**
 * Automatik: abgelaufene Fahndungen aufheben, abgelaufene Labels entfernen. Jeder Schritt landet im Verlauf.
 */
export async function runCitizenWorkflows(pool: Pool): Promise<{ wanted: number; vehicles: number; labels: number }> {
    const [w] = await pool.query<Row[]>('SELECT identifier FROM vp_citizen_props WHERE wanted = 1 AND wanted_until IS NOT NULL AND wanted_until <= UTC_TIMESTAMP() LIMIT 500');
    for (const r of w) {
        await pool.query('UPDATE vp_citizen_props SET wanted = 0, wanted_until = NULL WHERE identifier = ?', [r.identifier]);
        await logCitizenActivity(pool, { target: String(r.identifier), type: 'wanted_cleared', actorName: 'Automatik', reason: 'Fahndung abgelaufen' });
    }
    const [v] = await pool.query<Row[]>('SELECT plate FROM vp_vehicle_props WHERE wanted = 1 AND wanted_until IS NOT NULL AND wanted_until <= UTC_TIMESTAMP() LIMIT 500');
    for (const r of v) {
        await pool.query('UPDATE vp_vehicle_props SET wanted = 0, wanted_until = NULL WHERE plate = ?', [r.plate]);
        await logCitizenActivity(pool, { kind: 'vehicle', target: String(r.plate), type: 'wanted_cleared', actorName: 'Automatik', reason: 'Fahndung abgelaufen' });
    }
    const [l] = await pool.query<Row[]>(
        `SELECT a.identifier, a.label_id, l.name, l.faction_id FROM vp_citizen_label_assign a JOIN vp_citizen_labels l ON l.id = a.label_id
         WHERE a.expires_at IS NOT NULL AND a.expires_at <= UTC_TIMESTAMP() LIMIT 500`,
    );
    for (const r of l) {
        await pool.query('DELETE FROM vp_citizen_label_assign WHERE identifier = ? AND label_id = ?', [r.identifier, r.label_id]);
        await logCitizenActivity(pool, {
            target: String(r.identifier),
            type: 'label_removed',
            actorName: 'Automatik',
            factionId: r.faction_id == null ? null : Number(r.faction_id),
            reason: 'Label abgelaufen',
            data: { label: r.name },
        });
    }
    return { wanted: w.length, vehicles: v.length, labels: l.length };
}
