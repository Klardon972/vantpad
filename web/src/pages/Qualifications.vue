<script setup lang="ts">
// Qualifikationen der Fraktion: eigener Stand, Antrag/Prüfung, für Berechtigte offene Anträge und Bewertungen.
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import PageHeader from '../components/PageHeader.vue';
import { get } from '../lib/api';
import { RESULT_LABEL, RESULT_TONE, day } from '../lib/quals';
import { session } from '../lib/session';

const router = useRouter();
const data = ref<any>(null);
const error = ref('');
const filter = ref<'all' | 'mine' | 'open'>('all');
const q = ref('');
const factions = ref<any[]>([]);
const faction = ref<number | null>(null);
const needFaction = computed(() => !session.me?.faction && !!session.me?.account.superadmin);

async function load() {
    error.value = '';
    try {
        data.value = await get(`/api/qualifications${faction.value ? `?faction=${faction.value}` : ''}`);
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(async () => {
    if (needFaction.value) {
        factions.value = ((await get<any[]>('/api/factions').catch(() => [])) as any[]).filter((f) => (f.modules ?? []).includes('qualifications'));
        faction.value = factions.value[0]?.id ?? null;
    }
    await load();
});

const items = computed(() => {
    const t = q.value.trim().toLowerCase();
    return (data.value?.items ?? []).filter((x: any) => {
        if (t && !`${x.abbreviation} ${x.title} ${x.description ?? ''}`.toLowerCase().includes(t)) return false;
        if (filter.value === 'mine') return x.mine?.status === 'granted';
        if (filter.value === 'open') return (x.pending ?? 0) + (x.grading ?? 0) > 0;
        return true;
    });
});
const openWork = computed(() => (data.value?.items ?? []).reduce((s: number, x: any) => s + (x.pending ?? 0) + (x.grading ?? 0), 0));
const mineCount = computed(() => (data.value?.items ?? []).filter((x: any) => x.mine?.status === 'granted').length);
const sub = computed(() => (data.value ? `${data.value.faction.label} · ${data.value.items.length} Qualifikationen · ${mineCount.value} davon hast du` : undefined));

function state(x: any) {
    if (x.mine) return { text: RESULT_LABEL[x.mine.status], tone: RESULT_TONE[x.mine.status] };
    if (x.myRequest === 'pending') return { text: 'Beantragt', tone: 'accent' };
    if (x.myRequest === 'accepted') return { text: 'Prüfung freigegeben', tone: 'accent' };
    if (x.closed) return { text: 'Geschlossen', tone: '' };
    if (!x.requirementsMet) return { text: 'Voraussetzungen fehlen', tone: '' };
    return null;
}
</script>

<template>
    <div class="page">
        <PageHeader :sub="sub">
            <select v-if="needFaction" v-model="faction" class="input fsel" @change="load">
                <option v-for="f in factions" :key="f.id" :value="f.id">{{ f.label }}</option>
            </select>
            <router-link v-if="data?.can.manage" :to="`/qualifications/new${faction ? `?faction=${faction}` : ''}`" class="btn primary"><Icon name="plus" :size="14" /> Neue Qualifikation</router-link>
        </PageHeader>
        <div v-if="error" class="error-box">{{ error }}</div>

        <template v-if="data">
            <div class="tools">
                <div class="seg">
                    <button :class="{ on: filter === 'all' }" @click="filter = 'all'">Alle</button>
                    <button :class="{ on: filter === 'mine' }" @click="filter = 'mine'">Meine ({{ mineCount }})</button>
                    <button v-if="data.can.grant" :class="{ on: filter === 'open' }" @click="filter = 'open'">Zu bearbeiten <span v-if="openWork" class="cnt">{{ openWork }}</span></button>
                </div>
                <input v-model="q" class="input search" placeholder="Kürzel oder Titel suchen …" />
            </div>

            <div v-if="!items.length" class="empty panel">
                <Icon name="shield" :size="26" />
                <p class="muted">{{ data.items.length ? 'Keine Qualifikation passt zum Filter.' : 'Noch keine Qualifikationen angelegt.' }}</p>
            </div>

            <div class="grid">
                <button v-for="x in items" :key="x.id" class="card panel" @click="router.push(`/qualifications/${x.id}${faction ? `?faction=${faction}` : ''}`)">
                    <div class="top">
                        <span class="abbr">{{ x.abbreviation }}</span>
                        <span v-if="state(x)" class="chip" :class="state(x)!.tone">{{ state(x)!.text }}</span>
                    </div>
                    <b class="title">{{ x.title }}</b>
                    <p v-if="x.description" class="desc muted">{{ x.description }}</p>
                    <div class="foot faint">
                        <span v-if="x.examMode !== 'none'">Prüfung · {{ x.passPercent }} %</span>
                        <span v-else>Ohne Prüfung</span>
                        <span v-if="x.validDays">· gültig {{ x.validDays }} Tage</span>
                        <span v-if="x.requirements.length">· benötigt {{ x.requirements.map((r: any) => r.abbreviation).join(', ') }}</span>
                    </div>
                    <div class="foot faint">
                        <span>{{ x.holders ?? 0 }} Inhaber</span>
                        <span v-if="data.can.grant && x.pending" class="work">{{ x.pending }} Antrag{{ x.pending > 1 ? 'e' : '' }}</span>
                        <span v-if="data.can.grant && x.grading" class="work">{{ x.grading }} zu bewerten</span>
                        <span v-if="x.mine?.expiresAt && x.mine.status === 'granted'">· bis {{ day(x.mine.expiresAt) }}</span>
                    </div>
                </button>
            </div>
        </template>
    </div>
</template>

<style scoped>
.fsel {
    width: 220px;
}
.tools {
    display: flex;
    gap: 10px;
    align-items: center;
    margin-bottom: var(--s4);
    flex-wrap: wrap;
}
.seg {
    display: inline-flex;
    padding: 3px;
    gap: 2px;
    border-radius: 9px;
    background: var(--surface-2);
    border: 1px solid var(--line);
}
.seg button {
    height: 28px;
    padding: 0 12px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--text-2);
    font: 550 12.5px var(--font);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
}
.seg button.on {
    background: var(--surface);
    color: var(--text);
    box-shadow: var(--shadow);
}
.cnt {
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 9px;
    background: var(--warn);
    color: #000;
    font-size: 11px;
    display: inline-grid;
    place-items: center;
}
.search {
    max-width: 280px;
    height: 34px;
}
.grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: var(--s3);
}
.card {
    display: grid;
    gap: 6px;
    align-content: start;
    padding: 14px 16px;
    text-align: left;
    color: var(--text);
    font: 13px var(--font);
    cursor: pointer;
    transition:
        border-color 0.15s,
        transform 0.1s;
}
.card:hover {
    border-color: var(--accent-line);
}
.top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}
.abbr {
    font: 700 13px var(--font);
    letter-spacing: 0.04em;
    padding: 3px 8px;
    border-radius: 6px;
    background: var(--accent-soft);
    color: var(--accent-2);
}
.title {
    font-size: 14.5px;
}
.desc {
    margin: 0;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}
.foot {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 6px;
    font-size: 12px;
}
.work {
    color: var(--warn);
    font-weight: 600;
}
.empty {
    display: grid;
    justify-items: center;
    gap: 8px;
    padding: 40px;
    color: var(--text-3);
}
.empty p {
    margin: 0;
}
</style>
