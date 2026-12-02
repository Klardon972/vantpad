<script setup lang="ts">
import { onMounted, ref } from 'vue';
import Icon from '../components/Icon.vue';
import PageHeader from '../components/PageHeader.vue';
import { get, patch, post } from '../lib/api';

const factions = ref<any[]>([]);
const suggestions = ref<any[]>([]);
const templates = ref<any[]>([]);
const error = ref('');
const syncing = ref(false);
const syncInfo = ref('');

async function load() {
    try {
        const [f, s] = await Promise.all([get('/api/factions'), get('/api/admin/suggestions')]);
        factions.value = f;
        suggestions.value = s.suggestions.filter((x: any) => !x.alreadyImported);
        templates.value = s.templates;
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(load);

async function add(s: any) {
    try {
        await post('/api/admin/factions', s);
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}

async function toggleEnabled(f: any) {
    await patch(`/api/factions/${f.id}`, { enabled: !f.enabled });
    await load();
}

async function sync() {
    syncing.value = true;
    try {
        const r = await post('/api/admin/sync');
        const parts = [
            r.newJobs.length && `${r.newJobs.length} neue Jobs`,
            r.newRanks.length && `${r.newRanks.length} neue Ränge`,
            r.renamedRanks.length && `${r.renamedRanks.length} umbenannt`,
            r.hired && `${r.hired} eingestellt`,
            r.left && `${r.left} ausgetreten`,
            r.gradeChanges && `${r.gradeChanges} Rangänderungen`,
        ].filter(Boolean);
        syncInfo.value = parts.length ? parts.join(', ') : 'Alles aktuell';
        await load();
    } catch (e: any) {
        error.value = e.message;
    } finally {
        syncing.value = false;
    }
}

const tplLabel = (id: string) => templates.value.find((t) => t.id === id)?.label ?? id;
</script>

<template>
    <div class="page">
        <PageHeader title="Fraktionen" sub="VantPad gleicht alle 5 Minuten mit dem Framework ab.">
            <span v-if="syncInfo" class="faint small">{{ syncInfo }}</span>
            <button class="btn sm" :disabled="syncing" @click="sync"><Icon name="sync" :size="15" /> {{ syncing ? 'Gleiche ab…' : 'Jetzt abgleichen' }}</button>
        </PageHeader>

        <div v-if="error" class="error-box">{{ error }}</div>

        <table class="table">
            <thead>
                <tr>
                    <th>Fraktion</th>
                    <th>Vorlage</th>
                    <th>Module</th>
                    <th>Ränge</th>
                    <th>Mitglieder</th>
                    <th>Aktiv</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="f in factions" :key="f.id" class="clickable" @click="$router.push(`/factions/${f.id}`)">
                    <td>
                        <div class="fname">
                            <span class="swatch" :style="{ background: f.color }" />
                            <strong>{{ f.label }}</strong>
                            <span class="mono faint">{{ f.job }}</span>
                        </div>
                    </td>
                    <td class="muted">{{ tplLabel(f.template) }}</td>
                    <td class="muted">{{ f.modules.length }}</td>
                    <td class="muted">{{ f.ranks }}</td>
                    <td class="muted">{{ f.members }}</td>
                    <td @click.stop><input type="checkbox" class="switch" :checked="f.enabled" @change="toggleEnabled(f)" /></td>
                </tr>
            </tbody>
        </table>

        <template v-if="suggestions.length">
            <h2 class="sec">Weitere Jobs im Framework</h2>
            <table class="table">
                <tbody>
                    <tr v-for="s in suggestions" :key="s.job">
                        <td>
                            <div class="fname">
                                <span class="swatch" :style="{ background: s.color }" />
                                {{ s.label }} <span class="mono faint">{{ s.job }}</span>
                            </div>
                        </td>
                        <td class="muted">{{ tplLabel(s.template) }}</td>
                        <td class="muted">{{ s.ranks.length }} Ränge</td>
                        <td class="muted">{{ s.members }} Mitglieder</td>
                        <td class="r"><button class="btn sm" @click="add(s)">Als Fraktion anlegen</button></td>
                    </tr>
                </tbody>
            </table>
        </template>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1100px;
}
.fname {
    display: flex;
    align-items: center;
    gap: 10px;
}
.swatch {
    width: 10px;
    height: 10px;
    border-radius: 3px;
}
.sec {
    margin: var(--s6) 0 var(--s3);
}
.small {
    font-size: 12px;
}
.r {
    text-align: right;
}
</style>
