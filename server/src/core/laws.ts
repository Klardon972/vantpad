/**
 * Gesetzbuch: Strafmaß-Erkennung und Strafenrechnung.
 * Die Erkennung folgt dem Rechner des Rechtsinformationssystems Vantage City (assets/app.js, penaltyValues)
 * und erweitert ihn: Jede Zeile mit eigenem Strafmaß (z. B. Geschwindigkeitsstufen, „MIT WAFFE“) wird eine
 * eigene, im Rechner wählbare Variante.
 */

/** Rechenwert für „lebenslang“ in Hafteinheiten (wie im Rechtsinformationssystem). */
export const LIFE_UNITS = 300;

export interface PenaltyVariant {
    label: string;
    /** Regel-Hafteinheiten (0 = keine Haft). */
    jail: number;
    /** Geldstrafe/Bußgeld in $. */
    fine: number;
    points: number;
    life: boolean;
    /** Wahl Haft ODER Geldstrafe: Werte der jeweiligen Alternative, def = Regelfall. */
    alt: { jail: number; fine: number; def: 'jail' | 'fine' } | null;
    /** Strafrahmen in HE, innerhalb dessen die Haft angepasst werden darf. */
    range: { min: number; max: number } | null;
    /** Nebenfolgen/Fahrverbot als Text (nur Anzeige). */
    extra: string | null;
}

const VALUE_RE = /\$\s*[\d.]+|\bHAFT\b|\bREGEL\b|\bGELDSTRAFE\s*\$|LEBENSLANG|Bußgeld|\b\d+\s*HE\b/i;
const CONT_RE = /^\s*(Strafrahmen|Mindeststrafe|Regel|REGEL|Geldstrafe|Bußgeld|Höchststrafe)\s*:/;

function money(s: string) {
    const t = s.replace(/[.\s]/g, '');
    return /^\d+$/.test(t) ? parseInt(t, 10) : 0;
}

function isHint(l: string) {
    return /^\s*>?\s*►/.test(l) || /^\s*>/.test(l);
}

function cleanHeading(l: string) {
    return l
        .replace(/[─━—=]{2,}/g, ' ')
        .replace(/\[(OWi|C|V|G|STR)\]/gi, ' ')
        .replace(/^[\s\-–•]+/, '')
        .replace(/[:\s]+$/, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

/** Text vor dem ersten Wert (Punktführung oder Doppelpunkt trennt Bezeichnung und Strafmaß). */
function splitLabel(line: string): { label: string; values: string } {
    const l = line.replace(/^\s*[-–•]\s*/, '');
    const leader = l.match(/^(.*?)\s*\.{3,}\s*(.*)$/);
    if (leader) return { label: leader[1].trim(), values: leader[2] };
    // „Strafrahmen: 24–180 HE“ u. ä. sind Werte, keine Bezeichnung
    if (/^(Strafrahmen|Mindeststrafe|Regel|Geldstrafe|Bußgeld|Strafe|Höchststrafe)\b/i.test(l)) return { label: '', values: l };
    const idx = l.search(VALUE_RE);
    if (idx <= 0) return { label: '', values: l };
    let label = l.slice(0, idx).replace(/[|:\s]+$/, '').trim();
    if (/^(Strafrahmen|Mindeststrafe|Regel|Geldstrafe|Bußgeld|Strafe|Höchststrafe)\b/i.test(label)) label = '';
    return { label, values: l.slice(idx) };
}

/** Werte eines Blocks (eine oder mehrere zusammengehörige Zeilen). Angelehnt an penaltyValues() des Rechtsinformationssystems. */
function blockValues(src: string, tags: string[]): Omit<PenaltyVariant, 'label' | 'extra'> {
    let jail = 0;
    let fine = 0;
    let points = 0;
    let life = false;
    let m: RegExpMatchArray | null;

    if (/LEBENSLANG/i.test(src)) life = true;
    m = src.match(/REGELVOLLZUG[^\n]*?(\d+)\s*HE/i) ?? src.match(/REGEL\s*:?\s*(\d+)\s*HE/i);
    if (m) jail = parseInt(m[1], 10);
    if (!jail) {
        m = src.match(/HAFT\s*(?:bis\s*(?:zu\s*)?)?(\d+)(?:\s*[–—-]\s*(\d+))?\s*HE/i);
        if (m) jail = parseInt(m[2] || m[1], 10);
    }
    if (!jail) {
        m = src.match(/(?:Strafrahmen|Mindeststrafe|Regel)\s*:?\s*(?:bis\s*)?(\d+)(?:\s*[–—-]\s*(\d+))?\s*HE/i);
        if (m) jail = parseInt(m[1], 10);
    }
    if (!jail) {
        m = src.match(/(?:^|[\s|])(\d+)\s*HE\b/);
        if (m && !/\$/.test(src.slice(0, m.index ?? 0))) jail = parseInt(m[1], 10);
    }
    if (!jail && life) jail = LIFE_UNITS;

    m = src.match(/GELDSTRAFE[^$\n]*\$\s*([\d.]+)/i) ?? src.match(/\$\s*([\d.]+)/);
    if (m) fine = money(m[1]);
    m = src.match(/\bP\s*(\d+)/);
    if (m) points = parseInt(m[1], 10);

    const noFine = /KEINE\s+GELDSTRAFE|keine\s+Umwandlung|Geldstrafe\s*:?\s*.{0,12}(ausgeschlossen|⛔)/i.test(src);
    if (noFine) fine = 0;

    // Wahl Haft ODER Geldstrafe
    let alt: PenaltyVariant['alt'] = null;
    const blocked = tags.includes('C') || tags.includes('G') || noFine;
    if (!blocked && fine && jail && /(REGEL\s*\d+\s*HE[\s|]*oder\s*GELDSTRAFE)|(REGEL\s*:?\s*GELDSTRAFE)|(\bHE\b\s+oder\s+Geldstrafe)|(oder\s+mit\s+GELDSTRAFE)/i.test(src)) {
        const def = /REGEL\s*:?\s*GELDSTRAFE/i.test(src) ? 'fine' : 'jail';
        alt = { jail, fine, def };
    }

    // Strafrahmen
    let range: PenaltyVariant['range'] = null;
    const mr = src.match(/HAFT\s*(\d+)\s*[–—-]\s*(\d+)\s*HE/i) ?? src.match(/Strafrahmen\s*:?\s*(\d+)\s*[–—-]\s*(\d+)\s*HE/i);
    const ml = src.match(/HAFT\s*(\d+)\s*[–—-]\s*LEBENSLANG/i);
    const mb = src.match(/HAFT\s*bis\s*(?:zu\s*)?(\d+)\s*HE/i);
    const ma = src.match(/HAFT\s*ab\s*(\d+)\s*HE/i);
    if (mr) range = { min: parseInt(mr[1], 10), max: parseInt(mr[2], 10) };
    else if (ml) range = { min: parseInt(ml[1], 10), max: LIFE_UNITS };
    else if (mb) range = { min: 1, max: parseInt(mb[1], 10) };
    else if (ma) range = { min: parseInt(ma[1], 10), max: Math.max(parseInt(ma[1], 10), jail, LIFE_UNITS) };
    if (range && range.max <= range.min) range = null;
    if (range && jail && (jail < range.min || jail > range.max)) range = null;

    return { jail, fine, points, life, alt, range };
}

function extraOf(src: string): string | null {
    const out: string[] = [];
    const fv = src.match(/\bFV\s+(\d+\s*(?:Tage|Monate?|Wochen?)[^|\n]*)/i);
    if (fv) out.push(`Fahrverbot ${fv[1].trim()}`);
    const nf = src.match(/\bNF:\s*([^|\n]+)/);
    if (nf) out.push(nf[1].trim());
    return out.length ? out.join(' · ') : null;
}

/** Strafmaß-Text in Rechner-Varianten zerlegen. Leeres Ergebnis = nicht im Rechner. */
export function parsePenalty(penalty: string | null | undefined, tags: string[] = []): PenaltyVariant[] {
    const src = (penalty ?? '').trim();
    if (!src) return [];
    const lines = src.split('\n').filter((l) => l.trim() && !isHint(l));
    const blocks: { label: string; text: string }[] = [];
    let heading = '';
    let headingUsed = false;
    for (const raw of lines) {
        const line = raw.trim();
        if (!VALUE_RE.test(line)) {
            heading = cleanHeading(line);
            headingUsed = false;
            continue;
        }
        const cont = CONT_RE.test(line) && blocks.length > 0 && !/^\s*-/.test(raw);
        if (cont) {
            blocks[blocks.length - 1].text += `\n${line}`;
            continue;
        }
        const { label } = splitLabel(line);
        const full = heading && label ? `${heading} – ${label}` : label || (headingUsed ? '' : heading);
        headingUsed = true;
        blocks.push({ label: full, text: line });
    }
    const out: PenaltyVariant[] = [];
    for (const b of blocks) {
        const v = blockValues(b.text, tags);
        if (!v.jail && !v.fine && !v.points) continue;
        out.push({ label: b.label.slice(0, 160), ...v, extra: extraOf(b.text) });
    }
    // Fehlt jede Zeilenstruktur, den ganzen Text wie das Original auswerten
    if (!out.length) {
        const v = blockValues(src, tags);
        if (v.jail || v.fine || v.points) out.push({ label: '', ...v, extra: extraOf(src) });
    }
    out.forEach((v, i) => {
        if (!v.label && out.length > 1) v.label = i === 0 ? 'Regelfall' : `Variante ${i + 1}`;
    });
    return out;
}

// ---------------------------------------------------------------- Rechnung

export interface CalcInput {
    lawId: number;
    variant: number;
    count: number;
    mode?: 'jail' | 'fine' | null;
    jail?: number | null;
}

export interface CalcLine {
    lawId: number;
    variant: number;
    label: string;
    count: number;
    mode: 'jail' | 'fine' | null;
    jail: number;
    fine: number;
    points: number;
    life: boolean;
    extra: string | null;
}

/** Eine Auswahlzeile auswerten (Werte je Einzeltat, ohne Menge). */
export function lineValues(v: PenaltyVariant, input: CalcInput) {
    const mode = v.alt ? (input.mode ?? v.alt.def) : null;
    let jail = mode === 'fine' ? 0 : v.alt && mode === 'jail' ? v.alt.jail : v.jail;
    let fine = mode === 'jail' ? 0 : mode === 'fine' && v.alt ? v.alt.fine : v.fine;
    if (mode !== 'fine' && input.jail != null && v.range) jail = Math.min(Math.max(Math.round(input.jail), v.range.min), v.range.max);
    if (mode === 'fine') jail = 0;
    if (mode === 'jail') fine = 0;
    return { mode, jail, fine, points: v.points, life: v.life && jail >= LIFE_UNITS };
}

export function totals(lines: CalcLine[], reduction: number) {
    const f = 1 - reduction / 100;
    let jail = 0;
    let fine = 0;
    let points = 0;
    for (const l of lines) {
        jail += l.jail * l.count;
        fine += l.fine * l.count;
        points += l.points * l.count;
    }
    return {
        rawJail: jail,
        rawFine: fine,
        jail: Math.round(jail * f),
        fine: Math.round(fine * f),
        points: Math.round(points * f),
        life: lines.some((l) => l.life),
        count: lines.reduce((n, l) => n + l.count, 0),
    };
}
