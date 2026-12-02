<script setup lang="ts">
// Zugriffsliste für Dokumente/Vorlagen: Fraktionen (ab Mindestrang) und einzelne Personen mit Stufe.
import { onMounted, ref, watch } from 'vue';
import EntityPicker, { type Picked } from './EntityPicker.vue';
import { get } from '../lib/api';
import { DOC_LEVELS } from '../lib/markdown';

interface Entry {
    kind: 'faction' | 'citizen';
    target: string;
    minGrade: number;
    level: number;
    name?: string;
}
const props = defineProps<{ entries: Entry[]; autosave?: boolean; saveLabel?: string; levels?: string[] }>();
const emit = defineEmits<{ save: [Entry[]]; change: [Entry[]] }>();

const list = ref<Entry[]>([]);
const factions = ref<any[]>([]);
const addFaction = ref('');
const pick = ref<Picked[]>([]);
const dirty = ref(false);

watch(
    () => props.entries,
    (v) => {
        list.value = v.map((e) => ({ ...e }));
        dirty.value = false;
    },
    { immediate: true, deep: true },
);
onMounted(async () => {
    factions.value = (await get('/api/documents/access-targets')).factions;
});

function changed() {
    dirty.value = true;
    emit('change', list.value.map(({ kind, target, minGrade, level }) => ({ kind, target, minGrade, level })));
}
function factionOf(job: string) {
    return factions.value.find((f) => f.job === job);
}
function add() {
    if (!addFaction.value || list.value.some((e) => e.kind === 'faction' && e.target === addFaction.value)) return;
    list.value.push({ kind: 'faction', target: addFaction.value, minGrade: 0, level: 1 });
    addFaction.value = '';
    changed();
}
watch(pick, (v) => {
    if (!v.length) return;
    const p = v[0];
    pick.value = [];
    if (list.value.some((e) => e.kind === 'citizen' && e.target === p.id)) return;
    list.value.push({ kind: 'citizen', target: p.id, minGrade: 0, level: 1, name: p.label });
    changed();
});
function remove(i: number) {
    list.value.splice(i, 1);
    changed();
}
function save() {
    emit('save', list.value.map(({ kind, target, minGrade, level }) => ({ kind, target, minGrade, level })));
}
</script>

<template>
    <div class="acc">
        <div v-for="(e, i) in list" :key="e.kind + e.target" class="row">
            <div class="who">
                <template v-if="e.kind === 'faction'">
                    <span class="sw" :style="{ background: factionOf(e.target)?.color }" />
                    <span>{{ factionOf(e.target)?.label ?? e.target }}</span>
                </template>
                <template v-else>
                    <span class="person">Person</span>
                    <span>{{ e.name ?? e.target }}</span>
                </template>
            </div>
            <select v-if="e.kind === 'faction'" v-model.number="e.minGrade" class="input" title="Ab Rang" @change="changed">
                <option v-for="r in factionOf(e.target)?.ranks ?? [{ grade: e.minGrade, label: `Stufe ${e.minGrade}` }]" :key="r.grade" :value="r.grade">ab {{ r.label }}</option>
            </select>
            <span v-else />
            <select v-model.number="e.level" class="input" :class="{ blocked: e.level === 0 }" @change="changed">
                <option v-for="(l, n) in levels ?? DOC_LEVELS" :key="n" :value="n">{{ l }}</option>
            </select>
            <button class="x" aria-label="Entfernen" @click="remove(i)">×</button>
        </div>
        <p v-if="!list.length" class="faint small">Niemand außer dem Besitzer hat Zugriff.</p>
        <div class="add">
            <select v-model="addFaction" class="input" @change="add">
                <option value="">+ Fraktion hinzufügen</option>
                <option v-for="f in factions" :key="f.job" :value="f.job" :disabled="list.some((e) => e.kind === 'faction' && e.target === f.job)">{{ f.label }}</option>
            </select>
            <EntityPicker v-model="pick" kind="citizen" :max="1" placeholder="+ Person hinzufügen" />
        </div>
        <button v-if="!autosave" class="btn primary sm" :disabled="!dirty" @click="save">{{ saveLabel ?? 'Zugriff speichern' }}</button>
    </div>
</template>

<style scoped>
.acc {
    display: grid;
    gap: 8px;
}
.row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 130px 130px 24px;
    gap: 6px;
    align-items: center;
    font-size: 13px;
}
.who {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}
.who span:last-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.sw {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 2px;
}
.person {
    font-size: 10.5px;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--surface-3);
    color: var(--text-2);
}
.row .input {
    height: 30px;
    font-size: 12.5px;
    padding: 0 6px;
}
.blocked {
    color: var(--bad);
}
.x {
    border: 0;
    background: none;
    color: var(--text-3);
    font-size: 18px;
    cursor: pointer;
}
.add {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
    margin-top: 4px;
}
.small {
    font-size: 12.5px;
}
</style>
