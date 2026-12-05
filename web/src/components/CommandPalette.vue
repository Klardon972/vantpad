<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { get } from '../lib/api';
import { visibleNav } from '../lib/nav';
import { can } from '../lib/session';
import Icon from './Icon.vue';

const open = defineModel<boolean>({ required: true });
const router = useRouter();
const q = ref('');
const input = ref<HTMLInputElement>();
const sel = ref(0);
const citizens = ref<any[]>([]);
const vehicles = ref<any[]>([]);
const documents = ref<any[]>([]);
let timer: number | undefined;
let seq = 0;

interface Hit {
    key: string;
    label: string;
    sub?: string;
    icon: string;
    to: string;
    group: string;
}

watch(open, async (v) => {
    if (v) {
        q.value = '';
        sel.value = 0;
        citizens.value = [];
        vehicles.value = [];
        documents.value = [];
        await nextTick();
        input.value?.focus();
    }
});

// Suche während der Eingabe, mit kurzer Verzögerung und Schutz gegen veraltete Antworten
watch(q, (v) => {
    sel.value = 0;
    clearTimeout(timer);
    const term = v.trim();
    if (term.length < 2) {
        citizens.value = [];
        vehicles.value = [];
        documents.value = [];
        return;
    }
    timer = window.setTimeout(async () => {
        const my = ++seq;
        const dokNo = parseDok(term);
        const [c, veh, d] = await Promise.all([
            can('citizens.view') && dokNo == null ? get(`/api/citizens?q=${encodeURIComponent(term)}&limit=6`).catch(() => []) : [],
            can('vehicles.view') && term.length <= 12 && dokNo == null && parseStb(term) == null ? get(`/api/vehicles?q=${encodeURIComponent(term)}`).catch(() => []) : [],
            // Dokumente: bei „Dok-5“ gezielt, sonst nach Titel
            can('documents.view') && parseStb(term) == null ? get(`/api/documents?q=${encodeURIComponent(term)}`).then((r: any) => r.items ?? []).catch(() => []) : [],
        ]);
        if (my !== seq) return;
        citizens.value = c;
        vehicles.value = veh.slice(0, 4);
        documents.value = d.slice(0, 4);
    }, 140);
});

/** „Stb-12“ / „stb12“ → 12 */
function parseStb(t: string) {
    const m = /^\s*stb[\s-]*(\d{1,9})\s*$/i.exec(t);
    return m ? Number(m[1]) : null;
}
/** „Dok-5“ / „dok5“ → 5 (reine Zahlen zählen hier nicht, die könnten auch Bürgernummern sein) */
function parseDok(t: string) {
    const m = /^\s*dok[\s-]*(\d{1,9})\s*$/i.exec(t);
    return m ? Number(m[1]) : null;
}

const hits = computed<Hit[]>(() => {
    const term = q.value.trim().toLowerCase();
    const pages = visibleNav.value
        .filter((n) => !term || n.label.toLowerCase().includes(term))
        .map((n) => ({ key: 'p' + n.id, label: n.label, icon: n.icon, to: n.to, group: 'Bereiche' }));
    const cs = citizens.value.map((c) => ({
        key: 'c' + c.identifier,
        label: `${c.firstname} ${c.lastname}`,
        sub: [c.num ? `Stb-${c.num}` : null, c.dateofbirth, c.phone].filter(Boolean).join(' · '),
        icon: 'citizens',
        to: `/citizens/${encodeURIComponent(c.identifier)}`,
        group: 'Personen',
    }));
    const dokNo = parseDok(q.value);
    const ds: Hit[] = documents.value.map((d) => ({
        key: 'd' + d.id,
        label: d.title,
        sub: [`Dok-${d.id}`, d.category?.name, d.closed ? 'geschlossen' : null].filter(Boolean).join(' · '),
        icon: 'documents',
        to: `/documents/${d.id}`,
        group: 'Dokumente',
    }));
    // Direkt springen, auch wenn die Suche (noch) nichts liefert
    if (dokNo != null && !ds.some((d) => d.key === 'd' + dokNo) && can('documents.view'))
        ds.unshift({ key: 'd' + dokNo, label: `Dok-${dokNo} öffnen`, icon: 'documents', to: `/documents/${dokNo}`, group: 'Dokumente' });
    if (dokNo != null) return [...ds, ...pages];
    const vs = vehicles.value.map((v) => ({
        key: 'v' + v.plate,
        label: v.plate,
        sub: [v.modelInfo?.label, v.ownerName ?? 'Ohne Halter'].filter(Boolean).join(' · '),
        icon: 'vehicles',
        to: `/vehicles?q=${encodeURIComponent(v.plate)}`,
        group: 'Fahrzeuge',
    }));
    return [...cs, ...ds, ...vs, ...pages];
});

function go(h: Hit | undefined) {
    if (!h) return;
    open.value = false;
    router.push(h.to);
}

function onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
        e.preventDefault();
        sel.value = Math.min(sel.value + 1, hits.value.length - 1);
    } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        sel.value = Math.max(sel.value - 1, 0);
    } else if (e.key === 'Enter') {
        go(hits.value[sel.value]);
    } else if (e.key === 'Escape') {
        open.value = false;
    }
}
</script>

<template>
    <transition name="pal">
        <div v-if="open" class="backdrop" @mousedown.self="open = false">
            <div class="palette" role="dialog" aria-label="Suche">
                <div class="bar">
                    <Icon name="search" />
                    <input ref="input" v-model="q" placeholder="Person, Stb-/Dok-Nummer, Kennzeichen oder Bereich…" @keydown="onKey" />
                    <kbd>Esc</kbd>
                </div>
                <div class="results">
                    <template v-for="(h, i) in hits" :key="h.key">
                        <div v-if="i === 0 || hits[i - 1].group !== h.group" class="group label">{{ h.group }}</div>
                        <button class="hit" :class="{ sel: i === sel }" @mouseenter="sel = i" @click="go(h)">
                            <Icon :name="h.icon" :size="16" />
                            <span class="hl">{{ h.label }}</span>
                            <span v-if="h.sub" class="faint">{{ h.sub }}</span>
                        </button>
                    </template>
                    <div v-if="!hits.length" class="empty faint">Keine Treffer</div>
                </div>
            </div>
        </div>
    </transition>
</template>

<style scoped>
.backdrop {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: rgba(5, 7, 10, 0.45);
    display: flex;
    justify-content: center;
    padding-top: 14vh;
}
.palette {
    width: min(620px, 92vw);
    max-height: 60vh;
    display: flex;
    flex-direction: column;
    background: var(--glass);
    backdrop-filter: blur(24px) saturate(150%);
    border: 1px solid var(--line-strong);
    border-radius: var(--r-lg);
    box-shadow: 0 30px 80px -20px rgba(0, 0, 0, 0.6);
    overflow: hidden;
}
.bar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    height: 52px;
    border-bottom: 1px solid var(--line);
    color: var(--text-3);
}
.bar input {
    flex: 1;
    border: 0;
    background: transparent;
    color: var(--text);
    font: 400 15px var(--font);
    outline: none;
}
kbd {
    font: 500 10px var(--font);
    padding: 2px 5px;
    border-radius: 4px;
    border: 1px solid var(--line-strong);
}
.results {
    overflow-y: auto;
    padding: 6px;
}
.group {
    padding: 10px 10px 4px;
}
.hit {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 38px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    font: 400 13.5px var(--font);
    cursor: pointer;
    text-align: left;
}
.hit .hl {
    color: var(--text);
    font-weight: 500;
}
.hit.sel {
    background: var(--accent-soft);
    color: var(--text);
}
.empty {
    padding: 24px;
    text-align: center;
}
.pal-enter-active,
.pal-leave-active {
    transition: opacity 0.14s;
}
.pal-enter-active .palette,
.pal-leave-active .palette {
    transition: transform 0.16s var(--ease);
}
.pal-enter-from,
.pal-leave-to {
    opacity: 0;
}
.pal-enter-from .palette {
    transform: translateY(-6px) scale(0.99);
}
</style>
