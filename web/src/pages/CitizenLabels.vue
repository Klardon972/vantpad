<script setup lang="ts">
import { ask } from '../lib/dialog';
import { onMounted, ref } from 'vue';
import Icon from '../components/Icon.vue';
import PageHeader from '../components/PageHeader.vue';
import { api, del, get, post } from '../lib/api';
import { session } from '../lib/session';

const labels = ref<any[]>([]);
const error = ref('');
const n = ref({ name: '', color: '#f43f5e', defaultDays: null as number | null, global: false });

async function load() {
    try {
        labels.value = await get('/api/citizen-labels');
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(load);
async function run(fn: () => Promise<unknown>) {
    error.value = '';
    try {
        await fn();
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}
const add = () => run(() => post('/api/citizen-labels', n.value)).then(() => (n.value = { name: '', color: '#f43f5e', defaultDays: null, global: false }));
const save = (l: any) => run(() => api('PATCH', `/api/citizen-labels/${l.id}`, { name: l.name, color: l.color, defaultDays: l.defaultDays || null }));
const remove = async (l: any) => (await ask(`Label „${l.name}“ löschen? Es wird bei ${l.uses} Person(en) entfernt.`)) && run(() => del(`/api/citizen-labels/${l.id}`));
</script>

<template>
    <div class="page">
        <PageHeader sub="Kennzeichnungen für Personen, z. B. „Gefährlich“ oder „Bewaffnet“. Labels deiner Fraktion sieht nur deine Fraktion.">
            <router-link to="/citizens" class="btn sm ghost"><Icon name="back" :size="14" /> Bürger</router-link>
        </PageHeader>
        <div v-if="error" class="error-box">{{ error }}</div>
        <div class="list">
            <div class="row head faint">
                <span />
                <span>Name</span>
                <span>Standard-Gültigkeit</span>
                <span>Vergeben</span>
                <span />
            </div>
            <div v-for="l in labels" :key="l.id" class="row">
                <input v-model="l.color" type="color" class="color" @change="save(l)" />
                <input v-model="l.name" class="input" maxlength="48" @change="save(l)" />
                <select v-model="l.defaultDays" class="input" @change="save(l)">
                    <option :value="null">unbegrenzt</option>
                    <option v-for="d in [1, 7, 14, 30, 90]" :key="d" :value="d">{{ d }} Tag{{ d === 1 ? '' : 'e' }}</option>
                </select>
                <span class="muted">{{ l.uses }}× <span v-if="l.factionId == null" class="faint">· alle Fraktionen</span></span>
                <button class="btn ghost sm" @click="remove(l)"><Icon name="x" :size="13" /></button>
            </div>
            <form class="row" @submit.prevent="add">
                <input v-model="n.color" type="color" class="color" />
                <input v-model="n.name" class="input" placeholder="Neues Label" maxlength="48" />
                <select v-model="n.defaultDays" class="input">
                    <option :value="null">unbegrenzt</option>
                    <option v-for="d in [1, 7, 14, 30, 90]" :key="d" :value="d">{{ d }} Tag{{ d === 1 ? '' : 'e' }}</option>
                </select>
                <label v-if="session.me?.account.superadmin" class="small"><input v-model="n.global" type="checkbox" class="check" /> für alle Fraktionen</label>
                <span v-else />
                <button class="btn sm primary" :disabled="!n.name.trim()">Anlegen</button>
            </form>
        </div>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 860px;
}
.list {
    display: grid;
    gap: 6px;
}
.row {
    display: grid;
    grid-template-columns: 36px 1fr 160px 160px auto;
    gap: 8px;
    align-items: center;
    font-size: 13px;
}
.head {
    font-size: 12px;
}
.color {
    width: 34px;
    height: 34px;
    padding: 2px;
    border: 1px solid var(--line-strong);
    border-radius: var(--r-sm);
    background: var(--surface);
}
.small {
    display: flex;
    gap: 6px;
    align-items: center;
    font-size: 12.5px;
}
</style>
