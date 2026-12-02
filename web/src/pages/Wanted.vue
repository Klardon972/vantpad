<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import { get } from '../lib/api';
import { ago, dateTime } from '../lib/format';

const data = ref<{ people: any[]; vehicles: any[] } | null>(null);
const error = ref('');
let timer: number | undefined;
async function load() {
    try {
        data.value = await get('/api/wanted');
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(() => {
    load();
    timer = window.setInterval(load, 30_000);
});
onUnmounted(() => clearInterval(timer));
</script>

<template>
    <div class="page">
        <PageHeader sub="Aktuell ausgeschriebene Personen und Fahrzeuge. Aktualisiert sich alle 30 Sekunden." />
        <div v-if="error" class="error-box">{{ error }}</div>
        <template v-if="data">
            <h2>Personen <span class="faint">{{ data.people.length }}</span></h2>
            <table v-if="data.people.length" class="table">
                <thead>
                    <tr>
                        <th>Name</th>
                        <th>Grund</th>
                        <th>Ausgeschrieben</th>
                        <th>Läuft ab</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="p in data.people" :key="p.identifier" class="clickable" @click="$router.push(`/citizens/${encodeURIComponent(p.identifier)}`)">
                        <td>
                            <strong>{{ p.name }}</strong>
                            <span v-if="p.online" class="chip ok tiny"><span class="dot ok" /> im Spiel</span>
                        </td>
                        <td>{{ p.reason }}</td>
                        <td class="muted">{{ dateTime(p.at) }} · {{ p.by }}</td>
                        <td class="muted">{{ p.until ? ago(p.until) : 'unbefristet' }}</td>
                    </tr>
                </tbody>
            </table>
            <p v-else class="faint">Niemand ist zur Fahndung ausgeschrieben.</p>

            <h2 class="mt">Fahrzeuge <span class="faint">{{ data.vehicles.length }}</span></h2>
            <table v-if="data.vehicles.length" class="table">
                <thead>
                    <tr>
                        <th>Kennzeichen</th>
                        <th>Grund</th>
                        <th>Ausgeschrieben</th>
                        <th>Läuft ab</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="v in data.vehicles" :key="v.plate" class="clickable" @click="$router.push(`/vehicles/${encodeURIComponent(v.plate)}`)">
                        <td><span class="plate">{{ v.plate }}</span></td>
                        <td>{{ v.reason }}</td>
                        <td class="muted">{{ dateTime(v.at) }} · {{ v.by }}</td>
                        <td class="muted">{{ v.until ? ago(v.until) : 'unbefristet' }}</td>
                    </tr>
                </tbody>
            </table>
            <p v-else class="faint">Kein Fahrzeug ist zur Fahndung ausgeschrieben.</p>
        </template>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1100px;
}
h2 {
    margin: 0 0 var(--s3);
}
.mt {
    margin-top: var(--s6);
}
.tiny {
    height: 20px;
    font-size: 11px;
    margin-left: 8px;
}
</style>
