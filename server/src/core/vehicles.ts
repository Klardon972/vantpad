import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dataDir } from '../config.js';
import type { Pool, Row } from '../db/pool.js';

/**
 * Fahrzeugmodelle: ESX speichert das Modell als Hash (Zahl), QBCore als Namen.
 * Grundspiel-Fahrzeuge kommen aus `server/data/vehicles.json` (aus DurtyFree/gta-v-data-dumps, Name → [Bezeichnung, Hersteller, Klasse]),
 * Zusatzfahrzeuge lernt VantPad aus dem Spiel (Tabelle vp_vehicle_models, der Client kennt Name und Bezeichnung).
 */
export interface VehicleModel {
    /** Modellname, z. B. "adder"; null wenn unbekannt */
    name: string | null;
    /** Anzeige, z. B. "Adder" – bei unbekanntem Hash "Unbekannt (Hash …)" */
    label: string;
    manufacturer: string | null;
    className: string | null;
    hash: number | null;
    /** Bild aus der FiveM-Doku (nur Grundspiel) */
    image: string | null;
    known: boolean;
}

export const VEHICLE_CLASSES = [
    'Kompakt', 'Limousine', 'SUV', 'Coupé', 'Muscle-Car', 'Sportklassiker', 'Sportwagen', 'Supersportwagen', 'Motorrad', 'Gelände',
    'Industrie', 'Nutzfahrzeug', 'Van', 'Fahrrad', 'Boot', 'Hubschrauber', 'Flugzeug', 'Dienst', 'Einsatzfahrzeug', 'Militär',
    'Gewerbe', 'Zug', 'Formelwagen',
];

/** Jenkins one-at-a-time, wie GetHashKey in GTA (vorzeichenlos). */
export function joaat(s: string): number {
    let h = 0;
    for (const c of Buffer.from(s.toLowerCase(), 'utf8')) {
        h = (h + c) >>> 0;
        h = (h + (h << 10)) >>> 0;
        h = (h ^ (h >>> 6)) >>> 0;
    }
    h = (h + (h << 3)) >>> 0;
    h = (h ^ (h >>> 11)) >>> 0;
    h = (h + (h << 15)) >>> 0;
    return h >>> 0;
}

type Entry = [label: string, manufacturer: string | null, classId: number];
let base: Map<string, Entry> | null = null;
let byHash: Map<number, string> | null = null;

function load() {
    if (base) return;
    base = new Map();
    byHash = new Map();
    try {
        const raw = JSON.parse(readFileSync(resolve(dataDir(), 'vehicles.json'), 'utf8')) as Record<string, Entry>;
        for (const [name, e] of Object.entries(raw)) {
            base.set(name, e);
            byHash.set(joaat(name), name);
        }
    } catch {
        // Datei fehlt: Modelle werden dann nur als Name/Hash angezeigt
    }
}

/** Hash aus einem Modellwert ("-1216765807", "3078201489", 3078201489) – vorzeichenbehaftet oder nicht. */
export function parseHash(model: string | number | null | undefined): number | null {
    if (model == null) return null;
    const s = String(model).trim();
    if (!/^-?\d+$/.test(s)) return null;
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n < -2147483648 || n > 4294967295) return null;
    return n >>> 0;
}

/** Zusatzfahrzeuge aus der DB (kurz zwischengespeichert). */
let learned: { at: number; map: Map<number, { name: string | null; label: string | null; manufacturer: string | null; classId: number | null }> } | null = null;

export function clearLearnedModels() {
    learned = null;
}

async function loadLearned(pool: Pool | null) {
    if (!pool) return new Map();
    if (learned && Date.now() - learned.at < 60_000) return learned.map;
    const map = new Map();
    try {
        const [rows] = await pool.query<Row[]>('SELECT hash, name, label, manufacturer, class_id FROM vp_vehicle_models WHERE name IS NOT NULL');
        for (const r of rows) map.set(Number(r.hash), { name: r.name, label: r.label, manufacturer: r.manufacturer, classId: r.class_id == null ? null : Number(r.class_id) });
    } catch {
        // Tabelle noch nicht migriert
    }
    learned = { at: Date.now(), map };
    return map;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const cleanLabel = (l: string | null | undefined) => (l && l !== 'NULL' && l !== 'CARNOTFOUND' ? l : null);

function fromName(name: string, hash: number | null, extra?: { label: string | null; manufacturer: string | null; classId: number | null }): VehicleModel {
    load();
    const lower = name.toLowerCase();
    const e = base!.get(lower);
    if (e) {
        return { name: lower, label: e[0], manufacturer: e[1], className: VEHICLE_CLASSES[e[2]] ?? null, hash: hash ?? joaat(lower), image: `https://docs.fivem.net/vehicles/${lower}.webp`, known: true };
    }
    return {
        name: lower,
        label: cleanLabel(extra?.label) ?? cap(lower),
        manufacturer: cleanLabel(extra?.manufacturer),
        className: extra?.classId != null ? (VEHICLE_CLASSES[extra.classId] ?? null) : null,
        hash: hash ?? joaat(lower),
        image: null,
        known: true,
    };
}

/** Modell auflösen (synchron, nur Grundspiel + bereits geladene Zusatzfahrzeuge). */
export function resolveModelSync(model: string | number | null | undefined, extra?: Map<number, any>): VehicleModel {
    load();
    if (model == null || String(model).trim() === '') return { name: null, label: 'Unbekannt', manufacturer: null, className: null, hash: null, image: null, known: false };
    const hash = parseHash(model);
    if (hash == null) return fromName(String(model).trim(), null);
    const name = byHash!.get(hash);
    if (name) return fromName(name, hash);
    const l = extra?.get(hash);
    if (l?.name) return fromName(l.name, hash, l);
    return { name: null, label: `Unbekanntes Modell (${hash | 0})`, manufacturer: null, className: null, hash, image: null, known: false };
}

/** Modell auflösen (Grundspiel + gelernte Zusatzfahrzeuge). */
export async function resolveModel(pool: Pool | null, model: string | number | null | undefined): Promise<VehicleModel> {
    return resolveModelSync(model, await loadLearned(pool));
}

/**
 * Fahrzeugliste um `modelInfo` ergänzen. Unbekannte Hashes werden vorgemerkt,
 * damit die Resource sie beim nächsten Spielerstand im Spiel nachschlagen lässt.
 */
export async function withModels<T extends { model: string | null }>(pool: Pool | null, list: T[]): Promise<(T & { modelInfo: VehicleModel })[]> {
    const extra = await loadLearned(pool);
    const out = list.map((v) => ({ ...v, modelInfo: resolveModelSync(v.model, extra) }));
    const unknown = [...new Set(out.filter((v) => !v.modelInfo.known && v.modelInfo.hash != null).map((v) => v.modelInfo.hash!))];
    if (pool && unknown.length) {
        await pool.query('INSERT IGNORE INTO vp_vehicle_models (hash) VALUES ?', [unknown.map((h) => [h])]).catch(() => {});
    }
    return out;
}

/** Bis zu `max` unbekannte Hashes, die im Spiel nachgeschlagen werden sollen (höchstens alle 10 min je Hash). */
export async function modelsToResolve(pool: Pool, max = 50): Promise<number[]> {
    const [rows] = await pool.query<Row[]>(
        'SELECT hash FROM vp_vehicle_models WHERE name IS NULL AND (asked_at IS NULL OR asked_at < DATE_SUB(NOW(), INTERVAL 10 MINUTE)) LIMIT ?',
        [max],
    );
    const hashes = rows.map((r) => Number(r.hash));
    if (hashes.length) await pool.query('UPDATE vp_vehicle_models SET asked_at = NOW() WHERE hash IN (?)', [hashes]);
    return hashes;
}

/** Antwort aus dem Spiel speichern. */
export async function learnModels(
    pool: Pool,
    models: { hash: number; name: string; label?: string | null; manufacturer?: string | null; classId?: number | null }[],
): Promise<number> {
    let n = 0;
    for (const m of models) {
        const hash = parseHash(m.hash);
        const name = m.name?.trim().toLowerCase();
        if (hash == null || !name || name === 'carnotfound') continue;
        await pool.query(
            `INSERT INTO vp_vehicle_models (hash, name, label, manufacturer, class_id) VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE name = VALUES(name), label = VALUES(label), manufacturer = VALUES(manufacturer), class_id = VALUES(class_id)`,
            [hash, name.slice(0, 64), cleanLabel(m.label)?.slice(0, 100) ?? null, cleanLabel(m.manufacturer)?.slice(0, 100) ?? null, m.classId ?? null],
        );
        n++;
    }
    clearLearnedModels();
    return n;
}
