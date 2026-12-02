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
const TYPES: Record<string, string> = { car: 'PKW', bike: 'Motorrad', boat: 'Boot', heli: 'Hubschrauber', plane: 'Flugzeug', truck: 'LKW' };
const typeName = (t: string | null) => (t ? (TYPES[t] ?? t) : '–');
// ESX speichert nur den Modell-Hash; Klarnamen liefert später die FiveM-Resource
const modelName = (m: string | null) => (!m ? '–' : /^-?\d+$/.test(m) ? `Hash ${m}` : m.charAt(0).toUpperCase() + m.slice(1));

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
        <PageHeader sub="Suche nach Kennzeichen (auch Teile davon).">
            <router-link to="/wanted" class="btn sm">Fahndungsliste</router-link>
        </PageHeader>
        <div class="searchbar">
            <Icon name="search" />
            <input v-model="q" placeholder="Kennzeichen" autofocus />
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
                <tr v-for="v in results" :key="v.plate" class="clickable" @click="router.push(`/vehicles/${encodeURIComponent(v.plate)}`)">
                    <td><span class="plate">{{ v.plate }}</span><span v-if="v.wanted" class="chip bad tiny">Fahndung</span></td>
                    <td class="muted">{{ modelName(v.model) }}</td>
                    <td class="muted">{{ typeName(v.type) }}</td>
                    <td>{{ v.ownerName ?? '–' }}</td>
                </tr>
            </tbody>
        </table>
        <p v-else-if="q" class="faint">Kein Fahrzeug gefunden.</p>
    </div>
</template>

<style scoped>
.tiny {
    height: 20px;
    font-size: 11px;
    margin-left: 8px;
}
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
</style>
