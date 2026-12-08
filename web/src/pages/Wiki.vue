<script setup lang="ts">
import PaperToneToggle from '../components/PaperToneToggle.vue';
// Wiki: Seitenbaum je Fraktion links, Seite rechts (Markdown auf Papier), Versionen, Suche.
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import { del, get, post } from '../lib/api';
import { ask } from '../lib/dialog';
import { ago, dateTime } from '../lib/format';
import { renderMarkdown } from '../lib/markdown';
import { buildTree, resolveWikiLinks, wikiLinkId, type WikiNode } from '../lib/wiki';
import '../styles/paper.css';

const route = useRoute();
const router = useRouter();
const data = ref<any>(null);
const page = ref<any>(null);
const error = ref('');
const notice = ref('');
const factionId = ref<number | null>(null);
const collapsed = ref(new Set<number>());

const pageId = computed(() => (route.params.id ? Number(route.params.id) : null));

async function run(fn: () => Promise<unknown>, ok?: string) {
    error.value = '';
    notice.value = '';
    try {
        await fn();
        if (ok) notice.value = ok;
        return true;
    } catch (e: any) {
        error.value = e.message;
        return false;
    }
}

async function loadList() {
    data.value = await get('/api/wiki');
    if (factionId.value == null || !data.value.factions.some((f: any) => f.id === factionId.value))
        factionId.value = data.value.ownFaction ?? data.value.factions[0]?.id ?? null;
}

async function loadPage() {
    versions.value = null;
    preview.value = null;
    if (!pageId.value) {
        page.value = null;
        // Ohne Auswahl: Startseite der Fraktion öffnen
        const start = data.value?.pages.find((p: any) => p.factionId === factionId.value && p.startpage);
        if (start) router.replace(`/wiki/${start.id}`);
        return;
    }
    page.value = await get(`/api/wiki/pages/${pageId.value}`);
    factionId.value = page.value.factionId;
}

watch(
    pageId,
    async () => {
        await run(async () => {
            if (!data.value) await loadList();
            await loadPage();
        });
    },
    { immediate: true },
);

const factions = computed(() => data.value?.factions ?? []);
const tree = computed<WikiNode[]>(() => (data.value && factionId.value ? buildTree(data.value.pages, factionId.value) : []));
const ownSelected = computed(() => !!data.value && (factionId.value === data.value.ownFaction || data.value.ownFaction == null));
const canCreate = computed(() => !!data.value?.can.edit && ownSelected.value);

function toggle(id: number) {
    const s = new Set(collapsed.value);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    collapsed.value = s;
}
function pickFaction(id: number) {
    factionId.value = id;
    const start = data.value.pages.find((p: any) => p.factionId === id && p.startpage);
    router.push(start ? `/wiki/${start.id}` : '/wiki');
}

// Unterbaum der aktuellen Seite immer aufklappen
const openPath = computed(() => new Set<number>([...(page.value?.path ?? []).map((p: any) => p.id), page.value?.id].filter(Boolean)));
const rows = computed(() => {
    const out: WikiNode[] = [];
    const walk = (list: WikiNode[]) => {
        for (const n of list) {
            out.push(n);
            if (n.children.length && (!collapsed.value.has(n.id) || openPath.value.has(n.id))) walk(n.children);
        }
    };
    walk(tree.value);
    return out;
});

const html = computed(() => (page.value ? renderMarkdown(resolveWikiLinks(page.value.content, data.value?.pages ?? [])) : ''));

/** Interne Wiki-Links im Tablet öffnen statt in neuem Fenster */
function onContentClick(e: MouseEvent) {
    const a = (e.target as HTMLElement).closest('a');
    const id = wikiLinkId(a?.getAttribute('href') ?? null);
    if (id) {
        e.preventDefault();
        router.push(`/wiki/${id}`);
    }
}

// ---- Suche
const q = ref('');
const hits = ref<any[] | null>(null);
let timer: number | undefined;
watch(q, (v) => {
    clearTimeout(timer);
    if (v.trim().length < 2) {
        hits.value = null;
        return;
    }
    timer = window.setTimeout(() => run(async () => (hits.value = await get(`/api/wiki/search?q=${encodeURIComponent(v.trim())}`))), 250);
});
function openHit(id: number) {
    q.value = '';
    router.push(`/wiki/${id}`);
}

// ---- Neue Seite
function newPage(parentId?: number) {
    const query: Record<string, string> = {};
    if (parentId) query.parent = String(parentId);
    if (data.value?.ownFaction == null && factionId.value) query.faction = String(factionId.value);
    router.push({ path: '/wiki/new', query });
}

// ---- Versionen
const versions = ref<any[] | null>(null);
const preview = ref<any>(null);
async function showVersions() {
    if (versions.value) {
        versions.value = null;
        preview.value = null;
        return;
    }
    await run(async () => (versions.value = await get(`/api/wiki/pages/${page.value.id}/versions`)));
}
async function showVersion(v: any) {
    await run(async () => (preview.value = await get(`/api/wiki/pages/${page.value.id}/versions/${v.id}`)));
}
async function restore(v: any) {
    if (!(await ask(`Version vom ${dateTime(v.createdAt)} wiederherstellen? Der aktuelle Stand bleibt als Version erhalten.`, { confirmLabel: 'Wiederherstellen' }))) return;
    await run(async () => {
        await post(`/api/wiki/pages/${page.value.id}/versions/${v.id}/restore`);
        await loadList();
        await loadPage();
    }, 'Version wiederhergestellt.');
}
async function remove() {
    if (!(await ask(`Seite „${page.value.title}“ löschen? Unterseiten rücken eine Ebene nach oben.`))) return;
    await run(async () => {
        await del(`/api/wiki/pages/${page.value.id}`);
        await loadList();
        router.push('/wiki');
    });
}
</script>

<template>
    <div class="page wiki">
        <aside class="nav panel">
            <div v-if="factions.length > 1" class="facs">
                <button v-for="f in factions" :key="f.id" class="fac" :class="{ on: f.id === factionId }" :title="f.label" @click="pickFaction(f.id)">
                    <span class="fdot" :style="{ background: f.color }" />{{ f.short || f.label }}
                </button>
            </div>
            <div class="search">
                <Icon name="search" :size="15" />
                <input v-model="q" class="input" placeholder="Wiki durchsuchen …" />
            </div>
            <div v-if="hits" class="hits">
                <p v-if="!hits.length" class="faint small pad">Keine Treffer.</p>
                <button v-for="h in hits" :key="h.id" class="hit" @click="openHit(h.id)">
                    <b>{{ h.title }}</b>
                    <span class="faint small">{{ h.snippet }}</span>
                </button>
            </div>
            <template v-else>
                <div class="tree">
                    <p v-if="data && !rows.length" class="faint small pad">Noch keine Seiten.</p>
                    <div v-for="n in rows" :key="n.id" class="row" :class="{ on: n.id === pageId }" :style="{ paddingLeft: `${6 + n.depth * 14}px` }">
                        <button v-if="n.children.length" class="tw" :class="{ open: !collapsed.has(n.id) || openPath.has(n.id) }" @click="toggle(n.id)"><Icon name="chevron" :size="12" /></button>
                        <span v-else class="tw" />
                        <router-link :to="`/wiki/${n.id}`" class="lnk">
                            <span class="t">{{ n.title }}</span>
                            <span v-if="n.startpage" class="badge" title="Startseite">Start</span>
                            <span v-if="n.draft" class="badge warn">Entwurf</span>
                            <span v-if="n.minGrade != null" class="badge" :title="`ab Rang ${n.minGrade}`">ab {{ n.minGrade }}</span>
                            <span v-if="n.public && ownSelected" class="badge" title="Für alle Fraktionen sichtbar">öff.</span>
                        </router-link>
                    </div>
                </div>
                <button v-if="canCreate" class="btn sm new" @click="newPage()"><Icon name="plus" :size="14" /> Neue Seite</button>
            </template>
        </aside>

        <main class="main">
            <div v-if="error" class="error-box">{{ error }}</div>
            <div v-if="notice" class="notice">{{ notice }}</div>

            <template v-if="page">
                <div class="bar">
                    <nav class="crumbs small">
                        <span class="faint">{{ page.faction?.label }}</span>
                        <template v-for="p in page.path" :key="p.id">
                            <span class="faint">/</span><router-link :to="`/wiki/${p.id}`">{{ p.title }}</router-link>
                        </template>
                    </nav>
                    <span class="grow" />
                    <button class="btn sm ghost" :class="{ act: versions }" @click="showVersions">Verlauf ({{ page.versions }})</button>
                    <button v-if="page.can.edit" class="btn sm ghost" @click="newPage(page.id)"><Icon name="plus" :size="14" /> Unterseite</button>
                    <button v-if="page.can.manage" class="btn sm ghost danger" @click="remove">Löschen</button>
                    <router-link v-if="page.can.edit" :to="`/wiki/${page.id}/edit`" class="btn sm primary">Bearbeiten</router-link>
                </div>

                <div class="content-wrap" :class="{ split: versions }">
                    <div class="desk">
                        <PaperToneToggle class="desk-tone" />
                        <article class="sheet wsheet">
                            <div class="sheet-pad">
                                <div class="meta small">
                                    <span v-if="page.startpage" class="chip accent">Startseite</span>
                                    <span v-if="page.draft" class="chip warn">Entwurf</span>
                                    <span v-if="page.public" class="chip">Für alle Fraktionen</span>
                                    <span v-if="page.minGrade != null" class="chip">ab Rang {{ page.minGrade }}</span>
                                </div>
                                <h1 class="doc-title">{{ preview ? preview.title : page.title }}</h1>
                                <p v-if="!preview && page.description" class="doc-state">{{ page.description }}</p>
                                <p v-if="preview" class="doc-state">Version vom {{ dateTime(preview.createdAt) }} · {{ preview.authorName }}</p>
                            </div>
                            <div class="sheet-pad">
                                <!-- eslint-disable-next-line vue/no-v-html -->
                                <div class="paper-body paper-read" @click="onContentClick" v-html="preview ? renderMarkdown(resolveWikiLinks(preview.content, data?.pages ?? [])) : html" />
                                <p v-if="!preview && !page.content.trim()" class="empty">Diese Seite ist noch leer.</p>
                            </div>
                            <div v-if="!preview && page.children.length" class="sheet-pad kids">
                                <div class="kh">Unterseiten</div>
                                <router-link v-for="c in page.children" :key="c.id" :to="`/wiki/${c.id}`" class="kid">
                                    <b>{{ c.title }}</b>
                                    <span v-if="c.description">{{ c.description }}</span>
                                </router-link>
                            </div>
                            <footer class="sheet-pad foot">Zuletzt geändert {{ ago(page.updatedAt) }} von {{ page.updatedByName || page.creatorName }} · angelegt von {{ page.creatorName }}</footer>
                        </article>
                    </div>

                    <aside v-if="versions" class="versions panel">
                        <div class="vh">
                            <h3>Versionen</h3>
                            <button v-if="preview" class="btn sm ghost" @click="preview = null">Aktuell zeigen</button>
                        </div>
                        <div v-for="(v, i) in versions" :key="v.id" class="ver" :class="{ on: preview?.id === v.id }">
                            <button class="vbtn" @click="i === 0 ? (preview = null) : showVersion(v)">
                                <b>{{ dateTime(v.createdAt) }}</b>
                                <span class="faint small">{{ v.authorName }}<template v-if="v.note"> · {{ v.note }}</template></span>
                                <span v-if="i === 0" class="chip ok">aktuell</span>
                            </button>
                            <button v-if="i > 0 && page.can.edit" class="btn sm" @click="restore(v)">Wiederherstellen</button>
                        </div>
                    </aside>
                </div>
            </template>

            <div v-else-if="data" class="empty-state panel">
                <Icon name="documents" :size="28" />
                <h2>{{ rows.length ? 'Seite wählen' : 'Das Wiki ist noch leer' }}</h2>
                <p class="muted">
                    {{ rows.length ? 'Wähle links eine Seite. Die Leitung kann eine Seite als Startseite festlegen.' : 'Hier entstehen Dienstanweisungen, Handbücher und Leitfäden deiner Fraktion.' }}
                </p>
                <button v-if="canCreate" class="btn primary" @click="newPage()"><Icon name="plus" :size="14" /> Erste Seite anlegen</button>
            </div>
        </main>
    </div>
</template>

<style scoped>
.wiki {
    display: grid;
    grid-template-columns: 250px minmax(0, 1fr);
    gap: var(--s4);
    align-items: start;
    max-width: 1400px;
    padding: var(--s4) var(--s5) var(--s7);
}
.nav {
    position: sticky;
    top: var(--s4);
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
    max-height: calc(100vh - 120px);
}
.facs {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}
.fac {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 9px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--text-2);
    font: 550 12px var(--font);
    cursor: pointer;
}
.fac.on {
    background: var(--accent-soft);
    border-color: var(--accent-line);
    color: var(--text);
}
.fdot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
}
.search {
    position: relative;
}
.search :deep(svg) {
    position: absolute;
    left: 10px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--text-3);
}
.search .input {
    padding-left: 32px;
    height: 34px;
}
.tree,
.hits {
    overflow: auto;
    display: grid;
    gap: 1px;
    align-content: start;
    min-height: 0;
}
.row {
    display: flex;
    align-items: center;
    gap: 2px;
    border-radius: 7px;
}
.row:hover {
    background: var(--surface-2);
}
.row.on {
    background: var(--accent-soft);
    box-shadow: inset 2px 0 0 var(--accent);
}
.tw {
    width: 18px;
    height: 18px;
    flex: none;
    display: grid;
    place-items: center;
    border: 0;
    background: transparent;
    color: var(--text-3);
    cursor: pointer;
    padding: 0;
}
.tw :deep(svg) {
    transition: transform 0.15s;
}
.tw.open :deep(svg) {
    transform: rotate(90deg);
}
.lnk {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 6px 6px 6px 2px;
    color: var(--text);
    text-decoration: none;
    font-size: 13px;
}
.lnk .t {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.badge {
    flex: none;
    font-size: 10.5px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--surface-3);
    color: var(--text-3);
}
.badge.warn {
    color: var(--warn);
}
.hit {
    display: grid;
    gap: 2px;
    text-align: left;
    padding: 8px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text);
    font: 13px var(--font);
    cursor: pointer;
}
.hit:hover {
    background: var(--surface-2);
}
.hit .small {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}
.new {
    margin-top: 4px;
}
.pad {
    padding: 6px;
    margin: 0;
}
.small {
    font-size: 12.5px;
}
.main {
    min-width: 0;
    display: grid;
    gap: 10px;
}
.notice {
    padding: 8px 12px;
    border-radius: var(--r);
    background: color-mix(in oklab, var(--ok) 12%, transparent);
    font-size: 13px;
}
.bar {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
}
.crumbs {
    display: flex;
    gap: 6px;
    align-items: center;
    min-width: 0;
}
.crumbs a {
    color: var(--text-2);
}
.grow {
    flex: 1;
}
.btn.act {
    background: var(--surface-2);
    color: var(--text);
}
.content-wrap {
    display: grid;
    gap: var(--s4);
    align-items: start;
}
.content-wrap.split {
    grid-template-columns: minmax(0, 1fr) 280px;
}
.wsheet {
    min-height: 0;
}
.meta {
    display: flex;
    gap: 6px;
    padding-top: 26px;
    min-height: 26px;
}
.meta:empty {
    padding-top: 6px;
}
.meta .chip {
    color-scheme: light;
    background: var(--paper-code);
    color: var(--ink-2);
}
.doc-title {
    margin-top: 12px;
}
.empty {
    color: var(--ink-3);
    font: italic 15px var(--serif);
}
.kids {
    display: grid;
    gap: 6px;
    padding-bottom: 20px;
}
.kh {
    font: 600 12px var(--font);
    color: var(--ink-3);
    border-top: 1px solid var(--ink-line);
    padding-top: 14px;
}
.kid {
    display: grid;
    gap: 2px;
    padding: 8px 12px;
    border: 1px solid var(--ink-line);
    border-radius: 6px;
    color: var(--ink);
    text-decoration: none;
    font: 14px var(--serif);
}
.kid:hover {
    background: var(--paper-th);
}
.kid span {
    color: var(--ink-2);
    font-size: 13px;
}
.foot {
    padding-top: 12px;
    padding-bottom: 20px;
    border-top: 1px solid var(--ink-line);
    color: var(--ink-3);
    font: 12px var(--font);
}
.versions {
    position: sticky;
    top: var(--s4);
    padding: 12px;
    display: grid;
    gap: 6px;
    max-height: calc(100vh - 140px);
    overflow: auto;
}
.vh {
    display: flex;
    align-items: center;
    justify-content: space-between;
}
.vh h3 {
    margin: 0;
}
.ver {
    display: grid;
    gap: 6px;
    padding: 6px;
    border-radius: 8px;
}
.ver.on {
    background: var(--accent-soft);
}
.vbtn {
    display: grid;
    gap: 2px;
    text-align: left;
    border: 0;
    background: transparent;
    color: var(--text);
    font: 13px var(--font);
    cursor: pointer;
    padding: 0;
}
.vbtn .chip {
    justify-self: start;
}
.empty-state {
    display: grid;
    justify-items: center;
    gap: 10px;
    padding: 56px 24px;
    text-align: center;
    color: var(--text-2);
}
.empty-state h2 {
    margin: 0;
    color: var(--text);
}
.empty-state p {
    margin: 0;
    max-width: 52ch;
}
@media (max-width: 1100px) {
    .wiki {
        grid-template-columns: 220px minmax(0, 1fr);
        padding: var(--s3) var(--s4) var(--s6);
    }
    .content-wrap.split {
        grid-template-columns: 1fr;
    }
    .versions {
        position: static;
        order: -1;
        max-height: 260px;
    }
}
@media (max-width: 759px) {
    .wiki {
        grid-template-columns: minmax(0, 1fr);
        padding: var(--s3);
    }
}
</style>
