<script setup lang="ts">
// Wiki-Seite anlegen/bearbeiten: Papier-Editor wie bei Dokumenten, Angaben (Ort im Baum, Zugriff) rechts.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import PaperEditor from '../components/PaperEditor.vue';
import { get, post, put } from '../lib/api';
import { ask } from '../lib/dialog';
import { buildTree, flatten } from '../lib/wiki';
import '../styles/paper.css';

const route = useRoute();
const router = useRouter();
const id = computed(() => (route.params.id ? Number(route.params.id) : null));
const list = ref<any>(null);
const page = ref<any>(null);
const error = ref('');
const busy = ref(false);
const form = ref({ title: '', description: '', content: '', parentId: null as number | null, public: false, minGrade: null as number | null, startpage: false, draft: false, note: '' });
let initial = '';
const dirty = computed(() => JSON.stringify(form.value) !== initial);
const editorRef = ref<InstanceType<typeof PaperEditor> | null>(null);

const factionId = computed(() => page.value?.factionId ?? (route.query.faction ? Number(route.query.faction) : list.value?.ownFaction));
const manage = computed(() => (page.value ? !!page.value.can.manage : !!list.value?.can.manage));
// Mögliche Elternseiten: gleiche Fraktion, nicht die Seite selbst oder darunter
const parents = computed(() => {
    if (!list.value || !factionId.value) return [];
    const all = flatten(buildTree(list.value.pages, factionId.value));
    if (!id.value) return all;
    const banned = new Set<number>([id.value]);
    for (const n of all) if (n.parentId && banned.has(n.parentId)) banned.add(n.id);
    return all.filter((n) => !banned.has(n.id));
});

onMounted(async () => {
    try {
        list.value = await get('/api/wiki');
        if (id.value) {
            page.value = await get(`/api/wiki/pages/${id.value}`);
            if (!page.value.can.edit) throw new Error('Du darfst diese Seite nicht bearbeiten.');
            const p = page.value;
            form.value = { title: p.title, description: p.description ?? '', content: p.content, parentId: p.parentId, public: p.public, minGrade: p.minGrade, startpage: p.startpage, draft: p.draft, note: '' };
        } else {
            if (!list.value.can.edit) throw new Error('Du darfst im Wiki keine Seiten anlegen.');
            form.value.parentId = route.query.parent ? Number(route.query.parent) : null;
        }
        initial = JSON.stringify(form.value);
    } catch (e: any) {
        error.value = e.message;
    }
});

async function save() {
    if (!form.value.title.trim()) {
        error.value = 'Bitte einen Titel angeben.';
        return;
    }
    busy.value = true;
    error.value = '';
    try {
        const body: Record<string, unknown> = {
            title: form.value.title,
            description: form.value.description || null,
            content: form.value.content,
            parentId: form.value.parentId,
            draft: form.value.draft,
            note: form.value.note || null,
        };
        if (manage.value) Object.assign(body, { public: form.value.public, minGrade: form.value.minGrade, startpage: form.value.startpage });
        let target = id.value;
        if (id.value) await put(`/api/wiki/pages/${id.value}`, body);
        else target = (await post<{ id: number }>('/api/wiki/pages', { ...body, faction: route.query.faction ? Number(route.query.faction) : undefined })).id;
        initial = JSON.stringify(form.value);
        router.push(`/wiki/${target}`);
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = false;
    }
}

function onKey(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        save();
    }
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
onBeforeRouteLeave(async () => {
    if (dirty.value && !busy.value) return await ask('Ungespeicherte Änderungen verwerfen?', { confirmLabel: 'Verwerfen', danger: true });
    return true;
});

// [[Seitentitel]] einfügen
const showLinks = ref(false);
const linkQ = ref('');
const linkHits = computed(() => {
    const q = linkQ.value.trim().toLowerCase();
    return (list.value?.pages ?? []).filter((p: any) => p.id !== id.value && (!q || p.title.toLowerCase().includes(q))).slice(0, 12);
});
function insertLink(p: any) {
    editorRef.value?.insert(`[${p.title}](/wiki/${p.id})`);
    showLinks.value = false;
    linkQ.value = '';
}
</script>

<template>
    <div class="page wedit">
        <div class="topline">
            <router-link :to="id ? `/wiki/${id}` : '/wiki'" class="btn ghost sm"><Icon name="back" :size="14" /> {{ id ? 'Zur Seite' : 'Zum Wiki' }}</router-link>
            <span class="grow" />
            <span class="faint small">{{ dirty ? 'Ungespeicherte Änderungen' : 'Strg+S speichert' }}</span>
            <button class="btn primary sm" :disabled="busy || !form.title.trim()" @click="save">{{ id ? 'Speichern' : 'Seite anlegen' }}</button>
        </div>
        <div v-if="error" class="error-box">{{ error }}</div>

        <div v-if="list && (!id || page)" class="layout">
            <div class="work">
                <div id="paper-tools" class="paper-tools" />
                <div class="desk">
                    <article class="sheet">
                        <div class="sheet-pad">
                            <textarea v-model="form.title" class="doc-title" placeholder="Titel der Seite" maxlength="160" rows="1" @keydown.enter.prevent />
                            <input v-model="form.description" class="desc" placeholder="Kurzbeschreibung (optional)" maxlength="255" />
                        </div>
                        <div class="sheet-pad grow-pad">
                            <PaperEditor ref="editorRef" v-model="form.content" placeholder="Inhalt der Seite … Überschriften, Listen und Tabellen über die Leiste oben.">
                                <template #insert>
                                    <span class="sep" />
                                    <div class="linkwrap">
                                        <button type="button" title="Verweis auf eine andere Wiki-Seite" :class="{ on: showLinks }" @click="showLinks = !showLinks">↗ Seite verlinken</button>
                                        <div v-if="showLinks" class="linkpop">
                                            <input v-model="linkQ" class="input" placeholder="Seite suchen …" />
                                            <button v-for="p in linkHits" :key="p.id" type="button" class="lp" @click="insertLink(p)">{{ p.title }}</button>
                                            <p v-if="!linkHits.length" class="faint small">Keine Seite gefunden.</p>
                                            <p class="faint small">Tipp: [[Seitentitel]] im Quelltext verlinkt ebenfalls.</p>
                                        </div>
                                    </div>
                                </template>
                            </PaperEditor>
                        </div>
                    </article>
                </div>
            </div>

            <aside class="side">
                <h3>Angaben</h3>
                <label class="field">
                    <span>Übergeordnete Seite</span>
                    <select v-model="form.parentId" class="input">
                        <option :value="null">– oberste Ebene –</option>
                        <option v-for="p in parents" :key="p.id" :value="p.id">{{ '  '.repeat(p.depth) }}{{ p.title }}</option>
                    </select>
                </label>
                <label class="tog"><input v-model="form.draft" type="checkbox" class="switch" /> Entwurf (nur für Bearbeiter)</label>
                <template v-if="manage">
                    <label class="tog"><input v-model="form.startpage" type="checkbox" class="switch" /> Startseite der Fraktion</label>
                    <label class="tog"><input v-model="form.public" type="checkbox" class="switch" /> Für alle Fraktionen lesbar</label>
                    <label class="field">
                        <span>Lesbar ab Rang</span>
                        <input
                            :value="form.minGrade ?? ''"
                            type="number"
                            min="0"
                            class="input"
                            placeholder="alle Ränge"
                            @input="form.minGrade = ($event.target as HTMLInputElement).value === '' ? null : Number(($event.target as HTMLInputElement).value)"
                        />
                    </label>
                </template>
                <p v-else class="faint small">Zugriff und Startseite legt die Wiki-Verwaltung fest.</p>
                <label v-if="id" class="field">
                    <span>Änderungsnotiz</span>
                    <input v-model="form.note" class="input" maxlength="255" placeholder="z. B. Funkkanäle aktualisiert" />
                </label>
                <p class="faint small">Jede Speicherung legt eine Version an, die sich im Verlauf wiederherstellen lässt.</p>
            </aside>
        </div>
    </div>
</template>

<style scoped>
.wedit {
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
    .side p {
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
.sheet {
    min-height: min(100cqw, 900px);
}
.grow-pad {
    flex: 1;
    display: flex;
    flex-direction: column;
}
.desc {
    width: 100%;
    margin-bottom: 8px;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--ink-2);
    font: italic 400 15px var(--serif);
}
.desc::placeholder {
    color: var(--ink-3);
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
}
.side p {
    margin: 0;
}
.tog {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--text-2);
}
.linkwrap {
    position: relative;
}
.linkpop {
    position: absolute;
    top: 36px;
    left: 0;
    z-index: 10;
    width: 300px;
    padding: 10px;
    display: grid;
    gap: 4px;
    border-radius: 10px;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    box-shadow: var(--shadow);
}
.linkpop .input {
    height: 32px;
    margin-bottom: 4px;
}
.linkpop .lp {
    justify-content: flex-start !important;
    text-align: left;
    color: var(--text) !important;
}
.linkpop p {
    margin: 2px 0 0;
}
</style>
