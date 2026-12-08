<script setup lang="ts">
// Markdown-Editor mit Werkzeugleiste und Live-Vorschau. Optional: Einfüge-Liste für Vorlagen-Variablen.
import { computed, ref } from 'vue';
import { renderMarkdown } from '../lib/markdown';
import { imageFrom, uploadImage } from '../lib/uploads';

const props = defineProps<{ modelValue: string; rows?: number; vars?: { group: string; vars: { key: string; label: string; example: string }[] }[]; previewHtml?: string }>();
const emit = defineEmits<{ 'update:modelValue': [string] }>();
const ta = ref<HTMLTextAreaElement | null>(null);
const mode = ref<'split' | 'write' | 'preview'>('split');
const showVars = ref(false);

const html = computed(() => props.previewHtml ?? renderMarkdown(props.modelValue));

function wrap(before: string, after = before, placeholder = 'Text') {
    const el = ta.value;
    if (!el) return;
    const s = el.selectionStart;
    const e = el.selectionEnd;
    const v = props.modelValue;
    const sel = v.slice(s, e) || placeholder;
    emit('update:modelValue', v.slice(0, s) + before + sel + after + v.slice(e));
    requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(s + before.length, s + before.length + sel.length);
    });
}
function linePrefix(prefix: string) {
    const el = ta.value;
    if (!el) return;
    const v = props.modelValue;
    const s = v.lastIndexOf('\n', el.selectionStart - 1) + 1;
    let e = v.indexOf('\n', el.selectionEnd);
    if (e < 0) e = v.length;
    const block = v
        .slice(s, e)
        .split('\n')
        .map((l) => prefix + l)
        .join('\n');
    emit('update:modelValue', v.slice(0, s) + block + v.slice(e));
    requestAnimationFrame(() => el.focus());
}
function insert(text: string) {
    const el = ta.value;
    const v = props.modelValue;
    const s = el?.selectionStart ?? v.length;
    emit('update:modelValue', v.slice(0, s) + text + v.slice(el?.selectionEnd ?? s));
    requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(s + text.length, s + text.length);
    });
}
const fileInput = ref<HTMLInputElement | null>(null);
const uploading = ref(false);
const uploadError = ref('');
async function addImage(f: File) {
    uploadError.value = '';
    uploading.value = true;
    try {
        const src = await uploadImage(f);
        insert(`\n![${(f.name || 'Bild').replace(/\.[a-z0-9]+$/i, '').slice(0, 80)}](${src})\n`);
    } catch (e: any) {
        uploadError.value = e.message ?? 'Bild konnte nicht hochgeladen werden.';
    } finally {
        uploading.value = false;
    }
}
function pickImage(e: Event) {
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (f) addImage(f);
}
function onPaste(e: ClipboardEvent) {
    const f = imageFrom(e.clipboardData?.items);
    if (f) (e.preventDefault(), addImage(f));
}
function onDrop(e: DragEvent) {
    const f = imageFrom(e.dataTransfer?.files);
    if (f) (e.preventDefault(), addImage(f));
}
function insertVar(key: string, example: string) {
    insert(key.startsWith('#') ? example : `{{${key}}}`);
}
const TABLE = '\n| Spalte | Spalte |\n| --- | --- |\n| | |\n';
function onKey(e: KeyboardEvent) {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key === 'b') (e.preventDefault(), wrap('**'));
    if (e.key === 'i') (e.preventDefault(), wrap('_'));
}
</script>

<template>
    <div class="mde" :class="mode">
        <div class="bar">
            <button type="button" title="Überschrift" @click="linePrefix('## ')">H</button>
            <button type="button" title="Fett (Strg+B)" @click="wrap('**')"><b>F</b></button>
            <button type="button" title="Kursiv (Strg+I)" @click="wrap('_')"><i>K</i></button>
            <span class="sep" />
            <button type="button" title="Liste" @click="linePrefix('- ')">• Liste</button>
            <button type="button" title="Nummerierte Liste" @click="linePrefix('1. ')">1. Liste</button>
            <button type="button" title="Ankreuzliste" @click="linePrefix('- [ ] ')">☐ Ankreuzen</button>
            <button type="button" title="Zitat" @click="linePrefix('> ')">„ Zitat</button>
            <button type="button" title="Tabelle" @click="insert(TABLE)">Tabelle</button>
            <button type="button" title="Trennlinie" @click="insert('\n---\n')">Linie</button>
            <button type="button" title="Bild einfügen (auch per Strg+V oder Hineinziehen)" :disabled="uploading" @click="fileInput?.click()">{{ uploading ? 'Lädt …' : 'Bild' }}</button>
            <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden @change="pickImage" />
            <button v-if="vars" type="button" class="varbtn" :class="{ on: showVars }" @click="showVars = !showVars">{ } Variablen</button>
            <span class="grow" />
            <div class="seg">
                <button type="button" :class="{ on: mode === 'write' }" @click="mode = 'write'">Schreiben</button>
                <button type="button" :class="{ on: mode === 'split' }" @click="mode = 'split'">Beides</button>
                <button type="button" :class="{ on: mode === 'preview' }" @click="mode = 'preview'">Vorschau</button>
            </div>
        </div>
        <div v-if="showVars && vars" class="vars">
            <div v-for="g in vars" :key="g.group" class="vg">
                <div class="vgt">{{ g.group }}</div>
                <button v-for="v in g.vars" :key="v.key" type="button" class="var" :title="`Beispiel: ${v.example}`" @click="insertVar(v.key, v.example)">{{ v.label }}</button>
            </div>
        </div>
        <div v-if="uploadError" class="uperr" role="alert">{{ uploadError }}</div>
        <div class="panes">
            <textarea
                v-show="mode !== 'preview'"
                ref="ta"
                class="src"
                :rows="rows ?? 22"
                :value="modelValue"
                spellcheck="true"
                lang="de"
                @input="emit('update:modelValue', ($event.target as HTMLTextAreaElement).value)"
                @keydown="onKey"
                @paste="onPaste"
                @drop="onDrop"
            />
            <div v-show="mode !== 'write'" class="prev md" v-html="html" />
        </div>
    </div>
</template>

<style scoped>
.uperr {
    padding: 6px 10px;
    background: var(--danger-soft, rgba(192, 57, 43, 0.15));
    font-size: 13px;
}
.mde {
    border: 1px solid var(--line-strong);
    border-radius: var(--r);
    background: var(--surface);
    overflow: hidden;
}
.bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px;
    padding: 6px;
    border-bottom: 1px solid var(--line);
    background: var(--surface-2);
}
.bar > button {
    height: 28px;
    padding: 0 9px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--text-2);
    font: 500 12.5px var(--font);
    cursor: pointer;
}
.bar > button:hover,
.bar > button.on {
    background: var(--surface-3);
    color: var(--text);
}
.sep {
    width: 1px;
    height: 18px;
    background: var(--line-strong);
    margin: 0 4px;
}
.grow {
    flex: 1;
}
.seg {
    display: flex;
    gap: 2px;
    padding: 2px;
    border-radius: 6px;
    background: var(--surface);
}
.seg button {
    height: 24px;
    padding: 0 10px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-3);
    font: 500 12px var(--font);
    cursor: pointer;
}
.seg button.on {
    background: var(--surface-3);
    color: var(--text);
}
.varbtn {
    color: var(--accent-2) !important;
}
.vars {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
    padding: 10px 12px;
    border-bottom: 1px solid var(--line);
    background: var(--surface-2);
    max-height: 220px;
    overflow: auto;
}
.vg {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    align-items: center;
    max-width: 100%;
}
.vgt {
    width: 100%;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-3);
}
.var {
    height: 24px;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid var(--accent-line);
    background: var(--accent-soft);
    color: var(--text);
    font: 500 12px var(--font);
    cursor: pointer;
}
.panes {
    display: grid;
    grid-template-columns: 1fr 1fr;
    min-height: 420px;
}
.write .panes,
.preview .panes {
    grid-template-columns: 1fr;
}
.src {
    width: 100%;
    resize: vertical;
    min-height: 420px;
    border: 0;
    outline: 0;
    padding: var(--s4);
    background: transparent;
    color: var(--text);
    font: 14px/1.6 var(--font);
    border-right: 1px solid var(--line);
}
.prev {
    padding: var(--s4) var(--s5);
    overflow: auto;
    max-height: 70vh;
}
</style>
