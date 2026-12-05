<script setup lang="ts">
// Verlauf: alle Änderungen an der Akte (Fahndung, Punkte, Labels, Vermerke, Strafen) chronologisch, mit Filter.
import { computed, onMounted, ref } from 'vue';
import { get } from '../../lib/api';
import { useCitizen } from '../../lib/citizen';
import { dateTime } from '../../lib/format';

const { enc } = useCitizen();
const activity = ref<any[]>([]);
const error = ref('');
const filter = ref('');

onMounted(async () => {
    try {
        activity.value = await get(`/api/citizens/${enc.value}/activity`);
    } catch (e: any) {
        error.value = e.message;
    }
});

const ACT: Record<string, (a: any) => string> = {
    wanted_set: (a) => `hat zur Fahndung ausgeschrieben${a.data?.until ? ` (bis ${dateTime(a.data.until)})` : ''}`,
    wanted_cleared: () => 'hat die Fahndung aufgehoben',
    points: (a) => `Verkehrspunkte ${a.data?.from} → ${a.data?.to}`,
    blood_type: (a) => `Blutgruppe ${a.data?.from ?? '–'} → ${a.data?.to ?? '–'}`,
    mugshot: (a) => (a.data?.set ? 'hat das Foto gesetzt' : 'hat das Foto entfernt'),
    label_added: (a) => `Label „${a.data?.label}“ vergeben${a.data?.expires ? ` (bis ${dateTime(a.data.expires)})` : ''}`,
    label_removed: (a) => `Label „${a.data?.label}“ entfernt`,
    note_added: () => 'hat einen Vermerk angelegt',
    note_deleted: () => 'hat einen Vermerk gelöscht',
    penalty: (a) => `hat eine Strafe berechnet: ${a.data?.summary} (${(a.data?.laws ?? []).join(', ')})`,
};
const GROUPS: Record<string, { label: string; types: string[] }> = {
    wanted: { label: 'Fahndung', types: ['wanted_set', 'wanted_cleared'] },
    points: { label: 'Punkte', types: ['points', 'penalty'] },
    labels: { label: 'Labels', types: ['label_added', 'label_removed'] },
    notes: { label: 'Vermerke', types: ['note_added', 'note_deleted'] },
    data: { label: 'Daten', types: ['blood_type', 'mugshot'] },
};
const list = computed(() => (filter.value ? activity.value.filter((a) => GROUPS[filter.value].types.includes(a.type)) : activity.value));
</script>

<template>
    <section>
        <div class="seg">
            <button :class="{ on: !filter }" @click="filter = ''">Alles {{ activity.length }}</button>
            <button v-for="(g, k) in GROUPS" :key="k" :class="{ on: filter === k }" @click="filter = k">{{ g.label }}</button>
        </div>
        <div v-if="error" class="error-box">{{ error }}</div>
        <ol class="timeline">
            <li v-for="a in list" :key="a.id">
                <span class="when faint">{{ dateTime(a.at) }}</span>
                <span><strong>{{ a.actorName ?? 'System' }}</strong> {{ (ACT[a.type] ?? (() => a.type))(a) }}</span>
                <span v-if="a.reason" class="faint">Grund: {{ a.reason }}</span>
            </li>
        </ol>
        <p v-if="!list.length" class="empty">Noch keine Änderungen.</p>
    </section>
</template>

<style scoped>
section {
    display: grid;
    gap: var(--s4);
}
.seg {
    display: inline-flex;
    justify-self: start;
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
}
.seg button.on {
    background: var(--accent);
    color: var(--accent-ink);
}
.timeline {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 12px;
    font-size: 13.5px;
    max-width: 820px;
}
.timeline li {
    display: grid;
    gap: 2px;
    padding-left: 14px;
    border-left: 2px solid var(--line-strong);
}
.when {
    font-size: 11.5px;
}
.empty {
    color: var(--text-3);
    font-size: 13px;
    margin: 0;
}
</style>
