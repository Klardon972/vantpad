import type { AppContext } from '../context.js';
import { HttpError } from '../context.js';
import type { Row } from '../db/pool.js';
import type { Citizen } from '../framework/types.js';
import { PERMISSIONS, type ModuleId } from './permissions.js';

export interface FactionRow {
    id: number;
    job: string;
    label: string;
    short_label: string | null;
    color: string;
    template: string;
    modules: ModuleId[];
    settings: Record<string, unknown>;
    enabled: boolean;
}

export interface Access {
    accountId: number;
    superadmin: boolean;
    identifier: string | null;
    citizen: Citizen | null;
    faction: FactionRow | null;
    rank: { id: number; grade: number; label: string } | null;
    perms: Set<string>;
}

export function parseFaction(r: Row): FactionRow {
    return {
        id: Number(r.id),
        job: String(r.job),
        label: String(r.label),
        short_label: r.short_label ?? null,
        color: String(r.color),
        template: String(r.template),
        modules: typeof r.modules === 'string' ? JSON.parse(r.modules) : r.modules,
        settings: typeof r.settings === 'string' ? JSON.parse(r.settings) : (r.settings ?? {}),
        enabled: !!r.enabled,
    };
}

/**
 * Ermittelt die effektiven Rechte. Wird bei jeder Anfrage neu berechnet (wenige, indizierte Abfragen),
 * damit Rang- und Rechteänderungen sofort wirken – auch ein Jobwechsel im Spiel.
 *
 * Rechte = Rang-Rechte ∪ Sonderrechte(grant) − Sonderrechte(deny), begrenzt auf aktivierte Module.
 */
export async function resolveAccess(
    ctx: AppContext,
    accountId: number,
    superadmin: boolean,
    identifier: string | null,
    suFaction: number | null = null,
    suGrade: number | null = null,
): Promise<Access> {
    const pool = ctx.requirePool();
    const access: Access = { accountId, superadmin, identifier, citizen: null, faction: null, rank: null, perms: new Set() };

    // Superuser handelt als gewählte Fraktion (wie in FiveNet: Job im Superuser-Modus wählen)
    if (suFaction != null) {
        if (identifier && ctx.adapter) access.citizen = await ctx.adapter.getCitizen(identifier);
        const [f] = await pool.query<Row[]>('SELECT * FROM vp_factions WHERE id = ?', [suFaction]);
        if (f[0]) {
            access.faction = parseFaction(f[0]);
            const [r] = await pool.query<Row[]>(
                suGrade != null
                    ? 'SELECT id, grade, label FROM vp_ranks WHERE faction_id = ? AND grade <= ? ORDER BY grade DESC LIMIT 1'
                    : 'SELECT id, grade, label FROM vp_ranks WHERE faction_id = ? ORDER BY grade DESC LIMIT 1',
                suGrade != null ? [suFaction, suGrade] : [suFaction],
            );
            if (r[0]) access.rank = { id: Number(r[0].id), grade: Number(r[0].grade), label: String(r[0].label) };
        }
        if (suGrade != null && access.faction && access.rank) {
            // Rang simulieren: genau die Rechte dieses Rangs (Sicht prüfen), Superuser-Bereiche bleiben erreichbar
            const [p] = await pool.query<Row[]>('SELECT perm FROM vp_rank_permissions WHERE rank_id = ?', [access.rank.id]);
            const modules = new Set<string>(access.faction.modules);
            for (const row of p) {
                const def = PERMISSIONS.find((x) => x.id === row.perm);
                if (def && (def.module === 'core' || modules.has(def.module))) access.perms.add(String(row.perm));
            }
            return access;
        }
        for (const p of PERMISSIONS) access.perms.add(p.id);
        return access;
    }

    if (identifier && ctx.adapter) {
        access.citizen = await ctx.adapter.getCitizen(identifier);
        // Live-Job aus dem Spiel hat Vorrang (z. B. noch nicht gespeicherter Jobwechsel)
        const online = [...ctx.fivem.players.values()].find((p) => p.identifier === identifier);
        if (access.citizen && online) {
            access.citizen.job = online.job;
            access.citizen.jobGrade = online.grade;
        }
    }

    if (access.citizen) {
        const [f] = await pool.query<Row[]>('SELECT * FROM vp_factions WHERE job = ? AND enabled = 1', [access.citizen.job]);
        if (f[0]) {
            access.faction = parseFaction(f[0]);
            const [r] = await pool.query<Row[]>(
                'SELECT id, grade, label FROM vp_ranks WHERE faction_id = ? AND grade <= ? ORDER BY grade DESC LIMIT 1',
                [access.faction.id, access.citizen.jobGrade],
            );
            if (r[0]) {
                access.rank = { id: Number(r[0].id), grade: Number(r[0].grade), label: String(r[0].label) };
                const [p] = await pool.query<Row[]>('SELECT perm FROM vp_rank_permissions WHERE rank_id = ?', [access.rank.id]);
                for (const row of p) access.perms.add(String(row.perm));
            }
        }
    }

    if (identifier) {
        const [u] = await pool.query<Row[]>('SELECT perm, mode FROM vp_user_permissions WHERE identifier = ?', [identifier]);
        for (const row of u) if (row.mode === 'grant') access.perms.add(String(row.perm));
        for (const row of u) if (row.mode === 'deny') access.perms.delete(String(row.perm));
    }

    if (superadmin) {
        for (const p of PERMISSIONS) access.perms.add(p.id);
        return access;
    }

    // Rechte für deaktivierte Module entfernen
    const modules = new Set<string>(access.faction?.modules ?? []);
    for (const id of [...access.perms]) {
        const def = PERMISSIONS.find((p) => p.id === id);
        if (!def || (def.module !== 'core' && !modules.has(def.module))) access.perms.delete(id);
    }
    return access;
}

/** Eindeutiger Schlüssel der handelnden Person: Charakter-Kennung, sonst Konto. */
export function actorKey(a: Access): string {
    return a.identifier ?? `account:${a.accountId}`;
}

/** Anzeigename der handelnden Person. */
export function actorName(a: Access, username?: string | null): string {
    if (a.citizen) return `${a.citizen.firstname} ${a.citizen.lastname}`.trim();
    return username ?? 'Administrator';
}

export function requirePerm(access: Access, perm: string) {
    if (!access.perms.has(perm)) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
}

export function requireSuperadmin(access: Access) {
    if (!access.superadmin) throw new HttpError(403, 'Nur Serveradministratoren dürfen das.');
}

/** Darf der Nutzer die Fraktion verwalten (eigene Fraktion mit Recht, oder Serveradmin)? */
export function canManageFaction(access: Access, factionId: number, perm: string): boolean {
    if (access.superadmin) return true;
    return access.faction?.id === factionId && access.perms.has(perm);
}
