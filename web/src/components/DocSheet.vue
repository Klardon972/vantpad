<script setup lang="ts">
// Ein Blatt Papier mit Briefkopf der Fraktion, Titel (Slot), Inhalt (Default-Slot), Unterschrift und Dienstsiegel.
import CopyText from './CopyText.vue';
import { computed, ref, watchEffect } from 'vue';
import { get } from '../lib/api';
import { session } from '../lib/session';
import '../styles/paper.css';

const props = defineProps<{
    factionId: number | null;
    category: { name: string; color: string } | null;
    number?: number | null;
    date?: string | null;
    author?: string | null;
    authorJob?: string | null;
    /** Ist der Verfasser die angemeldete Person? Dann kann der Rang angezeigt werden. */
    authorIsMe?: boolean;
    draft?: boolean;
    closed?: boolean;
}>();

interface FactionInfo {
    id: number;
    label: string;
    color: string;
}

// Fraktionen nur einmal laden (Serveradmins sehen alle, sonst nur die eigene)
const cache: { list: FactionInfo[] | null; loading: Promise<FactionInfo[]> | null } = ((globalThis as any).__vpFactionCache ??= { list: null, loading: null });
const factions = ref<FactionInfo[]>(cache.list ?? []);
watchEffect(() => {
    if (cache.list || !props.factionId || props.factionId === session.me?.faction?.id) return;
    cache.loading ??= get<FactionInfo[]>('/api/factions').catch(() => []);
    cache.loading.then((l) => (factions.value = cache.list = l));
});

const faction = computed<FactionInfo | null>(() => {
    const mine = session.me?.faction;
    if (mine && (props.factionId == null || mine.id === props.factionId)) return mine;
    return factions.value.find((f) => f.id === props.factionId) ?? null;
});
const color = computed(() => faction.value?.color ?? '#8b5cf6');
const orgName = computed(() => faction.value?.label ?? 'Vantage City');
const shortName = computed(() =>
    orgName.value
        .split(/\s+/)
        .filter((w) => w.length > 2 || /^[A-ZÄÖÜ]{2,}$/.test(w))
        .map((w) => (/^[A-ZÄÖÜ]{2,5}$/.test(w) ? w : w[0]))
        .join('')
        .slice(0, 5)
        .toUpperCase(),
);
const authorRank = computed(() => (props.authorIsMe ? (session.me?.rank?.label ?? null) : null));

const dateText = computed(() => {
    const d = props.date ? new Date(props.date) : new Date();
    return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
});
// Zeile unter der Überschrift: „Erstellt am 08.12.2026 um 14:05 Uhr von …“ (neue Dokumente: noch nicht gespeichert)
const createdText = computed(() => {
    if (!props.date) return null;
    const d = new Date(props.date);
    if (Number.isNaN(d.getTime())) return null;
    const day = d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    return `Erstellt am ${day} um ${time} Uhr${props.author ? ` von ${props.author}` : ''}`;
});
// Dokumentnummer „Dok-<id>“ (überall gleich, danach kann gesucht werden); Aktenzeichen zusätzlich im Stil der Fraktion
const docNo = computed(() => (props.number ? `Dok-${props.number}` : 'wird vergeben'));
const fileNo = computed(() => (props.number ? `${shortName.value || 'VP'}-${String(props.number).padStart(5, '0')}` : null));
</script>

<template>
    <article class="sheet">
        <div v-if="draft" class="watermark"><span>ENTWURF</span></div>
        <div class="lh-stripe" :style="{ background: color }" />
        <header class="lh sheet-pad">
            <div class="lh-org">
                <div class="lh-name">{{ orgName }}</div>
                <div class="lh-sub">Vantage City · Amtliches Schriftstück</div>
                <div v-if="category" class="lh-cat"><i :style="{ background: category.color }" />{{ category.name }}</div>
            </div>
            <dl class="lh-meta">
                <dt>Dokument-Nr.</dt>
                <dd class="lh-docno"><CopyText v-if="number" :text="docNo" /><template v-else>{{ docNo }}</template></dd>
                <template v-if="fileNo">
                    <dt>Aktenzeichen</dt>
                    <dd><CopyText :text="fileNo" /></dd>
                </template>
                <dt>Datum</dt>
                <dd>{{ dateText }}</dd>
                <dt>Verfasser</dt>
                <dd>{{ author || '–' }}</dd>
                <template v-if="authorRank">
                    <dt>Dienstgrad</dt>
                    <dd>{{ authorRank }}</dd>
                </template>
            </dl>
        </header>
        <div class="sheet-pad">
            <slot name="title" />
            <div v-if="createdText" class="doc-created">{{ createdText }}</div>
        </div>
        <div class="sheet-pad body-wrap">
            <slot />
        </div>
        <footer class="sheet-pad">
            <div class="sign">
                <div class="sign-block">
                    <div class="sign-name">{{ draft ? '' : author }}</div>
                    <div class="sign-line">
                        {{ author || 'Verfasser' }}<template v-if="authorRank">, {{ authorRank }}</template>
                        <br />{{ orgName }}
                    </div>
                </div>
                <div v-if="!draft" class="stamp" :style="{ '--sc': color }">
                    <div>
                        {{ closed ? 'ABGESCHLOSSEN' : 'DIENSTSIEGEL' }}
                        <b>{{ shortName || 'VP' }}</b>
                        VANTAGE CITY
                    </div>
                </div>
            </div>
            <div class="sheet-foot">
                <span>{{ orgName }} · {{ docNo }}<template v-if="fileNo"> · Az. {{ fileNo }}</template></span>
                <span>Erstellt mit VantPad</span>
            </div>
        </footer>
    </article>
</template>

<style scoped>
.lh-docno {
    font-weight: 700;
}
/* Direkt unter der Überschrift (bzw. unter „Stand: …“) */
.doc-created {
    margin: 2px 0 18px;
    color: var(--ink-3);
    font-size: 13px;
}
.body-wrap {
    flex: 1;
    display: flex;
    flex-direction: column;
}
.lh-stripe {
    z-index: 1;
}
</style>
