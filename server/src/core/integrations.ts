/**
 * Anbindungen an andere Scripts im Spiel (über die vantpad-Resource):
 *  - Emergency Dispatch (LoveRP): besetzte Fahrzeuge mit Funkrufname, Status (FMS), Funkkanal und Einsatznummer,
 *    besetzte Leitstellen. Die Resource liest sie über die offiziellen Exports `mannedvehicles` / `mannedcontrol`
 *    und schickt sie mit dem Spielerstand. VantPad zeigt sie auf der Livemap und in der Leitstelle.
 *  - Sperrzonen (kl_ld-sperrzonen): Zonen werden als Kreis-Marker auf der Livemap gezeigt (Kennung `sperrzone:<id>`).
 *  - Radar (Geschwindigkeitsmesser): Fahndungsliste nach Kennzeichen und Personen.
 * Alles nur über Schnittstellen der Scripts; deren Code bleibt unverändert.
 */
import type { AppContext } from '../context.js';
import type { Row } from '../db/pool.js';
import { styleFor } from './emdStyles.js';

export interface EmdUnit {
    source: number;
    /** Funkrufname, z. B. „Florian Vantage 1/83-1“ */
    callsign: string;
    vehicleType: string | null;
    job: string | null;
    /** FMS-Status (1–9) bzw. Status-Text aus Emergency Dispatch */
    status: string | null;
    radioMode: string | null;
    radioChannel: string | null;
    dispatch: string | null;
    department: string | null;
}

export interface EmdControl {
    source: number;
    job: string | null;
    radioChannel: string | null;
    status: string | null;
}

export interface EmdState {
    units: EmdUnit[];
    control: EmdControl[];
    updatedAt: number;
}

/** Bedeutung der FMS-Status (wie im Digitalfunk üblich). */
export const FMS: Record<string, string> = {
    '0': 'Notruf',
    '1': 'Einsatzbereit über Funk',
    '2': 'Einsatzbereit auf Wache',
    '3': 'Einsatz übernommen',
    '4': 'Am Einsatzort',
    '5': 'Sprechwunsch',
    '6': 'Nicht einsatzbereit',
    '7': 'Patient aufgenommen',
    '8': 'Am Transportziel',
    '9': 'Fremdanmeldung',
};

const emd = new WeakMap<AppContext, EmdState>();

export function setEmdState(ctx: AppContext, state: { units: EmdUnit[]; control: EmdControl[] } | null) {
    if (!state) emd.delete(ctx);
    else emd.set(ctx, { ...state, updatedAt: Date.now() });
}

/** Emergency-Dispatch-Stand, nur solange die Resource ihn aktuell meldet (älter als 30 s = nicht mehr gültig). */
export function getEmdState(ctx: AppContext): EmdState | null {
    const s = emd.get(ctx);
    if (!s || Date.now() - s.updatedAt > 30_000) return null;
    return s;
}

/** Emergency-Dispatch-Fahrzeug je Spieler (für Livemap und Leitstelle). */
export function emdUnitByIdentifier(ctx: AppContext): Map<string, EmdUnit> {
    const s = getEmdState(ctx);
    const out = new Map<string, EmdUnit>();
    if (!s) return out;
    const bySource = new Map([...ctx.fivem.players.values()].map((p) => [p.source, p.identifier]));
    for (const u of s.units) {
        const id = bySource.get(u.source);
        if (id) out.set(id, u);
    }
    return out;
}

export interface EmdVehicle {
    callsign: string;
    job: string | null;
    status: string | null;
    statusText: string | null;
    vehicleType: string | null;
    radioMode: string | null;
    radioChannel: string | null;
    dispatch: string | null;
    department: string | null;
    crew: { identifier: string | null; name: string; source: number }[];
    position: { x: number; y: number } | null;
    /** Darstellung in VantPad (in der Leitstelle einstellbar): Symbol, Farbe, Anzeigename */
    icon: string;
    color: string | null;
    label: string | null;
}

/**
 * Besetzte Emergency-Dispatch-Fahrzeuge, nach Funkrufname gruppiert (Besatzung, Position des ersten georteten Insassen).
 * `jobs` = nur diese Jobs (null = alle). Leer, wenn Emergency Dispatch gerade nichts meldet.
 */
export function emdVehicles(ctx: AppContext, jobs: Set<string> | null): EmdVehicle[] {
    const st = getEmdState(ctx);
    if (!st) return [];
    const bySource = new Map([...ctx.fivem.players.values()].map((p) => [p.source, p]));
    const groups = new Map<string, EmdVehicle>();
    for (const u of st.units) {
        const p = bySource.get(u.source);
        const job = u.job ?? p?.job ?? null;
        if (jobs && (!job || !jobs.has(job))) continue;
        const style = styleFor(ctx, job, u.callsign, u.vehicleType);
        if (style.hidden) continue;
        const g = groups.get(u.callsign) ?? {
            callsign: u.callsign,
            job,
            status: u.status,
            statusText: u.status != null ? (FMS[u.status] ?? null) : null,
            vehicleType: u.vehicleType,
            radioMode: u.radioMode,
            radioChannel: u.radioChannel,
            dispatch: u.dispatch,
            department: u.department,
            crew: [],
            position: null,
            icon: style.icon,
            color: style.color,
            label: style.label,
        };
        g.crew.push({ identifier: p?.identifier ?? null, name: p?.name ?? `Spieler ${u.source}`, source: u.source });
        if (p && !g.position && !p.hidden) g.position = { x: p.x, y: p.y };
        groups.set(u.callsign, g);
    }
    return [...groups.values()].sort((a, b) => a.callsign.localeCompare(b.callsign, 'de'));
}

/** Besetzte Emergency-Dispatch-Leitstellen (Disponenten mit Funkkanal). */
export function emdControl(ctx: AppContext, jobs: Set<string> | null) {
    const st = getEmdState(ctx);
    if (!st) return [];
    const bySource = new Map([...ctx.fivem.players.values()].map((p) => [p.source, p]));
    return st.control
        .map((c) => {
            const p = bySource.get(c.source);
            return { job: c.job ?? p?.job ?? null, name: p?.name ?? `Spieler ${c.source}`, identifier: p?.identifier ?? null, radioChannel: c.radioChannel, status: c.status };
        })
        .filter((c) => !jobs || (c.job != null && jobs.has(c.job)));
}

/** Funkkanäle im Einsatz: welche Fahrzeuge und Leitstellen auf welchem Kanal sind. */
export function emdChannels(vehicles: EmdVehicle[], control: ReturnType<typeof emdControl>) {
    const ch = new Map<string, { channel: string; vehicles: string[]; control: string[] }>();
    const get = (k: string) => ch.get(k) ?? ch.set(k, { channel: k, vehicles: [], control: [] }).get(k)!;
    for (const v of vehicles) if (v.radioChannel) get(v.radioChannel).vehicles.push(v.callsign);
    for (const c of control) if (c.radioChannel) get(c.radioChannel).control.push(c.name);
    return [...ch.values()].sort((a, b) => a.channel.localeCompare(b.channel, 'de', { numeric: true }));
}

/** Sperrzonen aus dem Spiel abgleichen: Liste ersetzt den bisherigen Stand (Marker `sperrzone:<id>`). */
export async function syncZones(ctx: AppContext, zones: { id: string; x: number; y: number; radius: number; reason: string; job?: string | null }[], full: boolean) {
    const pool = ctx.requirePool();
    const keys = zones.map((z) => `sperrzone:${z.id}`);
    for (const z of zones) {
        let fid: number | null = null;
        if (z.job) {
            const [f] = await pool.query<Row[]>('SELECT id FROM vp_factions WHERE job = ?', [z.job]);
            fid = f[0] ? Number(f[0].id) : null;
        }
        const key = `sperrzone:${z.id}`;
        const name = `Sperrzone${z.reason ? `: ${z.reason}` : ''}`.slice(0, 80);
        const [ex] = await pool.query<Row[]>('SELECT id FROM vp_map_markers WHERE ext_key = ? AND deleted_at IS NULL', [key]);
        if (ex[0]) {
            // Ablauf bei jeder Meldung erneuern: solange das Script die Zone meldet, bleibt sie sichtbar
            await pool.query('UPDATE vp_map_markers SET x = ?, y = ?, radius = ?, name = ?, expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 12 HOUR) WHERE id = ?', [z.x, z.y, Math.max(5, Math.round(z.radius)), name, ex[0].id]);
        } else {
            // Sperrzonen sind für alle Fraktionen mit Livemap sichtbar (öffentlich), Ablauf nach 12 h als Sicherheitsnetz
            await pool.query(
                "INSERT INTO vp_map_markers (faction_id, type, x, y, radius, name, description, color, icon, public, expires_at, creator_name, source, ext_key) VALUES (?, 'circle', ?, ?, ?, ?, ?, '#f43f5e', 'block', 1, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 12 HOUR), 'Sperrzonen-Script', 'game', ?)",
                [fid, z.x, z.y, Math.max(5, Math.round(z.radius)), name, z.reason ? z.reason.slice(0, 500) : null, key],
            );
        }
    }
    if (full) {
        // Zonen, die es im Spiel nicht mehr gibt, entfernen
        if (keys.length) await pool.query("UPDATE vp_map_markers SET deleted_at = UTC_TIMESTAMP() WHERE deleted_at IS NULL AND ext_key LIKE 'sperrzone:%' AND ext_key NOT IN (?)", [keys]);
        else await pool.query("UPDATE vp_map_markers SET deleted_at = UTC_TIMESTAMP() WHERE deleted_at IS NULL AND ext_key LIKE 'sperrzone:%'");
    }
}

export async function removeZone(ctx: AppContext, id: string | null) {
    const pool = ctx.requirePool();
    if (id == null) await pool.query("UPDATE vp_map_markers SET deleted_at = UTC_TIMESTAMP() WHERE deleted_at IS NULL AND ext_key LIKE 'sperrzone:%'");
    else await pool.query('UPDATE vp_map_markers SET deleted_at = UTC_TIMESTAMP() WHERE deleted_at IS NULL AND ext_key = ?', [`sperrzone:${id}`]);
}

const normPlate = (p: string) => p.replace(/\s+/g, '').toUpperCase();

/**
 * Fahndungsliste fürs Radar: gesuchte Kennzeichen (Fahrzeugfahndung) und Kennzeichen der Fahrzeuge gesuchter Personen.
 * Schlüssel = Kennzeichen ohne Leerzeichen, Großbuchstaben.
 */
export async function wantedPlates(ctx: AppContext): Promise<Record<string, { reason: string; kind: 'vehicle' | 'person'; name?: string }>> {
    const pool = ctx.requirePool();
    const out: Record<string, { reason: string; kind: 'vehicle' | 'person'; name?: string }> = {};
    const [v] = await pool.query<Row[]>('SELECT plate, wanted_reason FROM vp_vehicle_props WHERE wanted = 1 AND (wanted_until IS NULL OR wanted_until > UTC_TIMESTAMP()) LIMIT 2000');
    for (const r of v) out[normPlate(String(r.plate))] = { reason: String(r.wanted_reason ?? 'Fahrzeugfahndung'), kind: 'vehicle' };
    const [c] = await pool.query<Row[]>('SELECT identifier, wanted_reason FROM vp_citizen_props WHERE wanted = 1 AND (wanted_until IS NULL OR wanted_until > UTC_TIMESTAMP()) LIMIT 500');
    if (c.length && ctx.adapter) {
        for (const r of c) {
            const person = await ctx.adapter.getCitizen(String(r.identifier)).catch(() => null);
            for (const veh of await ctx.adapter.vehiclesOf(String(r.identifier)).catch(() => [])) {
                const k = normPlate(veh.plate);
                if (!out[k]) out[k] = { reason: String(r.wanted_reason ?? 'Personenfahndung'), kind: 'person', name: person ? `${person.firstname} ${person.lastname}` : undefined };
            }
        }
    }
    return out;
}
