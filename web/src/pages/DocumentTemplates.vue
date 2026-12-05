<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import AccessEditor from '../components/AccessEditor.vue';
import Icon from '../components/Icon.vue';
import MarkdownEditor from '../components/MarkdownEditor.vue';
import PageHeader from '../components/PageHeader.vue';
import { api, del, get, post, put } from '../lib/api';
import { ask } from '../lib/dialog';
import { renderMarkdown } from '../lib/markdown';
import { session } from '../lib/session';

const templates = ref<any[]>([]);
const categories = ref<any[]>([]);
const vars = ref<any[]>([]);
const factions = ref<any[]>([]);
const error = ref('');
const notice = ref('');
const isAdmin = computed(() => !!session.me?.account.superadmin);

async function load() {
    try {
        [templates.value, categories.value, vars.value] = await Promise.all([get('/api/documents/templates'), get('/api/documents/categories'), get('/api/documents/template-vars')]);
        if (isAdmin.value) factions.value = await get('/api/factions');
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(load);

const factionLabel = (id: number | null) => (id == null ? 'Alle Fraktionen' : (factions.value.find((f) => f.id === id)?.label ?? session.me?.faction?.label ?? ''));

// ------------------------------------------------------------ Kategorien
const newCat = ref({ name: '', color: '#8b5cf6', description: '' });
async function addCategory() {
    try {
        await post('/api/documents/categories', { ...newCat.value, factionId: isAdmin.value ? (session.me?.faction?.id ?? null) : undefined });
        newCat.value = { name: '', color: '#8b5cf6', description: '' };
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}
async function updateCategory(c: any) {
    try {
        await api('PATCH', `/api/documents/categories/${c.id}`, { name: c.name, color: c.color, description: c.description });
        notice.value = 'Kategorie gespeichert.';
    } catch (e: any) {
        error.value = e.message;
    }
}
async function deleteCategory(c: any) {
    if (!(await ask(`Kategorie „${c.name}“ löschen? ${c.docs} Dokument(e) behalten ihren Inhalt und verlieren nur die Kategorie.`))) return;
    try {
        await del(`/api/documents/categories/${c.id}`);
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}

// ------------------------------------------------------------ Vorlagen
const EMPTY = () => ({
    id: null as number | null,
    title: '',
    description: '',
    color: '#8b5cf6',
    categoryId: null as number | null,
    contentTitle: '',
    content: '',
    state: '',
    requirements: { citizens: { min: 0, max: 0 }, vehicles: { min: 0, max: 0 }, documents: { min: 0, max: 0 } },
    defaultAccess: [] as any[],
    minGrade: 0,
    autoCloseDays: null as number | null,
    factionId: null as number | null,
});
const edit = ref<ReturnType<typeof EMPTY> | null>(null);
const preview = ref<{ title: string; content: string; unknown: string[] } | null>(null);
let pt: number | undefined;

function startNew(example = false) {
    edit.value = EMPTY();
    edit.value.factionId = session.me?.faction?.id ?? null;
    if (session.me?.faction) edit.value.defaultAccess = [{ kind: 'faction', target: session.me.faction.job, minGrade: 0, level: 2 }];
    if (example) {
        Object.assign(edit.value, {
            title: 'Strafanzeige',
            description: 'Anzeige gegen eine oder mehrere Personen',
            contentTitle: 'Strafanzeige gegen {{citizen.name}} vom {{date}}',
            state: 'In Ermittlung',
            requirements: { citizens: { min: 1, max: 5 }, vehicles: { min: 0, max: 2 }, documents: { min: 0, max: 0 } },
            content: [
                '## Angaben zur Anzeige',
                '**Aufgenommen von:** {{me.name}}, {{me.rank}} ({{me.faction}})',
                '**Datum:** {{datetime}}',
                '',
                '## Beschuldigte Personen',
                '{{#citizens}}- **{{name}}**, geb. {{dob}} ({{age}} Jahre), Tel. {{phone}}',
                '{{/citizens}}',
                '{{#vehicle}}',
                '## Beteiligte Fahrzeuge',
                '{{#vehicles}}- {{plate}} – {{model}} ({{type}}), Halter: {{owner}}',
                '{{/vehicles}}',
                '{{/vehicle}}',
                '',
                '## Sachverhalt',
                '',
                '',
                '## Tatvorwürfe',
                '| Paragraf | Bezeichnung | Strafe |',
                '| --- | --- | --- |',
                '| | | |',
                '',
                '## Maßnahmen',
                '- [ ] Belehrung durchgeführt',
                '- [ ] Beweismittel gesichert',
                '- [ ] Zeugen befragt',
            ].join('\n'),
        });
    }
}
function startEdit(t: any) {
    edit.value = JSON.parse(JSON.stringify(t));
}

watch(
    () => edit.value && [edit.value.contentTitle, edit.value.content],
    () => {
        clearTimeout(pt);
        if (!edit.value) return;
        pt = window.setTimeout(async () => {
            if (!edit.value) return;
            try {
                preview.value = await post('/api/documents/templates/preview', { contentTitle: edit.value.contentTitle, content: edit.value.content });
            } catch {
                /* Vorschau ist optional */
            }
        }, 300);
    },
    { deep: true },
);

async function saveTemplate() {
    if (!edit.value) return;
    error.value = '';
    const body = { ...edit.value, autoCloseDays: edit.value.autoCloseDays || null };
    delete (body as any).id;
    try {
        if (edit.value.id) await put(`/api/documents/templates/${edit.value.id}`, body);
        else await post('/api/documents/templates', body);
        notice.value = 'Vorlage gespeichert.';
        edit.value = null;
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}
async function deleteTemplate(t: any) {
    if (!(await ask(`Vorlage „${t.title}“ löschen? Bereits erstellte Dokumente bleiben erhalten.`))) return;
    await del(`/api/documents/templates/${t.id}`).catch((e) => (error.value = e.message));
    await load();
}
async function move(t: any, dir: -1 | 1) {
    await post(`/api/documents/templates/${t.id}/move`, { dir }).catch((e) => (error.value = e.message));
    await load();
}

const ranks = computed(() => {
    const job = factions.value.find((f) => f.id === edit.value?.factionId)?.job ?? session.me?.faction?.job;
    return job;
});
const rankOptions = ref<any[]>([]);
watch(
    ranks,
    async (job) => {
        if (!job) return (rankOptions.value = []);
        const t = await get('/api/documents/access-targets');
        rankOptions.value = t.factions.find((f: any) => f.job === job)?.ranks ?? [];
    },
    { immediate: true },
);
</script>

<template>
    <div class="page">
        <PageHeader sub="Vorlagen füllen sich beim Erstellen automatisch mit den gewählten Personen, Fahrzeugen und deinen Daten.">
            <router-link to="/documents" class="btn sm ghost"><Icon name="back" :size="14" /> Dokumente</router-link>
        </PageHeader>
        <div v-if="error" class="error-box">{{ error }}</div>
        <div v-if="notice" class="notice" @click="notice = ''">{{ notice }}</div>

        <template v-if="!edit">
            <section class="block">
                <div class="bh">
                    <h2>Vorlagen</h2>
                    <span class="grow" />
                    <button class="btn sm" @click="startNew(true)">Mit Beispiel starten</button>
                    <button class="btn primary sm" @click="startNew()"><Icon name="plus" :size="14" /> Neue Vorlage</button>
                </div>
                <table v-if="templates.length" class="table">
                    <thead>
                        <tr>
                            <th>Titel</th>
                            <th>Kategorie</th>
                            <th>Benötigt</th>
                            <th v-if="isAdmin">Fraktion</th>
                            <th style="width: 200px" />
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="(t, i) in templates" :key="t.id">
                            <td>
                                <span class="sw" :style="{ background: t.color }" /> <strong>{{ t.title }}</strong>
                                <div v-if="t.description" class="faint small">{{ t.description }}</div>
                            </td>
                            <td class="muted">{{ categories.find((c) => c.id === t.categoryId)?.name ?? '–' }}</td>
                            <td class="muted small">
                                <span v-if="t.requirements.citizens.min || t.requirements.citizens.max">{{ t.requirements.citizens.min }}–{{ t.requirements.citizens.max || '∞' }} Pers. </span>
                                <span v-if="t.requirements.vehicles.min || t.requirements.vehicles.max">{{ t.requirements.vehicles.min }}–{{ t.requirements.vehicles.max || '∞' }} Fzg. </span>
                                <span v-if="t.requirements.documents.min || t.requirements.documents.max">{{ t.requirements.documents.min }}–{{ t.requirements.documents.max || '∞' }} Dok.</span>
                            </td>
                            <td v-if="isAdmin" class="muted">{{ factionLabel(t.factionId) }}</td>
                            <td class="acts">
                                <button class="btn ghost sm" :disabled="i === 0" @click="move(t, -1)">↑</button>
                                <button class="btn ghost sm" :disabled="i === templates.length - 1" @click="move(t, 1)">↓</button>
                                <button class="btn sm" @click="startEdit(t)">Bearbeiten</button>
                                <button class="btn ghost sm" @click="deleteTemplate(t)"><Icon name="x" :size="13" /></button>
                            </td>
                        </tr>
                    </tbody>
                </table>
                <p v-else class="faint">Noch keine Vorlagen. „Mit Beispiel starten“ legt eine fertige Strafanzeige zum Anpassen an.</p>
            </section>

            <section class="block">
                <div class="bh"><h2>Kategorien</h2></div>
                <div class="cats">
                    <div v-for="c in categories" :key="c.id" class="cat">
                        <input v-model="c.color" type="color" class="color" @change="updateCategory(c)" />
                        <input v-model="c.name" class="input" maxlength="64" @change="updateCategory(c)" />
                        <input v-model="c.description" class="input" placeholder="Beschreibung" maxlength="255" @change="updateCategory(c)" />
                        <span class="faint small">{{ c.docs }} Dok.</span>
                        <button class="btn ghost sm" @click="deleteCategory(c)"><Icon name="x" :size="13" /></button>
                    </div>
                    <form class="cat" @submit.prevent="addCategory">
                        <input v-model="newCat.color" type="color" class="color" />
                        <input v-model="newCat.name" class="input" placeholder="Neue Kategorie" maxlength="64" />
                        <input v-model="newCat.description" class="input" placeholder="Beschreibung (optional)" maxlength="255" />
                        <span />
                        <button class="btn sm" :disabled="!newCat.name.trim()">Anlegen</button>
                    </form>
                </div>
            </section>
        </template>

        <!-- Vorlagen-Editor -->
        <template v-else>
            <div class="ed-head">
                <h2>{{ edit.id ? 'Vorlage bearbeiten' : 'Neue Vorlage' }}</h2>
                <span class="grow" />
                <button class="btn ghost" @click="edit = null">Abbrechen</button>
                <button class="btn primary" :disabled="!edit.title.trim()" @click="saveTemplate">Vorlage speichern</button>
            </div>
            <div class="grid">
                <label class="field"><span>Name der Vorlage</span><input v-model="edit.title" class="input" maxlength="120" placeholder="z. B. Strafanzeige" /></label>
                <label class="field"><span>Kurzbeschreibung</span><input v-model="edit.description" class="input" maxlength="255" /></label>
                <label class="field">
                    <span>Kategorie für neue Dokumente</span>
                    <select v-model="edit.categoryId" class="input">
                        <option :value="null">Keine</option>
                        <option v-for="c in categories" :key="c.id" :value="c.id">{{ c.name }}</option>
                    </select>
                </label>
                <label class="field"><span>Farbe</span><input v-model="edit.color" type="color" class="input color-in" /></label>
                <label v-if="isAdmin && !edit.id" class="field">
                    <span>Fraktion</span>
                    <select v-model="edit.factionId" class="input">
                        <option :value="null">Alle Fraktionen</option>
                        <option v-for="f in factions" :key="f.id" :value="f.id">{{ f.label }}</option>
                    </select>
                </label>
                <label v-if="rankOptions.length && edit.factionId != null" class="field">
                    <span>Nutzbar ab Rang</span>
                    <select v-model.number="edit.minGrade" class="input">
                        <option v-for="r in rankOptions" :key="r.grade" :value="r.grade">{{ r.label }}</option>
                    </select>
                </label>
                <label class="field"><span>Bearbeitungsstand zu Beginn</span><input v-model="edit.state" class="input" maxlength="48" placeholder="z. B. In Ermittlung" /></label>
                <label class="field">
                    <span>Automatisch schließen nach … Tagen ohne Änderung</span>
                    <input v-model.number="edit.autoCloseDays" type="number" min="1" max="365" class="input" placeholder="nie" />
                </label>
            </div>

            <h3>Was beim Erstellen ausgewählt wird</h3>
            <div class="reqs">
                <div v-for="(l, k) in { citizens: 'Personen', vehicles: 'Fahrzeuge', documents: 'Dokumente' }" :key="k" class="req">
                    <strong>{{ l }}</strong>
                    <label>mindestens <input v-model.number="edit.requirements[k].min" type="number" min="0" max="10" class="input num" /></label>
                    <label>höchstens <input v-model.number="edit.requirements[k].max" type="number" min="0" max="10" class="input num" /></label>
                    <span class="faint small">{{ edit.requirements[k].max === 0 && edit.requirements[k].min === 0 ? 'wird nicht abgefragt' : '' }}</span>
                </div>
            </div>

            <h3>Titel für neue Dokumente</h3>
            <input v-model="edit.contentTitle" class="input" maxlength="255" placeholder="z. B. Strafanzeige gegen {{citizen.name}} vom {{date}}" />
            <p v-if="preview?.title" class="faint small">Vorschau: {{ preview.title }}</p>

            <h3>Inhalt</h3>
            <p class="faint small">
                Über „{ } Variablen“ fügst du Platzhalter ein. Listen wie <code v-pre>{{#citizens}} … {{/citizens}}</code> wiederholen sich für jede gewählte Person. <code v-pre>{{#vehicle}} … {{/vehicle}}</code> erscheint
                nur, wenn ein Fahrzeug gewählt wurde. Die Vorschau zeigt Beispieldaten.
            </p>
            <MarkdownEditor v-model="edit.content" :vars="vars" :preview-html="preview ? renderMarkdown(preview.content) : undefined" />
            <div v-if="preview?.unknown.length" class="warnbox">Unbekannte oder fehlerhafte Platzhalter: {{ preview.unknown.join(', ') }}</div>

            <h3>Standard-Zugriff für erstellte Dokumente</h3>
            <div class="panel accbox">
                <AccessEditor :entries="edit.defaultAccess" autosave @change="(e) => edit && (edit.defaultAccess = e)" />
            </div>
        </template>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1320px;
}
.notice {
    margin-bottom: var(--s3);
    padding: 10px 14px;
    border-radius: var(--r-sm);
    background: var(--accent-soft);
    border: 1px solid var(--accent-line);
    font-size: 13px;
    cursor: pointer;
}
.block {
    margin-bottom: var(--s6);
}
.bh,
.ed-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: var(--s3);
}
.bh h2,
.ed-head h2 {
    margin: 0;
}
.grow {
    flex: 1;
}
.sw {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 2px;
    margin-right: 4px;
}
.small {
    font-size: 12.5px;
}
.acts {
    text-align: right;
    white-space: nowrap;
}
.cats {
    display: grid;
    gap: 6px;
    max-width: 900px;
}
.cat {
    display: grid;
    grid-template-columns: 36px 220px 1fr 70px auto;
    gap: 8px;
    align-items: center;
}
.color {
    width: 34px;
    height: 34px;
    padding: 2px;
    border: 1px solid var(--line-strong);
    border-radius: var(--r-sm);
    background: var(--surface);
    cursor: pointer;
}
.grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: var(--s4);
    margin-bottom: var(--s4);
}
.color-in {
    padding: 2px 4px;
}
h3 {
    margin: var(--s5) 0 var(--s2);
    font-size: 14px;
}
.reqs {
    display: grid;
    gap: 6px;
}
.req {
    display: grid;
    grid-template-columns: 110px 160px 160px 1fr;
    align-items: center;
    gap: 10px;
    font-size: 13px;
}
.req label {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--text-2);
}
.num {
    width: 64px;
}
.warnbox {
    margin-top: 8px;
    padding: 8px 12px;
    border-radius: var(--r-sm);
    background: color-mix(in oklab, var(--warn) 12%, transparent);
    border: 1px solid color-mix(in oklab, var(--warn) 35%, transparent);
    font-size: 13px;
}
.accbox {
    padding: var(--s4);
    max-width: 760px;
}
code {
    font-size: 12px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--surface-3);
}
</style>
