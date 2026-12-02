// Personal: Bezeichnungen für Aktivität und Führungsregister.

export const CONDUCT: Record<string, { label: string; tone: string }> = {
    positive: { label: 'Positiv', tone: 'ok' },
    neutral: { label: 'Neutral', tone: '' },
    note: { label: 'Notiz', tone: 'accent' },
    negative: { label: 'Negativ', tone: 'warn' },
    warning: { label: 'Verwarnung', tone: 'bad' },
    suspension: { label: 'Suspendierung', tone: 'bad' },
};

export const ACTIVITY: Record<string, string> = {
    hired: 'Eingestellt',
    left: 'Ausgetreten',
    promoted: 'Befördert',
    demoted: 'Zurückgestuft',
    absence: 'Abwesenheit',
    note: 'Notiz',
    labels: 'Labels',
    name: 'Namenszusatz',
};

export function activityText(a: any) {
    switch (a.kind) {
        case 'hired':
            return a.text ? `${a.text} (${a.newRank})` : `als ${a.newRank}`;
        case 'left':
            return a.oldRank ? `zuletzt ${a.oldRank}` : '';
        case 'promoted':
        case 'demoted':
            return `${a.oldRank} → ${a.newRank}`;
        default:
            return a.text ?? '';
    }
}

export const date = (d: string | null | undefined) => (d ? d.slice(0, 10).split('-').reverse().join('.') : '–');
export const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
export const hours = (s: number) => `${Math.floor(s / 3600)} h ${String(Math.round((s % 3600) / 60)).padStart(2, '0')} min`;
