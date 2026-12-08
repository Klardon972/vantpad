<script setup lang="ts">
// KI-Assistent (nur Superuser): Auftrag an einen angebundenen KI-Dienst, Vorschlag prüfen und anlegen.
// Die KI legt nichts selbst an – erst „Anlegen“ übernimmt die ausgewählten Vorschläge über die normalen Schnittstellen.
import { computed, onMounted, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import { get, post, put } from '../lib/api';
import { renderMarkdown } from '../lib/markdown';
import { session } from '../lib/session';

interface Settings {
    enabled: boolean;
    provider: 'anthropic' | 'openai';
    baseUrl: string;
    model: string;
    hasKey: boolean;
    keyHint: string | null;
}
interface Action {
    type: 'category' | 'template' | 'wiki' | 'document';
    title?: string;
    name?: string;
    description?: string | null;
    category?: string | null;
    contentTitle?: string;
    content?: string;
    state?: string;
    color?: string;
}

const settings = ref<Settings | null>(null);
const form = ref({ enabled: false, provider: 'anthropic' as 'anthropic' | 'openai', baseUrl: '', model: '', apiKey: '' });
const showSettings = ref(false);
const factions = ref<{ id: number; label: string }[]>([]);
const factionId = ref<number | null>(null);
const prompt = ref('');
const plan = ref<{ summary: string; actions: Action[]; rejected: number } | null>(null);
const picked = ref<boolean[]>([]);
const open = ref<number | null>(0);
const results = ref<{ type: string; title: string; ok: boolean; link?: string; error?: string }[] | null>(null);
const busy = ref<'' | 'save' | 'test' | 'plan' | 'apply'>('');
const error = ref('');
const notice = ref('');

const allowed = computed(() => !!session.me?.account.superadmin);
const ready = computed(() => !!settings.value?.enabled && !!settings.value.model && (settings.value.provider === 'openai' || settings.value.hasKey));

const TYPE_LABEL: Record<Action['type'], string> = { category: 'Kategorie', template: 'Dokumentvorlage', wiki: 'Wiki-Seite', document: 'Dokument (Entwurf)' };
const EXAMPLES = [
    'Erstelle eine Dokumentvorlage für einen Verkehrsunfallbericht mit Beteiligten, Fahrzeugen, Unfallhergang, Sachschaden und Maßnahmen.',
    'Erstelle eine Vorlage für eine Ärztliche Bescheinigung (Arbeitsunfähigkeit) mit Patient, Diagnose-Kurzform und Zeitraum.',
    'Lege eine Wiki-Seite „Funkdisziplin“ mit den wichtigsten Funkregeln und Statuscodes an.',
    'Erstelle eine Kategorie „Ermittlungen“ und darin Vorlagen für Vernehmungsprotokoll und Durchsuchungsbericht.',
];
const MODEL_HINT: Record<string, string> = {
    anthropic: 'z. B. claude-sonnet-4-5',
    openai: 'z. B. gpt-4o-mini, oder der Modellname in Ollama/LM Studio',
};

async function load() {
    error.value = '';
    try {
        const s = await get<Settings>('/api/ai/settings');
        settings.value = s;
        form.value = { enabled: s.enabled, provider: s.provider, baseUrl: s.baseUrl, model: s.model, apiKey: '' };
        showSettings.value = !s.enabled || !s.model;
        factions.value = (await get<any[]>('/api/factions').catch(() => [])).map((f) => ({ id: f.id, label: f.label }));
        factionId.value = session.me?.faction?.id ?? null;
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(() => allowed.value && load());

async function saveSettings() {
    busy.value = 'save';
    error.value = notice.value = '';
    try {
        settings.value = await put<Settings>('/api/ai/settings', { ...form.value, apiKey: form.value.apiKey || undefined });
        form.value.apiKey = '';
        notice.value = 'Einstellungen gespeichert.';
        if (ready.value) showSettings.value = false;
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = '';
    }
}
async function testSettings() {
    busy.value = 'test';
    error.value = notice.value = '';
    try {
        const r = await post<{ reply: string }>('/api/ai/test', { ...form.value, apiKey: form.value.apiKey || undefined });
        notice.value = `Verbindung steht. Antwort der KI: „${r.reply}“`;
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = '';
    }
}

async function ask() {
    busy.value = 'plan';
    error.value = notice.value = '';
    results.value = null;
    plan.value = null;
    try {
        plan.value = await post('/api/ai/plan', { prompt: prompt.value, factionId: factionId.value });
        picked.value = plan.value!.actions.map(() => true);
        open.value = plan.value!.actions.findIndex((a) => a.type !== 'category');
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = '';
    }
}
async function apply() {
    if (!plan.value) return;
    busy.value = 'apply';
    error.value = '';
    try {
        const actions = plan.value.actions.filter((_, i) => picked.value[i]);
        results.value = (await post<{ results: any[] }>('/api/ai/apply', { actions, factionId: factionId.value })).results;
        if (results.value.every((r) => r.ok)) plan.value = null;
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = '';
    }
}
const titleOf = (a: Action) => a.title ?? a.name ?? '';
const pickedCount = computed(() => picked.value.filter(Boolean).length);
</script>

<template>
    <div class="page">
        <PageHeader sub="Beschreibe, was entstehen soll. Die KI macht einen Vorschlag, du prüfst ihn und legst ihn an.">
            <button v-if="allowed && settings" class="btn sm" :class="{ on: showSettings }" @click="showSettings = !showSettings">KI-Dienst einstellen</button>
        </PageHeader>

        <div v-if="!allowed" class="error-box">Der KI-Assistent ist nur im Superuser-Modus verfügbar.</div>
        <template v-else>
            <div v-if="error" class="error-box">{{ error }}</div>
            <div v-if="notice" class="notice">{{ notice }}</div>

            <!-- Einstellungen des KI-Dienstes -->
            <section v-if="showSettings && settings" class="panel">
                <h2>KI-Dienst</h2>
                <div class="grid">
                    <label class="field">
                        <span>Anbieter</span>
                        <select v-model="form.provider" class="input">
                            <option value="anthropic">Anthropic (Claude)</option>
                            <option value="openai">OpenAI-kompatibel (OpenAI, OpenRouter, Ollama, LM Studio …)</option>
                        </select>
                    </label>
                    <label class="field">
                        <span>Modell</span>
                        <input v-model.trim="form.model" class="input" :placeholder="MODEL_HINT[form.provider]" spellcheck="false" />
                    </label>
                    <label v-if="form.provider === 'openai'" class="field wide">
                        <span>Adresse der Schnittstelle</span>
                        <input v-model.trim="form.baseUrl" class="input" placeholder="https://api.openai.com/v1 oder http://127.0.0.1:11434/v1" spellcheck="false" />
                    </label>
                    <label class="field wide">
                        <span>API-Schlüssel <small v-if="settings.hasKey" class="faint">gespeichert ({{ settings.keyHint }}) – leer lassen, um ihn zu behalten</small></span>
                        <input v-model="form.apiKey" class="input" type="password" autocomplete="off" :placeholder="settings.hasKey ? '••••••••' : form.provider === 'openai' ? 'bei lokalen Diensten oft nicht nötig' : 'sk-ant-…'" />
                    </label>
                </div>
                <div class="row">
                    <label class="tog"><input v-model="form.enabled" type="checkbox" class="switch" /> Assistent eingeschaltet</label>
                    <span class="grow" />
                    <button class="btn sm" :disabled="!!busy || !form.model" @click="testSettings">{{ busy === 'test' ? 'Prüfe …' : 'Verbindung testen' }}</button>
                    <button class="btn primary sm" :disabled="!!busy" @click="saveSettings">{{ busy === 'save' ? 'Speichere …' : 'Speichern' }}</button>
                </div>
                <p class="faint small">Der Schlüssel wird nur auf dem VantPad-Server gespeichert und nie an Browser oder Tablet zurückgegeben. Anfragen an die KI stehen im Protokoll.</p>
            </section>

            <!-- Auftrag -->
            <section class="panel">
                <h2>Auftrag</h2>
                <textarea v-model="prompt" class="input prompt" rows="4" maxlength="4000" placeholder="z. B. Erstelle eine Vorlage für einen Einsatzbericht. Die Vorlage soll Einsatzort, beteiligte Personen, Ablauf und Maßnahmen beinhalten." :disabled="!ready" @keydown.ctrl.enter="ask" />
                <div class="examples">
                    <button v-for="ex in EXAMPLES" :key="ex" type="button" class="ex" :disabled="!ready" @click="prompt = ex">{{ ex.split('.')[0] }}</button>
                </div>
                <div class="row">
                    <label class="field inline">
                        <span>Für</span>
                        <select v-model="factionId" class="input sm">
                            <option :value="null">Alle Fraktionen</option>
                            <option v-for="f in factions" :key="f.id" :value="f.id">{{ f.label }}</option>
                        </select>
                    </label>
                    <span class="grow" />
                    <span v-if="!ready" class="faint small">Zuerst den KI-Dienst einstellen und einschalten.</span>
                    <button class="btn primary" :disabled="!ready || !!busy || prompt.trim().length < 3" @click="ask">{{ busy === 'plan' ? 'KI arbeitet …' : 'Vorschlag erstellen' }}</button>
                </div>
            </section>

            <!-- Vorschlag -->
            <section v-if="plan" class="panel">
                <div class="row">
                    <h2>Vorschlag</h2>
                    <span class="grow" />
                    <button class="btn sm" :disabled="!!busy" @click="ask">Neu erstellen</button>
                    <button class="btn primary sm" :disabled="!!busy || !pickedCount" @click="apply">{{ busy === 'apply' ? 'Lege an …' : `${pickedCount} anlegen` }}</button>
                </div>
                <p v-if="plan.summary" class="summary">{{ plan.summary }}</p>
                <p v-if="plan.rejected" class="faint small">{{ plan.rejected }} unbrauchbare Vorschläge der KI wurden verworfen.</p>
                <div v-for="(a, i) in plan.actions" :key="i" class="item" :class="{ off: !picked[i] }">
                    <div class="item-head">
                        <input v-model="picked[i]" type="checkbox" :aria-label="`${titleOf(a)} anlegen`" />
                        <span class="chip">{{ TYPE_LABEL[a.type] }}</span>
                        <input v-if="a.type === 'category'" v-model="a.name" class="input sm name" maxlength="64" />
                        <input v-else v-model="a.title" class="input sm name" maxlength="160" />
                        <span v-if="a.category" class="faint small">in {{ a.category }}</span>
                        <span class="grow" />
                        <button v-if="a.content" class="btn ghost sm" @click="open = open === i ? null : i">{{ open === i ? 'Zuklappen' : 'Inhalt' }}</button>
                    </div>
                    <div v-if="open === i && a.content" class="item-body">
                        <div v-if="a.contentTitle" class="faint small">Titel neuer Dokumente: <b>{{ a.contentTitle }}</b></div>
                        <div class="split">
                            <textarea v-model="a.content" class="input src" spellcheck="true" lang="de" />
                            <div class="prev paper-body" v-html="renderMarkdown(a.content)" />
                        </div>
                    </div>
                </div>
            </section>

            <!-- Ergebnis -->
            <section v-if="results" class="panel">
                <h2>Angelegt</h2>
                <div v-for="(r, i) in results" :key="i" class="res">
                    <span class="chip" :class="r.ok ? 'ok' : 'bad'">{{ r.ok ? 'Angelegt' : 'Fehler' }}</span>
                    <span>{{ TYPE_LABEL[r.type as Action['type']] }}: {{ r.title }}</span>
                    <span class="grow" />
                    <router-link v-if="r.ok && r.link" :to="r.link" class="btn ghost sm">Öffnen</router-link>
                    <span v-if="!r.ok" class="bad small">{{ r.error }}</span>
                </div>
            </section>
        </template>
    </div>
</template>

<style scoped>
.panel {
    display: grid;
    gap: var(--s3);
    padding: var(--s4);
    margin-bottom: var(--s4);
    border-radius: var(--r);
    border: 1px solid var(--line);
    background: var(--surface);
}
h2 {
    margin: 0;
    font-size: 14px;
}
.grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: var(--s3);
}
.wide {
    grid-column: 1 / -1;
}
.row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 10px;
}
.grow {
    flex: 1;
}
.small {
    font-size: 12.5px;
}
.tog {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
}
.inline {
    display: flex;
    align-items: center;
    gap: 8px;
}
.prompt {
    min-height: 96px;
    resize: vertical;
    font: inherit;
    line-height: 1.5;
    padding: 10px 12px;
    height: auto;
}
.examples {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}
.ex {
    height: 26px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px solid var(--line-strong);
    background: transparent;
    color: var(--text-2);
    font: 500 12px var(--font);
    cursor: pointer;
}
.ex:hover:not(:disabled) {
    color: var(--text);
    border-color: var(--accent-line);
}
.summary {
    margin: 0;
    color: var(--text-2);
    font-size: 13.5px;
}
.item {
    border: 1px solid var(--line);
    border-radius: 10px;
}
.item.off {
    opacity: 0.55;
}
.item-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
}
.name {
    flex: 1 1 220px;
    min-width: 0;
}
.item-body {
    display: grid;
    gap: 8px;
    padding: 0 10px 10px;
}
.split {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
}
.src {
    height: 320px;
    resize: vertical;
    padding: 10px;
    font: 12.5px/1.55 ui-monospace, 'Cascadia Mono', Consolas, monospace;
}
.prev {
    max-height: 320px;
    overflow: auto;
    padding: 10px 14px;
    border-radius: 8px;
    border: 1px solid var(--line);
    font-size: 14px;
    line-height: 1.6;
}
.res {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    font-size: 13px;
}
.bad {
    color: var(--bad);
}
.notice {
    padding: var(--s3) var(--s4);
    margin-bottom: var(--s3);
    border-radius: var(--r);
    border: 1px solid color-mix(in oklab, var(--ok) 35%, transparent);
    font-size: 13px;
}
@media (max-width: 760px) {
    .split {
        grid-template-columns: 1fr;
    }
}
</style>
