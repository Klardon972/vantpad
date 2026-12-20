import { reactive, watch } from 'vue';
import { auth, get, put } from './api';

export interface Prefs {
    theme: 'dark' | 'light' | 'system';
    accent: string;
    density: 'compact' | 'comfortable';
    /** Papierton für Dokumente und Wiki */
    paperTone: 'light' | 'dark';
    widgets: string[];
    navOrder: string[];
    pinned: { label: string; to: string }[];
    /** Seitenleiste eingeklappt (nur Symbole) */
    navCollapsed: boolean;
}

export const DEFAULT_WIDGETS = ['me', 'faction', 'proposals', 'staff', 'automation'];

const defaults: Prefs = { theme: 'dark', accent: '#8b5cf6', density: 'comfortable', paperTone: 'light', widgets: DEFAULT_WIDGETS, navOrder: [], pinned: [], navCollapsed: false };

export interface Me {
    account: {
        id: number;
        username: string | null;
        superadmin: boolean;
        ingame: boolean;
        canSuperuser: boolean;
        superuser: boolean;
        suFaction: number | null;
        suGrade: number | null;
        groups: string[];
    };
    citizen: { identifier: string; firstname: string; lastname: string; job: string; jobGrade: number } | null;
    faction: { id: number; job: string; label: string; color: string; modules: string[] } | null;
    rank: { id: number; grade: number; label: string; maxGrade: number } | null;
    presence: { online: boolean; onDuty: boolean };
    perms: string[];
    modules: string[];
    characters: {
        identifier: string;
        firstname: string;
        lastname: string;
        job: string;
        jobGrade: number;
        faction: { label: string; color: string } | null;
        rank: string | null;
    }[];
    framework: string;
}

export const session = reactive({
    me: null as Me | null,
    prefs: { ...defaults } as Prefs,
    loaded: false,
});

export function can(perm: string) {
    return !!session.me?.perms.includes(perm);
}

export async function loadMe() {
    if (!auth.token) {
        session.me = null;
        session.loaded = true;
        return;
    }
    try {
        const me = await get<Me & { prefs: Partial<Prefs> }>('/api/auth/me');
        session.prefs = { ...defaults, ...me.prefs };
        session.me = me;
    } catch {
        session.me = null;
    }
    session.loaded = true;
}

/** Wendet Design-Einstellungen sofort an. */
export function applyPrefs(p: Prefs) {
    const root = document.documentElement;
    const theme = p.theme === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : p.theme;
    root.dataset.theme = theme;
    root.dataset.density = p.density;
    root.dataset.paper = p.paperTone === 'dark' ? 'dark' : 'light';
    root.style.setProperty('--accent', p.accent);
    // Lesbare Schrift auf der Akzentfarbe
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(p.accent.slice(i, i + 2), 16));
    root.style.setProperty('--accent-ink', 0.299 * r + 0.587 * g + 0.114 * b > 170 ? '#111' : '#fff');
}

let saveTimer: number | undefined;
watch(
    () => session.prefs,
    (p) => {
        applyPrefs(p);
        if (!session.me) return;
        // Automatisch speichern, gebündelt
        clearTimeout(saveTimer);
        saveTimer = window.setTimeout(() => put('/api/auth/prefs', p).catch(() => {}), 500);
    },
    { deep: true },
);
