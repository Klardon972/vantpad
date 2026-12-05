// Gemeinsames für die Wiki-Seiten: Baum aufbauen und [[Seitentitel]]-Verweise auflösen.

export interface WikiPage {
    id: number;
    factionId: number;
    parentId: number | null;
    title: string;
    description: string | null;
    public: boolean;
    minGrade: number | null;
    startpage: boolean;
    draft: boolean;
    sort: number;
}

export interface WikiNode extends WikiPage {
    children: WikiNode[];
    depth: number;
}

export function buildTree(pages: WikiPage[], factionId: number): WikiNode[] {
    const nodes = new Map<number, WikiNode>();
    for (const p of pages) if (p.factionId === factionId) nodes.set(p.id, { ...p, children: [], depth: 0 });
    const roots: WikiNode[] = [];
    for (const n of nodes.values()) {
        const parent = n.parentId ? nodes.get(n.parentId) : undefined;
        if (parent) parent.children.push(n);
        else roots.push(n);
    }
    const sort = (list: WikiNode[], depth: number) => {
        list.sort((a, b) => Number(b.startpage) - Number(a.startpage) || a.sort - b.sort || a.title.localeCompare(b.title, 'de'));
        for (const n of list) {
            n.depth = depth;
            sort(n.children, depth + 1);
        }
    };
    sort(roots, 0);
    return roots;
}

/** Flache Liste in Baumreihenfolge (für Auswahllisten). */
export function flatten(nodes: WikiNode[], out: WikiNode[] = []): WikiNode[] {
    for (const n of nodes) {
        out.push(n);
        flatten(n.children, out);
    }
    return out;
}

/** [[Titel]] bzw. [[Titel|Text]] → Markdown-Link auf die Seite (unbekannte Titel bleiben als Text). */
export function resolveWikiLinks(md: string, pages: WikiPage[]): string {
    const byTitle = new Map(pages.map((p) => [p.title.trim().toLowerCase(), p.id]));
    return md.replace(/\[\[([^\]|]{1,160})(?:\|([^\]]{1,160}))?\]\]/g, (all, title: string, label?: string) => {
        const id = byTitle.get(title.trim().toLowerCase());
        const text = (label ?? title).trim().replace(/[[\]]/g, '');
        return id ? `[${text}](/wiki/${id})` : `*${text}*`;
    });
}

/** Seiten-ID aus einem Link im gerenderten Inhalt (für interne Navigation statt neuem Tab). */
export function wikiLinkId(href: string | null): number | null {
    if (!href) return null;
    const m = href.match(/^(?:#)?\/wiki\/(\d+)(?:[?#].*)?$/);
    return m ? Number(m[1]) : null;
}
