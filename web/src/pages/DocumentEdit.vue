<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import MarkdownEditor from '../components/MarkdownEditor.vue';
import { get, put } from '../lib/api';
import { ago } from '../lib/format';

const route = useRoute();
const router = useRouter();
const id = Number(route.params.id);
const d = ref<any>(null);
const categories = ref<any[]>([]);
const form = ref({ title: '', content: '', categoryId: null as number | null, state: '', draft: true, public: false });
const saved = ref('');
const error = ref('');
const busy = ref(false);
const savedAt = ref<Date | null>(null);
let autosave: number | undefined;

onMounted(async () => {
    try {
        [d.value, categories.value] = await Promise.all([get(`/api/documents/${id}`), get('/api/documents/categories')]);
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
onBeforeRouteLeave(() => !dirty.value || confirm('Ungespeicherte Änderungen verwerfen?'));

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
</script>

<template>
    <div class="page" @keydown="onKey">
        <router-link :to="`/documents/${id}`" class="btn ghost sm back"><Icon name="back" :size="14" /> Zum Dokument</router-link>
        <div v-if="error" class="error-box">{{ error }}</div>
        <template v-if="d && !d.noAccess && d.can?.edit">
            <input v-model="form.title" class="title" placeholder="Titel" maxlength="255" />
            <div class="meta">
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
            </div>
            <MarkdownEditor v-model="form.content" />
            <div class="foot">
                <span class="faint small">
                    <template v-if="dirty">Ungespeicherte Änderungen</template>
                    <template v-else-if="savedAt">Gespeichert {{ ago(savedAt) }}</template>
                    <template v-else>Strg+S speichert</template>
                    <template v-if="form.draft"> · Entwürfe werden automatisch gesichert</template>
                </span>
                <span class="grow" />
                <button class="btn" :disabled="busy" @click="save(true)">{{ form.draft ? 'Als Entwurf speichern' : 'Speichern' }}</button>
                <button v-if="form.draft" class="btn primary" :disabled="busy || !form.title.trim()" @click="publish">Veröffentlichen</button>
            </div>
        </template>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s5) var(--s6) var(--s7);
    max-width: 1320px;
}
.back {
    margin-bottom: var(--s4);
}
.title {
    width: 100%;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--text);
    font: 500 26px var(--display);
    letter-spacing: -0.01em;
    padding: 4px 0;
    margin-bottom: var(--s3);
    border-bottom: 1px solid var(--line);
}
.title:focus {
    border-bottom-color: var(--accent-line);
}
.meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s4);
    align-items: end;
    margin-bottom: var(--s4);
}
.meta .field {
    min-width: 220px;
}
.tog {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--text-2);
    height: 38px;
}
.foot {
    position: sticky;
    bottom: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: var(--s4);
    padding: 12px 0;
    background: linear-gradient(transparent, var(--bg) 30%);
}
.grow {
    flex: 1;
}
.small {
    font-size: 12.5px;
}
</style>
