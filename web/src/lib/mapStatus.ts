// Einheitliche Statusfarben für die Karten (Livemap und Leitstelle).
// Farben als CSS-Variablen aus styles/base.css, damit helles und dunkles Design passen.

export type MapStatusKey = 'alarm' | 'busy' | 'free' | 'pause' | 'off';

export const MAP_STATUS: Record<MapStatusKey, { label: string; color: string }> = {
    alarm: { label: 'Notruf / Sprechwunsch', color: 'var(--bad)' },
    busy: { label: 'Im Einsatz', color: 'var(--accent)' },
    free: { label: 'Frei', color: 'var(--ok)' },
    pause: { label: 'Pause', color: 'var(--warn)' },
    off: { label: 'Nicht verfügbar / ohne Einheit', color: 'var(--text-3)' },
};
export const MAP_STATUS_ORDER: MapStatusKey[] = ['alarm', 'busy', 'free', 'pause', 'off'];

/** Status einer VantPad-Einheit (available, busy, on_break, unavailable) */
export function unitStatusKey(s: string | null | undefined): MapStatusKey {
    return s === 'available' ? 'free' : s === 'busy' ? 'busy' : s === 'on_break' ? 'pause' : 'off';
}

/** FMS-Status aus Emergency Dispatch: 1/2 frei, 3/4/7/8 im Einsatz, 0/5 Notruf/Sprechwunsch, 6 nicht einsatzbereit */
export function fmsStatusKey(s: string | null | undefined): MapStatusKey {
    if (s == null || s === '6') return 'off';
    if (s === '0' || s === '5') return 'alarm';
    if (s === '1' || s === '2') return 'free';
    return 'busy';
}

/** Farbe eines Einsatzes auf der Karte */
export function dispatchColor(status: string): string {
    return status === 'need_assistance' ? '#f43f5e' : ['new', 'unassigned'].includes(status) ? '#f5a524' : '#60a5fa';
}
