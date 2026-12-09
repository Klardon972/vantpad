// Symbole für Fahrzeuge/Einheiten (Emergency Dispatch, Livemap, Leitstelle). Eigene Zeichnungen, 24er-Raster,
// Strichstärke wie die übrigen VantPad-Symbole. Die IDs werden in der Datenbank gespeichert (vp_emd_units/-types).

export interface UnitIcon {
    id: string;
    label: string;
    group: 'Rettungsdienst' | 'Feuerwehr' | 'Polizei' | 'Allgemein';
    d: string;
}

const wheel = (x: number, y: number, r = 1.8) => `M${x + r} ${y}a${r} ${r} 0 1 1-${2 * r} 0 ${r} ${r} 0 0 1 ${2 * r} 0Z`;
const dot = (x: number, y: number, r: number) => wheel(x, y, r);
// Grundformen
const van = `M2.5 16.5V7.5a1 1 0 0 1 1-1h10v10M13.5 9.5h3.6a1 1 0 0 1 .8.4l2.6 3.2v3.4h-1.6M8.8 16.5h5.9M2.5 16.5h2.7${wheel(7, 16.7)}${wheel(16.5, 16.7)}`;
const car = `M2.5 15.5v-2.8a1 1 0 0 1 .6-.9L6 10.5l2.2-3a1.5 1.5 0 0 1 1.2-.5h5.2a1.5 1.5 0 0 1 1.1.5l2.8 3 2.1.5a1 1 0 0 1 .8 1v3.5h-1.8M8.8 15.5h6.4M2.5 15.5h2.7M7 10.5h11${wheel(7, 15.7)}${wheel(17, 15.7)}`;
const truck = `M2.5 16.5V9a1 1 0 0 1 1-1h11v8.5M14.5 10.5h3.2a1 1 0 0 1 .8.4l2 2.6v3h-1.7M8.3 16.5h6.9M2.5 16.5h2.2${wheel(6.5, 16.7)}${wheel(17, 16.7)}`;

export const UNIT_ICONS: UnitIcon[] = [
    // Rettungsdienst
    { id: 'rtw', label: 'Rettungswagen', group: 'Rettungsdienst', d: `${van}M8 9v4M6 11h4` },
    { id: 'ktw', label: 'Krankentransport', group: 'Rettungsdienst', d: `${van}M2.5 12.5h11M7 9.5h2.5` },
    { id: 'nef', label: 'Notarzt (NEF)', group: 'Rettungsdienst', d: `${car}M11.2 4.5h3M12.7 12.2v2.2M11.6 13.3h2.2` },
    { id: 'heli', label: 'Hubschrauber', group: 'Rettungsdienst', d: 'M3 5.5h15M10.5 5.5v3M5.5 13.2A4.7 4.7 0 0 1 10.2 8.5h1.8a4.5 4.5 0 0 1 4.5 4.5v1.5H6.8a1.3 1.3 0 0 1-1.3-1.3ZM16.5 11.5h4.5M21 9.8v3.4M7 18.5h9.5M8.8 14.5v4M14.5 14.5v4' },
    { id: 'cross', label: 'Rettungsdienst', group: 'Rettungsdienst', d: `${dot(12, 12, 9)}M12 7.5v9M7.5 12h9` },
    // Feuerwehr
    { id: 'fire', label: 'Löschfahrzeug', group: 'Feuerwehr', d: `${truck}M5.5 10.5v3M8.5 10.5v3M11.5 10.5v3` },
    { id: 'ladder', label: 'Drehleiter', group: 'Feuerwehr', d: `M2.5 16.5V11.5h12v5M14.5 11.5h3.2a1 1 0 0 1 .8.4l2 2.6v2h-1.7M8.3 16.5h6.9M2.5 16.5h2.2${wheel(6.5, 16.7)}${wheel(17, 16.7)}M3 9.2 15 5M3.6 10.8l12-4.2M6.2 7.9l.6 1.6M9.4 6.8l.6 1.6M12.6 5.7l.6 1.6` },
    { id: 'rw', label: 'Rüst-/Gerätewagen', group: 'Feuerwehr', d: `${truck}M5 10.5h7M5 13h7` },
    { id: 'elw', label: 'Einsatzleitung', group: 'Feuerwehr', d: `${van}M5.5 6.5 4 3M6.5 9.5h4.5M6.5 12h4.5` },
    { id: 'flame', label: 'Feuerwehr', group: 'Feuerwehr', d: 'M12 21c-3.6 0-6-2.4-6-5.6 0-3.2 2.5-4.9 3.5-8.4 1.5 1.3 2.2 2.6 2.5 4 .8-.8 1.3-2 1.4-3.5 2.4 1.8 4.6 4.8 4.6 7.9 0 3.2-2.4 5.6-6 5.6Z' },
    { id: 'boat', label: 'Boot', group: 'Feuerwehr', d: 'M3 14.5h18l-2.5 4h-13ZM8 14.5V10h6l2.2 4.5M10.5 10V7.5M2.5 21.5c1.5 0 1.5-1 3-1s1.5 1 3 1 1.5-1 3-1 1.5 1 3 1 1.5-1 3-1 1.5 1 3 1' },
    // Polizei
    { id: 'police', label: 'Streifenwagen', group: 'Polizei', d: `${car}M10.5 4.5h4M12.5 4.5v2.5` },
    { id: 'civil', label: 'Zivilfahrzeug', group: 'Polizei', d: car },
    { id: 'moto', label: 'Motorrad', group: 'Polizei', d: `${wheel(5.5, 15.5, 2.8)}${wheel(18.5, 15.5, 2.8)}M5.5 15.5l3.5-5h5l2.5 5M9 10.5 7.5 8H5.5M14 10.5l1.5-3H18` },
    { id: 'bike', label: 'Fahrrad', group: 'Polizei', d: `${wheel(6, 15.5, 3.3)}${wheel(18, 15.5, 3.3)}M6 15.5 9.5 9h6l2.5 6.5M9.5 9l2.5 6.5H6M15.5 9l-1-2.5h-2M9.5 9l-1-2.5H7` },
    { id: 'bus', label: 'Transporter / Bus', group: 'Polizei', d: 'M4.5 17.5V6a1.5 1.5 0 0 1 1.5-1.5h12A1.5 1.5 0 0 1 19.5 6v11.5ZM4.5 11h15M7.5 17.5v2M16.5 17.5v2M7.5 14.3h.01M16.5 14.3h.01M10 7.5h4' },
    { id: 'dog', label: 'Hundestaffel', group: 'Polizei', d: `M12 20c-2.5 0-4.5-1.3-4.5-3.3 0-2 2-4.2 4.5-4.2s4.5 2.2 4.5 4.2c0 2-2 3.3-4.5 3.3Z${dot(6.3, 11, 1.7)}${dot(9.6, 7, 1.7)}${dot(14.4, 7, 1.7)}${dot(17.7, 11, 1.7)}` },
    { id: 'swat', label: 'Spezialeinheit', group: 'Polizei', d: `${dot(12, 12, 7.5)}M12 2.5v4.5M12 17v4.5M2.5 12H7M17 12h4.5${dot(12, 12, 1)}` },
    { id: 'badge', label: 'Polizei', group: 'Polizei', d: 'M12 3l7 2.8v5c0 4.6-3 7.8-7 9.2-4-1.4-7-4.6-7-9.2v-5ZM12 8.5l1.1 2.2 2.4.4-1.75 1.7.4 2.4L12 14l-2.15 1.2.4-2.4-1.75-1.7 2.4-.4Z' },
    // Allgemein
    { id: 'car', label: 'Pkw', group: 'Allgemein', d: car },
    { id: 'truck', label: 'Lkw', group: 'Allgemein', d: truck },
    { id: 'tow', label: 'Abschleppwagen', group: 'Allgemein', d: `M10.5 16.5V9.5h4l3.6 3.2a1 1 0 0 1 .4.8v3h-1.8M2.5 16.5h3M8.8 16.5h6.4${wheel(7, 16.7)}${wheel(16.5, 16.7)}M10.5 12.5 3.5 6.5M3.5 6.5v3.2a1.1 1.1 0 0 0 2.2 0` },
    { id: 'person', label: 'Fußstreife / Person', group: 'Allgemein', d: `${dot(12, 5.5, 2.3)}M8 21l1.6-6.3-1.6-3.2 4-1.5 4 1.5-1.6 3.2L16 21M12 10v5` },
    { id: 'station', label: 'Wache / Leitstelle', group: 'Allgemein', d: 'M4 20V9.5L12 4l8 5.5V20M9.5 20v-5h5v5M3 20h18' },
    { id: 'star', label: 'Führung', group: 'Allgemein', d: 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9Z' },
];

export const UNIT_ICON_GROUPS = ['Rettungsdienst', 'Feuerwehr', 'Polizei', 'Allgemein'] as const;
const byId = new Map(UNIT_ICONS.map((i) => [i.id, i]));
export const unitIcon = (id: string | null | undefined) => byId.get(id ?? '') ?? byId.get('car')!;

/** SVG als HTML-Text (für Kartenmarker, die als HTML gebaut werden). */
export function unitIconSvg(id: string | null | undefined, size = 14, stroke = 1.9) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${unitIcon(id).d}"/></svg>`;
}

/** Farbvorschläge für Einheiten */
export const UNIT_COLORS: { color: string; label: string }[] = [
    { color: '#e11d48', label: 'Rot' },
    { color: '#f97316', label: 'Orange' },
    { color: '#eab308', label: 'Gelb' },
    { color: '#16a34a', label: 'Grün' },
    { color: '#0d9488', label: 'Petrol' },
    { color: '#0ea5e9', label: 'Hellblau' },
    { color: '#2563eb', label: 'Blau' },
    { color: '#1e3a8a', label: 'Dunkelblau' },
    { color: '#7c3aed', label: 'Lila' },
    { color: '#db2777', label: 'Pink' },
    { color: '#92400e', label: 'Braun' },
    { color: '#64748b', label: 'Grau' },
    { color: '#111827', label: 'Schwarz' },
    { color: '#e5e7eb', label: 'Weiß' },
];

/** Lesbare Schriftfarbe auf einer Hintergrundfarbe */
export function inkOn(hex: string | null | undefined) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
    if (!m) return '#fff';
    const n = parseInt(m[1], 16);
    const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
    return lum > 0.62 ? '#111827' : '#ffffff';
}
