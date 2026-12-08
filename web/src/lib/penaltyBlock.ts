// Strafenrechner-Baustein im Dokument.
// Gespeichert als Codeblock ```strafen mit JSON: Auswahl (items, reduction) und ein Abbild des Ergebnisses
// (lines, totals, summary). Die Ansicht zeigt das Abbild, damit veröffentlichte Dokumente sich nicht ändern,
// wenn später Gesetze angepasst werden. Neu gerechnet wird nur beim Bearbeiten.
import { get } from './api';
import { money } from './laws';

export interface PenaltyItem {
    lawId: number;
    variant: number;
    count: number;
    mode: 'jail' | 'fine' | null;
    jail: number | null;
}
export interface PenaltyLine {
    ref: string;
    title: string;
    label: string;
    count: number;
    mode: 'jail' | 'fine' | null;
    jail: number;
    fine: number;
    points: number;
    extra?: string | null;
}
export interface PenaltyData {
    items: PenaltyItem[];
    reduction: number;
    lines?: PenaltyLine[];
    totals?: { jail: number; fine: number; points: number; life: boolean; rawJail: number; rawFine: number };
    summary?: string;
}

export const EMPTY_PENALTY: PenaltyData = { items: [], reduction: 0 };

export function parsePenaltyData(text: string | null | undefined): PenaltyData {
    try {
        const d = JSON.parse(text || '{}');
        return {
            items: Array.isArray(d.items) ? d.items : [],
            reduction: Number(d.reduction) || 0,
            lines: Array.isArray(d.lines) ? d.lines : undefined,
            totals: d.totals && typeof d.totals === 'object' ? d.totals : undefined,
            summary: typeof d.summary === 'string' ? d.summary : undefined,
        };
    } catch {
        return { ...EMPTY_PENALTY };
    }
}

// ------------------------------------------------------------------ Gesetze (einmal je Sitzung laden)
let lawsPromise: Promise<any[]> | null = null;
export function loadCalcLaws(): Promise<any[]> {
    lawsPromise ??= (async () => {
        const list = (await get('/api/laws/books')).books.filter((b: any) => b.calculable);
        const books = await Promise.all(list.map((b: any) => get(`/api/laws/books/${b.slug}`)));
        return books.flatMap((r: any) => r.laws.filter((l: any) => l.variants.length).map((l: any) => ({ ...l, short: r.book.short })));
    })();
    lawsPromise.catch(() => (lawsPromise = null));
    return lawsPromise;
}

const norm = (s: string) => s.toLowerCase().replace(/§/g, ' ').replace(/\s+/g, ' ').trim();
/** Suche nach Nummer („242“, „§ 29 BtMG“) oder Stichworten. */
export function searchLaws(all: any[], q: string, limit = 12): any[] {
    const raw = norm(q);
    if (!raw) return [];
    const m = raw.match(/^(\d+[a-z]?)(?: ([a-zäöü]+))?$/) ?? raw.match(/^([a-zäöü]+) (\d+[a-z]?)$/);
    if (m) {
        const num = /^\d/.test(m[1]) ? m[1] : m[2];
        const book = /^\d/.test(m[1]) ? m[2] : m[1];
        const inBook = (l: any) => !book || l.short.toLowerCase().startsWith(book);
        return [
            ...all.filter((l) => l.num.toLowerCase() === num && inBook(l)),
            ...all.filter((l) => l.num.toLowerCase() !== num && l.num.toLowerCase().startsWith(num) && inBook(l)),
        ].slice(0, limit);
    }
    const words = raw.split(' ');
    const out: any[] = [];
    for (const l of all) {
        const head = norm(`${l.num} ${l.short} ${l.title} ${l.chapter ?? ''} ${l.variants.map((v: any) => v.label).join(' ')}`);
        if (words.every((w) => head.includes(w))) out.push(l);
        if (out.length >= limit) break;
    }
    return out;
}

// ------------------------------------------------------------------ Darstellung (Ansicht, ohne Rechnen)
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const num = (n: unknown) => (Number.isFinite(Number(n)) ? Number(n) : 0);

export function penaltyHtml(text: string): string {
    const d = parsePenaltyData(text);
    const lines = d.lines ?? [];
    if (!lines.length) return '<div class="pblock empty"><div class="pb-head">Strafenberechnung</div><p class="pb-none">Keine Tatbestände ausgewählt.</p></div>';
    const rows = lines
        .map((l) => {
            const c = Math.max(1, num(l.count));
            const name = `${esc(l.ref)} <span class="pb-t">${esc(l.title)}</span>${l.label ? ` <span class="pb-l">– ${esc(l.label)}</span>` : ''}${l.mode === 'fine' ? ' <span class="pb-l">(Geldstrafe statt Haft)</span>' : ''}`;
            return `<tr><td>${name}</td><td class="n">${c}</td><td class="n">${num(l.jail) ? `${num(l.jail) * c} HE` : '–'}</td><td class="n">${num(l.fine) ? esc(money(num(l.fine) * c)) : '–'}</td><td class="n">${num(l.points) ? num(l.points) * c : '–'}</td></tr>`;
        })
        .join('');
    const t = d.totals;
    const extras = lines.filter((l) => l.extra).map((l) => `<li>${esc(l.ref)}: ${esc(l.extra)}</li>`);
    const total = t
        ? `<div class="pb-total"><span><b>${t.life ? 'lebenslang' : `${num(t.jail)} HE`}</b>Haft</span><span><b>${esc(money(num(t.fine)))}</b>Geldstrafe</span><span><b>${num(t.points)}</b>Punkte</span></div>`
        : '';
    return `<div class="pblock"><div class="pb-head">Strafenberechnung</div><table class="pb-table"><thead><tr><th>Vorschrift</th><th class="n">Anz.</th><th class="n">Haft</th><th class="n">Geldstrafe</th><th class="n">Punkte</th></tr></thead><tbody>${rows}</tbody></table>${
        d.reduction ? `<p class="pb-red">Minderung ${num(d.reduction)} %${t ? ` (vorher ${num(t.rawJail)} HE, ${esc(money(num(t.rawFine)))})` : ''}</p>` : ''
    }${total}${extras.length ? `<div class="pb-extra"><b>Nebenfolgen</b><ul>${extras.join('')}</ul></div>` : ''}</div>`;
}
