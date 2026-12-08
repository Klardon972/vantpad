import { computed } from 'vue';
import { session } from './session';

export interface NavItem {
    id: string;
    label: string;
    to: string;
    icon: string;
    /** Sichtbar, wenn das Modul aktiv ist und der Nutzer mindestens eine dieser Berechtigungen hat. */
    module?: string;
    perms?: string[];
    admin?: boolean;
    ready: boolean;
}

/**
 * Alle Bereiche von VantPad. `ready: false` heißt: Modul ist geplant, aber noch nicht gebaut.
 * Solche Einträge werden nicht angezeigt (keine Attrappen in der Navigation).
 */
export const ALL_NAV: NavItem[] = [
    { id: 'home', label: 'Übersicht', to: '/', icon: 'home', ready: true },
    { id: 'citizens', label: 'Bürger', to: '/citizens', icon: 'citizens', module: 'citizens', perms: ['citizens.view'], ready: true },
    { id: 'vehicles', label: 'Fahrzeuge', to: '/vehicles', icon: 'vehicles', module: 'vehicles', perms: ['vehicles.view'], ready: true },
    { id: 'wanted', label: 'Fahndung', to: '/wanted', icon: 'shield', module: 'citizens', perms: ['citizens.view'], ready: true },
    { id: 'documents', label: 'Dokumente', to: '/documents', icon: 'documents', module: 'documents', perms: ['documents.view'], ready: true },
    { id: 'dispatch', label: 'Leitstelle', to: '/dispatch', icon: 'dispatch', module: 'dispatch', perms: ['dispatch.view'], ready: true },
    { id: 'livemap', label: 'Livemap', to: '/livemap', icon: 'livemap', module: 'livemap', perms: ['livemap.view'], ready: true },
    { id: 'patients', label: 'Patienten', to: '/patients', icon: 'patients', module: 'patients', perms: ['patients.view'], ready: true },
    { id: 'orders', label: 'Aufträge', to: '/orders', icon: 'orders', module: 'orders', perms: ['orders.view'], ready: true },
    { id: 'staff', label: 'Personal', to: '/staff', icon: 'staff', module: 'staff', perms: ['staff.view'], ready: true },
    { id: 'timeclock', label: 'Dienstzeiten', to: '/timeclock', icon: 'timeclock', module: 'timeclock', perms: ['timeclock.own', 'timeclock.all'], ready: true },
    { id: 'calendar', label: 'Kalender', to: '/calendar', icon: 'calendar', module: 'calendar', perms: ['calendar.view'], ready: true },
    { id: 'mail', label: 'Nachrichten', to: '/mail', icon: 'mail', module: 'mail', perms: ['mail.use'], ready: true },
    { id: 'laws', label: 'Gesetzbuch', to: '/laws', icon: 'laws', module: 'laws', perms: ['laws.view'], ready: true },
    { id: 'wiki', label: 'Wiki', to: '/wiki', icon: 'documents', module: 'wiki', perms: ['wiki.view'], ready: true },
    { id: 'qualifications', label: 'Qualifikationen', to: '/qualifications', icon: 'check', module: 'qualifications', perms: ['qualifications.view'], ready: true },
    { id: 'faction', label: 'Fraktion', to: '/factions/mine', icon: 'shield', perms: ['faction.ranks', 'faction.settings'], ready: true },
    { id: 'factions', label: 'Fraktionen', to: '/factions', icon: 'factions', admin: true, ready: true },
    { id: 'automation', label: 'Automatik', to: '/automation', icon: 'bolt', perms: ['faction.ranks', 'faction.audit'], ready: true },
    { id: 'assistant', label: 'KI-Assistent', to: '/assistant', icon: 'spark', admin: true, ready: true },
];

export const visibleNav = computed(() => {
    const me = session.me;
    if (!me) return [];
    const modules = new Set(me.modules);
    const items = ALL_NAV.filter((n) => {
        if (!n.ready) return false;
        if (n.admin) return me.account.superadmin;
        if (n.id === 'faction') return !!me.faction && (n.perms ?? []).some((p) => me.perms.includes(p));
        if (n.module && !modules.has(n.module) && !me.account.superadmin) return false;
        if (n.perms && !n.perms.some((p) => me.perms.includes(p))) return false;
        return true;
    }).map((n) => (n.id === 'faction' && me.faction ? { ...n, to: `/factions/${me.faction.id}` } : n));
    const order = session.prefs.navOrder;
    if (!order.length) return items;
    return [...items].sort((a, b) => {
        const ia = order.indexOf(a.id);
        const ib = order.indexOf(b.id);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
});
