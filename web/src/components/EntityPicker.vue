<script setup lang="ts">
// Suchfeld, das Personen, Fahrzeuge oder Dokumente findet und als Auswahlliste sammelt.
import { ref, watch } from 'vue';
import { get } from '../lib/api';

export interface Picked {
    id: string;
    label: string;
    sub?: string;
}

const props = defineProps<{ kind: 'citizen' | 'vehicle' | 'document'; modelValue: Picked[]; max?: number; placeholder?: string }>();
const emit = defineEmits<{ 'update:modelValue': [Picked[]] }>();

const q = ref('');
const results = ref<Picked[]>([]);
const open = ref(false);
const error = ref('');
let timer: number | undefined;

async function search() {
    const t = q.value.trim();
    if (!t) {
        results.value = [];
        return;
    }
    try {
        error.value = '';
        if (props.kind === 'citizen') {
            const r = await get<any[]>(`/api/citizens?q=${encodeURIComponent(t)}&limit=8`);
            results.value = r.map((c) => ({ id: c.identifier, label: `${c.firstname} ${c.lastname}`, sub: [c.num ? `Stb-${c.num}` : null, c.dateofbirth, c.phone].filter(Boolean).join(' · ') }));
        } else if (props.kind === 'vehicle') {
            const r = await get<any[]>(`/api/vehicles?q=${encodeURIComponent(t)}`);
            results.value = r.map((v) => ({ id: v.plate, label: v.plate, sub: [v.modelInfo?.label, v.ownerName].filter(Boolean).join(' · ') }));
        } else {
            const r = await get<any>(`/api/documents?q=${encodeURIComponent(t)}&drafts=all`);
            results.value = r.items.map((d: any) => ({ id: String(d.id), label: d.title, sub: `Dok-${d.id} · ${d.creatorName}` }));
        }
        open.value = true;
    } catch (e: any) {
        error.value = e.message;
    }
}
watch(q, () => {
    clearTimeout(timer);
    timer = window.setTimeout(search, 180);
});

function pick(p: Picked) {
    if (props.modelValue.some((x) => x.id === p.id)) return;
    if (props.max && props.modelValue.length >= props.max) return;
    emit('update:modelValue', [...props.modelValue, p]);
    q.value = '';
    results.value = [];
    open.value = false;
}
function closeSoon() {
    window.setTimeout(() => (open.value = false), 150);
}
function remove(id: string) {
    emit(
        'update:modelValue',
        props.modelValue.filter((x) => x.id !== id),
    );
}
</script>

<template>
    <div class="picker">
        <div v-if="modelValue.length" class="picked">
            <span v-for="p in modelValue" :key="p.id" class="pick" :class="{ plate: kind === 'vehicle' }">
                {{ p.label }}
                <button type="button" aria-label="Entfernen" @click="remove(p.id)">×</button>
            </span>
        </div>
        <div v-if="!max || modelValue.length < max" class="box">
            <input v-model="q" class="input" :placeholder="placeholder ?? 'Suchen…'" @focus="open = results.length > 0" @blur="closeSoon" />
            <ul v-if="open && results.length" class="drop">
                <li v-for="r in results" :key="r.id" @mousedown.prevent="pick(r)">
                    <span>{{ r.label }}</span>
                    <span v-if="r.sub" class="faint">{{ r.sub }}</span>
                </li>
            </ul>
            <div v-else-if="open && q && !results.length" class="drop empty faint">Nichts gefunden.</div>
        </div>
        <div v-if="error" class="faint small">{{ error }}</div>
    </div>
</template>

<style scoped>
.picker {
    display: grid;
    gap: 8px;
}
.picked {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}
.pick {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 4px 0 10px;
    border-radius: 999px;
    background: var(--accent-soft);
    border: 1px solid var(--accent-line);
    font-size: 13px;
}
.pick.plate {
    border-radius: 5px;
}
.pick button {
    border: 0;
    background: transparent;
    color: var(--text-2);
    cursor: pointer;
    font-size: 16px;
    line-height: 1;
    padding: 0 6px;
}
.box {
    position: relative;
}
.drop {
    position: absolute;
    z-index: 30;
    left: 0;
    right: 0;
    top: calc(100% + 4px);
    margin: 0;
    padding: 4px;
    list-style: none;
    background: var(--surface-2);
    border: 1px solid var(--line-strong);
    border-radius: var(--r-sm);
    box-shadow: var(--shadow);
    max-height: 260px;
    overflow: auto;
}
.drop li {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 10px;
    border-radius: 5px;
    cursor: pointer;
    font-size: 13px;
}
.drop li:hover {
    background: var(--surface-3);
}
.drop.empty {
    padding: 10px;
    font-size: 13px;
}
.small {
    font-size: 12px;
}
</style>
