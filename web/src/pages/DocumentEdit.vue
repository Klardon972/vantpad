<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import DocSheet from '../components/DocSheet.vue';
import Icon from '../components/Icon.vue';
import PaperEditor from '../components/PaperEditor.vue';
import { get, put } from '../lib/api';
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
    editorRef.value?.insert(map[v.key] ?? v.example);
    showVars.value = false;
}
</script>

<template>
    <div class="page" @keydown="onKey">
        <div class="topline">
            <router-link :to="`/documents/${id}`" class="btn ghost sm"><Icon name="back" :size="14" /> Zum Dokument</router-link>
            <span class="grow" />
            <span class="faint small status">
                <template v-if="dirty">Ungespeicherte Änderungen</template>
                <template v-else-if="savedAt">Gespeichert {{ ago(savedAt) }}</template>
                <template v-else>Strg+S speichert</template>
                <template v-if="form.draft"> · Entwürfe werden automatisch gesichert</template>
            </span>
            <button v-if="d?.can?.edit" class="btn sm" :disabled="busy" @click="save(true)">{{ form.draft ? 'Als Entwurf speichern' : 'Speichern' }}</button>
            <button v-if="d?.can?.edit && form.draft" class="btn primary sm" :disabled="busy || !form.title.trim()" @click="publish">Veröffentlichen</button>
        </div>
        <div v-if="error" class="error-box">{{ error }}</div>

        <div v-if="d && !d.noAccess && d.can?.edit" class="layout">
            <div class="work">
                <div id="paper-tools" class="paper-tools" />
                <div class="desk">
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
                            <textarea v-model="form.title" class="doc-title" placeholder="Titel des Dokuments" maxlength="255" rows="1" @keydown.enter.prevent />
                            <div v-if="form.state" class="doc-state">Stand: {{ form.state }}</div>
                        </template>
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
                    </DocSheet>
                </div>
            </div>

            <aside class="side">
                <h3>Angaben</h3>
                <label class="field">
                    <span>Kategorie</span>
                    <select v-model="form.categoryId" class="input">
                        <option :value="null">Ohne Kategorie</option>
                        <option v-for="c in categories" :key="c.id" :value="c.id">{{ c.name }}</option>
                    </select>
                </label>
                <label class="field">
                    <span>Bearbeitungsstand</span>
                    <input v-model="form.state" class="input" placeholder="z. B. In Ermittlung" maxlength="48" list="states" />
                    <datalist id="states">
                        <option value="In Bearbeitung" />
                        <option value="In Ermittlung" />
                        <option value="Wartet auf Freigabe" />
                        <option value="An Staatsanwaltschaft" />
                        <option value="Abgeschlossen" />
                    </datalist>
                </label>
                <label class="tog"><input v-model="form.public" type="checkbox" class="switch" /> Für alle mit Dokumentenrecht lesbar</label>
                <div class="facts faint small">
                    <div>{{ words }} Wörter</div>
                    <div>{{ form.draft ? 'Entwurf – nur für dich und Bearbeiter sichtbar' : 'Veröffentlicht' }}</div>
                </div>
                <p class="faint small hint">Personen, Fahrzeuge, Verweise und Zugriff verwaltest du in der Dokumentansicht rechts neben dem Blatt.</p>
            </aside>
        </div>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s4) var(--s5) var(--s7);
    max-width: 1320px;
    container-type: inline-size;
}
.topline {
    position: sticky;
    top: 0;
    z-index: 6;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 0 10px;
    background: linear-gradient(var(--bg) 70%, transparent);
}
.status {
    margin-right: 6px;
}
.grow {
    flex: 1;
}
.small {
    font-size: 12.5px;
}
.layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 260px;
    gap: var(--s4);
    align-items: start;
}
@container (max-width: 1100px) {
    .layout {
        grid-template-columns: 1fr;
    }
    .side {
        order: -1;
        position: static !important;
        display: flex !important;
        flex-wrap: wrap;
        align-items: end;
        gap: 10px 14px !important;
    }
    .side h3,
    .side .hint {
        display: none;
    }
    .side .field {
        min-width: 200px;
    }
}
.work {
    min-width: 0;
}
.paper-tools {
    top: 52px;
}
.side {
    position: sticky;
    top: 60px;
    display: grid;
    gap: 12px;
    padding: var(--s4);
    border-radius: var(--r);
    background: var(--surface);
    border: 1px solid var(--line);
}
.side h3 {
    margin: 0;
    font-size: 13px;
}
.tog {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--text-2);
}
.facts {
    display: grid;
    gap: 2px;
}
.hint {
    margin: 0;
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
/* Schmal (Tablet hochkant): Kopfzeile umbrechen statt überlappen, Werkzeugleiste unter der Kopfzeile */
@container (max-width: 640px) {
    .page {
        padding: var(--s3) var(--s3) var(--s6);
    }
    .topline {
        flex-wrap: wrap;
        row-gap: 6px;
    }
    .topline .status {
        order: 5;
        flex-basis: 100%;
        margin: 0;
    }
    .topline .grow {
        display: none;
    }
    .topline .btn:not(.ghost) {
        flex: 1;
        justify-content: center;
    }
    .paper-tools {
        position: static;
    }
}
</style>
