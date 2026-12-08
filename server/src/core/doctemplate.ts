/**
 * Vorlagen-Sprache für Dokumente. Bewusst einfach (Mustache-Teilmenge) statt HTML + Go-Templates wie bei FiveNet:
 *
 *   {{citizen.name}}               Variable (Punkt-Pfade)
 *   {{#citizens}} … {{/citizens}}   Wiederholung je Eintrag; innen gelten die Felder des Eintrags ({{name}})
 *   {{#vehicle}} … {{/vehicle}}     Abschnitt nur, wenn vorhanden
 *   {{^vehicle}} … {{/vehicle}}     Abschnitt nur, wenn NICHT vorhanden
 *
 * Inhalte sind Markdown. Unbekannte Variablen werden leer ersetzt und als Warnung gemeldet.
 */
import type { Citizen, Vehicle } from '../framework/types.js';
import { resolveModelSync } from './vehicles.js';

export interface TemplateVar {
    key: string;
    label: string;
    example: string;
}

/** Katalog aller Variablen – wird im Vorlagen-Editor als Einfüge-Liste angezeigt. */
export const TEMPLATE_VARS: { group: string; vars: TemplateVar[] }[] = [
    {
        group: 'Ich (Verfasser)',
        vars: [
            { key: 'me.name', label: 'Vollständiger Name', example: 'Konstantin Berger' },
            { key: 'me.firstname', label: 'Vorname', example: 'Konstantin' },
            { key: 'me.lastname', label: 'Nachname', example: 'Berger' },
            { key: 'me.rank', label: 'Rang', example: 'Polizeioberkommissar' },
            { key: 'me.faction', label: 'Fraktion', example: 'Los Santos Police Department' },
            { key: 'me.phone', label: 'Telefon', example: '555-0142' },
        ],
    },
    {
        group: 'Datum',
        vars: [
            { key: 'date', label: 'Heutiges Datum', example: '02.12.2026' },
            { key: 'time', label: 'Uhrzeit', example: '14:30' },
            { key: 'datetime', label: 'Datum und Uhrzeit', example: '02.12.2026, 14:30' },
        ],
    },
    {
        group: 'Erste Person',
        vars: [
            { key: 'citizen.name', label: 'Name', example: 'Mia Hoffmann' },
            { key: 'citizen.firstname', label: 'Vorname', example: 'Mia' },
            { key: 'citizen.lastname', label: 'Nachname', example: 'Hoffmann' },
            { key: 'citizen.dob', label: 'Geburtsdatum', example: '14.03.1994' },
            { key: 'citizen.age', label: 'Alter', example: '32' },
            { key: 'citizen.sex', label: 'Geschlecht', example: 'weiblich' },
            { key: 'citizen.height', label: 'Größe', example: '168 cm' },
            { key: 'citizen.phone', label: 'Telefon', example: '555-0199' },
            { key: 'citizen.job', label: 'Beruf', example: 'mechanic' },
            { key: 'citizen.licenses', label: 'Lizenzen', example: 'Führerschein PKW, Waffenschein' },
            { key: 'citizen.identifier', label: 'Kennung', example: 'char1:dddd4444' },
        ],
    },
    {
        group: 'Erstes Fahrzeug',
        vars: [
            { key: 'vehicle.plate', label: 'Kennzeichen', example: 'LS 4021' },
            { key: 'vehicle.model', label: 'Modell', example: 'Sultan' },
            { key: 'vehicle.type', label: 'Typ', example: 'PKW' },
            { key: 'vehicle.owner', label: 'Halter', example: 'Mia Hoffmann' },
        ],
    },
    {
        group: 'Erstes Dokument',
        vars: [
            { key: 'document.id', label: 'Aktenzeichen', example: '42' },
            { key: 'document.title', label: 'Titel', example: 'Einsatzbericht 01.12.2026' },
        ],
    },
    {
        group: 'Bausteine',
        vars: [
            { key: 'strafenrechner', label: 'Strafenrechner (im Dokument Tatbestände auswählen)', example: '[Strafenrechner]' },
        ],
    },
    {
        group: 'Listen',
        vars: [
            { key: '#citizens', label: 'Alle Personen (Abschnitt)', example: '{{#citizens}}- {{name}}, geb. {{dob}}\n{{/citizens}}' },
            { key: '#vehicles', label: 'Alle Fahrzeuge (Abschnitt)', example: '{{#vehicles}}- {{plate}} ({{model}})\n{{/vehicles}}' },
            { key: '#documents', label: 'Alle Dokumente (Abschnitt)', example: '{{#documents}}- #{{id}} {{title}}\n{{/documents}}' },
        ],
    },
];

export interface Requirement {
    min: number;
    max: number;
}
export interface Requirements {
    citizens: Requirement;
    vehicles: Requirement;
    documents: Requirement;
}
export const NO_REQUIREMENTS: Requirements = { citizens: { min: 0, max: 0 }, vehicles: { min: 0, max: 0 }, documents: { min: 0, max: 0 } };

const TYPES: Record<string, string> = { car: 'PKW', bike: 'Motorrad', boat: 'Boot', heli: 'Hubschrauber', plane: 'Flugzeug', truck: 'LKW' };

export function formatDate(d: Date) {
    return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
function formatTime(d: Date) {
    return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

export function citizenVars(c: Citizen, licenses: string[] = []) {
    const d = c.dateofbirth ? new Date(c.dateofbirth) : null;
    const valid = d && !isNaN(d.getTime());
    return {
        name: `${c.firstname} ${c.lastname}`.trim(),
        firstname: c.firstname,
        lastname: c.lastname,
        dob: valid ? formatDate(d!) : (c.dateofbirth ?? ''),
        age: valid ? String(Math.floor((Date.now() - d!.getTime()) / (365.25 * 86400000))) : '',
        sex: c.sex === 'm' ? 'männlich' : c.sex === 'f' ? 'weiblich' : '',
        height: c.height ? `${c.height} cm` : '',
        phone: c.phone ?? '',
        job: c.job,
        licenses: licenses.join(', '),
        identifier: c.identifier,
    };
}

export function vehicleVars(v: Vehicle, ownerName?: string | null) {
    const model = !v.model ? '' : resolveModelSync(v.model).label;
    return { plate: v.plate, model, type: v.type ? (TYPES[v.type] ?? v.type) : '', owner: ownerName ?? '' };
}

/**
 * Leerer Strafenrechner-Block. Im Dokument wählt man darin Tatbestände aus (Editor), gespeichert wird die Auswahl
 * plus ein Abbild des Ergebnisses als JSON in einem Codeblock „strafen“ – so bleibt ein Dokument auch nach
 * Gesetzesänderungen so, wie es veröffentlicht wurde.
 */
export const PENALTY_BLOCK = '\n```strafen\n{"items":[],"reduction":0}\n```\n';

export interface RenderData {
    me: Record<string, string>;
    citizens: Record<string, string>[];
    vehicles: Record<string, string>[];
    documents: Record<string, string>[];
    now?: Date;
}

export function buildScope(data: RenderData): Record<string, unknown> {
    const now = data.now ?? new Date();
    return {
        me: data.me,
        date: formatDate(now),
        time: formatTime(now),
        datetime: `${formatDate(now)}, ${formatTime(now)}`,
        citizens: data.citizens,
        citizen: data.citizens[0] ?? null,
        vehicles: data.vehicles,
        vehicle: data.vehicles[0] ?? null,
        documents: data.documents,
        document: data.documents[0] ?? null,
        strafenrechner: PENALTY_BLOCK,
    };
}

function lookup(stack: Record<string, unknown>[], path: string): unknown {
    const parts = path.split('.');
    for (let i = stack.length - 1; i >= 0; i--) {
        let cur: unknown = stack[i];
        if (cur && typeof cur === 'object' && parts[0] in (cur as object)) {
            for (const p of parts) cur = cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[p] : undefined;
            return cur;
        }
    }
    return undefined;
}

const truthy = (v: unknown) => (Array.isArray(v) ? v.length > 0 : !!v);

export interface RenderResult {
    text: string;
    unknown: string[];
}

/** Rendert eine Vorlage. Fehlerhafte Abschnitte (fehlendes Ende) werden gemeldet statt abzustürzen. */
export function render(tpl: string, scope: Record<string, unknown>): RenderResult {
    const unknown = new Set<string>();
    // Zeilen, die nur aus einem Abschnitts-Tag bestehen, hinterlassen keine Leerzeile
    const clean = tpl.replace(/^[ \t]*(\{\{\s*[#^/]\s*[\w.]+\s*\}\})[ \t]*\r?\n/gm, '$1');
    const out = renderInner(clean, [scope], unknown);
    return { text: out, unknown: [...unknown] };
}

function renderInner(tpl: string, stack: Record<string, unknown>[], unknown: Set<string>): string {
    let out = '';
    let i = 0;
    const re = /\{\{\s*([#^/]?)\s*([\w.]+)\s*\}\}/g;
    while (i < tpl.length) {
        re.lastIndex = i;
        const m = re.exec(tpl);
        if (!m) {
            out += tpl.slice(i);
            break;
        }
        out += tpl.slice(i, m.index);
        const [whole, sigil, key] = m;
        i = m.index + whole.length;
        if (sigil === '') {
            const v = lookup(stack, key);
            if (v === undefined) unknown.add(key);
            out += v == null || typeof v === 'object' ? '' : String(v);
            continue;
        }
        if (sigil === '/') continue; // verwaistes Ende ignorieren
        // passendes Ende suchen (verschachtelt gleichnamige Abschnitte beachten)
        const open = new RegExp(`\\{\\{\\s*[#^]\\s*${key.replace('.', '\\.')}\\s*\\}\\}`, 'g');
        const close = new RegExp(`\\{\\{\\s*/\\s*${key.replace('.', '\\.')}\\s*\\}\\}`, 'g');
        let depth = 1;
        let pos = i;
        let end = -1;
        let endLen = 0;
        while (depth > 0) {
            open.lastIndex = pos;
            close.lastIndex = pos;
            const o = open.exec(tpl);
            const c = close.exec(tpl);
            if (!c) break;
            if (o && o.index < c.index) {
                depth++;
                pos = o.index + o[0].length;
            } else {
                depth--;
                pos = c.index + c[0].length;
                if (depth === 0) {
                    end = c.index;
                    endLen = c[0].length;
                }
            }
        }
        if (end < 0) {
            unknown.add(`${sigil}${key} (Ende fehlt)`);
            continue;
        }
        const inner = tpl.slice(i, end);
        i = end + endLen;
        // Zeilenumbruch direkt nach einem Abschnitts-Tag schlucken, damit Listen sauber bleiben
        const v = lookup(stack, key);
        if (v === undefined && !['citizens', 'vehicles', 'documents', 'citizen', 'vehicle', 'document'].includes(key)) unknown.add(key);
        if (sigil === '^') {
            if (!truthy(v)) out += renderInner(inner, stack, unknown);
        } else if (Array.isArray(v)) {
            for (const item of v) out += renderInner(inner, [...stack, item as Record<string, unknown>], unknown);
        } else if (truthy(v)) {
            out += renderInner(inner, typeof v === 'object' ? [...stack, v as Record<string, unknown>] : stack, unknown);
        }
    }
    return out;
}

export function wordCount(text: string) {
    return (text.replace(/[#*_>`|\-[\]]/g, ' ').match(/\S+/g) ?? []).length;
}

/** Beispieldaten für die Vorschau im Vorlagen-Editor. */
export function sampleData(me: Record<string, string>): RenderData {
    return {
        me,
        citizens: [
            { name: 'Mia Hoffmann', firstname: 'Mia', lastname: 'Hoffmann', dob: '14.03.1994', age: '32', sex: 'weiblich', height: '168 cm', phone: '555-0199', job: 'mechanic', licenses: 'Führerschein PKW', identifier: 'beispiel:1' },
            { name: 'Jonas Weber', firstname: 'Jonas', lastname: 'Weber', dob: '02.11.1988', age: '38', sex: 'männlich', height: '183 cm', phone: '555-0170', job: 'taxi', licenses: '', identifier: 'beispiel:2' },
        ],
        vehicles: [{ plate: 'LS 4021', model: 'Sultan', type: 'PKW', owner: 'Mia Hoffmann' }],
        documents: [{ id: '42', title: 'Einsatzbericht (Beispiel)' }],
    };
}
