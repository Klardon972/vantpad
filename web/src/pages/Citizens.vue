<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import PageHeader from '../components/PageHeader.vue';
import { get } from '../lib/api';

const route = useRoute();
const router = useRouter();
const q = ref(String(route.query.q ?? ''));
const results = ref<any[]>([]);
const loading = ref(false);
const error = ref('');
let timer: number | undefined;
let seq = 0;

async function search() {
    const my = ++seq;
    loading.value = true;
    try {
        const r = await get(`/api/citizens?q=${encodeURIComponent(q.value.trim())}&limit=40`);
        if (my === seq) results.value = r;
    } catch (e: any) {
        error.value = e.message;
    } finally {
        if (my === seq) loading.value = false;
    }
}

watch(q, (v) => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
        router.replace({ query: v ? { q: v } : {} });
        search();
    }, 160);
});
onMounted(search);

const sexLabel = (s: string | null) => (s === 'm' ? 'männlich' : s === 'f' ? 'weiblich' : '–');
</script>

<template>
    <div class="page">
        <PageHeader title="Bürger" sub="Suche nach Name, Telefonnummer oder Geburtsdatum. Mehrere Wörter grenzen ein." />
        <div class="searchbar">
            <Icon name="search" />
            <input v-model="q" placeholder="z. B. Lena Hoff oder 555-01" autofocus />
            <span v-if="loading" class="faint small">sucht…</span>
        </div>
        <div v-if="error" class="error-box">{{ error }}</div>
        <table class="table">
            <thead>
                <tr>
                    <th>Name</th>
                    <th>Geburtsdatum</th>
                    <th>Geschlecht</th>
                    <th>Telefon</th>
                    <th>Beruf</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="c in results" :key="c.identifier" class="clickable" @click="router.push(`/citizens/${encodeURIComponent(c.identifier)}`)">
                    <td><strong>{{ c.lastname }}</strong>, {{ c.firstname }}</td>
                    <td class="mono muted">{{ c.dateofbirth ?? '–' }}</td>
                    <td class="muted">{{ sexLabel(c.sex) }}</td>
                    <td class="mono muted">{{ c.phone ?? '–' }}</td>
                    <td class="muted">{{ c.job }}</td>
                </tr>
                <tr v-if="!results.length && !loading">
                    <td colspan="5" class="faint">Keine Personen gefunden.</td>
                </tr>
            </tbody>
        </table>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1100px;
}
.searchbar {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 48px;
    padding: 0 16px;
    margin-bottom: var(--s5);
    border-radius: var(--r);
    border: 1px solid var(--line-strong);
    background: var(--surface);
    color: var(--text-3);
}
.searchbar:focus-within {
    border-color: var(--accent-line);
    box-shadow: 0 0 0 3px var(--accent-soft);
}
.searchbar input {
    flex: 1;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--text);
    font: 400 15px var(--font);
}
.small {
    font-size: 12px;
}
</style>
