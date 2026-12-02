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
const error = ref('');
let timer: number | undefined;

async function search() {
    error.value = '';
    if (!q.value.trim()) {
        results.value = [];
        return;
    }
    try {
        results.value = await get(`/api/vehicles?q=${encodeURIComponent(q.value.trim())}`);
    } catch (e: any) {
        error.value = e.message;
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
</script>

<template>
    <div class="page">
        <PageHeader title="Fahrzeuge" sub="Suche nach Kennzeichen (auch Teile davon)." />
        <div class="searchbar">
            <Icon name="search" />
            <input v-model="q" class="mono" placeholder="Kennzeichen" autofocus />
        </div>
        <div v-if="error" class="error-box">{{ error }}</div>
        <table v-if="results.length" class="table">
            <thead>
                <tr>
                    <th>Kennzeichen</th>
                    <th>Modell</th>
                    <th>Typ</th>
                    <th>Halter</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="v in results" :key="v.plate" :class="{ clickable: !!v.owner }" @click="v.owner && router.push(`/citizens/${encodeURIComponent(v.owner)}`)">
                    <td><span class="plate mono">{{ v.plate }}</span></td>
                    <td class="mono muted">{{ v.model ?? '–' }}</td>
                    <td class="muted">{{ v.type ?? '–' }}</td>
                    <td>{{ v.ownerName ?? '–' }}</td>
                </tr>
            </tbody>
        </table>
        <p v-else-if="q" class="faint">Kein Fahrzeug gefunden.</p>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1000px;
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
    font-size: 15px;
    text-transform: uppercase;
}
.plate {
    padding: 2px 8px;
    border-radius: 4px;
    border: 1px solid var(--line-strong);
    background: var(--surface-2);
    font-weight: 500;
}
</style>
