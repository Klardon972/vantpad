import { ref } from 'vue';

/** Nur ein Fenster der Kopfzeile gleichzeitig offen (Benachrichtigungen, Superuser, …). */
export const openPopover = ref<string | null>(null);

/** Position eines Fensters unter einem Knopf, rechtsbündig, innerhalb des Bildschirms. */
export function anchorBelow(el: HTMLElement | undefined, width: number) {
    if (!el) return {};
    const r = el.getBoundingClientRect();
    const right = Math.max(8, Math.round(window.innerWidth - r.right));
    const maxRight = Math.max(8, window.innerWidth - width - 8);
    return { top: `${Math.round(r.bottom + 8)}px`, right: `${Math.min(right, maxRight)}px`, width: `${width}px` };
}
