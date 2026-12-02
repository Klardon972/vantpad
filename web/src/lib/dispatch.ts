export const DISPATCH_STATUS: Record<string, { label: string; tone: string }> = {
    new: { label: 'Neu', tone: 'accent' },
    unassigned: { label: 'Nicht zugewiesen', tone: 'warn' },
    assigned: { label: 'Zugewiesen', tone: '' },
    en_route: { label: 'Auf dem Weg', tone: '' },
    on_scene: { label: 'Vor Ort', tone: 'ok' },
    need_assistance: { label: 'Verstärkung benötigt', tone: 'bad' },
    completed: { label: 'Abgeschlossen', tone: 'ok' },
    cancelled: { label: 'Abgebrochen', tone: '' },
};

export const UNIT_STATUS: Record<string, { label: string; tone: string }> = {
    unavailable: { label: 'Nicht verfügbar', tone: '' },
    available: { label: 'Frei', tone: 'ok' },
    on_break: { label: 'Pause', tone: 'warn' },
    busy: { label: 'Im Einsatz', tone: 'accent' },
};

export const MODE_LABELS: Record<string, string> = {
    manual: 'Manuell – Disponenten und Einheiten weisen zu',
    central: 'Zentrale Leitstelle – nur Disponenten weisen zu',
    auto: 'Automatisch – nächste freie Einheit wird angefragt',
};

export const SOURCE_LABELS: Record<string, string> = { web: 'VantPad', game: 'Spiel', panic: 'Panikknopf', api: 'Schnittstelle' };

export function describeFeed(a: { type: string; status: string | null; reason: string | null; dispatchId: number | null }, unitName?: string): string {
    const d = a.dispatchId ? `#${a.dispatchId}` : '';
    const r = a.reason ? ` – ${a.reason}` : '';
    switch (a.type) {
        case 'created':
            return `Einsatz ${d} erstellt`;
        case 'updated':
            return `Einsatz ${d} bearbeitet`;
        case 'status':
            return `Einsatz ${d}: ${DISPATCH_STATUS[a.status ?? '']?.label ?? a.status}${r}`;
        case 'requested':
            return `Einsatz ${d}: ${a.reason} angefragt`;
        case 'assigned':
            return `Einsatz ${d}: ${a.reason} zugewiesen`;
        case 'accepted':
            return `Einsatz ${d}: ${a.reason} hat angenommen`;
        case 'declined':
            return `Einsatz ${d}: abgelehnt von ${a.reason}`;
        case 'timeout':
            return `Einsatz ${d}: ${a.reason} hat nicht reagiert`;
        case 'unassigned':
            return `Einsatz ${d}: Einheit entfernt (${a.reason})`;
        case 'duplicate':
            return `Einsatz ${d}: weitere Meldung ${a.reason}`;
        case 'escalated':
            return `Einsatz ${d} eskaliert${r}`;
        case 'unit_status':
            return `${unitName ?? 'Einheit'}: ${UNIT_STATUS[a.status ?? '']?.label ?? a.status}${r}`;
        case 'unit_join':
            return `${a.reason} ist ${unitName ?? 'einer Einheit'} beigetreten`;
        case 'unit_leave':
            return `${a.reason} hat ${unitName ?? 'die Einheit'} verlassen`;
        case 'dispatcher_on':
            return 'Disponent angemeldet';
        case 'dispatcher_off':
            return `Disponent abgemeldet${r}`;
        default:
            return a.type;
    }
}
