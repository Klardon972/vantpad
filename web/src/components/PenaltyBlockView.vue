<script setup lang="ts">
// Strafenrechner-Baustein im Dokument-Editor (Tiptap-Knoten „penaltyBlock“).
// Im Dokument steht nur die Zusammenfassung. „Bearbeiten“ öffnet den vollständigen Strafenrechner als Fenster;
// „Speichern“ schreibt Auswahl und Ergebnis in den Knoten und kehrt ins Dokument zurück.
import { NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import PenaltyCalculator from '../pages/PenaltyCalculator.vue';
import { parsePenaltyData, penaltyHtml, type PenaltyData } from '../lib/penaltyBlock';
import Icon from './Icon.vue';

const props = defineProps(nodeViewProps);

const data = ref<PenaltyData>(parsePenaltyData(props.node.attrs.data));
watch(
    () => props.node.attrs.data,
    (v) => (data.value = parsePenaltyData(v)),
);
const html = computed(() => penaltyHtml(JSON.stringify(data.value)));
const count = computed(() => data.value.items.reduce((n, i) => n + (Number(i.count) || 1), 0));

const open = ref(false);
function save(next: PenaltyData) {
    data.value = next;
    props.updateAttributes({ data: JSON.stringify(next) });
    open.value = false;
}
function reset() {
    if (!data.value.items.length) return;
    if (!confirm('Alle ausgewählten Straftaten aus diesem Baustein entfernen?')) return;
    save({ items: [], reduction: 0 });
}

// Esc schließt das Fenster ohne zu speichern
function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && open.value) {
        e.stopPropagation();
        open.value = false;
    }
}
watch(open, (o) => (o ? window.addEventListener('keydown', onKey, true) : window.removeEventListener('keydown', onKey, true)));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true));
</script>

<template>
    <NodeViewWrapper class="pblock-edit" :class="{ sel: selected }" contenteditable="false" data-drag-handle>
        <div class="pbe-bar">
            <span class="pbe-ico"><Icon name="laws" :size="15" /></span>
            <span class="pbe-title">
                <b>Strafenrechner</b>
                <span>{{ count ? `${count} ${count === 1 ? 'Tatbestand' : 'Tatbestände'}` : 'Noch keine Tatbestände' }}<template v-if="data.summary"> · {{ data.summary }}</template></span>
            </span>
            <button v-if="editor.isEditable" type="button" class="pbe-btn" :disabled="!data.items.length" @click="reset">Zurücksetzen</button>
            <button v-if="editor.isEditable" type="button" class="pbe-btn primary" @click="open = true">Bearbeiten</button>
        </div>
        <!-- penaltyHtml maskiert alle Inhalte -->
        <div class="pbe-sum" v-html="html" />

        <Teleport to="body">
            <div v-if="open" class="pbe-overlay" @mousedown.self="open = false">
                <div class="pbe-win" role="dialog" aria-label="Strafenrechner">
                    <PenaltyCalculator embedded :initial="{ items: data.items, reduction: data.reduction }" @save="save" @cancel="open = false" />
                </div>
            </div>
        </Teleport>
    </NodeViewWrapper>
</template>

<style scoped>
/* Farben vom Blatt (helles/dunkles Papier), Akzent aus dem VantPad-Design */
.pblock-edit {
    margin: 12px 0;
    border: 1px solid var(--ink-line);
    border-radius: 8px;
    overflow: hidden;
    background: var(--paper);
    color: var(--ink);
    font: 400 14px/1.45 var(--font);
    user-select: none;
}
.pblock-edit.sel {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
}
.pbe-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 10px 8px 12px;
    background: var(--paper-th);
    border-bottom: 1px solid var(--ink-line);
}
.pbe-ico {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 7px;
    background: color-mix(in oklab, var(--accent) 18%, transparent);
    color: var(--accent);
    flex: none;
}
.pbe-title {
    display: grid;
    flex: 1;
    min-width: 0;
    line-height: 1.2;
}
.pbe-title b {
    font-weight: 700;
    font-size: 13.5px;
    color: var(--ink);
}
.pbe-title span {
    font-size: 12px;
    color: var(--ink-3);
}
.pbe-btn {
    height: 28px;
    padding: 0 12px;
    border-radius: 7px;
    border: 1px solid var(--ink-line);
    background: transparent;
    color: var(--ink-2);
    font: 600 12.5px var(--font);
    cursor: pointer;
}
.pbe-btn:hover:not(:disabled) {
    color: var(--ink);
    border-color: var(--ink-3);
}
.pbe-btn:disabled {
    opacity: 0.45;
    cursor: default;
}
.pbe-btn.primary {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--accent-ink, #fff);
}
.pbe-btn.primary:hover {
    background: color-mix(in oklab, var(--accent) 85%, #fff);
    color: var(--accent-ink, #fff);
}
.pbe-sum :deep(.pblock) {
    margin: 0;
    border: 0;
    border-radius: 0;
    font-size: 13.5px;
}
.pbe-sum :deep(.pb-head) {
    display: none;
}
.pbe-sum :deep(.pb-table) {
    margin: 0;
}
.pbe-sum :deep(.pb-table th) {
    background: transparent;
    color: var(--ink-3);
    font-size: 11.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    border-top: 0;
}
.pbe-sum :deep(.pb-table td) {
    color: var(--ink);
}
.pbe-sum :deep(.pb-table tr:last-child td) {
    border-bottom: 0;
}
.pbe-sum :deep(.pb-none) {
    padding: 14px 12px;
    color: var(--ink-3);
    opacity: 1;
}
.pbe-sum :deep(.pb-total) {
    background: color-mix(in oklab, var(--accent) 7%, transparent);
}
.pbe-sum :deep(.pb-total span) {
    color: var(--ink-3);
    opacity: 1;
}
.pbe-sum :deep(.pb-total b) {
    color: var(--ink);
}
.pbe-overlay {
    position: fixed;
    inset: 0;
    z-index: 900;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 2vh 2vw;
    background: rgba(0, 0, 0, 0.55);
}
.pbe-win {
    width: min(1280px, 100%);
    height: 100%;
    overflow: hidden;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--bg, #111);
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
}
</style>
