import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dataDir } from '../config.js';

/**
 * Postleitzahlen der GTA-Karte (Koordinaten aus FiveNet, Apache-2.0, `public/data/postals.json`).
 * Dient für „PLZ zu Koordinaten“ und „nächste PLZ zu einer Position“.
 */
export interface Postal {
    code: string;
    x: number;
    y: number;
}

let cache: Postal[] | null = null;
let byCode: Map<string, Postal> | null = null;

export function postals(): Postal[] {
    if (!cache) {
        const file = resolve(dataDir(), 'postals.json');
        const raw = JSON.parse(readFileSync(file, 'utf8')) as { code: string; x: number; y: number }[];
        cache = raw.map((p) => ({ code: String(p.code), x: Number(p.x), y: Number(p.y) }));
        byCode = new Map(cache.map((p) => [p.code.toLowerCase(), p]));
    }
    return cache;
}

export function postalByCode(code: string): Postal | null {
    postals();
    return byCode!.get(code.trim().toLowerCase()) ?? null;
}

export function nearestPostal(x: number, y: number): Postal | null {
    let best: Postal | null = null;
    let bestD = Infinity;
    for (const p of postals()) {
        const d = (p.x - x) ** 2 + (p.y - y) ** 2;
        if (d < bestD) {
            bestD = d;
            best = p;
        }
    }
    return best;
}

export function distance(a: { x: number; y: number }, b: { x: number; y: number }) {
    return Math.hypot(a.x - b.x, a.y - b.y);
}
