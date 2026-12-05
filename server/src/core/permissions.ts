/**
 * Zentraler Rechtekatalog. Jede Berechtigung gehört zu einem Modul; ist das Modul für eine Fraktion
 * deaktiviert, greift auch die Berechtigung nicht. `level` ist die Stufe, ab der der Vorschlag beim
 * automatischen Import eine Berechtigung vergibt (0 = alle, 4 = nur Leitung).
 */
export type ModuleId =
    | 'citizens'
    | 'vehicles'
    | 'documents'
    | 'dispatch'
    | 'livemap'
    | 'staff'
    | 'timeclock'
    | 'calendar'
    | 'mail'
    | 'orders'
    | 'patients'
    | 'laws'
    | 'qualifications'
    | 'wiki';

export interface ModuleInfo {
    id: ModuleId;
    label: string;
    description: string;
}

export const MODULES: ModuleInfo[] = [
    { id: 'citizens', label: 'Bürgerregister', description: 'Personen suchen, Profile, Vermerke, Lizenzen' },
    { id: 'vehicles', label: 'Fahrzeugregister', description: 'Kennzeichen- und Haltersuche, Fahrzeugstatus' },
    { id: 'documents', label: 'Dokumente', description: 'Berichte, Akten, Vorlagen mit automatischer Befüllung' },
    { id: 'dispatch', label: 'Leitstelle', description: 'Einsätze, Einheiten, Status und Zuweisung' },
    { id: 'livemap', label: 'Livemap', description: 'Positionen von Kollegen, Einheiten und Einsätzen' },
    { id: 'staff', label: 'Personal', description: 'Mitarbeiter, Ränge, Beförderungen, Notizen, Abwesenheiten' },
    { id: 'timeclock', label: 'Dienstzeiten', description: 'Automatische Zeiterfassung und Statistiken' },
    { id: 'calendar', label: 'Kalender', description: 'Fraktions- und persönliche Termine mit Zusagen' },
    { id: 'mail', label: 'Nachrichten', description: 'Internes Postfach für Personen und Fraktionen' },
    { id: 'orders', label: 'Aufträge', description: 'Werkstatt- und Kundenaufträge' },
    { id: 'patients', label: 'Patientenakten', description: 'Behandlungen und medizinische Vermerke' },
    { id: 'laws', label: 'Gesetzbuch', description: 'Straf- und Bußgeldkatalog' },
    { id: 'qualifications', label: 'Qualifikationen', description: 'Ausbildungen, Lehrgänge, Prüfungen' },
    { id: 'wiki', label: 'Wiki', description: 'Interne Handbücher und Dienstanweisungen' },
];

export interface PermissionInfo {
    id: string;
    module: ModuleId | 'core';
    label: string;
    level: 0 | 1 | 2 | 3 | 4;
    critical?: boolean;
}

export const PERMISSIONS: PermissionInfo[] = [
    { id: 'citizens.view', module: 'citizens', label: 'Bürgerdaten ansehen', level: 0 },
    { id: 'citizens.edit', module: 'citizens', label: 'Punkte, Blutgruppe und Foto ändern', level: 1 },
    { id: 'citizens.notes', module: 'citizens', label: 'Vermerke anlegen', level: 0 },
    { id: 'citizens.wanted', module: 'citizens', label: 'Fahndung ausschreiben/aufheben', level: 1 },
    { id: 'citizens.labels', module: 'citizens', label: 'Labels vergeben und entfernen', level: 1 },
    { id: 'citizens.labels_manage', module: 'citizens', label: 'Labels anlegen und verwalten', level: 3 },

    { id: 'vehicles.view', module: 'vehicles', label: 'Fahrzeuge ansehen', level: 0 },
    { id: 'vehicles.edit', module: 'vehicles', label: 'Fahrzeugfahndung und Vermerke', level: 1 },

    { id: 'documents.view', module: 'documents', label: 'Dokumente ansehen', level: 0 },
    { id: 'documents.create', module: 'documents', label: 'Dokumente erstellen', level: 0 },
    { id: 'documents.edit_all', module: 'documents', label: 'Fremde Dokumente bearbeiten', level: 2 },
    { id: 'documents.delete', module: 'documents', label: 'Dokumente löschen', level: 3 },
    { id: 'documents.templates', module: 'documents', label: 'Vorlagen und Kategorien verwalten', level: 3 },
    { id: 'documents.pin_faction', module: 'documents', label: 'Dokumente für die ganze Fraktion anheften', level: 2 },

    { id: 'dispatch.view', module: 'dispatch', label: 'Einsätze ansehen', level: 0 },
    { id: 'dispatch.create', module: 'dispatch', label: 'Einsätze erstellen', level: 0 },
    { id: 'dispatch.operate', module: 'dispatch', label: 'Leitstelle bedienen', level: 2 },
    { id: 'dispatch.units', module: 'dispatch', label: 'Einheiten und Leitstelleneinstellungen verwalten', level: 3 },

    { id: 'livemap.view', module: 'livemap', label: 'Livemap ansehen', level: 0 },
    { id: 'livemap.all_factions', module: 'livemap', label: 'Andere Fraktionen auf der Karte sehen', level: 3 },
    { id: 'livemap.markers', module: 'livemap', label: 'Marker auf der Karte setzen', level: 1 },

    { id: 'staff.view', module: 'staff', label: 'Mitarbeiterliste ansehen', level: 0 },
    { id: 'staff.notes', module: 'staff', label: 'Interne Personalnotizen', level: 3 },
    { id: 'staff.hire', module: 'staff', label: 'Mitarbeiter einstellen/entlassen', level: 4, critical: true },
    { id: 'staff.promote', module: 'staff', label: 'Mitarbeiter befördern/degradieren', level: 3, critical: true },
    { id: 'staff.absences', module: 'staff', label: 'Abwesenheiten anderer verwalten', level: 2 },
    { id: 'staff.labels', module: 'staff', label: 'Kollegen-Labels und Namenszusätze verwalten', level: 3 },
    { id: 'staff.conduct', module: 'staff', label: 'Führungsregister ansehen und führen', level: 3 },
    { id: 'staff.motd', module: 'staff', label: 'Tagesmeldung und Funkfrequenz setzen', level: 3 },

    { id: 'timeclock.own', module: 'timeclock', label: 'Eigene Dienstzeiten sehen', level: 0 },
    { id: 'timeclock.all', module: 'timeclock', label: 'Dienstzeiten aller sehen', level: 2 },

    { id: 'calendar.view', module: 'calendar', label: 'Fraktionskalender ansehen', level: 0 },
    { id: 'calendar.manage', module: 'calendar', label: 'Fraktionstermine verwalten', level: 2 },

    { id: 'mail.use', module: 'mail', label: 'Nachrichten nutzen', level: 0 },
    { id: 'mail.faction_broadcast', module: 'mail', label: 'Rundschreiben an ganze Fraktion', level: 3 },
    { id: 'mail.manage', module: 'mail', label: 'Fraktionspostfach verwalten (Zugriff, Signatur, Vorlagen)', level: 3 },

    { id: 'orders.view', module: 'orders', label: 'Aufträge ansehen', level: 0 },
    { id: 'orders.edit', module: 'orders', label: 'Aufträge anlegen und bearbeiten', level: 0 },
    { id: 'orders.manage', module: 'orders', label: 'Alle Aufträge verwalten, löschen und Umsatz sehen', level: 3 },

    { id: 'patients.view', module: 'patients', label: 'Patientenakten ansehen', level: 0 },
    { id: 'patients.edit', module: 'patients', label: 'Behandlungen und Patientendaten eintragen', level: 0 },
    { id: 'patients.confidential', module: 'patients', label: 'Vertrauliche medizinische Vermerke', level: 3 },

    { id: 'laws.view', module: 'laws', label: 'Gesetzbuch ansehen', level: 0 },
    { id: 'laws.manage', module: 'laws', label: 'Gesetzbuch bearbeiten', level: 4 },

    { id: 'qualifications.view', module: 'qualifications', label: 'Qualifikationen ansehen', level: 0 },
    { id: 'qualifications.grant', module: 'qualifications', label: 'Qualifikationen vergeben/entziehen und Prüfungen bewerten', level: 2 },
    { id: 'qualifications.manage', module: 'qualifications', label: 'Qualifikationen anlegen und verwalten', level: 3 },

    { id: 'wiki.view', module: 'wiki', label: 'Wiki lesen', level: 0 },
    { id: 'wiki.edit', module: 'wiki', label: 'Wiki bearbeiten', level: 2 },
    { id: 'wiki.manage', module: 'wiki', label: 'Wiki verwalten (Startseite, Zugriff, löschen)', level: 3 },

    { id: 'faction.settings', module: 'core', label: 'Fraktionseinstellungen ändern', level: 4, critical: true },
    { id: 'faction.ranks', module: 'core', label: 'Ränge und Rechte verwalten', level: 4, critical: true },
    { id: 'faction.audit', module: 'core', label: 'Protokoll der Fraktion ansehen', level: 3 },
];

export const PERMISSION_IDS = new Set(PERMISSIONS.map((p) => p.id));

export function permissionsForModules(modules: ModuleId[]): PermissionInfo[] {
    const set = new Set<string>(modules);
    return PERMISSIONS.filter((p) => p.module === 'core' || set.has(p.module));
}

/**
 * Bildet beliebig viele Framework-Ränge auf die fünf Vorschlagsstufen ab.
 * Niedrigster Rang = Stufe 0, höchster Rang = Stufe 4, dazwischen gleichmäßig verteilt.
 * Ränge mit "boss"/"chef"/"leitung" im Namen bekommen immer Stufe 4.
 */
export function suggestLevel(index: number, total: number, rankName = ''): 0 | 1 | 2 | 3 | 4 {
    if (/boss|chief|chef|leit|direktor|director|präsident|president|owner|inhaber/i.test(rankName)) return 4;
    if (total <= 1) return 4;
    return Math.round((index / (total - 1)) * 4) as 0 | 1 | 2 | 3 | 4;
}

export function suggestPermissions(modules: ModuleId[], level: number): string[] {
    return permissionsForModules(modules)
        .filter((p) => p.level <= level)
        .map((p) => p.id);
}
