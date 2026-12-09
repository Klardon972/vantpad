<script setup lang="ts">
// Strafenrechner-Baustein im Dokument-Editor (Tiptap-Knoten „penaltyBlock“).
// Im Dokument steht das Strafmaß als normale Tabelle. „Bearbeiten“ öffnet den vollständigen Strafenrechner;
// „Speichern“ schreibt Auswahl und Ergebnis in den Knoten und kehrt ins Dokument zurück.
import { NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import PenaltyCalculator from '../pages/PenaltyCalculator.vue';
import { ask } from '../lib/dialog';
import { parsePenaltyData, penaltyHtml, type PenaltyData } from '../lib/penaltyBlock';

const props = defineProps(nodeViewProps);

const data = ref<PenaltyData>(parsePenaltyData(props.node.attrs.data));
watch(
    () => props.node.attrs.data,
    (v) => (data.value = parsePenaltyData(v)),
);
const html = computed(() => penaltyHtml(JSON.stringify(data.value)));

const open = ref(false);
function save(next: PenaltyData) {
    data.value = next;
    props.updateAttributes({ data: JSON.stringify(next) });
    open.value = false;
}
async function reset() {
    if (!data.value.items.length) return;
    if (!(await ask('Alle ausgewählten Tatbestände aus dem Strafmaß entfernen?', { title: 'Zurücksetzen', confirmLabel: 'Zurücksetzen', danger: true }))) return;
    save({ items: [], reduction: 0 });
}

// Esc schließt das Fenster ohne zu speichern (nicht das Tablet)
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
    <NodeViewWrapper class="pbe" :class="{ sel: selected }" contenteditable="false" data-drag-handle>
        <div class="pbe-head">
            <span class="pbe-label">Strafmaß</span>
            <template v-if="editor.isEditable">
                <button type="button" class="pbe-act" @click="open = true">Bearbeiten</button>
                <button v-if="data.items.length" type="button" class="pbe-act" @click="reset">Zurücksetzen</button>
            </template>
        </div>
        <!-- penaltyHtml maskiert alle Inhalte -->
        <div class="pbe-body" v-html="html" @dblclick="editor.isEditable && (open = true)" />

        <Teleport to="body">
            <Transition name="pbe-fade">
                <div v-if="open" class="pbe-bg" @mousedown.self="open = false">
                    <div class="pbe-win panel" role="dialog" aria-modal="true" aria-label="Strafenrechner">
                        <PenaltyCalculator embedded :initial="{ items: data.items, reduction: data.reduction }" @save="save" @cancel="open = false" />
                    </div>
                </div>
            </Transition>
        </Teleport>
    </NodeViewWrapper>
</template>

<style scoped>
.pbe {
    margin: 0.6em 0 0.2em;
    border-radius: 4px;
    user-select: none;
}
.pbe.sel {
    outline: 2px solid color-mix(in oklab, var(--accent) 60%, transparent);
    outline-offset: 4px;
}
.pbe-head {
    display: flex;
    align-items: baseline;
    gap: 4px;
    margin-bottom: 4px;
}
.pbe-label {
    margin-right: auto;
    font-weight: 650;
    color: var(--ink);
}
/* Wie die Knöpfe der Werkzeugleiste: Text, erst beim Überfahren hinterlegt */
.pbe-act {
    height: 24px;
    padding: 0 8px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--ink-2);
    font: 550 12.5px var(--font);
    cursor: pointer;
}
.pbe-act:hover {
    background: color-mix(in oklab, var(--ink) 8%, transparent);
    color: var(--ink);
}
.pbe-body {
    cursor: default;
}
.pbe-body :deep(.pblock) {
    margin: 0;
}

.pbe-bg {
    position: fixed;
    inset: 0;
    z-index: 900;
    display: grid;
    place-items: center;
    padding: 2vh 2vw;
    background: rgba(6, 4, 12, 0.55);
    backdrop-filter: blur(3px);
}
.pbe-win {
    width: min(1280px, 100%);
    height: 100%;
    overflow: hidden;
    background: var(--bg);
    box-shadow: var(--shadow);
}
.pbe-fade-enter-active,
.pbe-fade-leave-active {
    transition: opacity 0.14s ease;
}
.pbe-fade-enter-from,
.pbe-fade-leave-to {
    opacity: 0;
}
</style>
