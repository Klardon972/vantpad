<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageHeader from '../components/PageHeader.vue';
import { get } from '../lib/api';
import { dateTime } from '../lib/format';
import { SEVERITY, TRANSPORT } from '../lib/patients';

const route = useRoute();
const router = useRouter();
const q = ref(String(route.query.q ?? ''));
const results = ref<any[] | null>(null);
const recent = ref<any[]>([]);
const mine = ref(false);
const error = ref('');
let timer: number | undefined;

async function search() {
    const t = q.value.trim();
    router.replace({ query: t ? { q: t } : {} });
    if (t.length < 2) {
        results.value = null;
        return;
    }
    try {
        error.value = '';
        results.value = (await get(`/api/patients?q=${encodeURIComponent(t)}`)).patients;
    } catch (e: any) {
        error.value = e.message;
    }
}
async function loadRecent() {
    try {
        recent.value = (await get(`/api/patients/recent?limit=40${mine.value ? '&mine=1' : ''}`)).treatments;
    } catch (e: any) {
        error.value = e.message;
    }
}
watch(q, () => {
    clearTimeout(timer);
    timer = window.setTimeout(search, 220);
});
watch(mine, loadRecent);
onMounted(() => {
    if (q.value) search();
    loadRecent();
});
const open = (id: string) => router.push(`/patients/${encodeURIComponent(id)}`);
</script>

<template>
    <div class="page">
        <PageHeader sub="Patienten suchen, Behandlungen eintragen und frühere Einsätze nachlesen." />
        <div v-if="error" class="error-box">{{ error }}</div>

        <div class="search panel">
            <input v-model="q" class="input" placeholder="Name oder Bürgernummer (Stb-…)" autofocus />
        </div>

        <section v-if="results" class="block">
            <h2>Treffer <span class="faint">{{ results.length }}</span></h2>
            <ul v-if="results.length" class="list">
                <li v-for="p in results" :key="p.identifier" class="row clickable" @click="open(p.identifier)">
                    <div class="main">
                        <strong>{{ p.name }}</strong>
                        <span class="faint">{{ [p.number, p.dateofbirth].filter(Boolean).join(' · ') }}</span>
                    </div>
                    <span class="chip" :class="{ accent: p.treatments }">{{ p.treatments }} Behandlung{{ p.treatments === 1 ? '' : 'en' }}</span>
                </li>
            </ul>
            <p v-else class="faint">Keine Person gefunden.</p>
        </section>

        <section class="block">
            <div class="head">
                <h2>Letzte Behandlungen</h2>
                <label class="toggle"><input v-model="mine" type="checkbox" /> nur meine</label>
            </div>
            <ul v-if="recent.length" class="list">
                <li v-for="t in recent" :key="t.id" class="row clickable" @click="open(t.identifier)">
                    <span class="sev" :class="SEVERITY[t.severity]?.cls" :title="SEVERITY[t.severity]?.label" />
                    <div class="main">
                        <strong>{{ t.patientName }}</strong>
                        <span class="muted">{{ t.reason }}</span>
                        <span class="faint small">{{ dateTime(t.treatedAt) }} · {{ t.staffName }}<template v-if="t.postal"> · PLZ {{ t.postal }}</template> · {{ t.factionLabel }}</span>
                    </div>
                    <span v-if="t.transport !== 'none'" class="chip" :class="TRANSPORT[t.transport]?.cls">{{ TRANSPORT[t.transport]?.label }}</span>
                </li>
            </ul>
            <p v-else class="faint">{{ mine ? 'Du hast noch keine Behandlung eingetragen.' : 'Noch keine Behandlungen eingetragen.' }}</p>
        </section>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 960px;
}
.search {
    padding: var(--s3);
    margin-bottom: var(--s5);
}
.block {
    margin-bottom: var(--s6);
}
h2 {
    margin: 0 0 var(--s3);
}
.head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s3);
    margin-bottom: var(--s3);
}
.head h2 {
    margin: 0;
}
.toggle {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    font-size: 13px;
    color: var(--text-2);
    cursor: pointer;
}
.list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
}
.row {
    display: flex;
    align-items: center;
    gap: var(--s3);
    padding: 10px 14px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--r);
    cursor: pointer;
    transition: border-color 0.15s, background 0.15s;
}
.row:hover {
    border-color: var(--accent-line);
    background: var(--surface-2);
}
.main {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 2px;
}
.main > * {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.small {
    font-size: 12px;
}
.sev {
    width: 4px;
    align-self: stretch;
    border-radius: 4px;
    background: var(--text-3);
    flex: none;
}
.sev.ok {
    background: var(--ok);
}
.sev.warn {
    background: var(--warn);
}
.sev.bad {
    background: var(--bad);
}
.sev.crit {
    background: var(--bad);
    box-shadow: 0 0 0 2px color-mix(in oklab, var(--bad) 30%, transparent);
}
@media (max-width: 760px) {
    .page {
        padding: var(--s4) var(--s3) var(--s6);
    }
}
</style>
