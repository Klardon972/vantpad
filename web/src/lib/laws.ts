// Gesetzbuch: Anzeigehilfen (Kennzeichnungen, Geldformat, Strafmaß-Zusammenfassung).

export const TAG_LABELS: Record<string, string> = { V: 'Vergehen', C: 'Verbrechen', G: 'Gewaltdelikt', OWi: 'Ordnungswidrigkeit', STR: 'Straftat' };
export const TAG_TONE: Record<string, string> = { V: 'warn', C: 'bad', G: 'bad', OWi: '', STR: 'warn' };

export const money = (n: number) => `$ ${n.toLocaleString('de-DE')}`;

export function variantSummary(v: any, mode?: string | null) {
    const parts: string[] = [];
    if (v.alt && (mode ?? v.alt.def) === 'fine') parts.push(money(v.alt.fine));
    else {
        if (v.jail) parts.push(v.life && v.jail >= 300 ? 'lebenslang' : `${v.jail} HE`);
        if (v.fine && !v.alt) parts.push(money(v.fine));
    }
    if (v.points) parts.push(`${v.points} P`);
    return parts.join(' · ') || '–';
}

/** Gesetzestext: Absatznummern, Wertetabellen (Punktführung) und Hinweise (►) erkennbar machen. */
export function lawLines(text: string) {
    return text.split('\n').map((raw) => {
        const l = raw.replace(/\s+$/, '');
        if (/^\s*>?\s*►/.test(l) || /^\s*>/.test(l)) return { kind: 'hint', text: l.replace(/^\s*>?\s*►?\s*/, '') };
        if (/\.{4,}|\s{4,}\S|\|\s*(P|FV|NF|REGEL)\b/.test(l)) return { kind: 'table', text: l };
        if (/^\s*──.*──/.test(l) || /^[A-ZÄÖÜ0-9 /().,–-]{6,}:?\s*$/.test(l.trim())) return { kind: 'head', text: l.replace(/─/g, '').trim() };
        const m = l.match(/^\s*\((\d+[a-z]?)\)\s*(.*)$/);
        if (m) return { kind: 'para', num: m[1], text: m[2] };
        return { kind: 'text', text: l };
    });
}
