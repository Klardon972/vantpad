/**
 * Live-Benachrichtigung der Oberfläche (Server-Sent Events über GET /api/live).
 *
 * Es werden nur kurze Hinweise verschickt („Leitstelle hat sich geändert“), keine Daten. Die Oberfläche lädt dann
 * wie bisher über die normalen Schnittstellen nach – damit gelten dieselben Rechte, und es kann nichts durchsickern.
 * Fällt die Verbindung weg (oder im Notbetrieb im Tablet), fragt die Oberfläche wie bisher regelmäßig ab.
 *
 * Themen:
 *   dispatch       Einsätze, Einheiten, Disponenten (Leitstelle, Livemap)
 *   players        neuer Spielerstand aus dem Spiel (Positionen, Dienst, Emergency Dispatch)
 *   markers        Orte/Sperrzonen auf der Livemap
 *   notifications  neue Benachrichtigung – nur an die betroffene Person
 *   mail           neue Nachricht – nur an die betroffene Person
 *   orders         Aufträge
 *   wanted         Fahndungen
 */
import { EventEmitter } from 'node:events';

export type LiveTopic = 'dispatch' | 'players' | 'markers' | 'notifications' | 'mail' | 'orders' | 'wanted';
export interface LiveEvent {
    topic: LiveTopic;
    /** Nur an diese Person (Charakter-Kennung); fehlt = an alle Angemeldeten */
    to?: string | null;
}

const bus = new EventEmitter();
bus.setMaxListeners(0);

export function publish(topic: LiveTopic, to?: string | null) {
    bus.emit('live', { topic, to: to ?? null } satisfies LiveEvent);
}

export function subscribe(fn: (e: LiveEvent) => void) {
    bus.on('live', fn);
    return () => bus.off('live', fn);
}

export const liveListeners = () => bus.listenerCount('live');

/** Welches Thema eine erfolgreiche Änderung (POST/PUT/PATCH/DELETE) unter diesem Pfad betrifft. */
export function topicForWrite(url: string): LiveTopic | null {
    const p = url.split('?')[0];
    if (p.startsWith('/api/dispatch/')) return 'dispatch';
    if (p.startsWith('/api/livemap/markers')) return 'markers';
    if (p.startsWith('/api/orders')) return 'orders';
    if (p.startsWith('/api/wanted') || /^\/api\/(citizens|vehicles)\/[^/]+\/wanted/.test(p)) return 'wanted';
    if (p === '/api/fivem/players') return 'players';
    if (p.startsWith('/api/fivem/zones')) return 'markers';
    // übrige Meldungen aus dem Spiel (Notruf, Panik, Status) betreffen die Leitstelle
    if (p.startsWith('/api/fivem/') && /dispatch|emergency|panic|unit|status/.test(p)) return 'dispatch';
    return null;
}
