<script setup lang="ts">
// Strafenrechner: Verstöße suchen und auswählen, Variante/Menge/Haft anpassen; der Server rechnet verbindlich.
// Ergebnis in die Bürgerakte (mit Punkten) und/oder als Dokument-Entwurf speichern.
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import EntityPicker, { type Picked } from '../components/EntityPicker.vue';
import PageHeader from '../components/PageHeader.vue';
import { get, post } from '../lib/api';
import { TAG_TONE, money, variantSummary } from '../lib/laws';
import { session } from '../lib/session';

const route = useRoute();
const router = useRouter();

const books = ref<any[]>([]);
const bookSlug = ref<string>('');
const bookLaws = ref<any[]>([]);
const q = ref('');
const hits = ref<any[] | null>(null);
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
const sel = ref<Sel[]>([]);
const reduction = ref(0);
const result = ref<any>(null);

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

onMounted(async () => {
    await act(async () => {
        books.value = (await get('/api/laws/books')).books.filter((b: any) => b.calculable);
        // Auswahl übersteht Seitenwechsel (z. B. kurz ins Gesetz schauen)
        const saved = JSON.parse(sessionStorage.getItem(STORE) ?? 'null');
        if (saved?.sel?.length) {
            sel.value = saved.sel;
            reduction.value = saved.reduction ?? 0;
        }
        bookSlug.value = saved?.book ?? books.value[0]?.slug ?? '';
        // Aus der Bürgerakte geöffnet: Person schon auswählen
        if (route.query.citizen) who.value = [{ id: String(route.query.citizen), label: String(route.query.citizenName ?? route.query.citizen) }];
        if (route.query.add) await addById(Number(route.query.add));
        if (route.query.add || route.query.citizen) router.replace({ query: {} });
    });
});
watch(
    [sel, reduction, bookSlug],
    () => {
        sessionStorage.setItem(STORE, JSON.stringify({ sel: sel.value, reduction: reduction.value, book: bookSlug.value }));
        recalc();
    },
    { deep: true },
);
watch(bookSlug, async (s) => {
    if (!s) return;
    await act(async () => {
        const r = await get(`/api/laws/books/${s}`);
        bookLaws.value = r.laws.filter((l: any) => l.variants.length).map((l: any) => ({ ...l, short: r.book.short }));
    });
});

let st: number | undefined;
watch(q, (v) => {
    clearTimeout(st);
    if (!v.trim()) {
        hits.value = null;
        return;
    }
    st = window.setTimeout(() => act(async () => (hits.value = (await get(`/api/laws/search?calc=1&q=${encodeURIComponent(v.trim())}`)).map((h: any) => ({ ...h, short: h.book.short })))), 200);
});
const list = computed(() => hits.value ?? bookLaws.value);
const groups = computed(() => {
    const out: { chapter: string; items: any[] }[] = [];
    for (const l of list.value) {
        const c = hits.value ? `Treffer` : (l.chapter ?? '');
        const last = out[out.length - 1];
        if (last && last.chapter === c) last.items.push(l);
        else out.push({ chapter: c, items: [l] });
    }
    return out;
});

async function addById(id: number) {
    for (const b of books.value) {
        const r = await get(`/api/laws/books/${b.slug}`);
        const l = r.laws.find((x: any) => x.id === id);
        if (l) {
            add({ ...l, short: r.book.short });
            bookSlug.value = b.slug;
            return;
        }
    }
}
function add(l: any, variant = 0) {
    const ex = sel.value.find((s) => s.law.id === l.id && s.variant === variant);
    if (ex) ex.count = Math.min(99, ex.count + 1);
    else sel.value.push({ law: l, short: l.short, variant, count: 1, mode: null, jail: null });
}
function countOf(l: any) {
    return sel.value.filter((s) => s.law.id === l.id).reduce((n, s) => n + s.count, 0);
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
}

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
async function copy() {
    await navigator.clipboard?.writeText(result.value.markdown);
    notice.value = 'Als Text kopiert.';
}
</script>

<template>
    <div class="page">
        <PageHeader sub="Strafenrechner">
            <RouterLink to="/laws" class="btn sm ghost">Zum Gesetzbuch</RouterLink>
        </PageHeader>
        <div v-if="error" class="error-box">{{ error }}</div>
        <div v-if="notice" class="notice" @click="notice = ''">{{ notice }}</div>

        <div class="layout">
            <section class="pick panel">
                <div class="tabs">
                    <button v-for="b in books" :key="b.id" class="btn sm" :class="{ primary: bookSlug === b.slug && !hits }" @click="q = ''; bookSlug = b.slug">
                        {{ b.short }}
                        <span v-if="sel.filter((s) => s.short === b.short).length" class="count">{{ sel.filter((s) => s.short === b.short).reduce((n, s) => n + s.count, 0) }}</span>
                    </button>
                </div>
                <input v-model="q" class="input" placeholder="In allen Gesetzen suchen: § 242, Diebstahl, km/h …" />
                <div class="list">
                    <template v-for="g in groups" :key="g.chapter">
                        <h4 v-if="g.chapter">{{ g.chapter }}</h4>
                        <div v-for="l in g.items" :key="l.id" class="item" :class="{ on: countOf(l) }">
                            <div class="ihead">
                                <strong class="num">§ {{ l.num }}</strong>
                                <span class="grow">{{ l.title }} <span v-if="hits" class="faint small">{{ l.short }}</span></span>
                                <span v-for="t in l.tags" :key="t" class="chip tiny" :class="TAG_TONE[t]">{{ t }}</span>
                                <span v-if="countOf(l)" class="count">{{ countOf(l) }}</span>
                            </div>
                            <div class="variants">
                                <button v-for="(v, vi) in l.variants" :key="vi" class="var" :title="v.extra ?? ''" @click="add(l, Number(vi))">
                                    <span class="vl">{{ v.label || 'Regelfall' }}</span>
                                    <span class="vv">{{ variantSummary(v) }}</span>
                                </button>
                            </div>
                        </div>
                    </template>
                    <p v-if="hits && !hits.length" class="faint">Kein Verstoß mit Strafmaß gefunden.</p>
                </div>
            </section>

            <section class="sum panel">
                <div class="row">
                    <h3 class="grow">Auswahl</h3>
                    <button v-if="sel.length" class="btn sm ghost" @click="clearAll">Leeren</button>
                </div>
                <p v-if="!sel.length" class="faint small">Links auf eine Strafe klicken, um sie hinzuzufügen.</p>
                <div v-for="(s, i) in sel" :key="i" class="srow">
                    <div class="row">
                        <strong>§ {{ s.law.num }} {{ s.short }}</strong>
                        <span class="grow ell">{{ s.law.title }}</span>
                        <button class="x" aria-label="Entfernen" @click="remove(i)">×</button>
                    </div>
                    <div v-if="s.law.variants[s.variant].label" class="faint small">{{ s.law.variants[s.variant].label }}</div>
                    <div class="row ctrls">
                        <label class="small">Anzahl <input v-model.number="s.count" class="input xs" type="number" min="1" max="99" /></label>
                        <select v-if="s.law.variants[s.variant].alt" v-model="s.mode" class="input xs">
                            <option :value="null">Regel: {{ s.law.variants[s.variant].alt.def === 'fine' ? 'Geldstrafe' : 'Haft' }}</option>
                            <option value="jail">Haft</option>
                            <option value="fine">Geldstrafe</option>
                        </select>
                        <label v-if="s.law.variants[s.variant].range && lineOf(i)?.mode !== 'fine'" class="small">
                            Haft
                            <input
                                class="input xs"
                                type="number"
                                :min="s.law.variants[s.variant].range.min"
                                :max="s.law.variants[s.variant].range.max"
                                :value="s.jail ?? lineOf(i)?.jail"
                                @change="setJail(s, $event)"
                            />
                            HE <span class="faint">({{ s.law.variants[s.variant].range.min }}–{{ s.law.variants[s.variant].range.max }})</span>
                        </label>
                        <span class="grow" />
                        <span v-if="lineOf(i)" class="small">{{ variantSummary({ ...lineOf(i), jail: lineOf(i).jail * s.count, fine: lineOf(i).fine * s.count, points: lineOf(i).points * s.count, alt: null }) }}</span>
                    </div>
                    <div v-if="s.law.variants[s.variant].extra" class="faint small">↳ {{ s.law.variants[s.variant].extra }}</div>
                </div>

                <template v-if="result">
                    <label class="row small reduce">
                        Minderung
                        <input v-model.number="reduction" type="range" min="0" max="100" step="5" class="grow" />
                        <strong>{{ reduction }} %</strong>
                    </label>
                    <div class="totals">
                        <div><span class="faint small">Haft</span><strong>{{ result.totals.life ? 'lebenslang' : `${result.totals.jail} HE` }}</strong></div>
                        <div><span class="faint small">Geldstrafe</span><strong>{{ money(result.totals.fine) }}</strong></div>
                        <div><span class="faint small">Punkte</span><strong>{{ result.totals.points }}</strong></div>
                    </div>
                    <p v-if="reduction" class="faint small">Ohne Minderung: {{ result.totals.rawJail }} HE · {{ money(result.totals.rawFine) }}</p>
                    <p v-if="result.totals.life" class="faint small">Lebenslang wird mit 300 HE gerechnet.</p>
                    <button class="btn sm ghost" @click="copy">Als Text kopieren</button>

                    <div v-if="can.citizen || can.doc" class="savebox">
                        <h4>Speichern</h4>
                        <EntityPicker v-if="can.citizen" v-model="who" kind="citizen" :max="1" placeholder="Betroffene Person …" />
                        <label v-if="can.points && who.length && result.totals.points" class="check-row"><input v-model="addPoints" type="checkbox" class="check" /> {{ result.totals.points }} Punkte in die Akte eintragen</label>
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
            </section>
        </div>
    </div>
</template>

<style scoped>
.notice {
    padding: 8px 12px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--ok) 15%, transparent);
    margin-bottom: 10px;
    cursor: pointer;
}
.layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 420px;
    gap: 14px;
    align-items: start;
}
.pick,
.sum {
    padding: 12px;
    display: grid;
    gap: 10px;
}
.sum {
    position: sticky;
    top: 12px;
    max-height: calc(100vh - 100px);
    overflow: auto;
}
.tabs {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
}
.count {
    background: var(--accent);
    color: #fff;
    border-radius: 999px;
    font-size: 11px;
    padding: 0 6px;
    margin-left: 4px;
}
.list {
    max-height: calc(100vh - 250px);
    overflow: auto;
    display: grid;
    gap: 4px;
    align-content: start;
}
.list h4 {
    font-size: 12px;
    color: var(--text-2);
    margin: 10px 0 2px;
}
.item {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 7px 9px;
}
.item.on {
    border-color: var(--accent);
}
.ihead {
    display: flex;
    gap: 8px;
    align-items: center;
    font-size: 13px;
}
.num {
    min-width: 58px;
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
.variants {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 6px;
}
.var {
    display: inline-flex;
    gap: 6px;
    align-items: baseline;
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    border-radius: 6px;
    padding: 3px 8px;
    font-size: 12px;
    cursor: pointer;
    text-align: left;
}
.var:hover {
    border-color: var(--accent);
}
.vl {
    color: var(--text-2);
}
.vv {
    font-weight: 600;
    white-space: nowrap;
}
.row {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
}
h3 {
    margin: 0;
    font-size: 14px;
}
.srow {
    border-bottom: 1px solid var(--border);
    padding-bottom: 8px;
    display: grid;
    gap: 4px;
    font-size: 13px;
}
.ctrls label {
    display: inline-flex;
    gap: 4px;
    align-items: center;
}
.input.xs {
    width: auto;
    max-width: 120px;
    height: 28px;
    padding: 0 6px;
    font-size: 12.5px;
}
input[type='number'].xs {
    width: 64px;
}
.x {
    border: 0;
    background: none;
    color: var(--text-3);
    font-size: 18px;
    cursor: pointer;
}
.reduce input {
    accent-color: var(--accent);
}
.totals {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
}
.totals div {
    background: var(--surface-2);
    border-radius: 8px;
    padding: 10px;
    display: grid;
    gap: 2px;
}
.totals strong {
    font-size: 18px;
}
.savebox {
    display: grid;
    gap: 8px;
    border-top: 1px solid var(--border);
    padding-top: 10px;
}
.savebox h4 {
    margin: 0;
    font-size: 13px;
}
.check-row {
    display: flex;
    gap: 8px;
    align-items: center;
    font-size: 13px;
}
.chip.tiny {
    font-size: 10.5px;
}
@media (max-width: 1100px) {
    .layout {
        grid-template-columns: 1fr;
    }
    .sum {
        position: static;
        max-height: none;
    }
}
</style>
