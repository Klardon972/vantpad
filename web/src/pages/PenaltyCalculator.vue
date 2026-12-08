<script setup lang="ts">
// Strafenrechner: links Tatbestände finden (Suche, Häufig, Gesetzbücher einklappbar), rechts die „Akte“
// mit gewählten Tatbeständen und Summen. Der Server rechnet verbindlich.
// Ergebnis in die Bürgerakte (mit Punkten) und/oder als Dokument-Entwurf speichern oder als Text kopieren.
// Schmal (Tablet hochkant): die Akte ist eine unten angeheftete, aufklappbare Leiste.
import { copyText } from '../lib/clipboard';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import EntityPicker, { type Picked } from '../components/EntityPicker.vue';
import Icon from '../components/Icon.vue';
import PageHeader from '../components/PageHeader.vue';
import PenaltyLawRow from '../components/PenaltyLawRow.vue';
import { get, post } from '../lib/api';
import { money, variantSummary } from '../lib/laws';
import { session } from '../lib/session';

// Eingebettet (Strafenrechner-Baustein im Dokument): ohne Seitenkopf und Bürgerakte, mit „Speichern“ ins Dokument
const props = defineProps<{ embedded?: boolean; initial?: { items: any[]; reduction: number } | null }>();
const emit = defineEmits<{ save: [data: any]; cancel: [] }>();
const route = useRoute();
const router = useRouter();

interface Book {
    id: number;
    slug: string;
    short: string;
    title: string;
    laws: any[];
}
const books = ref<Book[]>([]);
const loading = ref(true);
const q = ref('');
const error = ref('');
const notice = ref('');

interface Sel {
    law: any;
    short: string;
    variant: number;
    count: number;
    mode: 'jail' | 'fine' | null;
    jail: number | null;
}
const STORE = 'vantpad.calc';
const RECENT = 'vantpad.calc.recent';
const sel = ref<Sel[]>([]);
const reduction = ref(0);
const result = ref<any>(null);
/** Aufgeklappte Gesetzbücher (Slug) und Vorschriften mit mehreren Stufen (ID). */
const openBooks = ref<string[]>([]);
const openLaws = ref<number[]>([]);
const sheetOpen = ref(false);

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

// ---------------------------------------------------------------- Laden
const topRefs = ref<{ ref: string; title: string; n: number }[]>([]);
onMounted(async () => {
    await act(async () => {
        const list = (await get('/api/laws/books')).books.filter((b: any) => b.calculable);
        // Alle rechenbaren Vorschriften auf einmal laden: Suche und Zählung laufen dann ohne Wartezeit
        books.value = await Promise.all(
            list.map(async (b: any) => {
                const r = await get(`/api/laws/books/${b.slug}`);
                return { id: b.id, slug: b.slug, short: r.book.short, title: r.book.title, laws: r.laws.filter((l: any) => l.variants.length).map((l: any) => ({ ...l, short: r.book.short })) };
            }),
        );
        if (props.embedded) {
            // Auswahl aus dem Dokument übernehmen (Vorschriften, die es nicht mehr gibt, fallen weg)
            sel.value = (props.initial?.items ?? [])
                .map((it: any) => {
                    const l = lawById(Number(it.lawId));
                    return l && l.variants[it.variant] ? { law: l, short: l.short, variant: Number(it.variant) || 0, count: Math.min(99, Math.max(1, Number(it.count) || 1)), mode: it.mode ?? null, jail: it.jail ?? null } : null;
                })
                .filter(Boolean) as Sel[];
            reduction.value = Number(props.initial?.reduction) || 0;
            return;
        }
        // Auswahl übersteht Seitenwechsel (z. B. kurz ins Gesetz schauen)
        const saved = JSON.parse(sessionStorage.getItem(STORE) ?? 'null');
        if (saved?.sel?.length) {
            sel.value = saved.sel;
            reduction.value = saved.reduction ?? 0;
        }
        if (Array.isArray(saved?.open)) openBooks.value = saved.open;
        // Aus der Bürgerakte geöffnet: Person schon auswählen
        if (route.query.citizen) who.value = [{ id: String(route.query.citizen), label: String(route.query.citizenName ?? route.query.citizen) }];
        if (route.query.add) {
            const l = lawById(Number(route.query.add));
            if (l) add(l);
        }
        if (route.query.add || route.query.citizen) router.replace({ query: {} });
    });
    loading.value = false;
    // Statistik ist nur ein Zusatz: Fehler hier nicht anzeigen
    get('/api/laws/stats')
        .then((s) => (topRefs.value = s.top ?? []))
        .catch(() => {});
});
watch(
    [sel, reduction, openBooks],
    () => {
        if (!props.embedded) sessionStorage.setItem(STORE, JSON.stringify({ sel: sel.value, reduction: reduction.value, open: openBooks.value }));
    },
    { deep: true },
);
watch([sel, reduction], () => recalc(), { deep: true });

const allLaws = computed(() => books.value.flatMap((b) => b.laws));
const lawById = (id: number) => allLaws.value.find((l) => l.id === id);

// ---------------------------------------------------------------- Häufig
// Häufigste Vorschriften der Fraktion (30 Tage), ergänzt um die zuletzt selbst gewählten
const recent = ref<number[]>(JSON.parse(localStorage.getItem(RECENT) ?? '[]'));
const frequent = computed(() => {
    const out: any[] = [];
    const push = (l: any) => l && !out.includes(l) && out.push(l);
    for (const t of topRefs.value) push(allLaws.value.find((l) => `§ ${l.num} ${l.short}` === t.ref && l.title === t.title));
    for (const id of recent.value) push(lawById(id));
    return out.slice(0, 8);
});

// ---------------------------------------------------------------- Suche (Nummer, Titel, Gesetzbuch, Text)
const norm = (s: string) => s.toLowerCase().replace(/§/g, ' ').replace(/\s+/g, ' ').trim();
const search = computed(() => {
    const raw = norm(q.value);
    if (!raw) return null;
    const title: any[] = [];
    const text: any[] = [];
    // „242“, „§ 242 StGB“, „StGB 242“, „242a“
    const m = raw.match(/^(\d+[a-z]?)(?: ([a-zäöü]+))?$/) ?? raw.match(/^([a-zäöü]+) (\d+[a-z]?)$/);
    if (m) {
        const num = /^\d/.test(m[1]) ? m[1] : m[2];
        const book = /^\d/.test(m[1]) ? m[2] : m[1];
        const inBook = (l: any) => !book || l.short.toLowerCase().startsWith(book);
        title.push(...allLaws.value.filter((l) => l.num.toLowerCase() === num && inBook(l)));
        title.push(...allLaws.value.filter((l) => l.num.toLowerCase() !== num && l.num.toLowerCase().startsWith(num) && inBook(l)));
        return { title, text };
    }
    const words = raw.split(' ');
    for (const l of allLaws.value) {
        const head = norm(`${l.num} ${l.short} ${l.title} ${l.chapter ?? ''} ${l.variants.map((v: any) => v.label).join(' ')}`);
        if (words.every((w) => head.includes(w))) title.push(l);
        else if (text.length < 40 && words.every((w) => head.includes(w) || norm(l.text).includes(w))) text.push(l);
    }
    return { title, text };
});
const hitCount = computed(() => (search.value ? search.value.title.length + search.value.text.length : 0));
function onEnter() {
    const first = search.value?.title[0] ?? search.value?.text[0];
    if (!first) return;
    if (first.variants.length === 1) add(first);
    else toggleLaw(first.id);
}

/** Gesetzbuch in Kapitel gliedern (nur beim Aufklappen gerendert). */
function chapters(b: Book) {
    const out: { chapter: string; items: any[] }[] = [];
    for (const l of b.laws) {
        const c = l.chapter ?? '';
        const last = out[out.length - 1];
        if (last && last.chapter === c) last.items.push(l);
        else out.push({ chapter: c, items: [l] });
    }
    return out;
}
function toggleBook(slug: string) {
    const i = openBooks.value.indexOf(slug);
    if (i >= 0) openBooks.value.splice(i, 1);
    else openBooks.value.push(slug);
}
function toggleLaw(id: number) {
    const i = openLaws.value.indexOf(id);
    if (i >= 0) openLaws.value.splice(i, 1);
    else openLaws.value.push(id);
}

// ---------------------------------------------------------------- Auswahl
function add(l: any, variant = 0) {
    const ex = sel.value.find((s) => s.law.id === l.id && s.variant === variant);
    if (ex) ex.count = Math.min(99, ex.count + 1);
    else sel.value.push({ law: l, short: l.short, variant, count: 1, mode: null, jail: null });
    recent.value = [l.id, ...recent.value.filter((x) => x !== l.id)].slice(0, 12);
    localStorage.setItem(RECENT, JSON.stringify(recent.value));
}
function countOf(l: any) {
    return sel.value.filter((s) => s.law.id === l.id).reduce((n, s) => n + s.count, 0);
}
function countInBook(b: Book) {
    return sel.value.filter((s) => s.short === b.short).reduce((n, s) => n + s.count, 0);
}
function step(s: Sel, d: number, i: number) {
    const n = s.count + d;
    if (n < 1) remove(i);
    else s.count = Math.min(99, n);
}
function setCount(s: Sel, ev: Event) {
    const el = ev.target as HTMLInputElement;
    const n = Math.round(Number(el.value));
    s.count = Number.isFinite(n) ? Math.min(99, Math.max(1, n)) : 1;
    el.value = String(s.count);
}
/** Haft im Strafrahmen halten, Feld zeigt den tatsächlich verwendeten Wert. */
function setJail(s: Sel, ev: Event) {
    const el = ev.target as HTMLInputElement;
    const r = s.law.variants[s.variant].range;
    const n = Number(el.value);
    s.jail = Number.isFinite(n) && n > 0 ? Math.min(Math.max(Math.round(n), r.min), r.max) : null;
    el.value = String(s.jail ?? '');
}
function remove(i: number) {
    sel.value.splice(i, 1);
}
function clearAll() {
    sel.value = [];
    reduction.value = 0;
    result.value = null;
    saved.value = null;
}
const totalCount = computed(() => sel.value.reduce((n, s) => n + s.count, 0));

let rt: number | undefined;
function recalc() {
    clearTimeout(rt);
    if (!sel.value.length) {
        result.value = null;
        return;
    }
    rt = window.setTimeout(
        () =>
            act(async () => {
                result.value = await post('/api/laws/calculate', {
                    items: sel.value.map((s) => ({ lawId: s.law.id, variant: s.variant, count: s.count, mode: s.mode, jail: s.jail })),
                    reduction: reduction.value,
                });
            }),
        150,
    );
}
const lineOf = (i: number) => result.value?.lines?.[i];
const lineSum = (i: number, s: Sel) => {
    const l = lineOf(i);
    return l ? variantSummary({ ...l, jail: l.jail * s.count, fine: l.fine * s.count, points: l.points * s.count, alt: null }) : '';
};
const totals = computed(() => (sel.value.length && result.value ? result.value.totals : { jail: 0, fine: 0, points: 0, life: false, rawJail: 0, rawFine: 0 }));
const jailText = computed(() => (totals.value.life ? 'lebenslang' : `${totals.value.jail} HE`));

// ---------------------------------------------------------------- Speichern
const can = computed(() => ({
    citizen: !!session.me?.perms.includes('citizens.view'),
    points: !!session.me?.perms.includes('citizens.edit'),
    doc: !!session.me?.perms.includes('documents.create'),
}));
const who = ref<Picked[]>([]);
const addPoints = ref(true);
const createDocument = ref(false);
const note = ref('');
const saved = ref<any>(null);
const saveOpen = ref(false);
async function save() {
    saved.value = null;
    await act(async () => {
        saved.value = await post('/api/laws/calculate/save', {
            items: sel.value.map((s) => ({ lawId: s.law.id, variant: s.variant, count: s.count, mode: s.mode, jail: s.jail })),
            reduction: reduction.value,
            citizen: who.value[0]?.id ?? null,
            addPoints: addPoints.value && can.value.points && !!who.value[0] && (result.value?.totals.points ?? 0) > 0,
            createDocument: createDocument.value,
            note: note.value || null,
        });
    }, 'Gespeichert.');
}
// ---------------------------------------------------------------- Eingebettet: ins Dokument übernehmen
const applying = ref(false);
async function applyToDocument() {
    const items = sel.value.map((s) => ({ lawId: s.law.id, variant: s.variant, count: s.count, mode: s.mode, jail: s.jail }));
    if (!items.length) return emit('save', { items: [], reduction: 0 });
    applying.value = true;
    await act(async () => {
        const r = await post<any>('/api/laws/calculate', { items, reduction: reduction.value });
        emit('save', {
            items,
            reduction: reduction.value,
            lines: r.lines.map((l: any) => ({ ref: l.ref, title: l.title, label: l.label, count: l.count, mode: l.mode, jail: l.jail, fine: l.fine, points: l.points, extra: l.extra ?? null })),
            totals: r.totals,
            summary: r.summary,
        });
    });
    applying.value = false;
}

async function copy() {
    if (!result.value) return;
    await copyText(result.value.markdown);
    notice.value = 'Als Text kopiert.';
}
</script>

<template>
    <div class="page calc-page" :class="{ embedded }">
        <div v-if="embedded" class="emb-head">
            <div class="grow">
                <h2>Strafenrechner</h2>
                <p class="faint small">Tatbestände links hinzufügen. „Speichern“ trägt alles ins Dokument ein.</p>
            </div>
            <button class="btn sm ghost" @click="emit('cancel')">Abbrechen</button>
            <button class="btn sm" :disabled="!sel.length" @click="clearAll">Zurücksetzen</button>
            <button class="btn sm primary" :disabled="applying || loading" @click="applyToDocument">{{ applying ? 'Speichert …' : 'Speichern' }}</button>
        </div>
        <PageHeader v-else sub="Tatbestände suchen und hinzufügen. Haft, Geldstrafe und Punkte werden laufend zusammengerechnet.">
            <RouterLink to="/laws" class="btn sm ghost">Zum Gesetzbuch</RouterLink>
        </PageHeader>
        <div v-if="error" class="error-box">{{ error }}</div>
        <div v-if="notice" class="notice" @click="notice = ''">{{ notice }}</div>

        <div class="calc">
            <div class="cols" :class="{ 'sheet-open': sheetOpen }">
                <!-- ------------------------------------------------ Links: finden -->
                <section class="finder panel">
                    <div class="fhead">
                        <label class="search">
                            <Icon name="search" :size="16" class="faint" />
                            <input v-model="q" class="sinput" placeholder="Nummer oder Stichwort: 242, § 29 BtMG, Diebstahl, km/h …" @keydown.enter.prevent="onEnter" @keydown.esc="q = ''" />
                            <button v-if="q" class="x" aria-label="Suche leeren" @click="q = ''">×</button>
                        </label>
                        <div class="faint small">
                            <template v-if="search">{{ hitCount }} Treffer<template v-if="hitCount"> · Enter fügt den ersten hinzu</template></template>
                            <template v-else-if="!loading">{{ allLaws.length }} Tatbestände in {{ books.length }} Gesetzbüchern</template>
                            <template v-else>Lade Gesetze …</template>
                        </div>
                    </div>

                    <div class="flist">
                        <!-- Suche -->
                        <template v-if="search">
                            <PenaltyLawRow
                                v-for="l in search.title"
                                :key="l.id"
                                :law="l"
                                :count="countOf(l)"
                                :expanded="openLaws.includes(l.id)"
                                show-book
                                @add="add(l, $event)"
                                @toggle="toggleLaw(l.id)"
                            />
                            <template v-if="search.text.length">
                                <div class="sub">Nur im Gesetzestext gefunden</div>
                                <PenaltyLawRow
                                    v-for="l in search.text"
                                    :key="l.id"
                                    :law="l"
                                    :count="countOf(l)"
                                    :expanded="openLaws.includes(l.id)"
                                    show-book
                                    @add="add(l, $event)"
                                    @toggle="toggleLaw(l.id)"
                                />
                            </template>
                            <p v-if="!hitCount" class="empty faint">Kein Tatbestand mit Strafmaß gefunden.</p>
                        </template>

                        <!-- Ohne Suche: Häufig + Gesetzbücher -->
                        <template v-else>
                            <div v-if="frequent.length" class="grp">
                                <div class="ghead static">
                                    <span class="gname">Häufig</span>
                                    <span class="faint small">Fraktion (30 Tage) und zuletzt gewählt</span>
                                </div>
                                <PenaltyLawRow
                                    v-for="l in frequent"
                                    :key="'f' + l.id"
                                    :law="l"
                                    :count="countOf(l)"
                                    :expanded="openLaws.includes(l.id)"
                                    show-book
                                    @add="add(l, $event)"
                                    @toggle="toggleLaw(l.id)"
                                />
                            </div>
                            <div v-for="b in books" :key="b.slug" class="grp">
                                <button class="ghead" :aria-expanded="openBooks.includes(b.slug)" @click="toggleBook(b.slug)">
                                    <Icon name="chevron" :size="15" class="chev" :class="{ open: openBooks.includes(b.slug) }" />
                                    <span class="gname">{{ b.short }}</span>
                                    <span class="gtitle">{{ b.title }}</span>
                                    <span v-if="countInBook(b)" class="chip accent tiny">{{ countInBook(b) }} gewählt</span>
                                    <span class="faint small">{{ b.laws.length }}</span>
                                </button>
                                <template v-if="openBooks.includes(b.slug)">
                                    <template v-for="c in chapters(b)" :key="c.chapter">
                                        <div v-if="c.chapter" class="sub">{{ c.chapter }}</div>
                                        <PenaltyLawRow
                                            v-for="l in c.items"
                                            :key="l.id"
                                            :law="l"
                                            :count="countOf(l)"
                                            :expanded="openLaws.includes(l.id)"
                                            @add="add(l, $event)"
                                            @toggle="toggleLaw(l.id)"
                                        />
                                    </template>
                                </template>
                            </div>
                        </template>
                    </div>
                </section>

                <!-- ------------------------------------------------ Rechts: Akte -->
                <aside class="akte panel">
                    <!-- Nur schmal sichtbar: zugeklappte Summenleiste -->
                    <button class="sheet-bar" :aria-expanded="sheetOpen" @click="sheetOpen = !sheetOpen">
                        <span class="sb-count"><strong>{{ totalCount }}</strong> {{ totalCount === 1 ? 'Tatbestand' : 'Tatbestände' }}</span>
                        <span class="sb-sum">
                            <strong>{{ jailText }}</strong>
                            <span class="sep">·</span>
                            <strong>{{ money(totals.fine) }}</strong>
                            <template v-if="totals.points"><span class="sep">·</span><strong>{{ totals.points }} P</strong></template>
                        </span>
                        <Icon name="chevron" :size="16" class="chev" :class="{ up: !sheetOpen, down: sheetOpen }" />
                    </button>

                    <div class="akte-body">
                        <div class="ahead">
                            <h3 class="grow">Akte <span class="faint">· {{ totalCount }} {{ totalCount === 1 ? 'Tatbestand' : 'Tatbestände' }}</span></h3>
                            <button v-if="sel.length" class="btn sm ghost" @click="clearAll">Leeren</button>
                        </div>

                        <div class="lines">
                            <p v-if="!sel.length" class="empty faint">Noch nichts gewählt. Links einen Tatbestand anklicken; mehrfaches Klicken erhöht die Anzahl.</p>
                            <div v-for="(s, i) in sel" :key="`${s.law.id}-${s.variant}`" class="line">
                                <div class="lt">
                                    <strong class="ref">§ {{ s.law.num }} {{ s.short }}</strong>
                                    <span class="grow ell" :title="s.law.title">{{ s.law.title }}</span>
                                    <button class="x" aria-label="Entfernen" title="Entfernen" @click="remove(i)">×</button>
                                </div>
                                <div v-if="s.law.variants[s.variant].label" class="faint small">{{ s.law.variants[s.variant].label }}</div>
                                <div class="lc">
                                    <span class="stepper" title="Anzahl">
                                        <button aria-label="Weniger" @click="step(s, -1, i)">−</button>
                                        <input :value="s.count" type="number" min="1" max="99" aria-label="Anzahl" @change="setCount(s, $event)" />
                                        <button aria-label="Mehr" @click="step(s, 1, i)">+</button>
                                    </span>
                                    <select v-if="s.law.variants[s.variant].alt" v-model="s.mode" class="input xs" aria-label="Haft oder Geldstrafe">
                                        <option :value="null">Regel: {{ s.law.variants[s.variant].alt.def === 'fine' ? 'Geldstrafe' : 'Haft' }}</option>
                                        <option value="jail">Haft</option>
                                        <option value="fine">Geldstrafe</option>
                                    </select>
                                    <label v-if="s.law.variants[s.variant].range && lineOf(i)?.mode !== 'fine'" class="jail small">
                                        <input
                                            class="input xs"
                                            type="number"
                                            :min="s.law.variants[s.variant].range.min"
                                            :max="s.law.variants[s.variant].range.max"
                                            :value="s.jail ?? lineOf(i)?.jail"
                                            aria-label="Haft in HE"
                                            @change="setJail(s, $event)"
                                        />
                                        HE <span class="faint">{{ s.law.variants[s.variant].range.min }}–{{ s.law.variants[s.variant].range.max }}</span>
                                    </label>
                                    <span class="grow" />
                                    <span class="lsum">{{ lineSum(i, s) }}</span>
                                </div>
                                <div v-if="s.law.variants[s.variant].extra" class="faint small">↳ {{ s.law.variants[s.variant].extra }}</div>
                            </div>
                        </div>

                        <div class="foot">
                            <div class="totals">
                                <div>
                                    <span class="faint small">Haft</span><strong>{{ jailText }}</strong>
                                </div>
                                <div>
                                    <span class="faint small">Geldstrafe</span><strong>{{ money(totals.fine) }}</strong>
                                </div>
                                <div>
                                    <span class="faint small">Punkte</span><strong>{{ totals.points }}</strong>
                                </div>
                            </div>
                            <template v-if="result && sel.length && embedded">
                                <label class="reduce small">
                                    Minderung
                                    <input v-model.number="reduction" type="range" min="0" max="100" step="5" class="grow" />
                                    <strong>{{ reduction }} %</strong>
                                </label>
                                <p v-if="reduction" class="faint small">Ohne Minderung: {{ totals.rawJail }} HE · {{ money(totals.rawFine) }}</p>
                                <div class="acts">
                                    <button class="btn sm primary" :disabled="applying" @click="applyToDocument">Speichern und ins Dokument</button>
                                </div>
                            </template>
                            <template v-if="result && sel.length && !embedded">
                                <label class="reduce small">
                                    Minderung
                                    <input v-model.number="reduction" type="range" min="0" max="100" step="5" class="grow" />
                                    <strong>{{ reduction }} %</strong>
                                </label>
                                <p v-if="reduction" class="faint small">Ohne Minderung: {{ totals.rawJail }} HE · {{ money(totals.rawFine) }}</p>
                                <p v-if="totals.life" class="faint small">Lebenslang wird mit 300 HE gerechnet.</p>
                                <div class="acts">
                                    <button class="btn sm" @click="copy">Als Text kopieren</button>
                                    <button v-if="can.citizen || can.doc" class="btn sm" :class="{ primary: !saveOpen }" :aria-expanded="saveOpen" @click="saveOpen = !saveOpen">
                                        {{ saveOpen ? 'Speichern schließen' : 'Speichern …' }}
                                    </button>
                                </div>

                                <div v-if="saveOpen && (can.citizen || can.doc)" class="savebox">
                                    <EntityPicker v-if="can.citizen" v-model="who" kind="citizen" :max="1" placeholder="Betroffene Person …" />
                                    <label v-if="can.points && who.length && totals.points" class="check-row"><input v-model="addPoints" type="checkbox" class="check" /> {{ totals.points }} Punkte in die Akte eintragen</label>
                                    <label v-if="can.doc" class="check-row"><input v-model="createDocument" type="checkbox" class="check" /> Als Dokument-Entwurf anlegen</label>
                                    <input v-model="note" class="input" placeholder="Anmerkung (optional)" maxlength="1000" />
                                    <button class="btn primary" :disabled="!who.length && !createDocument" @click="save">Speichern</button>
                                    <p v-if="saved" class="small">
                                        Gespeichert: {{ saved.summary }}.
                                        <RouterLink v-if="who.length" :to="`/citizens/${encodeURIComponent(who[0].id)}`">Zur Akte</RouterLink>
                                        <RouterLink v-if="saved.documentId" :to="`/documents/${saved.documentId}`"> · Zum Dokument</RouterLink>
                                    </p>
                                </div>
                            </template>
                        </div>
                    </div>
                </aside>
            </div>
        </div>
    </div>
</template>

<style scoped>
.calc-page {
    padding-bottom: var(--s5);
}
.calc-page.embedded {
    height: 100%;
    max-width: none;
    padding: var(--s4);
    overflow: auto;
}
.emb-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
    margin-bottom: var(--s3);
}
.emb-head h2 {
    font-size: 17px;
}
.emb-head p {
    margin: 2px 0 0;
}
.notice {
    padding: 8px 12px;
    border-radius: var(--r-sm);
    border: 1px solid color-mix(in oklab, var(--ok) 35%, transparent);
    background: color-mix(in oklab, var(--ok) 10%, transparent);
    margin-bottom: var(--s3);
    font-size: 13px;
    cursor: pointer;
}
.error-box {
    margin-bottom: var(--s3);
}
.calc {
    container-type: inline-size;
}
.cols {
    display: grid;
    grid-template-columns: minmax(0, 1fr) clamp(300px, 38%, 400px);
    gap: var(--s4);
    align-items: start;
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
.x {
    border: 0;
    background: none;
    color: var(--text-3);
    font-size: 18px;
    line-height: 1;
    padding: 0 4px;
    cursor: pointer;
}
.x:hover {
    color: var(--text);
}
.empty {
    padding: var(--s4) var(--s3);
    margin: 0;
    font-size: 13px;
}
.chip.tiny {
    height: 18px;
    padding: 0 6px;
    font-size: 11px;
}

/* ---------------------------------------------------------------- Finder */
.finder {
    overflow: hidden;
    container-type: inline-size;
}
.fhead {
    display: grid;
    gap: 6px;
    padding: var(--s3);
    border-bottom: 1px solid var(--line-strong);
    position: sticky;
    top: 0;
    background: var(--surface);
    z-index: 1;
}
.search {
    display: flex;
    align-items: center;
    gap: var(--s2);
    height: 38px;
    padding: 0 var(--s3);
    border-radius: var(--r-sm);
    border: 1px solid var(--line-strong);
    background: var(--bg-tint);
}
.search:focus-within {
    border-color: var(--accent-line);
    box-shadow: 0 0 0 3px var(--accent-soft);
}
.sinput {
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--text);
    font: 400 14px var(--font);
    outline: none;
}
.sinput::placeholder {
    color: var(--text-3);
}
.small {
    font-size: 12px;
}
.flist {
    max-height: calc(100vh - 230px);
    overflow-y: auto;
}
.grp + .grp {
    border-top: 1px solid var(--line-strong);
}
.ghead {
    display: flex;
    align-items: center;
    gap: var(--s2);
    width: 100%;
    min-height: 38px;
    padding: 0 var(--s3);
    border: 0;
    background: var(--surface-2);
    color: var(--text);
    font: 400 13px var(--font);
    text-align: left;
    cursor: pointer;
    position: sticky;
    top: 0;
    z-index: 1;
}
.ghead.static {
    cursor: default;
}
.ghead:not(.static):hover {
    background: var(--surface-3);
}
.gname {
    font-weight: 650;
}
.gtitle {
    flex: 1;
    min-width: 0;
    color: var(--text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.chev {
    flex: none;
    color: var(--text-3);
    transition: transform 0.15s var(--ease);
}
.chev.open,
.chev.down {
    transform: rotate(90deg);
}
.chev.up {
    transform: rotate(-90deg);
}
.sub {
    padding: 10px var(--s3) 4px;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-3);
    border-bottom: 1px solid var(--line);
}

/* ---------------------------------------------------------------- Akte */
.akte {
    position: sticky;
    top: var(--s3);
    overflow: hidden;
}
.sheet-bar {
    display: none;
}
.akte-body {
    display: flex;
    flex-direction: column;
    max-height: calc(100vh - 110px);
}
.ahead {
    display: flex;
    align-items: center;
    gap: var(--s2);
    padding: var(--s3);
    border-bottom: 1px solid var(--line-strong);
}
.ahead h3 {
    margin: 0;
    font-size: 14px;
    color: var(--text);
    font-weight: 650;
}
.ahead h3 .faint {
    font-weight: 500;
}
.lines {
    flex: 1 1 auto;
    min-height: 60px;
    overflow-y: auto;
}
.line {
    display: grid;
    gap: 4px;
    padding: 10px var(--s3);
    border-bottom: 1px solid var(--line);
    font-size: 13px;
}
.lt {
    display: flex;
    gap: var(--s2);
    align-items: center;
}
.ref {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}
.lc {
    display: flex;
    gap: var(--s2);
    align-items: center;
    flex-wrap: wrap;
}
.stepper {
    display: inline-flex;
    align-items: stretch;
    height: 28px;
    border: 1px solid var(--line-strong);
    border-radius: var(--r-sm);
    overflow: hidden;
}
.stepper button {
    width: 26px;
    border: 0;
    background: var(--surface-2);
    color: var(--text);
    font-size: 15px;
    cursor: pointer;
}
.stepper button:hover {
    background: var(--surface-3);
}
.stepper input {
    width: 34px;
    border: 0;
    border-left: 1px solid var(--line-strong);
    border-right: 1px solid var(--line-strong);
    background: var(--bg-tint);
    color: var(--text);
    text-align: center;
    font: 600 13px var(--font);
    -moz-appearance: textfield;
    appearance: textfield;
}
.stepper input::-webkit-inner-spin-button,
.stepper input::-webkit-outer-spin-button {
    -webkit-appearance: none;
    margin: 0;
}
.input.xs {
    width: auto;
    max-width: 130px;
    height: 28px;
    padding: 0 6px;
    font-size: 12.5px;
}
input[type='number'].xs {
    width: 58px;
}
.jail {
    display: inline-flex;
    gap: 4px;
    align-items: center;
}
.lsum {
    font-weight: 600;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}
.foot {
    flex: none;
    display: grid;
    gap: var(--s2);
    padding: var(--s3);
    border-top: 1px solid var(--line-strong);
    background: var(--surface);
    overflow-y: auto;
    max-height: 60vh;
}
.totals {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    border: 1px solid var(--line-strong);
    border-radius: var(--r-sm);
}
.totals div {
    display: grid;
    gap: 2px;
    padding: 8px 10px;
    min-width: 0;
}
.totals div + div {
    border-left: 1px solid var(--line-strong);
}
.totals strong {
    font-size: 17px;
    font-weight: 650;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.foot p {
    margin: 0;
}
.reduce {
    display: flex;
    gap: var(--s2);
    align-items: center;
}
.reduce input {
    accent-color: var(--accent);
}
.acts {
    display: flex;
    gap: var(--s2);
    flex-wrap: wrap;
}
.savebox {
    display: grid;
    gap: var(--s2);
    border-top: 1px solid var(--line);
    padding-top: var(--s2);
}
.check-row {
    display: flex;
    gap: var(--s2);
    align-items: center;
    font-size: 13px;
}

/* ---------------------------------------------------------------- Schmal: Akte als Leiste unten */
@container (max-width: 759px) {
    .cols {
        grid-template-columns: minmax(0, 1fr);
        gap: 0;
    }
    .flist {
        max-height: none;
        overflow: visible;
    }
    .finder {
        overflow: visible;
        margin-bottom: var(--s3);
    }
    .fhead {
        border-radius: var(--r) var(--r) 0 0;
    }
    /* Nur die Suche bleibt oben stehen, Gruppenköpfe laufen mit */
    .ghead {
        position: static;
    }
    .akte {
        top: auto;
        bottom: 0;
        z-index: 5;
        border-radius: var(--r) var(--r) 0 0;
        box-shadow: var(--shadow);
    }
    .sheet-bar {
        display: flex;
        align-items: center;
        gap: var(--s3);
        width: 100%;
        min-height: 48px;
        padding: 6px var(--s3);
        border: 0;
        background: var(--surface);
        color: var(--text);
        font: 400 13px var(--font);
        text-align: left;
        cursor: pointer;
    }
    .sheet-open .sheet-bar {
        border-bottom: 1px solid var(--line-strong);
    }
    .sb-count {
        color: var(--text-2);
        white-space: nowrap;
    }
    .sb-count strong {
        color: var(--text);
    }
    .sb-sum {
        flex: 1;
        min-width: 0;
        text-align: right;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        font-size: 14px;
        font-variant-numeric: tabular-nums;
    }
    .sep {
        color: var(--text-3);
        margin: 0 5px;
    }
    .akte-body {
        display: none;
        max-height: 70vh;
    }
    .sheet-open .akte-body {
        display: flex;
    }
    /* Kopf und Summen stehen schon in der Leiste */
    .ahead h3 {
        display: none;
    }
    .ahead {
        justify-content: flex-end;
        padding: 4px var(--s3);
        border-bottom: 1px solid var(--line);
    }
    .ahead:not(:has(button)) {
        display: none;
    }
}
</style>
