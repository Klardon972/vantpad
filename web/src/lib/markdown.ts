import MarkdownIt from 'markdown-it';
import { NUI } from './api';
import { penaltyHtml } from './penaltyBlock';

// html: false → eingegebenes HTML wird als Text angezeigt (kein Einschleusen von Skripten)
const md = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: true });

// Links immer in neuem Tab und ohne Referrer
const defaultLink = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    tokens[idx].attrSet('target', '_blank');
    tokens[idx].attrSet('rel', 'noopener noreferrer');
    return defaultLink(tokens, idx, options, env, self);
};

// Bilder: eigene Uploads und https-Bilder. Im Notbetrieb werden eigene Uploads nachgeladen (siehe lib/uploads.ts).
const defaultImage = md.renderer.rules.image!;
md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const t = tokens[idx];
    const src = t.attrGet('src') ?? '';
    const own = /^\/api\/uploads\/[a-f0-9]{32}$/.test(src);
    if (!own && !/^https:\/\//i.test(src)) return md.utils.escapeHtml(t.content || 'Bild');
    t.attrSet('loading', 'lazy');
    t.attrSet('referrerpolicy', 'no-referrer');
    if (own && NUI) {
        t.attrSet('data-upload', src);
        t.attrSet('src', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=');
    }
    return defaultImage(tokens, idx, options, env, self);
};

// Strafenrechner-Baustein (```strafen … ```) als Tabelle mit Summen
const defaultFence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const t = tokens[idx];
    if (t.info.trim() === 'strafen') return penaltyHtml(t.content);
    return defaultFence(tokens, idx, options, env, self);
};

/** Markdown → sicheres HTML. Aufgabenlisten „- [ ]“ / „- [x]“ werden zu Kästchen. */
export function renderMarkdown(src: string): string {
    return md
        .render(src ?? '')
        .replace(/<li>\[ \]\s?/g, '<li class="task"><span class="box"></span>')
        .replace(/<li>\[[xX]\]\s?/g, '<li class="task done"><span class="box"></span>');
}

export const DOC_LEVELS = ['Blockiert', 'Ansehen', 'Kommentieren', 'Status ändern', 'Zugriff verwalten', 'Bearbeiten'];
export const RELATION_LABELS: Record<string, string> = { targets: 'Betrifft', mentioned: 'Erwähnt', caused: 'Verursacht' };
export const REFERENCE_LABELS: Record<string, string> = { linked: 'Verknüpft mit', solves: 'Löst', closes: 'Schließt', deprecates: 'Ersetzt' };
export const REFERENCE_LABELS_IN: Record<string, string> = { linked: 'Verknüpft von', solves: 'Gelöst durch', closes: 'Geschlossen durch', deprecates: 'Ersetzt durch' };
export const REQUEST_LABELS: Record<string, string> = {
    access: 'Zugriff',
    closure: 'Schließung',
    opening: 'Wiedereröffnung',
    update: 'Bearbeitungsrecht',
    deletion: 'Löschung',
    owner: 'Besitzübernahme',
};

export function describeDocActivity(type: string, data: any): string {
    switch (type) {
        case 'created':
            return data?.template ? `hat das Dokument aus der Vorlage „${data.template}“ erstellt` : 'hat das Dokument erstellt';
        case 'published':
            return 'hat das Dokument veröffentlicht';
        case 'draft':
            return 'hat das Dokument zum Entwurf gemacht';
        case 'updated': {
            const parts: string[] = [];
            if (data?.title) parts.push(`Titel „${data.title.from}“ → „${data.title.to}“`);
            if (data?.content) parts.push(`Inhalt (${data.content.words >= 0 ? '+' : ''}${data.content.words} Wörter)`);
            if (data?.state) parts.push(`Status „${data.state.from || '–'}“ → „${data.state.to || '–'}“`);
            if (data?.category) parts.push('Kategorie');
            if (data?.public !== undefined) parts.push(data.public ? 'öffentlich gemacht' : 'nicht mehr öffentlich');
            return `hat geändert: ${parts.join(', ')}`;
        }
        case 'closed':
            return data?.reason === 'auto_close' ? 'Automatisch geschlossen (keine Änderung im eingestellten Zeitraum)' : data?.by ? `hat das Dokument geschlossen (durch Verweis von #${data.by})` : 'hat das Dokument geschlossen';
        case 'opened':
            return 'hat das Dokument wieder geöffnet';
        case 'deleted':
            return 'hat das Dokument gelöscht';
        case 'restored':
            return 'hat das Dokument wiederhergestellt';
        case 'owner_changed':
            return `hat den Besitz übertragen: ${data?.from} → ${data?.to}`;
        case 'access_updated':
            return `hat den Zugriff geändert (${data?.added?.length ?? 0} neu, ${data?.removed?.length ?? 0} entfernt)`;
        case 'relation_added':
            return `hat ${data?.name ?? data?.target} verknüpft (${RELATION_LABELS[data?.relation] ?? data?.relation})`;
        case 'relation_removed':
            return `hat die Verknüpfung zu ${data?.target} entfernt`;
        case 'reference_added':
            return `hat einen Verweis hinzugefügt: ${REFERENCE_LABELS[data?.kind] ?? data?.kind} #${data?.targetId}`;
        case 'reference_removed':
            return 'hat einen Verweis entfernt';
        case 'comment_added':
            return 'hat kommentiert';
        case 'comment_edited':
            return 'hat einen Kommentar bearbeitet';
        case 'comment_deleted':
            return 'hat einen Kommentar gelöscht';
        case 'request_created':
            return `hat ${REQUEST_LABELS[data?.kind] ?? data?.kind} beantragt`;
        case 'request_decided':
            return `hat die Anfrage (${REQUEST_LABELS[data?.kind] ?? data?.kind}) von ${data?.requester} ${data?.accepted ? 'genehmigt' : 'abgelehnt'}`;
        case 'request_cancelled':
            return 'hat eine Anfrage zurückgezogen';
        default:
            return type;
    }
}
