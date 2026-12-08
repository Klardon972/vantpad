<script setup lang="ts">
// Dokumente zur Person: Filter nach Bezug/Status, Suche, neues Dokument für diese Person.
import CopyText from '../../components/CopyText.vue';
import { computed, onMounted, ref } from 'vue';
import Icon from '../../components/Icon.vue';
import { get } from '../../lib/api';
import { REL, useCitizen } from '../../lib/citizen';
import { dateTime } from '../../lib/format';

const { data, enc } = useCitizen();
const docs = ref<any[]>([]);
const loading = ref(true);
const error = ref('');
const rel = ref<'' | 'targets' | 'mentioned' | 'caused'>('');
const status = ref<'all' | 'open' | 'closed'>('all');
const q = ref('');

onMounted(async () => {
    try {
        docs.value = await get(`/api/citizens/${enc.value}/documents`);
    } catch (e: any) {
        error.value = e.message;
    } finally {
        loading.value = false;
    }
});

const list = computed(() => {
    const t = q.value.trim().toLowerCase().replace(/^dok-?/, '');
    return docs.value.filter(
        (d) =>
            (!rel.value || d.relations.includes(rel.value)) &&
            (status.value === 'all' || (status.value === 'closed') === d.closed) &&
            (!t || String(d.id) === t || d.title.toLowerCase().includes(t) || (d.category?.name ?? '').toLowerCase().includes(t)),
    );
});
const counts = computed(() => ({
    targets: docs.value.filter((d) => d.relations.includes('targets')).length,
    mentioned: docs.value.filter((d) => d.relations.includes('mentioned')).length,
    caused: docs.value.filter((d) => d.relations.includes('caused')).length,
}));
const c = computed(() => data.value.citizen);
</script>

<template>
    <section>
        <div class="bar">
            <div class="seg">
                <button :class="{ on: !rel }" @click="rel = ''">Alle {{ docs.length }}</button>
                <button v-for="(l, k) in REL" :key="k" :class="{ on: rel === k }" @click="rel = k as any">{{ l }} {{ counts[k as keyof typeof counts] }}</button>
            </div>
            <select v-model="status" class="input sel">
                <option value="all">Alle Status</option>
                <option value="open">Offen</option>
                <option value="closed">Geschlossen</option>
            </select>
            <input v-model="q" class="input search" placeholder="Titel, Kategorie oder Dok-Nummer" />
            <span class="grow" />
            <router-link
                v-if="data.can.createDocument"
                :to="{ path: '/documents', query: { new: '1', citizen: c.identifier, citizenName: `${c.firstname} ${c.lastname}` } }"
                class="btn primary sm"
                ><Icon name="plus" :size="14" /> Neues Dokument</router-link
            >
        </div>
        <div v-if="error" class="error-box">{{ error }}</div>
        <table v-if="list.length" class="table">
            <thead>
                <tr>
                    <th>Nr.</th>
                    <th>Titel</th>
                    <th>Bezug</th>
                    <th>Kategorie</th>
                    <th>Status</th>
                    <th>Erstellt</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="d in list" :key="d.id" class="clickable" @click="$router.push(`/documents/${d.id}`)">
                    <td class="faint nowrap" @click.stop><CopyText :text="`Dok-${d.id}`" /></td>
                    <td>
                        <strong>{{ d.title }}</strong>
                        <span v-if="d.draft" class="chip tiny">Entwurf</span>
                    </td>
                    <td><span v-for="r in d.relations" :key="r" class="relchip">{{ REL[r] ?? r }}</span></td>
                    <td class="muted"><i v-if="d.category" class="dot-c" :style="{ background: d.category.color }" />{{ d.category?.name ?? '–' }}</td>
                    <td><span class="chip" :class="d.closed ? '' : 'ok'">{{ d.closed ? 'Geschlossen' : 'Offen' }}</span></td>
                    <td class="muted nowrap" :title="d.creatorName">{{ dateTime(d.createdAt) }}</td>
                </tr>
            </tbody>
        </table>
        <p v-else-if="!loading" class="empty">{{ docs.length ? 'Keine Dokumente für diesen Filter.' : 'Keine Dokumente mit dieser Person verknüpft.' }}</p>
    </section>
</template>

<style scoped>
section {
    display: grid;
    gap: var(--s4);
}
.bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
}
.seg {
    display: inline-flex;
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow: hidden;
}
.seg button {
    background: none;
    border: 0;
    color: inherit;
    padding: 6px 12px;
    cursor: pointer;
    font: inherit;
    font-size: 13px;
    white-space: nowrap;
}
.seg button.on {
    background: var(--accent);
    color: var(--accent-ink);
}
.sel {
    width: auto;
}
.search {
    width: 220px;
}
.grow {
    flex: 1;
}
.nowrap {
    white-space: nowrap;
}
.relchip {
    font-size: 11.5px;
    padding: 2px 8px;
    margin-right: 4px;
    border-radius: 999px;
    background: var(--surface-3);
    color: var(--text-2);
    white-space: nowrap;
}
.dot-c {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    margin-right: 6px;
}
.tiny {
    height: 20px;
    font-size: 11px;
    margin-left: 6px;
}
.empty {
    margin: 0;
    color: var(--text-3);
    font-size: 13px;
}
</style>
