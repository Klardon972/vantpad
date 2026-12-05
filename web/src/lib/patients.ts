/** Anzeigenamen und Farben für Patientenakten und Aufträge. */
export const SEVERITY: Record<string, { label: string; cls: string }> = {
    minor: { label: 'Leicht', cls: 'ok' },
    moderate: { label: 'Mittel', cls: 'warn' },
    severe: { label: 'Schwer', cls: 'bad' },
    critical: { label: 'Lebensbedrohlich', cls: 'crit' },
};

export const TRANSPORT: Record<string, { label: string; cls: string }> = {
    none: { label: 'Vor Ort versorgt', cls: '' },
    hospital: { label: 'Ins Krankenhaus', cls: 'warn' },
    refused: { label: 'Transport abgelehnt', cls: 'bad' },
};

export const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', '0+', '0-'];

export const ORDER_STATUS: { id: string; label: string; cls: string }[] = [
    { id: 'open', label: 'Offen', cls: '' },
    { id: 'in_progress', label: 'In Arbeit', cls: 'accent' },
    { id: 'done', label: 'Fertig', cls: 'warn' },
    { id: 'paid', label: 'Bezahlt', cls: 'ok' },
    { id: 'cancelled', label: 'Storniert', cls: 'bad' },
];
export const statusOf = (id: string) => ORDER_STATUS.find((s) => s.id === id) ?? ORDER_STATUS[0];

export const money = (n: number) => `$ ${(Math.round(n * 100) / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Lokale Zeit für <input type="datetime-local"> */
export function localInput(d: Date = new Date()) {
    const x = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return x.toISOString().slice(0, 16);
}
