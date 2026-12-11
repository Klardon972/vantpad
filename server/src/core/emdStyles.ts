/**
 * Darstellung der Emergency-Dispatch-Fahrzeuge in VantPad (Symbol, Farbe, Anzeigename).
 *
 * VantPad merkt sich jedes Fahrzeug, das Emergency Dispatch als besetzt meldet (vp_emd_units), und alle
 * Fahrzeugtypen aus dem Export `vehtypes` (vp_emd_types). In der Leitstelle lässt sich je Fahrzeugtyp und je
 * Fahrzeug einstellen, wie es auf Livemap und Leitstelle erscheint. Reihenfolge: Fahrzeug > Fahrzeugtyp > Vorschlag.
 * Emergency Dispatch selbst bleibt unverändert (nur offizielle Exports).
 */
import type { AppContext } from '../context.js';
import type { Row } from '../db/pool.js';

export const ICON_IDS = [
    'rtw', 'ktw', 'nef', 'heli', 'cross', 'fire', 'ladder', 'rw', 'elw', 'flame', 'boat',
    'police', 'civil', 'moto', 'bike', 'bus', 'dog', 'swat', 'badge', 'car', 'truck', 'tow', 'person', 'station', 'star', 'star2',
    'jet', 'cargo', 'tank', 'apc', 'mtruck', 'offroad', 'drone', 'sub', 'navy', 'para', 'rocket', 'airdef', 'radar', 'infantry', 'hq',
] as const;

export interface EmdStyle {
    icon: string;
    color: string | null;
    label: string | null;
    hidden: boolean;
}

interface StyleRow {
    icon: string | null;
    color: string | null;
    label?: string | null;
    hidden?: boolean;
}
interface Cache {
    units: Map<string, StyleRow>;
    types: Map<string, StyleRow>;
    loadedAt: number;
    loading: Promise<void> | null;
}
const caches = new WeakMap<AppContext, Cache>();
const seen = new WeakMap<AppContext, Map<string, number>>();
const k = (job: string | null, name: string) => `${job ?? ''}\u0000${name}`;

/** Symbol-Vorschlag aus dem Fahrzeugtyp bzw. Funkrufnamen (übliche Kürzel im deutschen Rettungs-/Feuerwehrwesen). */
const RULES: [string, string[]][] = [
    // Militär (vor Polizei/Rettung, damit z. B. „Panzer“ nicht als Pkw endet)
    ['jet', ['JET', 'KAMPFJET', 'EUROFIGHTER', 'TORNADO', 'LAZER', 'HYDRA', 'F16', 'F35', 'TAIFUN']],
    ['cargo', ['TRANSALL', 'A400M', 'TITAN', 'CARGOPLANE', 'TRANSPORTFLUGZEUG']],
    ['tank', ['PANZER', 'KPZ', 'LEOPARD', 'RHINO', 'TANK', 'PZH']],
    ['apc', ['APC', 'SPZ', 'TPZ', 'BOXER', 'FUCHS', 'DINGO', 'WIESEL', 'PUMA', 'MARDER', 'INSURGENT', 'GEPANZERT']],
    ['drone', ['DROHNE', 'DROHN', 'UAV', 'DRONE']],
    ['sub', ['UBOOT', 'U-BOOT', 'SUBMARINE']],
    ['navy', ['MARINE', 'FREGATTE', 'KORVETTE', 'NAVY']],
    ['rocket', ['MARS', 'RAKETE', 'RAKETENWERFER']],
    ['airdef', ['FLAK', 'FLUGABWEHR', 'LUFTABWEHR', 'PATRIOT', 'GEPARD']],
    ['mtruck', ['MAN', 'BARRACKS', 'MIL-LKW', 'MILLKW', 'UNIMOG', 'ZETROS']],
    ['heli', ['RTH', 'ITH', 'HELI', 'POLHUB', 'HUBSCHRAUBER', 'AIR', 'LUFTWAFFE', 'CHRISTOPH']],
    ['nef', ['NEF', 'NAW', 'NOTARZT', 'KDOW']],
    ['rtw', ['RTW', 'ITW', 'MZF']],
    ['ktw', ['KTW']],
    ['ladder', ['DLK', 'DL', 'DREHLEITER', 'TMF', 'HAB']],
    ['elw', ['ELW', 'KDW', 'KEF']],
    ['rw', ['RW', 'GW', 'GWL', 'VRW', 'HILF']],
    ['fire', ['HLF', 'LF', 'TLF', 'MLF', 'KLF', 'TSF', 'FW', 'FLORIAN']],
    ['boat', ['BOOT', 'MZB', 'RTB', 'WASSER']],
    ['moto', ['KRAD', 'MOTORRAD', 'MOTO', 'BIKE']],
    ['civil', ['ZIVIL', 'ZIV', 'KRIPO']],
    ['swat', ['SEK', 'MEK', 'SWAT', 'BFE', 'GSG']],
    ['dog', ['HUND', 'DH', 'K9']],
    ['bus', ['GEFKW', 'GRUKW', 'HGRUKW', 'BUS', 'GKW']],
    ['tow', ['ASW', 'ABSCHLEPP', 'TOW']],
    ['police', ['FUSTW', 'STREIFE', 'FUSTKW', 'POL', 'ADAM', 'LINCOLN']],
];
function match(text: string): string | null {
    const t = text.toUpperCase();
    for (const [id, words] of RULES) if (words.some((w) => new RegExp(`(^|[^A-Z])${w}([^A-Z]|$)`).test(t))) return id;
    return null;
}

/** Symbol-Vorschlag: erst aus dem Fahrzeugtyp, dann aus dem Funkrufnamen, zuletzt aus dem Job (übliche deutsche Kürzel). */
export function guessIcon(type: string | null, callsign: string, job: string | null): string {
    const byType = type ? match(type) : null;
    if (byType) return byType;
    const byName = match(callsign);
    if (byName) return byName;
    const j = (job ?? '').toLowerCase();
    if (/ambulance|ems|medic|rett|drk/.test(j)) return 'rtw';
    if (/fire|feuer|fd/.test(j)) return 'fire';
    if (/police|polizei|lspd|sheriff|bcso|sast|fib/.test(j)) return 'police';
    if (/army|military|militaer|militär|bundeswehr|navy|airforce|luftwaffe|marine|soldat/.test(j)) return 'apc';
    return 'car';
}

async function load(ctx: AppContext): Promise<Cache> {
    let c = caches.get(ctx);
    if (!c) caches.set(ctx, (c = { units: new Map(), types: new Map(), loadedAt: 0, loading: null }));
    if (Date.now() - c.loadedAt < 60_000 || !ctx.pool) return c;
    c.loading ??= (async () => {
        try {
            const pool = ctx.requirePool();
            const [u] = await pool.query<Row[]>('SELECT job, callsign, icon, color, label, hidden FROM vp_emd_units WHERE icon IS NOT NULL OR color IS NOT NULL OR label IS NOT NULL OR hidden = 1');
            const [t] = await pool.query<Row[]>('SELECT job, vehicle_type, icon, color FROM vp_emd_types WHERE icon IS NOT NULL OR color IS NOT NULL');
            c!.units = new Map(u.map((r) => [k(r.job, String(r.callsign)), { icon: r.icon ?? null, color: r.color ?? null, label: r.label ?? null, hidden: !!r.hidden }]));
            c!.types = new Map(t.map((r) => [k(r.job, String(r.vehicle_type)), { icon: r.icon ?? null, color: r.color ?? null }]));
            c!.loadedAt = Date.now();
        } catch {
            // Tabelle fehlt (Migration noch nicht gelaufen) oder Datenbank weg: Vorschläge verwenden
            c!.loadedAt = Date.now();
        } finally {
            c!.loading = null;
        }
    })();
    await c.loading;
    return c;
}

/** Einstellungen neu laden (nach dem Speichern). */
export async function reloadStyles(ctx: AppContext) {
    const c = caches.get(ctx);
    if (c) c.loadedAt = 0;
    await load(ctx);
}

/** Vorab laden, damit styleFor (synchron) die gespeicherten Werte kennt. */
export const ensureStyles = (ctx: AppContext) => load(ctx);

export function styleFor(ctx: AppContext, job: string | null, callsign: string, type: string | null): EmdStyle {
    const c = caches.get(ctx);
    const u = c?.units.get(k(job, callsign));
    const t = type ? c?.types.get(k(job, type)) : undefined;
    return {
        icon: u?.icon ?? t?.icon ?? guessIcon(type, callsign, job),
        color: u?.color ?? t?.color ?? null,
        label: u?.label ?? null,
        hidden: !!u?.hidden,
    };
}

/**
 * Gemeldete Fahrzeuge und Fahrzeugtypen merken (für die Einstellungen). Schreibt nur Neues bzw. höchstens alle
 * 10 Minuten „zuletzt gesehen“, damit der Spielerstand alle paar Sekunden keine Last erzeugt.
 */
export async function rememberEmd(
    ctx: AppContext,
    units: { callsign: string; job: string | null; vehicleType: string | null; department: string | null }[],
    types: { job: string | null; vehicleType: string }[] | undefined,
) {
    if (!ctx.pool) return;
    let s = seen.get(ctx);
    if (!s) seen.set(ctx, (s = new Map()));
    const now = Date.now();
    const pool = ctx.pool;
    for (const u of units) {
        const key = `u${k(u.job, u.callsign)}`;
        if (now - (s.get(key) ?? 0) < 600_000) continue;
        s.set(key, now);
        await pool.query(
            `INSERT INTO vp_emd_units (job, callsign, vehicle_type, department, last_seen) VALUES (?, ?, ?, ?, UTC_TIMESTAMP())
             ON DUPLICATE KEY UPDATE vehicle_type = VALUES(vehicle_type), department = VALUES(department), last_seen = VALUES(last_seen)`,
            [u.job ?? '', u.callsign, u.vehicleType, u.department],
        );
        if (u.vehicleType) await pool.query('INSERT IGNORE INTO vp_emd_types (job, vehicle_type) VALUES (?, ?)', [u.job ?? '', u.vehicleType]);
    }
    for (const t of types ?? []) {
        const key = `t${k(t.job, t.vehicleType)}`;
        if (s.has(key)) continue;
        s.set(key, now);
        await pool.query('INSERT IGNORE INTO vp_emd_types (job, vehicle_type) VALUES (?, ?)', [t.job ?? '', t.vehicleType]);
    }
}

/** Vergessen, was schon geschrieben wurde (Tests). */
export function forgetSeen(ctx: AppContext) {
    seen.delete(ctx);
}
