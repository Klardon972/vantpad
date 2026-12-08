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
            <Icon name="laws" :size="15" />
            <span class="grow">Strafenrechner <span class="faint">· {{ count }} {{ count === 1 ? 'Tatbestand' : 'Tatbestände' }}</span></span>
            <button v-if="editor.isEditable" type="button" class="btn sm" :disabled="!data.items.length" @click="reset">Zurücksetzen</button>
            <button v-if="editor.isEditable" type="button" class="btn sm primary" @click="open = true">Bearbeiten</button>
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
.pblock-edit {
    margin: 10px 0;
    border: 1px solid var(--line, #d0d4da);
    border-radius: 8px;
    background: var(--bg-1, #fff);
    color: var(--fg, inherit);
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
    padding: 8px 10px;
    border-bottom: 1px solid var(--line, #d0d4da);
    font-weight: 600;
    font-size: 13px;
}
.pbe-bar .grow {
    min-width: 0;
}
.pbe-sum {
    padding: 4px 10px 10px;
}
.pbe-sum :deep(.pblock) {
    margin: 0;
    border: 0;
    padding: 0;
}
.pbe-sum :deep(.pb-head) {
    display: none;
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
