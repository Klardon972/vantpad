<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import Icon from '../components/Icon.vue';
import PageHeader from '../components/PageHeader.vue';
import { get } from '../lib/api';

const days = ref(30);
const s = ref<any>(null);
const error = ref('');
async function load() {
    try {
        s.value = await get(`/api/documents-stats?days=${days.value}`);
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(load);
watch(days, load);

// Lückenlose Tagesreihe für das Balkendiagramm
const series = computed(() => {
    if (!s.value) return [];
    const map = new Map<string, number>(s.value.byDay.map((d: any) => [new Date(d.day).toISOString().slice(0, 10), d.n]));
    const out: { day: string; n: number }[] = [];
    for (let i = days.value - 1; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
        out.push({ day: d, n: map.get(d) ?? 0 });
    }
    return out;
});
const maxDay = computed(() => Math.max(1, ...series.value.map((d) => d.n)));
const total = computed(() => series.value.reduce((a, b) => a + b.n, 0));
const maxCat = computed(() => Math.max(1, ...(s.value?.byCategory ?? []).map((c: any) => c.n)));
</script>

<template>
    <div class="page">
        <PageHeader sub="Nur Dokumente, auf die du Zugriff hast. Entwürfe zählen nicht.">
            <router-link to="/documents" class="btn sm ghost"><Icon name="back" :size="14" /> Dokumente</router-link>
            <select v-model.number="days" class="input" style="width: auto">
                <option :value="7">Letzte 7 Tage</option>
                <option :value="30">Letzte 30 Tage</option>
                <option :value="90">Letzte 90 Tage</option>
                <option :value="365">Letztes Jahr</option>
            </select>
        </PageHeader>
        <div v-if="error" class="error-box">{{ error }}</div>
        <template v-if="s">
            <div class="kpis">
                <div class="kpi"><span class="v">{{ total }}</span><span class="l">neu im Zeitraum</span></div>
                <div class="kpi"><span class="v">{{ s.open }}</span><span class="l">offen</span></div>
                <div class="kpi"><span class="v">{{ s.closed }}</span><span class="l">geschlossen</span></div>
            </div>
            <section class="panel box">
                <h2>Neue Dokumente pro Tag</h2>
                <div class="bars">
                    <div v-for="d in series" :key="d.day" class="bar" :title="`${new Date(d.day).toLocaleDateString('de-DE')}: ${d.n}`">
                        <span :style="{ height: `${(d.n / maxDay) * 100}%` }" />
                    </div>
                </div>
                <div class="axis faint"><span>{{ new Date(series[0]?.day).toLocaleDateString('de-DE') }}</span><span>heute</span></div>
            </section>
            <div class="two">
                <section class="panel box">
                    <h2>Nach Kategorie</h2>
                    <div v-for="c in s.byCategory" :key="c.name" class="hrow">
                        <span class="hl">{{ c.name }}</span>
                        <span class="hb"><span :style="{ width: `${(c.n / maxCat) * 100}%`, background: c.color }" /></span>
                        <span class="hn">{{ c.n }}</span>
                    </div>
                    <p v-if="!s.byCategory.length" class="faint">Keine Daten.</p>
                </section>
                <section class="panel box">
                    <h2>Aktivste Verfasser</h2>
                    <div v-for="a in s.byAuthor" :key="a.name" class="hrow">
                        <span class="hl">{{ a.name }}</span>
                        <span class="hb"><span :style="{ width: `${(a.n / (s.byAuthor[0]?.n || 1)) * 100}%` }" /></span>
                        <span class="hn">{{ a.n }}</span>
                    </div>
                    <p v-if="!s.byAuthor.length" class="faint">Keine Daten.</p>
                </section>
            </div>
        </template>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1100px;
}
.kpis {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--s4);
    margin-bottom: var(--s4);
}
.kpi {
    display: grid;
    gap: 2px;
    padding: var(--s4);
    border-radius: var(--r);
    background: var(--surface);
    border: 1px solid var(--line);
}
.v {
    font: 500 32px var(--display);
}
.l {
    color: var(--text-2);
    font-size: 13px;
}
.box {
    padding: var(--s4) var(--s5);
    margin-bottom: var(--s4);
}
.box h2 {
    margin: 0 0 var(--s3);
    font-size: 14px;
}
.bars {
    display: flex;
    align-items: end;
    gap: 2px;
    height: 140px;
}
.bar {
    flex: 1;
    height: 100%;
    display: flex;
    align-items: end;
}
.bar span {
    width: 100%;
    min-height: 2px;
    border-radius: 2px 2px 0 0;
    background: var(--accent);
    opacity: 0.85;
}
.axis {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    margin-top: 6px;
}
.two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--s4);
}
.hrow {
    display: grid;
    grid-template-columns: 140px 1fr 36px;
    gap: 10px;
    align-items: center;
    font-size: 13px;
    margin-bottom: 8px;
}
.hl {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.hb {
    height: 8px;
    border-radius: 4px;
    background: var(--surface-3);
    overflow: hidden;
}
.hb span {
    display: block;
    height: 100%;
    background: var(--accent);
}
.hn {
    text-align: right;
    color: var(--text-2);
}
</style>
