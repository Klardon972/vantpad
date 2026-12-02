const rtf = new Intl.RelativeTimeFormat('de', { numeric: 'auto' });

export function ago(d: string | Date | null | undefined) {
    if (!d) return '–';
    const diff = (new Date(d).getTime() - Date.now()) / 1000;
    const abs = Math.abs(diff);
    if (abs < 60) return 'gerade eben';
    if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
    if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
    if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
    return new Date(d).toLocaleDateString('de-DE');
}

export function dateTime(d: string | Date | null | undefined) {
    if (!d) return '–';
    return new Date(d).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
}

/** Lesbarer Text für Protokolleinträge. */
export function describeAction(action: string, data: any): string {
    switch (action) {
        case 'faction.imported':
            return `Fraktion ${data?.job} angelegt (${data?.ranks} Ränge)`;
        case 'faction.updated':
            return `Fraktion ${data?.job} aktualisiert`;
        case 'faction.settings_changed':
            return `Fraktionseinstellungen geändert: ${Object.keys(data ?? {}).join(', ')}`;
        case 'rank.renamed':
            return data?.from ? `Rang „${data.from}“ heißt jetzt „${data.to}“` : `Rang umbenannt in „${data?.label}“`;
        case 'rank.perms_changed': {
            const a = data?.added?.length ? `+${data.added.length}` : '';
            const r = data?.removed?.length ? `−${data.removed.length}` : '';
            return `Rechte von „${data?.rank}“ geändert ${[a, r].filter(Boolean).join(' / ')}`;
        }
        case 'rank.created':
            return `Rang „${data?.label}“ angelegt`;
        case 'rank.deleted':
            return `Rang „${data?.label}“ gelöscht`;
        case 'user.perm_override':
            return `Sonderrecht ${data?.perm}: ${{ grant: 'erteilt', deny: 'entzogen', remove: 'aufgehoben' }[data?.mode as string]}`;
        case 'members.synced':
            return [data?.hired && `${data.hired} eingestellt`, data?.left && `${data.left} ausgetreten`, data?.gradeChanges && `${data.gradeChanges} Rangänderungen`].filter(Boolean).join(', ') || 'Mitarbeiter abgeglichen';
        case 'player.job_changed':
            return `Jobwechsel im Spiel: ${data?.oldJob ?? '?'} → ${data?.job} (${data?.grade})`;
        case 'proposal.applied':
            return `Vorschlag angenommen: ${data?.title}`;
        case 'proposal.rejected':
            return `Vorschlag abgelehnt: ${data?.title}`;
        case 'admin.created':
            return `Administrator ${data?.username} angelegt`;
        case 'setup.completed':
            return 'Einrichtung abgeschlossen';
        default:
            return action;
    }
}

export const actorLabels: Record<string, string> = { user: 'Person', system: 'System', automation: 'Automatik', fivem: 'Spielserver' };
