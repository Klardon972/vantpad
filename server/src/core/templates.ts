import type { ModuleId } from './permissions.js';

export interface FactionTemplate {
    id: string;
    label: string;
    color: string;
    modules: ModuleId[];
    /** Muster, an denen ein Framework-Job erkannt wird (Jobname oder Label). */
    match: RegExp;
}

export const TEMPLATES: FactionTemplate[] = [
    {
        id: 'police',
        label: 'Polizei',
        color: '#4f7cff',
        modules: ['citizens', 'vehicles', 'documents', 'dispatch', 'livemap', 'staff', 'timeclock', 'calendar', 'mail', 'laws', 'qualifications', 'wiki'],
        match: /police|polizei|lspd|bcso|sheriff|sast|sasp|state.?trooper|fib|fbi|marshal|sek|gsg|lsso|cop/i,
    },
    {
        id: 'ambulance',
        label: 'Rettungsdienst',
        color: '#ef4b5b',
        modules: ['citizens', 'patients', 'documents', 'dispatch', 'livemap', 'staff', 'timeclock', 'calendar', 'mail', 'qualifications', 'wiki'],
        match: /ambulance|ems|medic|rettung|hospital|krankenhaus|doctor|arzt|sanit|lsmd|safd.?ems/i,
    },
    {
        id: 'fire',
        label: 'Feuerwehr',
        color: '#ff7a2f',
        modules: ['documents', 'dispatch', 'livemap', 'staff', 'timeclock', 'calendar', 'mail', 'qualifications', 'wiki'],
        match: /fire|feuerwehr|lsfd|safd|bfw|ffw/i,
    },
    {
        id: 'justice',
        label: 'Justiz',
        color: '#b48cff',
        modules: ['citizens', 'vehicles', 'documents', 'staff', 'timeclock', 'calendar', 'mail', 'laws', 'wiki'],
        match: /doj|justice|justiz|court|gericht|judge|richter|lawyer|anwalt|staatsanw|da$/i,
    },
    {
        id: 'mechanic',
        label: 'Mechaniker',
        color: '#f5b83d',
        modules: ['vehicles', 'orders', 'staff', 'timeclock', 'calendar', 'mail', 'documents'],
        match: /mechanic|mechaniker|werkstatt|bennys|benny|lscustoms|ls.?customs|tuner|abschlepp|tow|acls/i,
    },
    {
        id: 'military',
        label: 'Militär',
        color: '#6b8e4e',
        modules: ['citizens', 'vehicles', 'documents', 'dispatch', 'livemap', 'staff', 'timeclock', 'calendar', 'mail', 'laws', 'qualifications', 'wiki'],
        match: /army|bundeswehr|military|militär|militaer|marines|navy|air.?force|luftwaffe|nationalgarde|national.?guard|usarmy|soldat|kaserne|bw$/i,
    },
    {
        id: 'government',
        label: 'Regierung',
        color: '#3fc6a8',
        modules: ['citizens', 'vehicles', 'documents', 'staff', 'timeclock', 'calendar', 'mail', 'laws', 'wiki'],
        match: /gov|regierung|mayor|bürgermeister|buergermeister|senat|stadt/i,
    },
    {
        id: 'custom',
        label: 'Allgemein',
        color: '#8a94a6',
        modules: ['documents', 'staff', 'timeclock', 'calendar', 'mail'],
        match: /$^/,
    },
];

/** Jobs, die keine Fraktion sind und nicht als Vorschlag erscheinen. */
const NON_FACTION = /^(unemployed|arbeitslos|none|civ|civilian|citizen|bürger)$/i;

export function isFactionCandidate(job: string): boolean {
    return !NON_FACTION.test(job);
}

export function matchTemplate(job: string, label = ''): FactionTemplate {
    return TEMPLATES.find((t) => t.match.test(job) || (label && t.match.test(label))) ?? TEMPLATES[TEMPLATES.length - 1];
}

export function getTemplate(id: string): FactionTemplate {
    return TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[TEMPLATES.length - 1];
}
