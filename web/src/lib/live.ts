// Live-Verbindung zum VantPad-Server (Server-Sent Events, GET /api/live).
// Der Server schickt nur Themen-Hinweise ("dispatch", "players", …); die Seiten laden dann sofort nach.
// Ohne Verbindung (Notbetrieb im Tablet, Proxy blockiert, Server weg) fragen die Seiten wie bisher regelmäßig ab.
import { onMounted, onUnmounted, reactive } from 'vue';
import { NUI, auth, post } from './api';

export type LiveTopic = 'dispatch' | 'players' | 'markers' | 'notifications' | 'mail' | 'orders' | 'wanted';

export const live = reactive({ connected: false });

const handlers = new Map<LiveTopic, Set<() => void>>();
let es: EventSource | null = null;
let retry: number | undefined;
let attempts = 0;

async function connect() {
    clearTimeout(retry);
    if (NUI || typeof EventSource === 'undefined' || !auth.token || es) return;
    try {
        // Einmal-Ticket statt Sitzungstoken in der Adresse (landet sonst im Zugriffsprotokoll des Proxys)
        const { ticket } = await post<{ ticket: string }>('/api/live/ticket');
        if (es || !auth.token) return;
        es = new EventSource(`/api/live?ticket=${encodeURIComponent(ticket)}`);
    } catch {
        return schedule();
    }
    es.addEventListener('hello', () => {
        live.connected = true;
        attempts = 0;
        // Nach (Wieder-)Verbindung einmal alles nachladen, was in der Zwischenzeit passiert sein könnte
        for (const set of handlers.values()) for (const fn of set) fn();
    });
    es.addEventListener('change', (e) => {
        let topics: LiveTopic[] = [];
        try {
            topics = JSON.parse((e as MessageEvent).data).topics ?? [];
        } catch {}
        const run = new Set<() => void>();
        for (const t of topics) for (const fn of handlers.get(t) ?? []) run.add(fn);
        for (const fn of run) fn();
    });
    es.onerror = () => {
        // Ticket gilt nur einmal: selbst neu verbinden statt den Browser mit altem Ticket probieren zu lassen
        live.connected = false;
        es?.close();
        es = null;
        schedule();
    };
}

function schedule() {
    clearTimeout(retry);
    if (!auth.token) return;
    attempts++;
    retry = window.setTimeout(connect, Math.min(30_000, 2000 * attempts));
}

export function startLive() {
    connect();
    window.addEventListener('vantpad:logout', stopLive);
    window.addEventListener('vantpad:login', connect);
    document.addEventListener('visibilitychange', () => !document.hidden && !es && connect());
}

export function stopLive() {
    clearTimeout(retry);
    es?.close();
    es = null;
    live.connected = false;
}

/** Bei Hinweisen zu diesen Themen `fn` aufrufen (nur solange die Komponente lebt). */
export function onLive(topics: LiveTopic[], fn: () => void) {
    // Kurz entprellen: Spielerstand kommt alle 3 s, Änderungen oft mehrfach hintereinander
    let t: number | undefined;
    const run = () => {
        clearTimeout(t);
        t = window.setTimeout(() => !document.hidden && fn(), 120);
    };
    onMounted(() => topics.forEach((x) => (handlers.get(x) ?? handlers.set(x, new Set()).get(x)!).add(run)));
    onUnmounted(() => {
        clearTimeout(t);
        topics.forEach((x) => handlers.get(x)?.delete(run));
    });
}

/**
 * Regelmäßig nachladen – mit Live-Verbindung nur selten als Sicherheitsnetz, ohne wie gewohnt.
 * `fast` = Abstand ohne Live-Verbindung, `slow` = mit.
 */
export function usePolling(fn: () => void, fast: number, slow = 60_000) {
    let timer: number | undefined;
    let last = Date.now();
    onMounted(() => {
        timer = window.setInterval(() => {
            if (document.hidden) return;
            const gap = live.connected ? slow : fast;
            if (Date.now() - last >= gap - 50) {
                last = Date.now();
                fn();
            }
        }, Math.min(fast, 1000));
    });
    onUnmounted(() => clearInterval(timer));
    return { touch: () => (last = Date.now()) };
}
