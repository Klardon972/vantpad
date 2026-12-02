import type { AppContext } from '../context.js';
import type { Pool, Row } from '../db/pool.js';
import { distance, nearestPostal, postalByCode } from './postals.js';

/**
 * Leitstelle: Einsätze, Einheiten, Disponenten und die Automatik dazu.
 *
 * Abläufe ohne Zutun:
 * - Modus „Automatisch“ (oder Ausweichmodus ohne Disponenten): neuer Einsatz → nächstgelegene freie Einheit wird angefragt,
 *   nimmt sie nicht rechtzeitig an oder lehnt ab, ist die nächste dran.
 * - Einheit nimmt an → Einsatz „zugewiesen“, Einheit „beschäftigt“, Wegpunkt im Spiel für alle Mitglieder.
 * - Einsatz beendet → Einheit wieder „frei“ (wenn kein anderer Einsatz läuft) und bekommt ggf. sofort den nächsten.
 * - Letztes Mitglied verlässt die Einheit / Einheit „nicht verfügbar“ → ihre Einsätze gehen auf „nicht zugewiesen“.
 * - Wer im Spiel den Dienst beendet oder den Server verlässt, wird aus seiner Einheit genommen.
 * - Einsatz zu lange ohne Einheit → Eskalation an alle im Dienst.
 * - Doppelte Meldungen im Umkreis werden zusammengeführt.
 * - Disponenten ohne Aktivität werden abgemeldet.
 */
export const OPEN = ['new', 'unassigned', 'assigned', 'en_route', 'on_scene', 'need_assistance'] as const;
export const CLOSED = ['completed', 'cancelled'] as const;
export const DISPATCH_STATUS = [...OPEN, ...CLOSED] as const;
export type DispatchStatus = (typeof DISPATCH_STATUS)[number];
export const UNIT_STATUS = ['unavailable', 'available', 'on_break', 'busy'] as const;
export type UnitStatus = (typeof UNIT_STATUS)[number];
export const MODES = ['manual', 'central', 'auto'] as const;
export type Mode = (typeof MODES)[number];

const OPEN_SQL = OPEN.map((s) => `'${s}'`).join(',');
const DISPATCHER_TIMEOUT_MIN = 3;

export interface DispatchSettings {
    mode: Mode;
    fallbackMode: 'manual' | 'auto';
    public: boolean;
    acceptSeconds: number;
    maxWaitSeconds: number;
    requireUnit: boolean;
    requireUnitSeconds: number;
    dedupRadius: number;
    dedupMinutes: number;
    presets: string[];
}

export const DEFAULT_SETTINGS: DispatchSettings = {
    mode: 'manual',
    fallbackMode: 'manual',
    public: false,
    acceptSeconds: 30,
    maxWaitSeconds: 300,
    requireUnit: false,
    requireUnitSeconds: 300,
    dedupRadius: 0,
    dedupMinutes: 5,
    presets: ['Lage unter Kontrolle', 'Person festgenommen', 'Täter flüchtig', 'Fehlalarm', 'Übergabe an Rettungsdienst'],
};

export interface Actor {
    key: string | null;
    name: string;
}
const SYSTEM: Actor = { key: null, name: 'Automatik' };

function parseSettings(r: Row): DispatchSettings {
    const presets = typeof r.presets === 'string' ? JSON.parse(r.presets) : r.presets;
    return {
        mode: r.mode,
        fallbackMode: r.fallback_mode,
        public: !!r.public,
        acceptSeconds: Number(r.accept_seconds),
        maxWaitSeconds: Number(r.max_wait_seconds),
        requireUnit: !!r.require_unit,
        requireUnitSeconds: Number(r.require_unit_seconds),
        dedupRadius: Number(r.dedup_radius),
        dedupMinutes: Number(r.dedup_minutes),
        presets: Array.isArray(presets) ? presets : DEFAULT_SETTINGS.presets,
    };
}

export interface UnitView {
    id: number;
    factionId: number;
    name: string;
    initials: string;
    color: string;
    description: string | null;
    sort: number;
    homePostal: string | null;
    noAuto: boolean;
    status: UnitStatus;
    statusReason: string | null;
    statusAt: string;
    lastAssignedAt: string | null;
    members: { identifier: string; name: string; online: boolean; onDuty: boolean }[];
    position: { x: number; y: number } | null;
    assignments: { dispatchId: number; state: 'pending' | 'accepted'; expiresAt: string | null }[];
}

export class DispatchCenter {
    private reminded = new Map<string, number>();
    private panicAt = new Map<string, number>();
    private ticking = false;

    constructor(private ctx: AppContext) {}

    private get pool(): Pool {
        return this.ctx.requirePool();
    }

    // ---------------------------------------------------------------- Einstellungen, Fraktionen, Disponenten

    async settings(fid: number): Promise<DispatchSettings> {
        const [r] = await this.pool.query<Row[]>('SELECT * FROM vp_dispatch_settings WHERE faction_id = ?', [fid]);
        return r[0] ? parseSettings(r[0]) : { ...DEFAULT_SETTINGS, presets: [...DEFAULT_SETTINGS.presets] };
    }

    async saveSettings(fid: number, s: DispatchSettings) {
        await this.pool.query(
            `INSERT INTO vp_dispatch_settings (faction_id, mode, fallback_mode, public, accept_seconds, max_wait_seconds, require_unit, require_unit_seconds, dedup_radius, dedup_minutes, presets)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE mode = VALUES(mode), fallback_mode = VALUES(fallback_mode), public = VALUES(public), accept_seconds = VALUES(accept_seconds),
               max_wait_seconds = VALUES(max_wait_seconds), require_unit = VALUES(require_unit), require_unit_seconds = VALUES(require_unit_seconds),
               dedup_radius = VALUES(dedup_radius), dedup_minutes = VALUES(dedup_minutes), presets = VALUES(presets)`,
            [fid, s.mode, s.fallbackMode, s.public, s.acceptSeconds, s.maxWaitSeconds, s.requireUnit, s.requireUnitSeconds, s.dedupRadius, s.dedupMinutes, JSON.stringify(s.presets)],
        );
    }

    /** Aktive Fraktionen mit Modul „Leitstelle“. */
    async factions(): Promise<{ id: number; job: string; label: string; color: string; public: boolean }[]> {
        const [rows] = await this.pool.query<Row[]>(
            'SELECT f.id, f.job, f.label, f.color, f.modules, s.public FROM vp_factions f LEFT JOIN vp_dispatch_settings s ON s.faction_id = f.id WHERE f.enabled = 1 ORDER BY f.label',
        );
        return rows
            .filter((r) => (typeof r.modules === 'string' ? JSON.parse(r.modules) : r.modules).includes('dispatch'))
            .map((r) => ({ id: Number(r.id), job: String(r.job), label: String(r.label), color: String(r.color), public: !!r.public }));
    }

    async dispatchers(fid: number) {
        const [rows] = await this.pool.query<Row[]>('SELECT identifier, name, since FROM vp_dispatchers WHERE faction_id = ? ORDER BY since', [fid]);
        return rows.map((r) => ({ identifier: String(r.identifier), name: String(r.name), since: r.since }));
    }

    /** Eingestellter und tatsächlich geltender Modus (ohne Disponenten greift bei „Zentrale“ der Ausweichmodus). */
    async mode(fid: number): Promise<{ configured: Mode; effective: Mode; dispatchers: number }> {
        const s = await this.settings(fid);
        const [r] = await this.pool.query<Row[]>('SELECT COUNT(*) AS n FROM vp_dispatchers WHERE faction_id = ?', [fid]);
        const n = Number(r[0].n);
        const effective: Mode = s.mode === 'central' && n === 0 ? s.fallbackMode : s.mode;
        return { configured: s.mode, effective, dispatchers: n };
    }

    async signOn(fid: number, actor: Actor) {
        if (!actor.key) return;
        await this.pool.query(
            'INSERT INTO vp_dispatchers (faction_id, identifier, name) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE last_seen = UTC_TIMESTAMP(), name = VALUES(name)',
            [fid, actor.key, actor.name],
        );
        await this.log({ factionId: fid, type: 'dispatcher_on', actor });
    }

    async signOff(fid: number, identifier: string, actor: Actor, reason?: string) {
        const [res] = await this.pool.query<any>('DELETE FROM vp_dispatchers WHERE faction_id = ? AND identifier = ?', [fid, identifier]);
        if (res.affectedRows) {
            await this.log({ factionId: fid, type: 'dispatcher_off', actor, reason: reason ?? (actor.key === identifier ? null : `abgemeldet: ${identifier}`) });
            // Ohne Disponenten kann der Ausweichmodus „Automatisch“ greifen
            await this.autoAssignFaction(fid);
        }
    }

    async touchDispatcher(fid: number, identifier: string) {
        await this.pool.query('UPDATE vp_dispatchers SET last_seen = UTC_TIMESTAMP() WHERE faction_id = ? AND identifier = ?', [fid, identifier]);
    }

    async log(e: { factionId?: number | null; dispatchId?: number | null; unitId?: number | null; type: string; status?: string | null; reason?: string | null; actor?: Actor }) {
        const a = e.actor ?? SYSTEM;
        await this.pool.query('INSERT INTO vp_dispatch_activity (faction_id, dispatch_id, unit_id, type, status, reason, actor, actor_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
            e.factionId ?? null,
            e.dispatchId ?? null,
            e.unitId ?? null,
            e.type,
            e.status ?? null,
            e.reason?.slice(0, 255) ?? null,
            a.key,
            a.name,
        ]);
    }

    // ---------------------------------------------------------------- Einheiten

    async units(fid: number | null, ids?: number[]): Promise<UnitView[]> {
        const where = ids ? (ids.length ? 'id IN (?)' : '1 = 0') : fid != null ? 'faction_id = ?' : '1 = 1';
        const [rows] = await this.pool.query<Row[]>(`SELECT * FROM vp_units WHERE ${where} ORDER BY sort, name`, ids ? [ids] : fid != null ? [fid] : []);
        if (!rows.length) return [];
        const unitIds = rows.map((r) => Number(r.id));
        const [members] = await this.pool.query<Row[]>('SELECT * FROM vp_unit_members WHERE unit_id IN (?) ORDER BY joined_at', [unitIds]);
        const [asg] = await this.pool.query<Row[]>(
            `SELECT du.dispatch_id, du.unit_id, du.state, du.expires_at FROM vp_dispatch_units du JOIN vp_dispatches d ON d.id = du.dispatch_id
             WHERE du.unit_id IN (?) AND d.status IN (${OPEN_SQL}) ORDER BY du.assigned_at`,
            [unitIds],
        );
        return rows.map((r) => {
            const id = Number(r.id);
            const m = members
                .filter((x) => Number(x.unit_id) === id)
                .map((x) => {
                    const p = this.ctx.fivem.players.get(String(x.identifier));
                    return { identifier: String(x.identifier), name: String(x.name), online: !!p, onDuty: !!p?.onDuty, x: p?.x, y: p?.y };
                });
            const pos = m.find((x) => x.x != null);
            return {
                id,
                factionId: Number(r.faction_id),
                name: String(r.name),
                initials: String(r.initials),
                color: String(r.color),
                description: r.description ?? null,
                sort: Number(r.sort),
                homePostal: r.home_postal ?? null,
                noAuto: !!r.no_auto,
                status: r.status,
                statusReason: r.status_reason ?? null,
                statusAt: r.status_at,
                lastAssignedAt: r.last_assigned_at ?? null,
                members: m.map(({ identifier, name, online, onDuty }) => ({ identifier, name, online, onDuty })),
                position: pos ? { x: pos.x!, y: pos.y! } : null,
                assignments: asg
                    .filter((a) => Number(a.unit_id) === id)
                    .map((a) => ({ dispatchId: Number(a.dispatch_id), state: a.state, expiresAt: a.expires_at ?? null })),
            };
        });
    }

    async unit(id: number): Promise<UnitView | null> {
        return (await this.units(null, [id]))[0] ?? null;
    }

    async unitOf(identifier: string): Promise<UnitView | null> {
        const [r] = await this.pool.query<Row[]>('SELECT unit_id FROM vp_unit_members WHERE identifier = ?', [identifier]);
        return r[0] ? this.unit(Number(r[0].unit_id)) : null;
    }

    /** Hinweis (und optional Wegpunkt) an alle Mitglieder einer Einheit im Spiel. */
    private notifyUnit(u: UnitView, title: string, text: string, at?: { x: number | null; y: number | null; label?: string }) {
        for (const m of u.members) {
            this.ctx.queueCommand({ identifier: m.identifier, type: 'notify', title, text });
            if (at && at.x != null && at.y != null) this.ctx.queueCommand({ identifier: m.identifier, type: 'waypoint', x: at.x, y: at.y, label: at.label });
        }
    }

    /** Hinweis an alle, die in einer der Fraktionen gerade im Dienst sind. */
    private async notifyOnDuty(fids: number[], title: string, text: string, at?: { x: number | null; y: number | null }) {
        if (!fids.length) return;
        const [f] = await this.pool.query<Row[]>('SELECT job FROM vp_factions WHERE id IN (?)', [fids]);
        const jobs = new Set(f.map((r) => String(r.job)));
        for (const p of this.ctx.fivem.players.values()) {
            if (!p.onDuty || !jobs.has(p.job)) continue;
            this.ctx.queueCommand({ identifier: p.identifier, type: 'notify', title, text });
            if (at && at.x != null && at.y != null) this.ctx.queueCommand({ identifier: p.identifier, type: 'waypoint', x: at.x, y: at.y });
        }
    }

    async setUnitStatus(unitId: number, status: UnitStatus, reason: string | null, actor: Actor) {
        const u = await this.unit(unitId);
        if (!u || u.status === status) return;
        await this.pool.query('UPDATE vp_units SET status = ?, status_reason = ?, status_at = UTC_TIMESTAMP() WHERE id = ?', [status, reason, unitId]);
        await this.log({ factionId: u.factionId, unitId, type: 'unit_status', status, reason, actor });
        if (status === 'unavailable') {
            for (const a of u.assignments) await this.unassign(a.dispatchId, unitId, actor, 'Einheit nicht verfügbar');
        }
        if (status === 'available') await this.autoAssignFaction(u.factionId);
    }

    async joinUnit(unitId: number, who: Actor & { key: string }, by: Actor = who) {
        const u = await this.unit(unitId);
        if (!u) return;
        const current = await this.unitOf(who.key);
        if (current?.id === unitId) return;
        if (current) await this.leaveUnit(who.key, by);
        await this.pool.query('INSERT INTO vp_unit_members (identifier, unit_id, name) VALUES (?, ?, ?)', [who.key, unitId, who.name]);
        await this.log({ factionId: u.factionId, unitId, type: 'unit_join', reason: who.name, actor: by });
        // Erste Person in der Einheit → Einheit ist einsatzbereit
        if (u.status === 'unavailable') await this.setUnitStatus(unitId, 'available', null, SYSTEM);
    }

    async leaveUnit(identifier: string, by: Actor, reason?: string) {
        const u = await this.unitOf(identifier);
        if (!u) return;
        const name = u.members.find((m) => m.identifier === identifier)?.name ?? identifier;
        await this.pool.query('DELETE FROM vp_unit_members WHERE identifier = ?', [identifier]);
        await this.log({ factionId: u.factionId, unitId: u.id, type: 'unit_leave', reason: reason ? `${name} (${reason})` : name, actor: by });
        if (u.members.length <= 1) await this.setUnitStatus(u.id, 'unavailable', 'Keine Mitglieder', SYSTEM);
    }

    // ---------------------------------------------------------------- Einsätze

    async dispatchRow(id: number): Promise<Row | null> {
        const [r] = await this.pool.query<Row[]>('SELECT * FROM vp_dispatches WHERE id = ?', [id]);
        return r[0] ?? null;
    }

    async targets(id: number): Promise<number[]> {
        const [r] = await this.pool.query<Row[]>('SELECT faction_id FROM vp_dispatch_targets WHERE dispatch_id = ?', [id]);
        return r.map((x) => Number(x.faction_id));
    }

    /** Ort vervollständigen: PLZ → Koordinaten oder Koordinaten → nächste PLZ. */
    resolveLocation(i: { x?: number | null; y?: number | null; postal?: string | null }) {
        let x = i.x ?? null;
        let y = i.y ?? null;
        let postal = i.postal?.trim() || null;
        if ((x == null || y == null) && postal) {
            const p = postalByCode(postal);
            if (p) {
                x = p.x;
                y = p.y;
                postal = p.code;
            }
        } else if (x != null && y != null && !postal) {
            postal = nearestPostal(x, y)?.code ?? null;
        }
        return { x, y, postal };
    }

    async create(input: {
        message: string;
        description?: string | null;
        x?: number | null;
        y?: number | null;
        postal?: string | null;
        anon?: boolean;
        targets: number[];
        source: 'web' | 'game' | 'panic' | 'api';
        creator: Actor;
        creatorFaction?: number | null;
        status?: DispatchStatus;
    }): Promise<{ id: number; duplicateOf: number | null }> {
        const loc = this.resolveLocation(input);
        const targets = [...new Set(input.targets)];

        // Doppelte Meldung im Umkreis zusammenführen
        if (loc.x != null && loc.y != null && input.source !== 'panic') {
            for (const fid of targets) {
                const s = await this.settings(fid);
                if (!s.dedupRadius) continue;
                const [cand] = await this.pool.query<Row[]>(
                    `SELECT d.id, d.x, d.y FROM vp_dispatches d JOIN vp_dispatch_targets t ON t.dispatch_id = d.id
                     WHERE t.faction_id = ? AND d.status IN (${OPEN_SQL}) AND d.duplicate_of IS NULL AND d.x IS NOT NULL
                     AND d.created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE) ORDER BY d.created_at DESC`,
                    [fid, s.dedupMinutes],
                );
                const hit = cand.find((c) => distance({ x: Number(c.x), y: Number(c.y) }, { x: loc.x!, y: loc.y! }) <= s.dedupRadius);
                if (hit) {
                    const origId = Number(hit.id);
                    const [res] = await this.pool.query<any>(
                        `INSERT INTO vp_dispatches (message, description, x, y, postal, anon, creator, creator_name, creator_faction, source, status, status_reason, duplicate_of, closed_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'cancelled', 'Doppelte Meldung', ?, UTC_TIMESTAMP())`,
                        [input.message, input.description ?? null, loc.x, loc.y, loc.postal, !!input.anon, input.creator.key, input.creator.name, input.creatorFaction ?? null, input.source, origId],
                    );
                    const id = Number(res.insertId);
                    for (const t of targets) await this.pool.query('INSERT INTO vp_dispatch_targets (dispatch_id, faction_id) VALUES (?, ?)', [id, t]);
                    await this.pool.query('UPDATE vp_dispatches SET duplicates = duplicates + 1, updated_at = UTC_TIMESTAMP() WHERE id = ?', [origId]);
                    await this.log({ dispatchId: origId, type: 'duplicate', reason: `#${id}: ${input.message}`, actor: input.creator });
                    return { id, duplicateOf: origId };
                }
            }
        }

        const status = input.status ?? 'new';
        const [res] = await this.pool.query<any>(
            `INSERT INTO vp_dispatches (message, description, x, y, postal, anon, creator, creator_name, creator_faction, source, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [input.message, input.description ?? null, loc.x, loc.y, loc.postal, !!input.anon, input.creator.key, input.creator.name, input.creatorFaction ?? null, input.source, status],
        );
        const id = Number(res.insertId);
        for (const t of targets) await this.pool.query('INSERT INTO vp_dispatch_targets (dispatch_id, faction_id) VALUES (?, ?)', [id, t]);
        await this.log({ dispatchId: id, type: 'created', status, actor: input.creator });

        // Manuelle Fraktionen: alle Einheiten informieren; automatische: nächste Einheit anfragen
        for (const fid of targets) {
            const m = await this.mode(fid);
            if (m.effective === 'auto') continue;
            for (const u of await this.units(fid)) {
                if (u.status === 'unavailable') continue;
                this.notifyUnit(u, `Neuer Einsatz #${id}`, `${input.message}${loc.postal ? ` · PLZ ${loc.postal}` : ''}`);
            }
        }
        await this.autoAssign(id);
        return { id, duplicateOf: null };
    }

    /** Fragt pro Zielfraktion im Modus „Automatisch“ die passendste freie Einheit an. */
    async autoAssign(dispatchId: number) {
        const d = await this.dispatchRow(dispatchId);
        if (!d || !['new', 'unassigned'].includes(d.status)) return;
        const [declined] = await this.pool.query<Row[]>('SELECT unit_id FROM vp_dispatch_declines WHERE dispatch_id = ?', [dispatchId]);
        const skip = new Set(declined.map((r) => Number(r.unit_id)));
        for (const fid of await this.targets(dispatchId)) {
            if ((await this.mode(fid)).effective !== 'auto') continue;
            const [has] = await this.pool.query<Row[]>(
                'SELECT 1 FROM vp_dispatch_units du JOIN vp_units u ON u.id = du.unit_id WHERE du.dispatch_id = ? AND u.faction_id = ? LIMIT 1',
                [dispatchId, fid],
            );
            if (has.length) continue;
            const free = (await this.units(fid)).filter((u) => u.status === 'available' && u.members.length && !u.noAuto && !u.assignments.length && !skip.has(u.id));
            if (!free.length) continue;
            const at = d.x != null ? { x: Number(d.x), y: Number(d.y) } : null;
            free.sort((a, b) => {
                if (at && a.position && b.position) return distance(a.position, at) - distance(b.position, at);
                if (at && (a.position || b.position)) return a.position ? -1 : 1;
                return new Date(a.lastAssignedAt ?? 0).getTime() - new Date(b.lastAssignedAt ?? 0).getTime();
            });
            await this.assign(dispatchId, free[0].id, 'pending', SYSTEM);
        }
    }

    async autoAssignFaction(fid: number) {
        if ((await this.mode(fid)).effective !== 'auto') return;
        const [open] = await this.pool.query<Row[]>(
            `SELECT d.id FROM vp_dispatches d JOIN vp_dispatch_targets t ON t.dispatch_id = d.id WHERE t.faction_id = ? AND d.status IN ('new','unassigned') ORDER BY d.created_at`,
            [fid],
        );
        for (const r of open) await this.autoAssign(Number(r.id));
    }

    /** Einheit zuweisen: „pending“ = Anfrage mit Frist, „accepted“ = verbindlich. */
    async assign(dispatchId: number, unitId: number, state: 'pending' | 'accepted', actor: Actor) {
        const u = await this.unit(unitId);
        const d = await this.dispatchRow(dispatchId);
        if (!u || !d) return;
        const s = await this.settings(u.factionId);
        await this.pool.query(
            `INSERT INTO vp_dispatch_units (dispatch_id, unit_id, state, assigned_by, expires_at) VALUES (?, ?, ?, ?, ${state === 'pending' ? 'DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND)' : 'NULL'})
             ON DUPLICATE KEY UPDATE state = VALUES(state), assigned_by = VALUES(assigned_by), expires_at = VALUES(expires_at), assigned_at = UTC_TIMESTAMP()`,
            state === 'pending' ? [dispatchId, unitId, state, actor.name, s.acceptSeconds] : [dispatchId, unitId, state, actor.name],
        );
        await this.pool.query('DELETE FROM vp_dispatch_declines WHERE dispatch_id = ? AND unit_id = ?', [dispatchId, unitId]);
        await this.pool.query('UPDATE vp_units SET last_assigned_at = UTC_TIMESTAMP() WHERE id = ?', [unitId]);
        await this.pool.query('UPDATE vp_dispatches SET updated_at = UTC_TIMESTAMP() WHERE id = ?', [dispatchId]);
        await this.log({ factionId: u.factionId, dispatchId, unitId, type: state === 'pending' ? 'requested' : 'assigned', reason: u.name, actor });
        if (state === 'accepted') {
            await this.onAccepted(d, u);
            this.notifyUnit(u, `Einsatz #${dispatchId} zugewiesen`, String(d.message), { x: d.x, y: d.y });
        } else {
            this.notifyUnit(u, `Einsatz #${dispatchId} angefragt`, `${d.message} – im Tablet annehmen (${s.acceptSeconds} s)`);
        }
    }

    private async onAccepted(d: Row, u: UnitView) {
        if (['new', 'unassigned'].includes(d.status)) await this.setStatusRaw(Number(d.id), 'assigned', null, SYSTEM);
        if (u.status === 'available') await this.setUnitStatus(u.id, 'busy', `Einsatz #${d.id}`, SYSTEM);
    }

    /** Antwort einer Einheit auf eine Anfrage. */
    async respond(dispatchId: number, unitId: number, accept: boolean, actor: Actor, reason?: string | null) {
        const [r] = await this.pool.query<Row[]>("SELECT * FROM vp_dispatch_units WHERE dispatch_id = ? AND unit_id = ? AND state = 'pending'", [dispatchId, unitId]);
        if (!r[0]) return false;
        const u = (await this.unit(unitId))!;
        const d = (await this.dispatchRow(dispatchId))!;
        if (accept) {
            await this.pool.query("UPDATE vp_dispatch_units SET state = 'accepted', expires_at = NULL WHERE dispatch_id = ? AND unit_id = ?", [dispatchId, unitId]);
            await this.log({ factionId: u.factionId, dispatchId, unitId, type: 'accepted', reason: u.name, actor });
            await this.onAccepted(d, u);
            this.notifyUnit(u, `Einsatz #${dispatchId} angenommen`, String(d.message), { x: d.x, y: d.y });
        } else {
            await this.pool.query('DELETE FROM vp_dispatch_units WHERE dispatch_id = ? AND unit_id = ?', [dispatchId, unitId]);
            await this.pool.query('INSERT IGNORE INTO vp_dispatch_declines (dispatch_id, unit_id) VALUES (?, ?)', [dispatchId, unitId]);
            await this.log({ factionId: u.factionId, dispatchId, unitId, type: 'declined', reason: reason ? `${u.name}: ${reason}` : u.name, actor });
            await this.release(dispatchId);
            await this.autoAssign(dispatchId);
        }
        return true;
    }

    async unassign(dispatchId: number, unitId: number, actor: Actor, reason?: string) {
        const [res] = await this.pool.query<any>('DELETE FROM vp_dispatch_units WHERE dispatch_id = ? AND unit_id = ?', [dispatchId, unitId]);
        if (!res.affectedRows) return;
        const u = await this.unit(unitId);
        await this.log({ factionId: u?.factionId, dispatchId, unitId, type: 'unassigned', reason: reason ? `${u?.name}: ${reason}` : u?.name, actor });
        if (u) await this.freeUnit(u);
        await this.release(dispatchId);
    }

    /** Keine verbindliche Einheit mehr → zurück auf „nicht zugewiesen“. */
    private async release(dispatchId: number) {
        const d = await this.dispatchRow(dispatchId);
        if (!d || !['assigned', 'en_route', 'on_scene'].includes(d.status)) return;
        const [acc] = await this.pool.query<Row[]>("SELECT 1 FROM vp_dispatch_units WHERE dispatch_id = ? AND state = 'accepted' LIMIT 1", [dispatchId]);
        if (!acc.length) {
            await this.setStatusRaw(dispatchId, 'unassigned', 'Keine Einheit mehr zugewiesen', SYSTEM);
            // Neue Lage: frühere Absagen zählen nicht mehr, alle Einheiten dürfen wieder angefragt werden
            await this.pool.query('DELETE FROM vp_dispatch_declines WHERE dispatch_id = ?', [dispatchId]);
            await this.autoAssign(dispatchId);
        }
    }

    /** Einheit ohne laufenden Einsatz wieder freigeben. */
    private async freeUnit(u: UnitView) {
        if (u.status !== 'busy') return;
        const [acc] = await this.pool.query<Row[]>(
            `SELECT 1 FROM vp_dispatch_units du JOIN vp_dispatches d ON d.id = du.dispatch_id WHERE du.unit_id = ? AND du.state = 'accepted' AND d.status IN (${OPEN_SQL}) LIMIT 1`,
            [u.id],
        );
        if (!acc.length) await this.setUnitStatus(u.id, 'available', 'Einsatz beendet', SYSTEM);
    }

    private async setStatusRaw(dispatchId: number, status: DispatchStatus, reason: string | null, actor: Actor) {
        const closed = (CLOSED as readonly string[]).includes(status);
        await this.pool.query(`UPDATE vp_dispatches SET status = ?, status_reason = ?, updated_at = UTC_TIMESTAMP(), closed_at = ${closed ? 'UTC_TIMESTAMP()' : 'NULL'} WHERE id = ?`, [
            status,
            reason,
            dispatchId,
        ]);
        await this.log({ dispatchId, type: 'status', status, reason, actor });
    }

    async setStatus(dispatchId: number, status: DispatchStatus, reason: string | null, actor: Actor) {
        const d = await this.dispatchRow(dispatchId);
        if (!d || d.status === status) return;
        await this.setStatusRaw(dispatchId, status, reason, actor);
        if ((CLOSED as readonly string[]).includes(status)) {
            await this.pool.query("DELETE FROM vp_dispatch_units WHERE dispatch_id = ? AND state = 'pending'", [dispatchId]);
            const [acc] = await this.pool.query<Row[]>("SELECT unit_id FROM vp_dispatch_units WHERE dispatch_id = ? AND state = 'accepted'", [dispatchId]);
            for (const r of acc) {
                const u = await this.unit(Number(r.unit_id));
                if (u) await this.freeUnit(u);
            }
        } else if (status === 'need_assistance') {
            await this.notifyOnDuty(await this.targets(dispatchId), `Verstärkung benötigt: Einsatz #${dispatchId}`, `${d.message}${d.postal ? ` · PLZ ${d.postal}` : ''}${reason ? ` – ${reason}` : ''}`);
        } else if (status === 'unassigned' || status === 'new') {
            await this.autoAssign(dispatchId);
        }
    }

    /** Panikknopf: sofortiger Einsatz „Verstärkung benötigt“ an der Position, Hinweis und Wegpunkt an alle im Dienst. */
    async panic(identifier: string): Promise<{ id: number } | { error: string }> {
        const p = this.ctx.fivem.players.get(identifier);
        if (!p) return { error: 'Panikknopf geht nur im Spiel.' };
        const last = this.panicAt.get(identifier) ?? 0;
        if (Date.now() - last < 30_000) return { error: 'Panikknopf wurde gerade erst ausgelöst.' };
        const [f] = await this.pool.query<Row[]>('SELECT id, modules FROM vp_factions WHERE job = ? AND enabled = 1', [p.job]);
        const mods = f[0] ? (typeof f[0].modules === 'string' ? JSON.parse(f[0].modules) : f[0].modules) : [];
        if (!f[0] || !mods.includes('dispatch')) return { error: 'Deine Fraktion nutzt keine Leitstelle.' };
        this.panicAt.set(identifier, Date.now());
        const fid = Number(f[0].id);
        const r = await this.create({
            message: `Panikknopf: ${p.name}`,
            description: 'Automatisch ausgelöst. Kollege benötigt sofort Hilfe.',
            x: p.x,
            y: p.y,
            targets: [fid],
            source: 'panic',
            creator: { key: identifier, name: p.name },
            creatorFaction: fid,
            status: 'need_assistance',
        });
        const d = await this.dispatchRow(r.id);
        await this.notifyOnDuty([fid], `PANIKKNOPF: ${p.name}`, `Einsatz #${r.id}${d?.postal ? ` · PLZ ${d.postal}` : ''}`, { x: p.x, y: p.y });
        return { id: r.id };
    }

    // ---------------------------------------------------------------- Takt (alle paar Sekunden)

    /** Fristen, Eskalation, Abmeldungen, Einheiten-Abgleich mit dem Spiel, Erinnerungen. */
    async tick() {
        if (this.ticking || !this.ctx.pool || !this.ctx.config.setupComplete) return;
        this.ticking = true;
        try {
            const pool = this.pool;
            // Abgelaufene Anfragen: wie Ablehnung, nächste Einheit ist dran
            const [expired] = await pool.query<Row[]>("SELECT dispatch_id, unit_id FROM vp_dispatch_units WHERE state = 'pending' AND expires_at <= UTC_TIMESTAMP()");
            for (const r of expired) {
                const did = Number(r.dispatch_id);
                const uid = Number(r.unit_id);
                const u = await this.unit(uid);
                await pool.query('DELETE FROM vp_dispatch_units WHERE dispatch_id = ? AND unit_id = ?', [did, uid]);
                await pool.query('INSERT IGNORE INTO vp_dispatch_declines (dispatch_id, unit_id) VALUES (?, ?)', [did, uid]);
                await this.log({ factionId: u?.factionId, dispatchId: did, unitId: uid, type: 'timeout', reason: u?.name });
                await this.release(did);
                await this.autoAssign(did);
            }

            // Eskalation: zu lange ohne Einheit
            const [waiting] = await pool.query<Row[]>(
                `SELECT d.id, d.message, d.postal, TIMESTAMPDIFF(SECOND, d.created_at, UTC_TIMESTAMP()) AS age FROM vp_dispatches d WHERE d.status IN ('new','unassigned') AND d.escalated = 0`,
            );
            for (const d of waiting) {
                const fids = await this.targets(Number(d.id));
                const due: number[] = [];
                for (const fid of fids) if (Number(d.age) >= (await this.settings(fid)).maxWaitSeconds) due.push(fid);
                if (!due.length) continue;
                await pool.query('UPDATE vp_dispatches SET escalated = 1 WHERE id = ?', [d.id]);
                await this.log({ dispatchId: Number(d.id), type: 'escalated', reason: `seit ${Math.round(Number(d.age) / 60)} min ohne Einheit` });
                await this.notifyOnDuty(due, `Einsatz #${d.id} ohne Einheit`, `${d.message}${d.postal ? ` · PLZ ${d.postal}` : ''}`);
            }

            // Disponenten ohne Aktivität abmelden
            const [idle] = await pool.query<Row[]>(`SELECT faction_id, identifier FROM vp_dispatchers WHERE last_seen < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${DISPATCHER_TIMEOUT_MIN} MINUTE)`);
            for (const r of idle) await this.signOff(Number(r.faction_id), String(r.identifier), SYSTEM, 'automatisch (keine Aktivität)');

            if (this.ctx.fivemConnected) {
                // Einheiten-Mitglieder, die nicht mehr im Dienst oder im Spiel sind
                const [members] = await pool.query<Row[]>('SELECT m.identifier, f.job FROM vp_unit_members m JOIN vp_units u ON u.id = m.unit_id JOIN vp_factions f ON f.id = u.faction_id');
                for (const m of members) {
                    const p = this.ctx.fivem.players.get(String(m.identifier));
                    const why = !p ? 'Spiel verlassen' : p.job !== m.job ? 'Jobwechsel' : !p.onDuty ? 'Dienstende' : null;
                    if (why) await this.leaveUnit(String(m.identifier), SYSTEM, why);
                }
                // Erinnerung „Bitte einer Einheit beitreten“
                const fs = await this.factions();
                const [inUnit] = await pool.query<Row[]>('SELECT identifier FROM vp_unit_members');
                const assigned = new Set(inUnit.map((r) => String(r.identifier)));
                for (const f of fs) {
                    const s = await this.settings(f.id);
                    if (!s.requireUnit) continue;
                    for (const p of this.ctx.fivem.players.values()) {
                        if (p.job !== f.job || !p.onDuty || assigned.has(p.identifier)) continue;
                        const last = this.reminded.get(p.identifier) ?? 0;
                        if (Date.now() - last < s.requireUnitSeconds * 1000) continue;
                        this.reminded.set(p.identifier, Date.now());
                        this.ctx.queueCommand({ identifier: p.identifier, type: 'notify', title: 'Leitstelle', text: 'Bitte tritt im Tablet einer Einheit bei.' });
                    }
                }
            }

            // Automatische Zuweisung erneut versuchen (z. B. Einheit ist frei geworden)
            for (const f of await this.factions()) await this.autoAssignFaction(f.id);
        } finally {
            this.ticking = false;
        }
    }
}
