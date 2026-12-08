<script setup lang="ts">
import { copyText } from '../lib/clipboard';
import { ask } from '../lib/dialog';
// Gesetzbuch: Gesetze lesen, durchsuchen und (mit Recht) bearbeiten. Rechner unter /laws/calculator.
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageHeader from '../components/PageHeader.vue';
import { del, get, post, put } from '../lib/api';
import { TAG_LABELS, TAG_TONE, lawLines, variantSummary } from '../lib/laws';

const route = useRoute();
const router = useRouter();

const books = ref<any[]>([]);
const can = ref<any>({});
const book = ref<any>(null);
const laws = ref<any[]>([]);
const error = ref('');
const notice = ref('');
const filter = ref('');
const selected = ref<number | null>(null);

async function act(fn: () => Promise<unknown>, msg?: string) {
    try {
        await fn();
        if (msg) notice.value = msg;
        error.value = '';
        return true;
    } catch (e: any) {
        error.value = e.message;
        return false;
    }
}

async function loadBooks() {
    const r = await get('/api/laws/books');
    books.value = r.books;
    can.value = r.can;
}
async function openBook(slug: string, lawId?: number) {
    await act(async () => {
        const r = await get(`/api/laws/books/${slug}`);
        book.value = r.book;
        laws.value = r.laws;
        filter.value = '';
        selected.value = lawId ?? null;
        if (lawId) setTimeout(() => document.getElementById(`law-${lawId}`)?.scrollIntoView({ block: 'start' }), 50);
    });
}
watch(
    () => route.params.slug,
    (s) => {
        if (s) openBook(String(s), route.query.law ? Number(route.query.law) : undefined);
        else book.value = null;
    },
);
onMounted(async () => {
    await act(loadBooks);
    if (route.params.slug) await openBook(String(route.params.slug), route.query.law ? Number(route.query.law) : undefined);
});

// Gruppierung nach Abschnitten, Filter innerhalb des Gesetzes
const groups = computed(() => {
    const q = filter.value.trim().toLowerCase().replace(/^§\s*/, '');
    const out: { part: string | null; chapter: string | null; items: any[] }[] = [];
    for (const l of laws.value) {
        if (q && !`${l.num} ${l.title} ${l.text} ${l.penalty ?? ''}`.toLowerCase().includes(q)) continue;
        const last = out[out.length - 1];
        if (last && last.chapter === l.chapter && last.part === l.part) last.items.push(l);
        else out.push({ part: l.part, chapter: l.chapter, items: [l] });
    }
    return out;
});
const lawCount = computed(() => groups.value.reduce((n, g) => n + g.items.length, 0));

// ---------------------------------------------------------------- Suche über alle Gesetze
const q = ref('');
const hits = ref<any[]>([]);
let timer: number | undefined;
watch(q, (v) => {
    clearTimeout(timer);
    if (!v.trim()) {
        hits.value = [];
        return;
    }
    timer = window.setTimeout(() => act(async () => (hits.value = await get(`/api/laws/search?q=${encodeURIComponent(v.trim())}`))), 250);
});
function goTo(h: any) {
    q.value = '';
    router.push({ path: `/laws/${h.book.slug}`, query: { law: h.id } });
}
function cite(l: any) {
    copyText(`§ ${l.num} ${book.value.short} – ${l.title}`);
    notice.value = 'Zitat kopiert.';
}

// ---------------------------------------------------------------- Bearbeiten
const editOpen = ref(false);
const form = reactive<any>({});
const preview = ref<any[]>([]);
function openEdit(l?: any, after?: any) {
    Object.assign(
        form,
        l
            ? { id: l.id, part: l.part ?? '', chapter: l.chapter ?? '', num: l.num, title: l.title, tags: [...l.tags], text: l.text, penalty: l.penalty ?? '', consequences: l.consequences ?? '', note: l.note ?? '', afterId: null }
            : { id: null, part: after?.part ?? '', chapter: after?.chapter ?? '', num: '', title: '', tags: [], text: '', penalty: '', consequences: '', note: '', afterId: after?.id ?? null },
    );
    preview.value = l?.variants ?? [];
    editOpen.value = true;
}
let pt: number | undefined;
watch(
    () => [form.penalty, form.tags?.join(',')],
    () => {
        if (!editOpen.value) return;
        clearTimeout(pt);
        pt = window.setTimeout(async () => {
            try {
                preview.value = (await post('/api/laws/parse', { penalty: form.penalty || null, tags: form.tags })).variants;
            } catch {
                preview.value = [];
            }
        }, 300);
    },
);
async function saveLaw() {
    const body = { bookId: book.value.id, part: form.part || null, chapter: form.chapter || null, num: form.num, title: form.title, tags: form.tags, text: form.text, penalty: form.penalty || null, consequences: form.consequences || null, note: form.note || null, afterId: form.afterId };
    let id = form.id;
    const ok = await act(async () => {
        if (form.id) await put(`/api/laws/${form.id}`, body);
        else id = (await post('/api/laws', body)).id;
    }, 'Vorschrift gespeichert.');
    if (!ok) return;
    editOpen.value = false;
    await openBook(book.value.slug, id);
    await loadBooks();
}
async function removeLaw(l: any) {
    if (!(await ask(`§ ${l.num} ${l.title} löschen?`))) return;
    if (await act(() => del(`/api/laws/${l.id}`), 'Vorschrift gelöscht.')) {
        await openBook(book.value.slug);
        await loadBooks();
    }
}

const bookOpen = ref(false);
const bookForm = reactive<any>({});
function openBookEdit(b?: any) {
    Object.assign(bookForm, b ? { id: b.id, short: b.short, title: b.title, subtitle: b.subtitle ?? '', description: b.description ?? '', category: b.category, authority: b.authority ?? '', version: b.version ?? '' } : { id: null, short: '', title: '', subtitle: '', description: '', category: 'gesetz', authority: '', version: '' });
    bookOpen.value = true;
}
async function saveBook() {
    const body = { short: bookForm.short, title: bookForm.title, subtitle: bookForm.subtitle || null, description: bookForm.description || null, category: bookForm.category, authority: bookForm.authority || null, version: bookForm.version || null };
    let slug = book.value?.slug;
    const ok = await act(async () => {
        if (bookForm.id) await put(`/api/laws/books/${bookForm.id}`, body);
        else slug = (await post('/api/laws/books', body)).slug;
    }, 'Gesetzbuch gespeichert.');
    if (!ok) return;
    bookOpen.value = false;
    await loadBooks();
    if (!slug) return;
    // Gleiche Adresse löst den Watcher nicht aus → direkt laden
    if (route.params.slug === slug) await openBook(slug);
    else await router.push(`/laws/${slug}`);
}
async function removeBook() {
    if (!(await ask(`Gesetzbuch „${book.value.title}“ mit allen Vorschriften löschen?`))) return;
    if (await act(() => del(`/api/laws/books/${book.value.id}`), 'Gesetzbuch gelöscht.')) {
        await loadBooks();
        router.push('/laws');
    }
}
const byCat = (c: string) => books.value.filter((b) => b.category === c);

// ---------------------------------------------------------------- Abgleich mit der Gesetz-Website
const syncOpen = ref(false);
const syncForm = reactive<any>({ enabled: true, url: '', intervalHours: 6 });
const syncLast = ref<any>(null);
const syncing = ref(false);
async function openSync() {
    await act(async () => {
        const r = await get('/api/laws/sync');
        Object.assign(syncForm, r.settings);
        syncLast.value = r.last;
        syncOpen.value = true;
    });
}
async function saveSync() {
    await act(() => put('/api/laws/sync', { enabled: syncForm.enabled, url: syncForm.url, intervalHours: Number(syncForm.intervalHours) }), 'Einstellungen gespeichert.');
}
async function syncNow() {
    syncing.value = true;
    try {
        await put('/api/laws/sync', { enabled: syncForm.enabled, url: syncForm.url, intervalHours: Number(syncForm.intervalHours) });
        const r = await post('/api/laws/sync', {});
        syncLast.value = r;
        error.value = '';
        await loadBooks();
        if (book.value) await openBook(book.value.slug);
    } catch (e: any) {
        error.value = e.message;
        syncLast.value = (await get('/api/laws/sync').catch(() => ({ last: null }))).last;
    } finally {
        syncing.value = false;
    }
}
const kindLabel: Record<string, string> = { added: 'neu', updated: 'geändert', removed: 'entfernt' };
const fmtTime = (s: string) => new Date(s).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
</script>

<template>
    <div class="page">
        <PageHeader :sub="book ? `${book.title} (${book.short})${book.version ? ' · ' + book.version : ''}` : 'Gesetze und Verordnungen'">
            <div class="search">
                <input v-model="q" class="input" placeholder="Suche: § 223 StGB, Diebstahl, Geschwindigkeit …" />
                <div v-if="hits.length" class="drop panel">
                    <button v-for="h in hits" :key="h.id" class="opt" @click="goTo(h)">
                        <strong>§ {{ h.num }} {{ h.book.short }}</strong> {{ h.title }}
                        <span v-if="h.variants.length" class="faint small"> · {{ variantSummary(h.variants[0]) }}</span>
                    </button>
                </div>
            </div>
            <RouterLink to="/laws/calculator" class="btn sm primary">Strafenrechner</RouterLink>
        </PageHeader>
        <div v-if="error" class="error-box">{{ error }}</div>
        <div v-if="notice" class="notice" @click="notice = ''">{{ notice }}</div>

        <div class="layout">
            <aside class="side panel">
                <template v-for="cat in ['gesetz', 'verordnung']" :key="cat">
                    <h3 v-if="byCat(cat).length">{{ cat === 'gesetz' ? 'Gesetze' : 'Verordnungen' }}</h3>
                    <RouterLink v-for="b in byCat(cat)" :key="b.id" :to="`/laws/${b.slug}`" class="nav-item" :class="{ active: book?.id === b.id }" :title="b.title">
                        <span class="short">{{ b.short }}</span>
                        <span class="grow ell">{{ b.title }}</span>
                        <span class="faint small">{{ b.laws }}</span>
                    </RouterLink>
                </template>
                <button v-if="can.manage" class="btn sm mt" @click="openBookEdit()">+ Gesetzbuch</button>
                <button v-if="can.manage" class="btn sm ghost mt" @click="openSync()">Abgleich mit Website</button>
            </aside>

            <section class="main">
                <!-- Übersicht -->
                <div v-if="!book" class="cards">
                    <RouterLink v-for="b in books" :key="b.id" :to="`/laws/${b.slug}`" class="card panel">
                        <div class="row">
                            <strong class="short big">{{ b.short }}</strong>
                            <span class="chip tiny">{{ b.category === 'gesetz' ? 'Gesetz' : 'Verordnung' }}</span>
                        </div>
                        <div>{{ b.title }}</div>
                        <p v-if="b.description" class="faint small clamp">{{ b.description }}</p>
                        <div class="faint small">{{ b.laws }} Vorschriften<template v-if="b.calculable"> · {{ b.calculable }} mit Strafmaß</template></div>
                    </RouterLink>
                </div>

                <!-- Gesetz -->
                <template v-else>
                    <div class="bookhead panel">
                        <p v-if="book.description" class="small">{{ book.description }}</p>
                        <div class="row">
                            <input v-model="filter" class="input grow" :placeholder="`In ${book.short} filtern …`" />
                            <span class="faint small">{{ lawCount }} Vorschriften</span>
                            <template v-if="can.manage">
                                <button class="btn sm" @click="openEdit()">+ Vorschrift</button>
                                <button class="btn sm ghost" @click="openBookEdit(book)">Gesetzbuch bearbeiten</button>
                            </template>
                        </div>
                    </div>
                    <div v-for="(g, gi) in groups" :key="gi" class="group">
                        <div v-if="g.part && (gi === 0 || groups[gi - 1].part !== g.part)" class="part">{{ g.part }}</div>
                        <h3 v-if="g.chapter" class="chapter">{{ g.chapter }}</h3>
                        <div class="lawlist panel">
                        <article v-for="l in g.items" :id="`law-${l.id}`" :key="l.id" class="law" :class="{ sel: selected === l.id }">
                            <header class="lhead" @click="selected = selected === l.id ? null : l.id">
                                <strong class="num">§ {{ l.num }}</strong>
                                <span class="grow">{{ l.title }}</span>
                                <span v-for="t in l.tags" :key="t" class="chip tiny" :class="TAG_TONE[t]" :title="TAG_LABELS[t]">{{ t }}</span>
                                <span v-if="l.variants.length" class="pen small">{{ variantSummary(l.variants[0]) }}{{ l.variants.length > 1 ? ` (+${l.variants.length - 1})` : '' }}</span>
                            </header>
                            <div v-if="selected === l.id || filter" class="lbody">
                                <div class="text">
                                    <template v-for="(ln, i) in lawLines(l.text)" :key="i">
                                        <p v-if="ln.kind === 'para'" class="para"><span class="pn">({{ ln.num }})</span>{{ ln.text }}</p>
                                        <pre v-else-if="ln.kind === 'table'" class="tbl">{{ ln.text }}</pre>
                                        <p v-else-if="ln.kind === 'hint'" class="hint">► {{ ln.text }}</p>
                                        <h4 v-else-if="ln.kind === 'head'">{{ ln.text }}</h4>
                                        <p v-else-if="ln.text.trim()" class="plain">{{ ln.text }}</p>
                                    </template>
                                </div>
                                <div v-if="l.penalty" class="box">
                                    <div class="boxh">Strafmaß</div>
                                    <table v-if="l.variants.length" class="vt">
                                        <tr v-for="(v, i) in l.variants" :key="i">
                                            <td>{{ v.label || 'Regelfall' }}</td>
                                            <td class="r">{{ v.jail ? (v.life && v.jail >= 300 ? 'lebenslang' : `${v.jail} HE`) : '' }}<span v-if="v.range" class="faint"> ({{ v.range.min }}–{{ v.range.max === 300 ? 'lebensl.' : v.range.max }})</span></td>
                                            <td class="r">{{ v.alt ? `oder $ ${v.alt.fine.toLocaleString('de-DE')}` : v.fine ? `$ ${v.fine.toLocaleString('de-DE')}` : '' }}</td>
                                            <td class="r">{{ v.points ? `${v.points} P` : '' }}</td>
                                            <td class="faint small">{{ v.extra }}</td>
                                        </tr>
                                    </table>
                                    <pre v-else class="tbl">{{ l.penalty }}</pre>
                                    <details v-if="l.variants.length" class="small"><summary class="faint">Originaltext</summary><pre class="tbl">{{ l.penalty }}</pre></details>
                                </div>
                                <div v-if="l.consequences" class="box"><div class="boxh">Nebenfolgen</div><p class="small pre">{{ l.consequences }}</p></div>
                                <div v-if="l.note" class="box"><div class="boxh">Anwendungshinweis</div><p class="small pre">{{ l.note }}</p></div>
                                <div class="row">
                                    <button class="btn sm ghost" @click="cite(l)">Zitat kopieren</button>
                                    <RouterLink v-if="l.variants.length" :to="{ path: '/laws/calculator', query: { add: l.id } }" class="btn sm ghost">In den Rechner</RouterLink>
                                    <template v-if="can.manage">
                                        <span class="grow" />
                                        <button class="btn sm ghost" @click="openEdit(undefined, l)">+ Danach einfügen</button>
                                        <button class="btn sm ghost" @click="openEdit(l)">Bearbeiten</button>
                                        <button class="btn sm ghost danger" @click="removeLaw(l)">Löschen</button>
                                    </template>
                                </div>
                            </div>
                        </article>
                        </div>
                    </div>
                    <p v-if="!lawCount" class="faint">Keine Vorschrift gefunden.</p>
                </template>
            </section>
        </div>

        <!-- Vorschrift bearbeiten -->
        <div v-if="editOpen" class="modal-bg" @click.self="editOpen = false">
            <form class="modal panel" @submit.prevent="saveLaw">
                <h3>{{ form.id ? `§ ${form.num} bearbeiten` : 'Neue Vorschrift' }}</h3>
                <div class="grid2">
                    <label class="field"><span>Teil</span><input v-model="form.part" class="input" maxlength="160" /></label>
                    <label class="field"><span>Abschnitt</span><input v-model="form.chapter" class="input" maxlength="160" /></label>
                </div>
                <div class="grid3">
                    <label class="field"><span>Paragraph</span><input v-model="form.num" class="input" required maxlength="30" placeholder="z. B. 223a" /></label>
                    <label class="field span2"><span>Titel</span><input v-model="form.title" class="input" required maxlength="255" /></label>
                </div>
                <div class="row">
                    <label v-for="(l, t) in TAG_LABELS" :key="t" class="check-row"><input v-model="form.tags" type="checkbox" class="check" :value="t" /> {{ l }}</label>
                </div>
                <label class="field"><span>Gesetzestext</span><textarea v-model="form.text" class="input mono" rows="8" required /></label>
                <label class="field">
                    <span>Strafmaß</span>
                    <textarea v-model="form.penalty" class="input mono" rows="4" placeholder="HAFT bis 60 HE | REGEL 18 HE oder GELDSTRAFE $ 37.500&#10;bis 10 km/h ..... $ 300 | P 0" />
                </label>
                <div class="box">
                    <div class="boxh">So rechnet der Strafenrechner</div>
                    <p v-if="!preview.length" class="faint small">Kein Strafmaß erkannt – die Vorschrift erscheint nicht im Rechner.</p>
                    <table v-else class="vt">
                        <tr v-for="(v, i) in preview" :key="i">
                            <td>{{ v.label || 'Regelfall' }}</td>
                            <td class="r">{{ variantSummary(v) }}</td>
                            <td class="faint small">{{ v.alt ? `wahlweise ${v.alt.def === 'fine' ? 'Haft' : 'Geldstrafe'}` : '' }}{{ v.range ? ` · Rahmen ${v.range.min}–${v.range.max} HE` : '' }}</td>
                        </tr>
                    </table>
                </div>
                <div class="grid2">
                    <label class="field"><span>Nebenfolgen</span><textarea v-model="form.consequences" class="input" rows="2" /></label>
                    <label class="field"><span>Anwendungshinweis</span><textarea v-model="form.note" class="input" rows="2" /></label>
                </div>
                <div class="row">
                    <button class="btn primary" type="submit">Speichern</button>
                    <button class="btn ghost" type="button" @click="editOpen = false">Abbrechen</button>
                </div>
            </form>
        </div>

        <!-- Abgleich mit der Gesetz-Website -->
        <div v-if="syncOpen" class="modal-bg" @click.self="syncOpen = false">
            <form class="modal panel narrow" @submit.prevent="saveSync">
                <h3>Abgleich mit der Gesetz-Website</h3>
                <p class="faint small">
                    VantPad lädt das Gesetzesverzeichnis der Website regelmäßig und übernimmt neue, geänderte und entfernte Vorschriften. Der Strafenrechner rechnet sofort mit dem neuen Stand. In VantPad bearbeitete
                    Vorschriften werden nicht überschrieben.
                </p>
                <label class="check-row"><input v-model="syncForm.enabled" type="checkbox" class="check" /> Automatisch abgleichen</label>
                <label class="field"><span>Adresse des Verzeichnisses (data/laws.js)</span><input v-model="syncForm.url" class="input" required maxlength="500" /></label>
                <label class="field"><span>Alle … Stunden</span><input v-model.number="syncForm.intervalHours" class="input" type="number" min="1" max="168" required /></label>
                <div class="box">
                    <div class="boxh">Letzter Abgleich</div>
                    <p v-if="!syncLast" class="faint small">Noch nicht abgeglichen.</p>
                    <template v-else>
                        <p class="small">
                            {{ fmtTime(syncLast.at) }} ·
                            <template v-if="syncLast.ok">{{ syncLast.books }} Gesetze, {{ syncLast.laws }} Vorschriften · {{ syncLast.added }} neu, {{ syncLast.updated }} geändert, {{ syncLast.removed }} entfernt<template v-if="syncLast.addedBooks">, {{ syncLast.addedBooks }} neue Gesetzbücher</template></template>
                            <span v-else class="danger-text">fehlgeschlagen: {{ syncLast.error }}</span>
                        </p>
                        <ul v-if="syncLast.changes?.length" class="small changes">
                            <li v-for="(c, i) in syncLast.changes.slice(0, 30)" :key="i"><span class="chip tiny">{{ kindLabel[c.kind] }}</span> § {{ c.num }} {{ c.book }} {{ c.title }}</li>
                        </ul>
                        <template v-if="syncLast.kept?.length">
                            <div class="boxh mt">Nicht übernommen (in VantPad geändert)</div>
                            <ul class="small changes">
                                <li v-for="(k, i) in syncLast.kept.slice(0, 30)" :key="i">{{ k.num ? `§ ${k.num} ` : '' }}{{ k.book }} {{ k.title }} <span class="faint">· {{ k.reason }}</span></li>
                            </ul>
                        </template>
                    </template>
                </div>
                <div class="row">
                    <button class="btn primary" type="button" :disabled="syncing" @click="syncNow()">{{ syncing ? 'Gleicht ab …' : 'Jetzt abgleichen' }}</button>
                    <button class="btn" type="submit">Speichern</button>
                    <button class="btn ghost" type="button" @click="syncOpen = false">Schließen</button>
                </div>
            </form>
        </div>

        <!-- Gesetzbuch bearbeiten -->
        <div v-if="bookOpen" class="modal-bg" @click.self="bookOpen = false">
            <form class="modal panel narrow" @submit.prevent="saveBook">
                <h3>{{ bookForm.id ? 'Gesetzbuch bearbeiten' : 'Neues Gesetzbuch' }}</h3>
                <div class="grid3">
                    <label class="field"><span>Kürzel</span><input v-model="bookForm.short" class="input" required maxlength="20" /></label>
                    <label class="field span2"><span>Titel</span><input v-model="bookForm.title" class="input" required maxlength="160" /></label>
                </div>
                <label class="field"><span>Untertitel</span><input v-model="bookForm.subtitle" class="input" maxlength="255" /></label>
                <label class="field"><span>Beschreibung</span><textarea v-model="bookForm.description" class="input" rows="3" /></label>
                <div class="grid3">
                    <label class="field">
                        <span>Art</span>
                        <select v-model="bookForm.category" class="input"><option value="gesetz">Gesetz</option><option value="verordnung">Verordnung</option></select>
                    </label>
                    <label class="field"><span>Herausgeber</span><input v-model="bookForm.authority" class="input" maxlength="160" /></label>
                    <label class="field"><span>Fassung</span><input v-model="bookForm.version" class="input" maxlength="60" /></label>
                </div>
                <div class="row">
                    <button class="btn primary" type="submit">Speichern</button>
                    <button class="btn ghost" type="button" @click="bookOpen = false">Abbrechen</button>
                    <button v-if="bookForm.id" class="btn ghost danger push" type="button" @click="bookOpen = false; removeBook()">Löschen</button>
                </div>
            </form>
        </div>
    </div>
</template>

<style scoped>
.changes {
    margin: 6px 0 0;
    padding-left: 16px;
    max-height: 180px;
    overflow: auto;
    display: grid;
    gap: 3px;
}
.danger-text {
    color: var(--bad);
}
.notice {
    padding: 8px 12px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--ok) 15%, transparent);
    margin-bottom: 10px;
    cursor: pointer;
}
.search {
    position: relative;
    width: 380px;
}
.drop {
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    z-index: 30;
    display: grid;
    padding: 4px;
    margin-top: 2px;
    max-height: 60vh;
    overflow: auto;
}
.opt {
    text-align: left;
    border: 0;
    background: none;
    color: var(--text);
    padding: 7px 8px;
    border-radius: 4px;
    cursor: pointer;
    font-size: 13px;
}
.opt:hover {
    background: var(--surface-2);
}
.layout {
    display: grid;
    grid-template-columns: 240px minmax(0, 1fr);
    gap: 14px;
    align-items: start;
}
.side {
    padding: 12px;
    position: sticky;
    top: 12px;
}
.side h3 {
    font-size: 12px;
    color: var(--text-2);
    margin: 4px 0 6px;
}
.nav-item {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 6px 8px;
    border-radius: 6px;
    color: var(--text);
    text-decoration: none;
    font-size: 13px;
}
.nav-item:hover {
    background: var(--surface-2);
}
.nav-item.active {
    background: var(--surface-3);
}
.short {
    font-weight: 700;
    min-width: 50px;
}
.short.big {
    font-size: 18px;
}
.grow {
    flex: 1;
    min-width: 0;
}
.ell {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.mt {
    margin-top: 10px;
}
.cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: 12px;
}
.card {
    display: grid;
    gap: 6px;
    padding: 14px;
    color: var(--text);
    text-decoration: none;
}
.card:hover {
    border-color: var(--accent);
}
.clamp {
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
    margin: 0;
}
.row {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
}
.bookhead {
    padding: 12px;
    margin-bottom: 12px;
    display: grid;
    gap: 8px;
}
.bookhead p {
    margin: 0;
}
.part {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-3);
    margin: 20px 0 2px;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--line-strong);
}
.chapter {
    font-size: 13.5px;
    color: var(--text);
    font-weight: 600;
    margin: 12px 0 6px;
}
.lawlist {
    overflow: hidden;
    margin-bottom: var(--s3);
}
.law {
    scroll-margin-top: 80px;
}
.law + .law {
    border-top: 1px solid var(--line);
}
.law.sel {
    background: var(--surface-2);
    box-shadow: inset 2px 0 0 var(--accent);
}
.lhead {
    display: flex;
    gap: 10px;
    align-items: center;
    padding: 8px 12px;
    cursor: pointer;
    font-size: 13.5px;
}
.lhead:hover {
    background: var(--surface-2);
}
.num {
    min-width: 62px;
    font-variant-numeric: tabular-nums;
}
.pen {
    color: var(--text-2);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}
.lbody {
    padding: 0 12px 12px;
    display: grid;
    gap: 10px;
}
.text {
    font-size: 13.5px;
    line-height: 1.55;
}
.text p {
    margin: 0 0 4px;
}
.para {
    display: flex;
    gap: 8px;
}
.pn {
    color: var(--text-3);
    min-width: 28px;
}
.tbl {
    font-family: ui-monospace, Consolas, monospace;
    font-size: 12px;
    margin: 0;
    white-space: pre-wrap;
    color: var(--text-2);
}
.hint {
    border-left: 3px solid var(--accent);
    padding-left: 8px;
    color: var(--text-2);
}
h4 {
    font-size: 12.5px;
    margin: 8px 0 2px;
}
.box {
    background: var(--surface-2);
    border-radius: 8px;
    padding: 10px 12px;
}
.boxh {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-3);
    margin-bottom: 4px;
}
.vt {
    width: 100%;
    font-size: 13px;
    border-collapse: collapse;
}
.vt td {
    padding: 3px 6px 3px 0;
    border-bottom: 1px solid var(--line);
}
.vt .r {
    text-align: right;
    white-space: nowrap;
}
.pre {
    white-space: pre-wrap;
    margin: 0;
}
.danger {
    color: var(--bad);
}
.push {
    margin-left: auto;
}
.modal-bg {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    display: grid;
    place-items: center;
    z-index: 100;
}
.modal {
    width: min(760px, 94vw);
    max-height: 92vh;
    overflow: auto;
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 10px;
}
.modal.narrow {
    width: min(560px, 94vw);
}
.modal h3 {
    margin: 0;
    font-size: 16px;
}
.grid2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
}
.grid3 {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 10px;
}
.span2 {
    grid-column: span 2;
}
.mono {
    font-family: ui-monospace, Consolas, monospace;
    font-size: 12.5px;
}
.check-row {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
}
.chip.tiny {
    font-size: 10.5px;
}
@media (max-width: 1000px) {
    .layout {
        grid-template-columns: minmax(0, 1fr);
    }
    .search {
        width: 100%;
    }
    /* Gesetzbücher als waagerecht scrollende Leiste: Kürzel genügt, Inhalt rückt nach oben */
    .side {
        position: static;
        display: flex;
        gap: 4px;
        align-items: center;
        padding: 6px;
        overflow-x: auto;
        scrollbar-width: none;
    }
    .side h3,
    .side .nav-item .grow,
    .side .nav-item .small {
        display: none;
    }
    .side .nav-item {
        flex: none;
        padding: 5px 10px;
    }
    .side .short {
        min-width: 0;
    }
    .side .mt {
        margin-top: 0;
        flex: none;
    }
}
@media (max-width: 759px) {
    .search {
        width: 100%;
    }
    .lhead .chip {
        display: none;
    }
}
</style>
