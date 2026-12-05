// Gemeinsame Texte für die Qualifikationsseiten.

export const EXAM_MODES: Record<string, string> = {
    none: 'Ohne Prüfung (Antrag, Leitung vergibt)',
    request: 'Prüfung nach angenommenem Antrag',
    direct: 'Prüfung direkt ablegbar',
};

export const QTYPES: Record<string, string> = {
    single: 'Einfachauswahl',
    multi: 'Mehrfachauswahl',
    yesno: 'Ja/Nein',
    text: 'Freitext (von Hand bewertet)',
};

export const RESULT_LABEL: Record<string, string> = { granted: 'Erteilt', revoked: 'Entzogen', expired: 'Abgelaufen' };
export const RESULT_TONE: Record<string, string> = { granted: 'ok', revoked: 'bad', expired: 'warn' };

export const ATTEMPT_LABEL: Record<string, string> = { running: 'Läuft', grading: 'Wird bewertet', passed: 'Bestanden', failed: 'Nicht bestanden' };
export const ATTEMPT_TONE: Record<string, string> = { running: 'accent', grading: 'warn', passed: 'ok', failed: 'bad' };

export const REQUEST_LABEL: Record<string, string> = {
    pending: 'Beantragt',
    accepted: 'Angenommen',
    denied: 'Abgelehnt',
    completed: 'Abgeschlossen',
    cancelled: 'Zurückgezogen',
};

export const ACTIVITY_TEXT: Record<string, string> = {
    created: 'hat die Qualifikation angelegt',
    updated: 'hat die Qualifikation bearbeitet',
    requested: 'hat beantragt',
    request_cancelled: 'hat den Antrag zurückgezogen',
    request_accepted: 'Antrag angenommen',
    request_denied: 'Antrag abgelehnt',
    granted: 'erteilt',
    revoked: 'entzogen',
    exam_started: 'Prüfung begonnen',
    exam_submitted: 'Prüfung abgegeben',
    exam_graded: 'Prüfung bewertet',
    exam_failed: 'Prüfung nicht bestanden',
};

export function day(d: string | null | undefined) {
    if (!d) return '';
    return new Date(d).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
