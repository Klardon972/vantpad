// Bürgerakte: gemeinsame Daten für die Unterseiten (Übersicht, Fahrzeuge, Dokumente, Akte, Verlauf).
import { inject, type InjectionKey, type Ref } from 'vue';

export interface CitizenCtx {
    /** Antwort von GET /api/citizens/:id */
    data: Ref<any>;
    /** Kennung der Person (URL-kodiert für API-Pfade) */
    enc: Ref<string>;
    reload: () => Promise<void>;
}

export const CITIZEN_KEY: InjectionKey<CitizenCtx> = Symbol('citizen');

export function useCitizen(): CitizenCtx {
    const c = inject(CITIZEN_KEY);
    if (!c) throw new Error('useCitizen außerhalb der Bürgerakte');
    return c;
}

export const stb = (n: number | null | undefined) => (n ? `Stb-${n}` : '–');

export const REL: Record<string, string> = { targets: 'Betrifft', mentioned: 'Erwähnt', caused: 'Verursacht' };
