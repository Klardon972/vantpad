<script setup lang="ts">
import PaperToneToggle from './PaperToneToggle.vue';
// Schreiben direkt auf dem Blatt (WYSIWYG). Gespeichert wird weiterhin Markdown, damit Anzeige, Vorlagen und Suche gleich bleiben.
// Die Werkzeugleiste wird über den Slot-Prop `tools` in die Leiste über dem Blatt gerendert (siehe DocumentEdit.vue).
import { Markdown } from '@tiptap/markdown';
import { TableKit } from '@tiptap/extension-table';
import Image from '@tiptap/extension-image';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';
import StarterKit from '@tiptap/starter-kit';
import { EditorContent, useEditor } from '@tiptap/vue-3';
import { onBeforeUnmount, ref, watch } from 'vue';
import { NUI } from '../lib/api';
import { imageFrom, isUploadSrc, resolveUpload, uploadImage } from '../lib/uploads';
import { PenaltyNode } from '../lib/penaltyNode';

const props = defineProps<{ modelValue: string; placeholder?: string }>();
const emit = defineEmits<{ 'update:modelValue': [string] }>();

// Zuletzt ausgegebener Stand, damit eigene Änderungen nicht erneut eingelesen werden
let last = props.modelValue;
const source = ref(false);
const uploading = ref(0);
const uploadError = ref('');
const fileInput = ref<HTMLInputElement | null>(null);

// Bild: im Notbetrieb eigene Uploads über die API nachladen (dort gibt es keine Bildadresse per HTTP)
const PaperImage = Image.extend({
    addNodeView() {
        return ({ node }) => {
            const img = document.createElement('img');
            const apply = (n: typeof node) => {
                const src = String(n.attrs.src ?? '');
                img.alt = n.attrs.alt ?? '';
                if (n.attrs.title) img.title = n.attrs.title;
                if (NUI && isUploadSrc(src)) resolveUpload(src).then((u) => (img.src = u)).catch(() => (img.alt = 'Bild nicht verfügbar'));
                else img.src = src;
            };
            apply(node);
            return {
                dom: img,
                update: (n) => {
                    if (n.type !== node.type) return false;
                    apply(n as typeof node);
                    return true;
                },
            };
        };
    },
});

const editor = useEditor({
    content: props.modelValue,
    contentType: 'markdown',
    extensions: [
        StarterKit.configure({ link: { openOnClick: false, autolink: true }, heading: { levels: [1, 2, 3] } }),
        TableKit.configure({ table: { resizable: false } }),
        TaskList,
        TaskItem.configure({ nested: true }),
        PaperImage.configure({ inline: false, allowBase64: false }),
        PenaltyNode,
        Placeholder.configure({ placeholder: () => props.placeholder ?? 'Hier schreiben …' }),
        Markdown.configure({ markedOptions: { gfm: true, breaks: true } }),
    ],
    editorProps: {
        attributes: { spellcheck: 'true', lang: 'de' },
        // Bild aus der Zwischenablage oder per Ziehen: hochladen statt als data-URL einbetten
        handlePaste: (_view, e) => {
            const f = imageFrom(e.clipboardData?.items);
            if (!f) return false;
            e.preventDefault();
            addImage(f);
            return true;
        },
        handleDrop: (view, e) => {
            const f = imageFrom(e.dataTransfer?.files);
            if (!f) return false;
            e.preventDefault();
            const pos = view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos;
            addImage(f, pos);
            return true;
        },
    },
    onUpdate: ({ editor: e }) => {
        last = e.getMarkdown();
        emit('update:modelValue', last);
    },
});

watch(
    () => props.modelValue,
    (v) => {
        if (v === last || !editor.value) return;
        last = v;
        editor.value.commands.setContent(v, { contentType: 'markdown', emitUpdate: false });
    },
);
onBeforeUnmount(() => editor.value?.destroy());

function onSource(e: Event) {
    last = (e.target as HTMLTextAreaElement).value;
    emit('update:modelValue', last);
}
function toggleSource() {
    if (source.value && editor.value) editor.value.commands.setContent(last, { contentType: 'markdown', emitUpdate: false });
    source.value = !source.value;
}

const chain = () => editor.value!.chain().focus();
const is = (name: string, attrs?: Record<string, unknown>) => !!editor.value?.isActive(name, attrs);

const blockType = () => {
    if (is('heading', { level: 1 })) return 'h1';
    if (is('heading', { level: 2 })) return 'h2';
    if (is('heading', { level: 3 })) return 'h3';
    return 'p';
};
function setBlock(v: string) {
    if (v === 'p') chain().setParagraph().run();
    else chain().toggleHeading({ level: Number(v[1]) as 1 | 2 | 3 }).run();
}

/** Text an der Schreibmarke einfügen (Markdown wird umgewandelt). */
function insert(md: string) {
    if (source.value) {
        last = `${last}${last.endsWith('\n') || !last ? '' : '\n'}${md}`;
        emit('update:modelValue', last);
        return;
    }
    chain().insertContent(md, { contentType: 'markdown' }).run();
}

async function addImage(file: File, pos?: number) {
    uploadError.value = '';
    uploading.value++;
    try {
        const src = await uploadImage(file);
        const alt = file.name ? file.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 80) : 'Bild';
        if (source.value || !editor.value) insert(`\n![${alt}](${src})\n`);
        else {
            const node = { type: 'image', attrs: { src, alt } };
            if (pos != null) editor.value.chain().focus().insertContentAt(pos, node).run();
            else chain().insertContent(node).run();
        }
    } catch (e: any) {
        uploadError.value = e.message ?? 'Bild konnte nicht hochgeladen werden.';
    } finally {
        uploading.value--;
    }
}
function pickImage(e: Event) {
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (f) addImage(f);
}

defineExpose({ insert });
</script>

<template>
    <div class="peditor">
        <Teleport to="#paper-tools" defer>
            <template v-if="editor">
                <select :value="blockType()" title="Absatzformat" :disabled="source" @change="setBlock(($event.target as HTMLSelectElement).value)">
                    <option value="p">Fließtext</option>
                    <option value="h1">Überschrift 1</option>
                    <option value="h2">Überschrift 2</option>
                    <option value="h3">Überschrift 3</option>
                </select>
                <span class="sep" />
                <button type="button" title="Fett (Strg+B)" :disabled="source" :class="{ on: is('bold') }" @click="chain().toggleBold().run()"><b>F</b></button>
                <button type="button" title="Kursiv (Strg+I)" :disabled="source" :class="{ on: is('italic') }" @click="chain().toggleItalic().run()"><i>K</i></button>
                <button type="button" title="Unterstrichen (Strg+U)" :disabled="source" :class="{ on: is('underline') }" @click="chain().toggleUnderline().run()"><u>U</u></button>
                <span class="sep" />
                <button type="button" title="Aufzählung" :disabled="source" :class="{ on: is('bulletList') }" @click="chain().toggleBulletList().run()">• Liste</button>
                <button type="button" title="Nummerierung" :disabled="source" :class="{ on: is('orderedList') }" @click="chain().toggleOrderedList().run()">1. Liste</button>
                <button type="button" title="Ankreuzliste" :disabled="source" :class="{ on: is('taskList') }" @click="chain().toggleTaskList().run()">☐ Punkte</button>
                <button type="button" title="Zitat" :disabled="source" :class="{ on: is('blockquote') }" @click="chain().toggleBlockquote().run()">„ Zitat</button>
                <span class="sep" />
                <template v-if="is('table')">
                    <button type="button" title="Zeile darunter" @click="chain().addRowAfter().run()">+ Zeile</button>
                    <button type="button" title="Spalte rechts" @click="chain().addColumnAfter().run()">+ Spalte</button>
                    <button type="button" title="Zeile löschen" @click="chain().deleteRow().run()">− Zeile</button>
                    <button type="button" title="Spalte löschen" @click="chain().deleteColumn().run()">− Spalte</button>
                    <button type="button" title="Tabelle löschen" @click="chain().deleteTable().run()">Tabelle weg</button>
                </template>
                <button v-else type="button" title="Tabelle einfügen" :disabled="source" @click="chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()">Tabelle</button>
                <button type="button" title="Trennlinie" :disabled="source" @click="chain().setHorizontalRule().run()">Linie</button>
                <button type="button" title="Strafenrechner einfügen: Tatbestände direkt im Dokument auswählen" :disabled="source" @click="chain().insertContent({ type: 'penaltyBlock' }).run()">Strafen</button>
                <button type="button" title="Bild einfügen (auch per Strg+V oder Hineinziehen)" :disabled="uploading > 0" @click="fileInput?.click()">{{ uploading ? 'Lädt …' : 'Bild' }}</button>
                <slot name="insert" />
                <span class="grow" />
                <button type="button" title="Rückgängig (Strg+Z)" :disabled="source || !editor.can().undo()" @click="chain().undo().run()">↶</button>
                <button type="button" title="Wiederholen (Strg+Y)" :disabled="source || !editor.can().redo()" @click="chain().redo().run()">↷</button>
                <button type="button" title="Markdown-Quelltext bearbeiten" :class="{ on: source }" @click="toggleSource">Quelltext</button>
                <span class="sep" />
                <PaperToneToggle />
            </template>
        </Teleport>
        <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden @change="pickImage" />
        <div v-if="uploadError" class="uperr" role="alert">{{ uploadError }} <button type="button" @click="uploadError = ''">×</button></div>
        <textarea v-if="source" class="src" :value="modelValue" spellcheck="true" lang="de" @input="onSource" />
        <EditorContent v-else :editor="editor" class="paper-body" />
    </div>
</template>

<style scoped>
.peditor {
    flex: 1;
    display: flex;
    flex-direction: column;
}
.peditor :deep(.paper-body) {
    padding-top: 14px;
    padding-bottom: 28px;
}
.uperr {
    margin-top: 10px;
    padding: 6px 10px;
    border-radius: 4px;
    background: color-mix(in srgb, #c0392b 14%, transparent);
    color: var(--ink);
    font-size: 13px;
}
.uperr button {
    border: 0;
    background: none;
    color: inherit;
    cursor: pointer;
}
.src {
    flex: 1;
    min-height: 420px;
    margin: 14px 0 28px;
    padding: 12px 14px;
    border: 1px dashed var(--ink-line);
    border-radius: 4px;
    outline: 0;
    resize: vertical;
    background: var(--paper-code);
    color: var(--ink);
    font: 13.5px/1.6 ui-monospace, 'Cascadia Mono', Consolas, monospace;
}
</style>
