// Symbole für Fahrzeuge/Einheiten (Emergency Dispatch, Livemap, Leitstelle).
// Gefüllte Piktogramme aus Material Design Icons (@mdi/js, Apache-2.0). Die IDs werden in der Datenbank gespeichert
// (vp_emd_units / vp_emd_types) und müssen zu server/src/core/emdStyles.ts › ICON_IDS passen.
import {
    mdiAirplane,
    mdiAirplaneTakeoff,
    mdiAnchor,
    mdiCarLiftedPickup,
    mdiFlagVariant,
    mdiParachute,
    mdiQuadcopter,
    mdiRadar,
    mdiRocketLaunch,
    mdiShieldAirplane,
    mdiShieldCar,
    mdiShieldSword,
    mdiSubmarine,
    mdiTank,
    mdiTruckOffRoad,
    mdiAmbulance,
    mdiBicycle,
    mdiBusSide,
    mdiCar,
    mdiCarEmergency,
    mdiCarHatchback,
    mdiCrosshairs,
    mdiDog,
    mdiFerry,
    mdiFire,
    mdiFireTruck,
    mdiHelicopter,
    mdiHospitalBox,
    mdiLadder,
    mdiMedicalBag,
    mdiMotorbike,
    mdiOfficeBuilding,
    mdiPoliceBadge,
    mdiRadioHandheld,
    mdiShieldStar,
    mdiStar,
    mdiToolbox,
    mdiTowTruck,
    mdiTruck,
    mdiVanUtility,
    mdiWalk,
} from '@mdi/js';

export interface UnitIcon {
    id: string;
    label: string;
    group: 'Rettungsdienst' | 'Feuerwehr' | 'Polizei' | 'Militär' | 'Allgemein';
    d: string;
}

export const UNIT_ICONS: UnitIcon[] = [
    { id: 'rtw', label: 'Rettungswagen', group: 'Rettungsdienst', d: mdiAmbulance },
    { id: 'ktw', label: 'Krankentransport', group: 'Rettungsdienst', d: mdiVanUtility },
    { id: 'nef', label: 'Notarzt', group: 'Rettungsdienst', d: mdiMedicalBag },
    { id: 'heli', label: 'Hubschrauber', group: 'Rettungsdienst', d: mdiHelicopter },
    { id: 'cross', label: 'Sanität', group: 'Rettungsdienst', d: mdiHospitalBox },

    { id: 'fire', label: 'Löschfahrzeug', group: 'Feuerwehr', d: mdiFireTruck },
    { id: 'ladder', label: 'Drehleiter', group: 'Feuerwehr', d: mdiLadder },
    { id: 'rw', label: 'Rüstwagen', group: 'Feuerwehr', d: mdiToolbox },
    { id: 'elw', label: 'Einsatzleitung', group: 'Feuerwehr', d: mdiRadioHandheld },
    { id: 'flame', label: 'Brand', group: 'Feuerwehr', d: mdiFire },
    { id: 'boat', label: 'Boot', group: 'Feuerwehr', d: mdiFerry },

    { id: 'police', label: 'Streifenwagen', group: 'Polizei', d: mdiCarEmergency },
    { id: 'civil', label: 'Zivilfahrzeug', group: 'Polizei', d: mdiCarHatchback },
    { id: 'moto', label: 'Motorrad', group: 'Polizei', d: mdiMotorbike },
    { id: 'bike', label: 'Fahrrad', group: 'Polizei', d: mdiBicycle },
    { id: 'bus', label: 'Mannschaftswagen', group: 'Polizei', d: mdiBusSide },
    { id: 'dog', label: 'Hundestaffel', group: 'Polizei', d: mdiDog },
    { id: 'swat', label: 'Spezialeinheit', group: 'Polizei', d: mdiCrosshairs },
    { id: 'badge', label: 'Polizei', group: 'Polizei', d: mdiPoliceBadge },

    { id: 'jet', label: 'Kampfjet', group: 'Militär', d: mdiAirplane },
    { id: 'cargo', label: 'Transportflugzeug', group: 'Militär', d: mdiAirplaneTakeoff },
    { id: 'tank', label: 'Panzer', group: 'Militär', d: mdiTank },
    { id: 'apc', label: 'Gepanzertes Fahrzeug', group: 'Militär', d: mdiShieldCar },
    { id: 'mtruck', label: 'Militär-Lkw', group: 'Militär', d: mdiTruckOffRoad },
    { id: 'offroad', label: 'Geländewagen', group: 'Militär', d: mdiCarLiftedPickup },
    { id: 'drone', label: 'Drohne', group: 'Militär', d: mdiQuadcopter },
    { id: 'sub', label: 'U-Boot', group: 'Militär', d: mdiSubmarine },
    { id: 'navy', label: 'Marine', group: 'Militär', d: mdiAnchor },
    { id: 'para', label: 'Fallschirmjäger', group: 'Militär', d: mdiParachute },
    { id: 'rocket', label: 'Raketenwerfer', group: 'Militär', d: mdiRocketLaunch },
    { id: 'airdef', label: 'Luftabwehr', group: 'Militär', d: mdiShieldAirplane },
    { id: 'radar', label: 'Radar / Aufklärung', group: 'Militär', d: mdiRadar },
    { id: 'infantry', label: 'Infanterie', group: 'Militär', d: mdiShieldSword },
    { id: 'hq', label: 'Gefechtsstand', group: 'Militär', d: mdiFlagVariant },

    { id: 'car', label: 'Pkw', group: 'Allgemein', d: mdiCar },
    { id: 'truck', label: 'Lkw', group: 'Allgemein', d: mdiTruck },
    { id: 'tow', label: 'Abschleppwagen', group: 'Allgemein', d: mdiTowTruck },
    { id: 'person', label: 'Zu Fuß', group: 'Allgemein', d: mdiWalk },
    { id: 'station', label: 'Wache', group: 'Allgemein', d: mdiOfficeBuilding },
    { id: 'star', label: 'Führung', group: 'Allgemein', d: mdiShieldStar },
    { id: 'star2', label: 'Stern', group: 'Allgemein', d: mdiStar },
];

export const UNIT_ICON_GROUPS = ['Rettungsdienst', 'Feuerwehr', 'Polizei', 'Militär', 'Allgemein'] as const;
const byId = new Map(UNIT_ICONS.map((i) => [i.id, i]));
export const unitIcon = (id: string | null | undefined) => byId.get(id ?? '') ?? byId.get('car')!;

/** Gefülltes Symbol als SVG-Text (für Kartenmarker, die als HTML gebaut werden). */
export function unitIconSvg(id: string | null | undefined, size = 14) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${unitIcon(id).d}"/></svg>`;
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
