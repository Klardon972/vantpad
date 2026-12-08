<script setup lang="ts">
import CopyText from '../components/CopyText.vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import DocSheet from '../components/DocSheet.vue';
import Icon from '../components/Icon.vue';
import PaperEditor from '../components/PaperEditor.vue';
import { get, put } from '../lib/api';
import { renderMarkdown } from '../lib/markdown';
import { ask } from '../lib/dialog';
import { ago } from '../lib/format';
import { session } from '../lib/session';

const route = useRoute();
const router = useRouter();
const id = Number(route.params.id);
const d = ref<any>(null);
const categories = ref<any[]>([]);
const vars = ref<{ group: string; vars: { key: string; label: string; example: string }[] }[]>([]);
const form = ref({ title: '', content: '', categoryId: null as number | null, state: '', draft: true, public: false });
const saved = ref('');
const error = ref('');
const busy = ref(false);
const savedAt = ref<Date | null>(null);
const showVars = ref(false);
/** Schreiben (Editorfläche) oder Vorschau als amtliches Schriftstück */
const view = ref<'write' | 'preview'>('write');
const previewHtml = computed(() => (view.value === 'preview' ? renderMarkdown(form.value.content) : ''));
const editorRef = ref<InstanceType<typeof PaperEditor> | null>(null);
let autosave: number | undefined;

onMounted(async () => {
    try {
        [d.value, categories.value] = await Promise.all([get(`/api/documents/${id}`), get('/api/documents/categories')]);
        get<any[]>('/api/documents/template-vars')
            .then((v) => (vars.value = v.filter((g) => g.group === 'Ich (Verfasser)' || g.group === 'Datum')))
            .catch(() => {});
        if (d.value.noAccess || !d.value.can?.edit) {
            error.value = 'Du darfst dieses Dokument nicht bearbeiten.';
            return;
        }
        form.value = { title: d.value.title, content: d.value.content, categoryId: d.value.category?.id ?? null, state: d.value.state, draft: d.value.draft, public: d.value.public };
        saved.value = JSON.stringify(form.value);
        // Entwürfe werden alle 30 Sekunden automatisch gesichert
        autosave = window.setInterval(() => {
            if (dirty.value && form.value.draft && form.value.title.trim()) save(false, true);
        }, 30_000);
    } catch (e: any) {
        error.value = e.message;
    }
});
onBeforeUnmount(() => clearInterval(autosave));

const dirty = computed(() => saved.value !== '' && JSON.stringify(form.value) !== saved.value);
onBeforeRouteLeave(async () => !dirty.value || (await ask('Ungespeicherte Änderungen verwerfen?', { danger: true, confirmLabel: 'Verwerfen' })));

const category = computed(() => categories.value.find((c) => c.id === form.value.categoryId) ?? null);
const words = computed(() => (form.value.content.match(/[\p{L}\p{N}]+/gu) ?? []).length);

async function save(leave: boolean, silent = false) {
    if (!silent) busy.value = true;
    error.value = '';
    try {
        await put(`/api/documents/${id}`, form.value);
        saved.value = JSON.stringify(form.value);
        savedAt.value = new Date();
        if (leave) router.push(`/documents/${id}`);
    } catch (e: any) {
        if (!silent) error.value = e.message;
    } finally {
        busy.value = false;
    }
}
async function publish() {
    form.value.draft = false;
    await save(true);
}
function onKey(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        save(false);
    }
}
/** Platzhalter beim Schreiben direkt einsetzen (Name, Rang, Datum …) – Beispielwert ist der echte Wert des Verfassers. */
function insertVar(v: { key: string; example: string }) {
    const me = session.me;
    const now = new Date();
    const map: Record<string, string> = {
        'me.name': me?.citizen ? `${me.citizen.firstname} ${me.citizen.lastname}` : (me?.account.username ?? ''),
        'me.firstname': me?.citizen?.firstname ?? '',
        'me.lastname': me?.citizen?.lastname ?? '',
        'me.rank': me?.rank?.label ?? '',
        'me.faction': me?.faction?.label ?? '',
        date: now.toLocaleDateString('de-DE'),
        time: now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }),
        datetime: `${now.toLocaleDateString('de-DE')}, ${now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`,
    };
    if (v.key === 'strafenrechner') {
        editorRef.value?.insert('\n```strafen\n{"items":[],"reduction":0}\n```\n');
        showVars.value = false;
        return;
    }
    editorRef.value?.insert(map[v.key] ?? v.example);
    showVars.value = false;
}
</script>

<template>
    <div class="page" @keydown="onKey">
        <!-- Kopfleiste wie eine App-Leiste auf dem Tablet -->
        <header class="appbar">
            <router-link :to="`/documents/${id}`" class="btn ghost sm" title="Zum Dokument"><Icon name="back" :size="14" /><span class="hide-narrow">Zurück</span></router-link>
            <div class="appbar-title">
                <span class="mode">{{ form.draft ? 'Entwurf bearbeiten' : 'Dokument bearbeiten' }}</span>
                <span class="docid"><CopyText :text="`Dok-${id}`" /></span>
            </div>
            <div v-if="d && !d.noAccess && d.can?.edit" class="seg" role="tablist" aria-label="Ansicht">
                <button type="button" role="tab" :aria-selected="view === 'write'" :class="{ on: view === 'write' }" @click="view = 'write'">Schreiben</button>
                <button type="button" role="tab" :aria-selected="view === 'preview'" :class="{ on: view === 'preview' }" @click="view = 'preview'">Vorschau</button>
            </div>
            <span class="grow" />
            <span class="faint small status">
                <template v-if="dirty">Nicht gespeichert</template>
                <template v-else-if="savedAt">Gespeichert {{ ago(savedAt) }}</template>
                <template v-else>Strg+S speichert</template>
            </span>
            <button v-if="d?.can?.edit" class="btn sm" :disabled="busy" @click="save(true)">{{ form.draft ? 'Entwurf speichern' : 'Speichern' }}</button>
            <button v-if="d?.can?.edit && form.draft" class="btn primary sm" :disabled="busy || !form.title.trim()" @click="publish">Veröffentlichen</button>
        </header>
        <div v-if="error" class="error-box">{{ error }}</div>

        <div v-if="d && !d.noAccess && d.can?.edit" class="editor-shell">
            <!-- Eigene Zeile für die Überschrift -->
            <div class="title-row">
                <input v-model="form.title" class="title-input" placeholder="Titel des Dokuments" maxlength="255" aria-label="Titel des Dokuments" @keydown.enter.prevent />
            </div>

            <!-- Angaben in einer Zeile -->
            <div class="meta-row">
                <label class="meta">
                    <span>Kategorie</span>
                    <select v-model="form.categoryId" class="input sm">
                        <option :value="null">Ohne Kategorie</option>
                        <option v-for="c in categories" :key="c.id" :value="c.id">{{ c.name }}</option>
                    </select>
                </label>
                <label class="meta">
                    <span>Stand</span>
                    <input v-model="form.state" class="input sm" placeholder="z. B. In Ermittlung" maxlength="48" list="states" />
                    <datalist id="states">
                        <option value="In Bearbeitung" />
                        <option value="In Ermittlung" />
                        <option value="Wartet auf Freigabe" />
                        <option value="An Staatsanwaltschaft" />
                        <option value="Abgeschlossen" />
                    </datalist>
                </label>
                <label class="meta tog" title="Für alle mit Dokumentenrecht lesbar"><input v-model="form.public" type="checkbox" class="switch" /> Öffentlich</label>
            </div>

            <!-- Schreiben: Werkzeugleiste und Editor über die volle Breite -->
            <div v-show="view === 'write'" class="write">
                <div id="paper-tools" class="paper-tools" />
                <div class="write-sheet">
                    <PaperEditor ref="editorRef" v-model="form.content" placeholder="Hier schreiben … Überschriften, Listen und Tabellen über die Leiste oben.">
                        <template #insert>
                            <span class="sep" />
                            <div class="varwrap">
                                <button type="button" title="Name, Rang, Datum einsetzen" :class="{ on: showVars }" @click="showVars = !showVars">{ } Einsetzen</button>
                                <div v-if="showVars" class="varpop">
                                    <div v-for="g in vars" :key="g.group" class="vg">
                                        <div class="vgt">{{ g.group }}</div>
                                        <button v-for="v in g.vars" :key="v.key" type="button" class="var" @click="insertVar(v)">{{ v.label }}</button>
                                    </div>
                                    <p v-if="!vars.length" class="faint small">Keine Platzhalter verfügbar.</p>
                                </div>
                            </div>
                        </template>
                    </PaperEditor>
                </div>
            </div>

            <!-- Vorschau: so erscheint das Dokument als Schriftstück -->
            <div v-if="view === 'preview'" class="desk">
                <DocSheet
                    :faction-id="d.factionId"
                    :category="category"
                    :number="d.id"
                    :date="d.createdAt"
                    :author="d.creatorName"
                    :author-is-me="d.isOwner"
                    :draft="form.draft"
                >
                    <template #title>
                        <h1 class="doc-title">{{ form.title || 'Ohne Titel' }}</h1>
                        <div v-if="form.state" class="doc-state">Stand: {{ form.state }}</div>
                    </template>
                    <div class="paper-body paper-read" v-html="previewHtml" />
                </DocSheet>
            </div>

            <footer class="statusbar faint small">
                <span>{{ words }} Wörter</span>
                <span>{{ form.draft ? 'Entwurf: nur für dich und Bearbeiter sichtbar, wird alle 30 s gesichert' : 'Veröffentlicht' }}</span>
                <span class="grow" />
                <span class="hide-narrow">Personen, Fahrzeuge, Verweise und Zugriff in der Dokumentansicht</span>
            </footer>
        </div>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s4) var(--s5) var(--s6);
    max-width: 1320px;
    container-type: inline-size;
}
.appbar {
    position: sticky;
    top: 0;
    z-index: 6;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 0 10px;
    background: linear-gradient(var(--bg) 75%, transparent);
}
.appbar-title {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: none;
}
@container (max-width: 900px) {
    .mode {
        display: none;
    }
}
.mode {
    font-weight: 650;
    font-size: 14px;
    white-space: nowrap;
}
.docid {
    padding: 2px 7px;
    border-radius: 6px;
    border: 1px solid var(--line-strong);
    font: 600 11.5px/1.4 ui-monospace, 'Cascadia Mono', Consolas, monospace;
    color: var(--text-2);
}
.status {
    margin-right: 4px;
    white-space: nowrap;
}
.grow {
    flex: 1;
}
.small {
    font-size: 12.5px;
}

/* Ein zusammenhängendes Bearbeitungsfeld wie in einer Tablet-App */
.editor-shell {
    display: grid;
    border-radius: var(--r);
    border: 1px solid var(--line);
    background: var(--surface);
}
.title-row {
    padding: 14px 16px 10px;
    border-bottom: 1px solid var(--line);
}
.title-input {
    width: 100%;
    height: 48px;
    padding: 0 14px;
    border-radius: 10px;
    border: 1px solid var(--line-strong);
    background: var(--surface-2);
    color: var(--text);
    font: 650 21px/1 var(--font);
    outline: 0;
}
.title-input:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
}
.title-input::placeholder {
    color: var(--text-3);
    font-weight: 500;
}
.meta-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 16px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--line);
}
.meta {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12.5px;
    color: var(--text-2);
}
.meta > span {
    white-space: nowrap;
}
.meta .input {
    width: 190px;
}
.seg {
    display: inline-flex;
    padding: 2px;
    border-radius: 8px;
    background: var(--surface-2);
    border: 1px solid var(--line);
}
.seg button {
    height: 26px;
    padding: 0 12px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--text-2);
    font: 550 12.5px var(--font);
    cursor: pointer;
}
.seg button.on {
    background: var(--surface-3);
    color: var(--text);
}

.write {
    display: grid;
}
/* Werkzeugleiste als feste Leiste über dem Editor statt schwebender Pille */
.write .paper-tools {
    top: 52px;
    max-width: none;
    margin: 0;
    border-radius: 0;
    border: 0;
    border-bottom: 1px solid var(--line);
    box-shadow: none;
    padding: 5px 10px;
}
.write-sheet {
    min-height: 460px;
    display: flex;
    flex-direction: column;
    padding: 6px clamp(16px, 4cqw, 40px) 0;
    background: var(--paper);
    color: var(--ink);
    color-scheme: light;
}
/* Beim Schreiben die App-Schrift statt Serifen; die Vorschau zeigt das Schriftstück */
.write-sheet :deep(.paper-body),
.write-sheet :deep(.paper-body h1),
.write-sheet :deep(.paper-body h2),
.write-sheet :deep(.paper-body h3) {
    font-family: var(--font);
}
.write-sheet :deep(.paper-body) {
    font-size: 15px;
}
.write-sheet :deep(.ProseMirror) {
    min-height: 420px;
}
.desk {
    border-radius: 0;
}
.statusbar {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
    padding: 8px 16px;
    border-top: 1px solid var(--line);
}

.varwrap {
    position: relative;
}
.varpop {
    position: absolute;
    top: 36px;
    left: 0;
    z-index: 10;
    width: 320px;
    padding: 10px 12px;
    display: grid;
    gap: 10px;
    border-radius: 10px;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    box-shadow: var(--shadow);
}
.vg {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}
.vgt {
    width: 100%;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-3);
}
.varpop .var {
    height: 24px;
    min-width: 0;
    padding: 0 9px;
    border-radius: 999px;
    border: 1px solid var(--accent-line);
    background: var(--accent-soft);
    color: var(--text);
    font: 500 12px var(--font);
}
/* Schmal (Tablet hochkant): Leisten umbrechen statt überlappen */
@container (max-width: 640px) {
    .page {
        padding: var(--s3) var(--s3) var(--s5);
    }
    .appbar {
        flex-wrap: wrap;
        row-gap: 6px;
    }
    .appbar .status {
        order: 5;
        flex-basis: 100%;
        margin: 0;
    }
    .appbar .grow,
    .hide-narrow {
        display: none;
    }
    .appbar .btn:not(.ghost) {
        flex: 1;
        justify-content: center;
    }
    .title-row,
    .meta-row {
        padding-left: 12px;
        padding-right: 12px;
    }
    .meta {
        flex: 1 1 100%;
    }
    .meta .input {
        flex: 1;
        width: auto;
    }
    .appbar .seg {
        order: 4;
    }
    .write .paper-tools {
        position: static;
    }
}
</style>
