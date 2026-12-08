<script setup lang="ts">
import CopyText from '../components/CopyText.vue';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import EntityPicker, { type Picked } from '../components/EntityPicker.vue';
import Icon from '../components/Icon.vue';
import PageHeader from '../components/PageHeader.vue';
import { get, post } from '../lib/api';
import { ago } from '../lib/format';
import { session } from '../lib/session';

const route = useRoute();
const router = useRouter();
const items = ref<any[]>([]);
const pins = ref<any[]>([]);
const categories = ref<any[]>([]);
const templates = ref<any[]>([]);
const more = ref(false);
const page = ref(0);
const error = ref('');
const loading = ref(false);

const f = reactive({
    q: String(route.query.q ?? ''),
    category: route.query.category ? Number(route.query.category) : 0,
    creator: (route.query.creator as string) ?? 'any',
    status: (route.query.status as string) ?? 'all',
    drafts: (route.query.drafts as string) ?? 'published',
    deleted: route.query.deleted === '1',
});

/** Weicht ein Filter von der Grundeinstellung ab? (Suche zählt nicht) */
const filtered = computed(() => !!f.category || f.creator !== 'any' || f.status !== 'all' || f.drafts !== 'published');
function resetFilters() {
    Object.assign(f, { category: 0, creator: 'any', status: 'all', drafts: 'published' });
}

const perms = computed(() => new Set(session.me?.perms ?? []));
const canCreate = computed(() => perms.value.has('documents.create'));
const canManage = computed(() => perms.value.has('documents.templates') || !!session.me?.account.superadmin);
const canTrash = computed(() => perms.value.has('documents.delete') || !!session.me?.account.superadmin);

async function load(reset = true) {
    loading.value = true;
    error.value = '';
    if (reset) page.value = 0;
    const qs = new URLSearchParams({ q: f.q, creator: f.creator, status: f.status, drafts: f.drafts, page: String(page.value) });
    if (f.category) qs.set('category', String(f.category));
    if (f.deleted) qs.set('deleted', 'true');
    try {
        const r = await get(`/api/documents?${qs}`);
        items.value = reset ? r.items : [...items.value, ...r.items];
        more.value = r.more;
    } catch (e: any) {
        error.value = e.message;
    } finally {
        loading.value = false;
    }
}

let timer: number | undefined;
watch(
    () => ({ ...f }),
    () => {
        clearTimeout(timer);
        timer = window.setTimeout(() => {
            const query: Record<string, string> = {};
            if (f.q) query.q = f.q;
            if (f.category) query.category = String(f.category);
            if (f.creator !== 'any') query.creator = f.creator;
            if (f.status !== 'all') query.status = f.status;
            if (f.drafts !== 'published') query.drafts = f.drafts;
            if (f.deleted) query.deleted = '1';
            router.replace({ query });
            load();
        }, 200);
    },
);

onMounted(async () => {
    load();
    try {
        [pins.value, categories.value, templates.value] = await Promise.all([get('/api/documents/pins'), get('/api/documents/categories'), get('/api/documents/templates')]);
    } catch (e: any) {
        error.value = e.message;
    }
    if (route.query.new) openCreate();
});

// ------------------------------------------------------------ Neues Dokument
const creating = ref(false);
const step = ref<'template' | 'fill'>('template');
const chosen = ref<any | null>(null);
const sel = reactive<{ citizens: Picked[]; vehicles: Picked[]; documents: Picked[] }>({ citizens: [], vehicles: [], documents: [] });
const createError = ref('');
const busy = ref(false);

function openCreate() {
    creating.value = true;
    step.value = 'template';
    chosen.value = null;
    sel.citizens = [];
    sel.vehicles = [];
    sel.documents = [];
    createError.value = '';
    // Aus der Bürgerakte: Person schon vorauswählen
    if (route.query.citizen) sel.citizens = [{ id: String(route.query.citizen), label: String(route.query.citizenName ?? route.query.citizen) }];
    if (route.query.vehicle) sel.vehicles = [{ id: String(route.query.vehicle), label: String(route.query.vehicle) }];
}

const needs = (t: any) => t && (t.requirements.citizens.max || t.requirements.citizens.min || t.requirements.vehicles.max || t.requirements.vehicles.min || t.requirements.documents.max || t.requirements.documents.min);

function chooseTemplate(t: any | null) {
    chosen.value = t;
    if (t && needs(t)) step.value = 'fill';
    else create();
}

const reqText = (r: { min: number; max: number }) => (r.min && r.max ? (r.min === r.max ? `genau ${r.min}` : `${r.min} bis ${r.max}`) : r.min ? `mindestens ${r.min}` : r.max ? `bis zu ${r.max}` : '');
const missing = computed(() => {
    const t = chosen.value;
    if (!t) return '';
    if (sel.citizens.length < t.requirements.citizens.min) return `Noch ${t.requirements.citizens.min - sel.citizens.length} Person(en) wählen`;
    if (sel.vehicles.length < t.requirements.vehicles.min) return `Noch ${t.requirements.vehicles.min - sel.vehicles.length} Fahrzeug(e) wählen`;
    if (sel.documents.length < t.requirements.documents.min) return `Noch ${t.requirements.documents.min - sel.documents.length} Dokument(e) wählen`;
    return '';
});

async function create() {
    busy.value = true;
    createError.value = '';
    try {
        const r = await post('/api/documents', {
            templateId: chosen.value?.id ?? null,
            citizens: sel.citizens.map((x) => x.id),
            vehicles: sel.vehicles.map((x) => x.id),
            documents: sel.documents.map((x) => Number(x.id)),
        });
        router.push(`/documents/${r.id}/edit`);
    } catch (e: any) {
        createError.value = e.message;
    } finally {
        busy.value = false;
    }
}

const groupedTemplates = computed(() => {
    const groups = new Map<string, any[]>();
    for (const t of templates.value) {
        const c = categories.value.find((x) => x.id === t.categoryId);
        const k = c?.name ?? 'Allgemein';
        groups.set(k, [...(groups.get(k) ?? []), t]);
    }
    return [...groups.entries()];
});
</script>

<template>
    <div class="page">
        <PageHeader sub="Berichte, Akten und Anzeigen deiner Fraktion.">
            <router-link v-if="canManage" to="/documents/templates" class="btn sm"><Icon name="settings" :size="14" /> Vorlagen &amp; Kategorien</router-link>
            <router-link to="/documents/stats" class="btn sm">Statistik</router-link>
            <button v-if="canCreate" class="btn primary sm" @click="openCreate"><Icon name="plus" :size="14" /> Neues Dokument</button>
        </PageHeader>

        <div v-if="pins.length && !f.deleted" class="pins">
            <router-link v-for="p in pins" :key="p.id" :to="`/documents/${p.id}`" class="pin">
                <Icon name="pin" :size="13" />
                <span class="pt">{{ p.title }}</span>
                <span class="faint">Dok-{{ p.id }}</span>
            </router-link>
        </div>

        <div class="filters">
            <div class="searchbar">
                <Icon name="search" :size="16" />
                <input v-model="f.q" placeholder="Titel, Inhalt, Verfasser oder Dok-Nummer" />
            </div>
            <div class="fsel">
            <select v-model.number="f.category" class="input">
                <option :value="0">Alle Kategorien</option>
                <option v-for="c in categories" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
            <select v-model="f.status" class="input">
                <option value="all">Offen und geschlossen</option>
                <option value="open">Nur offene</option>
                <option value="closed">Nur geschlossene</option>
            </select>
            <select v-model="f.creator" class="input">
                <option value="any">Alle Verfasser</option>
                <option value="me">Nur meine</option>
            </select>
            <select v-model="f.drafts" class="input">
                <option value="published">Veröffentlicht + meine Entwürfe</option>
                <option value="all">Alles</option>
                <option value="drafts">Nur Entwürfe</option>
            </select>
            <button v-if="filtered" class="btn ghost sm" @click="resetFilters">Zurücksetzen</button>
            <span class="grow" />
            <label v-if="canTrash" class="tog"><input v-model="f.deleted" type="checkbox" class="switch" /> Papierkorb</label>
            </div>
        </div>

        <div v-if="error" class="error-box">{{ error }}</div>

        <table v-if="items.length" class="table">
            <thead>
                <tr>
                    <th style="width: 64px">Nr.</th>
                    <th>Titel</th>
                    <th>Kategorie</th>
                    <th>Status</th>
                    <th>Verfasser</th>
                    <th>Geändert</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="d in items" :key="d.id" class="clickable" @click="router.push(`/documents/${d.id}`)">
                    <td class="faint nowrap" @click.stop><CopyText :text="`Dok-${d.id}`" /></td>
                    <td>
                        <strong>{{ d.title }}</strong>
                        <span v-if="d.draft" class="chip warn tiny">Entwurf</span>
                        <span v-if="d.comments" class="faint tiny-n"> · {{ d.comments }} Kommentar{{ d.comments === 1 ? '' : 'e' }}</span>
                    </td>
                    <td>
                        <span v-if="d.category" class="cat"><span class="sw" :style="{ background: d.category.color }" />{{ d.category.name }}</span>
                        <span v-else class="faint">–</span>
                    </td>
                    <td>
                        <span class="chip" :class="d.closed ? '' : 'ok'">{{ d.closed ? 'Geschlossen' : 'Offen' }}</span>
                        <span v-if="d.state" class="faint state">{{ d.state }}</span>
                    </td>
                    <td class="muted">{{ d.creatorName }}</td>
                    <td class="muted">{{ ago(d.updatedAt) }}</td>
                </tr>
            </tbody>
        </table>
        <p v-else-if="!loading" class="faint empty">{{ f.deleted ? 'Der Papierkorb ist leer.' : 'Keine Dokumente gefunden.' }}</p>
        <button v-if="more" class="btn sm more" :disabled="loading" @click="page++, load(false)">Weitere laden</button>

        <!-- Neues Dokument -->
        <div v-if="creating" class="overlay" @click.self="creating = false">
            <div class="dialog panel">
                <header class="dh">
                    <h2>{{ step === 'template' ? 'Neues Dokument' : chosen.title }}</h2>
                    <button class="btn ghost sm" @click="creating = false"><Icon name="x" :size="14" /></button>
                </header>

                <div v-if="step === 'template'" class="tpls">
                    <button class="tpl blank" :disabled="busy" @click="chooseTemplate(null)">
                        <strong>Leeres Dokument</strong>
                        <span class="faint">Ohne Vorlage frei schreiben</span>
                    </button>
                    <template v-for="[g, list] in groupedTemplates" :key="g">
                        <div class="tg">{{ g }}</div>
                        <button v-for="t in list" :key="t.id" class="tpl" :style="{ '--tc': t.color }" :disabled="busy" @click="chooseTemplate(t)">
                            <strong>{{ t.title }}</strong>
                            <span v-if="t.description" class="faint">{{ t.description }}</span>
                            <span v-if="needs(t)" class="needs">
                                <span v-if="reqText(t.requirements.citizens)">{{ reqText(t.requirements.citizens) }} Person(en)</span>
                                <span v-if="reqText(t.requirements.vehicles)">{{ reqText(t.requirements.vehicles) }} Fahrzeug(e)</span>
                                <span v-if="reqText(t.requirements.documents)">{{ reqText(t.requirements.documents) }} Dokument(e)</span>
                            </span>
                        </button>
                    </template>
                    <p v-if="!templates.length" class="faint hint">
                        Noch keine Vorlagen.
                        <router-link v-if="canManage" to="/documents/templates">Jetzt eine anlegen</router-link>
                    </p>
                </div>

                <div v-else class="fill">
                    <p class="muted">Wähle aus, womit die Vorlage gefüllt werden soll. Die Daten werden automatisch eingesetzt und die Einträge mit dem Dokument verknüpft.</p>
                    <label v-if="chosen.requirements.citizens.max || chosen.requirements.citizens.min" class="field">
                        <span>Personen <em class="faint">({{ reqText(chosen.requirements.citizens) }})</em></span>
                        <EntityPicker v-model="sel.citizens" kind="citizen" :max="chosen.requirements.citizens.max || undefined" placeholder="Name, Telefon oder Geburtsdatum" />
                    </label>
                    <label v-if="chosen.requirements.vehicles.max || chosen.requirements.vehicles.min" class="field">
                        <span>Fahrzeuge <em class="faint">({{ reqText(chosen.requirements.vehicles) }})</em></span>
                        <EntityPicker v-model="sel.vehicles" kind="vehicle" :max="chosen.requirements.vehicles.max || undefined" placeholder="Kennzeichen" />
                    </label>
                    <label v-if="chosen.requirements.documents.max || chosen.requirements.documents.min" class="field">
                        <span>Dokumente <em class="faint">({{ reqText(chosen.requirements.documents) }})</em></span>
                        <EntityPicker v-model="sel.documents" kind="document" :max="chosen.requirements.documents.max || undefined" placeholder="Titel oder Dok-Nummer" />
                    </label>
                    <div class="dfoot">
                        <button class="btn ghost" @click="step = 'template'">Zurück</button>
                        <span class="faint grow">{{ missing }}</span>
                        <button class="btn primary" :disabled="!!missing || busy" @click="create">Dokument erstellen</button>
                    </div>
                </div>
                <div v-if="createError" class="error-box">{{ createError }}</div>
            </div>
        </div>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1240px;
}
.pins {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: var(--s4);
}
.pin {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    max-width: 320px;
    height: 32px;
    padding: 0 12px;
    border-radius: var(--r-sm);
    border: 1px solid var(--line-strong);
    background: var(--surface);
    color: var(--text);
    font-size: 13px;
    text-decoration: none;
}
.pin:hover {
    border-color: var(--accent-line);
}
.pt {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.filters {
    display: grid;
    gap: 8px;
    margin-bottom: var(--s4);
}
/* Zweite Zeile: Filter kleiner als die Suche, damit die Suche das Hauptelement bleibt */
.fsel {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
}
.fsel select {
    width: auto;
    max-width: 100%;
    height: 30px;
    padding: 0 8px;
    font-size: 13px;
}
.grow {
    flex: 1;
}
.searchbar {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 38px;
    padding: 0 12px;
    border-radius: var(--r-sm);
    border: 1px solid var(--line-strong);
    background: var(--surface);
    color: var(--text-3);
}
.searchbar:focus-within {
    border-color: var(--accent-line);
}
.searchbar input {
    flex: 1;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 14px;
}
.tog {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--text-2);
}
.cat {
    display: inline-flex;
    align-items: center;
    gap: 8px;
}
.sw {
    width: 8px;
    height: 8px;
    border-radius: 2px;
}
.tiny {
    margin-left: 8px;
    height: 20px;
    font-size: 11px;
}
.tiny-n {
    font-size: 12px;
}
.state {
    margin-left: 6px;
    font-size: 12px;
}
.empty {
    padding: var(--s5) 0;
}
.more {
    margin-top: var(--s4);
}
.overlay {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: grid;
    place-items: start center;
    padding-top: 8vh;
    background: rgba(5, 3, 10, 0.6);
    backdrop-filter: blur(3px);
}
.dialog {
    width: min(720px, 94vw);
    max-height: 84vh;
    overflow: auto;
    padding: var(--s5);
}
.dh {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: var(--s4);
}
.dh h2 {
    margin: 0;
}
.tpls {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 8px;
}
.tg {
    grid-column: 1 / -1;
    margin-top: var(--s3);
    font-size: 12px;
    font-weight: 600;
    color: var(--text-3);
}
.tpl {
    --tc: var(--line-strong);
    display: grid;
    gap: 4px;
    text-align: left;
    padding: 12px 14px;
    border-radius: var(--r-sm);
    border: 1px solid var(--line-strong);
    border-left: 3px solid var(--tc);
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
}
.tpl:hover {
    background: var(--surface-3);
}
.tpl.blank {
    grid-column: 1 / -1;
    border-left-color: var(--accent);
}
.needs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
}
.needs span {
    font-size: 11.5px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--surface-3);
    color: var(--text-2);
}
.hint {
    grid-column: 1 / -1;
}
.fill {
    display: grid;
    gap: var(--s4);
}
.fill p {
    margin: 0;
    font-size: 13px;
}
.dfoot {
    display: flex;
    align-items: center;
    gap: 12px;
}
.grow {
    flex: 1;
    font-size: 13px;
}
</style>
