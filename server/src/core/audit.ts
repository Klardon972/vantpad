import type { Pool } from '../db/pool.js';

export type ActorType = 'user' | 'system' | 'automation' | 'fivem';

export interface AuditEntry {
    actor?: string | null;
    actorType: ActorType;
    action: string;
    targetType?: string;
    targetId?: string | number;
    factionId?: number | null;
    data?: unknown;
}

export async function audit(pool: Pool, e: AuditEntry) {
    await pool.query(
        'INSERT INTO vp_audit (actor, actor_type, action, target_type, target_id, faction_id, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [
            e.actor ?? null,
            e.actorType,
            e.action,
            e.targetType ?? null,
            e.targetId != null ? String(e.targetId) : null,
            e.factionId ?? null,
            e.data !== undefined ? JSON.stringify(e.data) : null,
        ],
    );
}
