<script setup lang="ts">
// Strafenrechner im Dokument-Editor (Tiptap-Knoten „penaltyBlock“). Tatbestände suchen und hinzufügen,
// Anzahl/Variante/Haft im Strafrahmen einstellen; der Server rechnet, das Ergebnis wird im Knoten mitgespeichert.
import { NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3';
import { computed, onMounted, ref, watch } from 'vue';
import { post } from '../lib/api';
import { money, variantSummary } from '../lib/laws';
import { loadCalcLaws, parsePenaltyData, searchLaws, type PenaltyData, type PenaltyItem } from '../lib/penaltyBlock';
import Icon from './Icon.vue';

const props = defineProps(nodeViewProps);

const data = ref<PenaltyData>(parsePenaltyData(props.node.attrs.data));
const laws = ref<any[]>([]);
const loadError = ref('');
const q = ref('');
const searchOpen = ref(false);
const error = ref('');
const busy = ref(false);

onMounted(async () => {
    try {
        laws.value = await loadCalcLaws();
    } catch (e: any) {
        loadError.value = e.message ?? 'Gesetze konnten nicht geladen werden.';
    }
});
watch(
    () => props.node.attrs.data,
    (v) => {
        if (v !== JSON.stringify(data.value)) data.value = parsePenaltyData(v);
    },
);

const lawById = (id: number) => laws.value.find((l) => l.id === id);
const hits = computed(() => searchLaws(laws.value, q.value, 10));

function commit(next: PenaltyData) {
    data.value = next;
    props.updateAttributes({ data: JSON.stringify(next) });
}

let timer: number | undefined;
function recalc(items: PenaltyItem[], reduction: number) {
    clearTimeout(timer);
    if (!items.length) return commit({ items: [], reduction });
    // Auswahl sofort übernehmen, Ergebnis kommt kurz danach
    commit({ ...data.value, items, reduction });
    timer = window.setTimeout(async () => {
        busy.value = true;
        try {
            const r = await post<any>('/api/laws/calculate', { items, reduction });
            commit({
                items,
                reduction,
                lines: r.lines.map((l: any) => ({ ref: l.ref, title: l.title, label: l.label, count: l.count, mode: l.mode, jail: l.jail, fine: l.fine, points: l.points, extra: l.extra ?? null })),
                totals: r.totals,
                summary: r.summary,
            });
            error.value = '';
        } catch (e: any) {
            error.value = e.message;
        } finally {
            busy.value = false;
        }
    }, 200);
}

function add(l: any, variant = 0) {
    const items = data.value.items.map((x) => ({ ...x }));
    const ex = items.find((x) => x.lawId === l.id && x.variant === variant);
    if (ex) ex.count = Math.min(99, ex.count + 1);
    else items.push({ lawId: l.id, variant, count: 1, mode: null, jail: null });
    q.value = '';
    recalc(items, data.value.reduction);
}
function change(i: number, patch: Partial<PenaltyItem>) {
    const items = data.value.items.map((x, j) => (j === i ? { ...x, ...patch } : { ...x }));
    recalc(items, data.value.reduction);
}
function step(i: number, d: number) {
    const n = data.value.items[i].count + d;
    if (n < 1) return remove(i);
    change(i, { count: Math.min(99, n) });
}
function remove(i: number) {
    recalc(
        data.value.items.filter((_, j) => j !== i),
        data.value.reduction,
    );
}
function setReduction(e: Event) {
    recalc(
        data.value.items.map((x) => ({ ...x })),
        Number((e.target as HTMLInputElement).value) || 0,
    );
}
function setJail(i: number, e: Event) {
    const it = data.value.items[i];
    const r = lawById(it.lawId)?.variants[it.variant]?.range;
    const n = Number((e.target as HTMLInputElement).value);
    change(i, { jail: r && Number.isFinite(n) && n > 0 ? Math.min(Math.max(Math.round(n), r.min), r.max) : null });
}
function onEnter() {
    const f = hits.value[0];
    if (f && f.variants.length === 1) add(f);
}

const line = (i: number) => data.value.lines?.[i];
const lineSum = (i: number) => {
    const l = line(i);
    const c = data.value.items[i]?.count ?? 1;
    return l ? variantSummary({ jail: l.jail * c, fine: l.fine * c, points: l.points * c, alt: null }) : '…';
};
const t = computed(() => data.value.totals);
</script>

<template>
    <NodeViewWrapper class="pblock-edit" :class="{ sel: selected }" contenteditable="false" data-drag-handle>
        <div class="pe-head">
            <Icon name="laws" :size="16" />
            <span>Strafenrechner</span>
            <span v-if="busy" class="faint small">rechnet …</span>
            <span class="grow" />
            <button type="button" class="pe-x" title="Strafenrechner entfernen" @click="deleteNode()">Entfernen</button>
        </div>

        <div class="pe-search">
            <Icon name="search" :size="15" class="faint" />
            <input
                v-model="q"
                :placeholder="loadError || (laws.length ? 'Tatbestand hinzufügen: 242, § 29 BtMG, Diebstahl …' : 'Lade Gesetze …')"
                :disabled="!laws.length"
                @focus="searchOpen = true"
                @blur="searchOpen = false"
                @keydown.enter.prevent="onEnter"
                @keydown.esc="q = ''"
            />
        </div>
        <div v-if="q && searchOpen" class="pe-hits" @mousedown.prevent>
            <template v-for="l in hits" :key="l.id">
                <button v-if="l.variants.length === 1" type="button" class="pe-hit" @click="add(l)">
                    <b>§ {{ l.num }} {{ l.short }}</b>
                    <span class="ttl">{{ l.title }}</span>
                    <span class="val">{{ variantSummary(l.variants[0]) }}</span>
                </button>
                <div v-else class="pe-multi">
                    <div class="pe-hit static">
                        <b>§ {{ l.num }} {{ l.short }}</b>
                        <span class="ttl">{{ l.title }}</span>
                    </div>
                    <button v-for="(v, vi) in l.variants" :key="vi" type="button" class="pe-var" @click="add(l, Number(vi))">
                        <span>{{ v.label || 'Regelfall' }}</span>
                        <span class="val">{{ variantSummary(v) }}</span>
                    </button>
                </div>
            </template>
            <div v-if="!hits.length" class="faint small pe-none">Kein Tatbestand gefunden.</div>
        </div>

        <div v-if="error" class="pe-err">{{ error }}</div>

        <div v-if="data.items.length" class="pe-list">
            <div v-for="(it, i) in data.items" :key="`${it.lawId}-${it.variant}`" class="pe-row">
                <div class="pe-name">
                    <b>{{ line(i)?.ref ?? (lawById(it.lawId) ? `§ ${lawById(it.lawId).num} ${lawById(it.lawId).short}` : `#${it.lawId}`) }}</b>
                    {{ line(i)?.title ?? lawById(it.lawId)?.title }}
                    <span v-if="line(i)?.label" class="faint"> – {{ line(i)?.label }}</span>
                </div>
                <div class="pe-ctl">
                    <template v-if="lawById(it.lawId)?.variants[it.variant]?.alt">
                        <select :value="it.mode ?? lawById(it.lawId).variants[it.variant].alt.def" title="Haft oder Geldstrafe" @change="change(i, { mode: ($event.target as HTMLSelectElement).value as any })">
                            <option value="jail">Haft</option>
                            <option value="fine">Geldstrafe</option>
                        </select>
                    </template>
                    <label v-if="lawById(it.lawId)?.variants[it.variant]?.range && (it.mode ?? lawById(it.lawId).variants[it.variant].alt?.def) !== 'fine'" class="pe-jail" :title="`Strafrahmen ${lawById(it.lawId).variants[it.variant].range.min}–${lawById(it.lawId).variants[it.variant].range.max} HE`">
                        <input type="number" :value="it.jail ?? line(i)?.jail ?? ''" :min="lawById(it.lawId).variants[it.variant].range.min" :max="lawById(it.lawId).variants[it.variant].range.max" @change="setJail(i, $event)" />
                        HE
                    </label>
                    <div class="pe-count">
                        <button type="button" title="Weniger" @click="step(i, -1)">−</button>
                        <span>{{ it.count }}</span>
                        <button type="button" title="Mehr" @click="step(i, 1)">+</button>
                    </div>
                    <span class="pe-sum">{{ lineSum(i) }}</span>
                    <button type="button" class="pe-del" title="Entfernen" @click="remove(i)">×</button>
                </div>
            </div>
        </div>
        <p v-else class="faint small pe-empty">Noch keine Tatbestände. Oben suchen und hinzufügen.</p>

        <div class="pe-foot">
            <label class="pe-red">
                Minderung
                <input type="range" min="0" max="100" step="5" :value="data.reduction" @change="setReduction" />
                <b>{{ data.reduction }} %</b>
            </label>
            <div v-if="t && data.items.length" class="pe-tot">
                <span><b>{{ t.life ? 'lebenslang' : `${t.jail} HE` }}</b> Haft</span>
                <span><b>{{ money(t.fine) }}</b> Geld</span>
                <span><b>{{ t.points }}</b> Punkte</span>
            </div>
        </div>
    </NodeViewWrapper>
</template>

<style scoped>
.pblock-edit {
    margin: 0.8em 0;
    border: 1px solid var(--ink-line);
    border-radius: 6px;
    background: var(--paper-code, rgba(0, 0, 0, 0.03));
    font: 400 13px/1.4 var(--font, system-ui);
    color: var(--ink);
    user-select: none;
}
.pblock-edit.sel {
    outline: 2px solid var(--accent, #8b5cf6);
}
.pe-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 10px;
    border-bottom: 1px solid var(--ink-line);
    font-weight: 700;
}
.grow {
    flex: 1;
}
.pe-x,
.pe-del,
.pe-count button {
    border: 1px solid var(--ink-line);
    border-radius: 4px;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font: inherit;
}
.pe-x {
    padding: 2px 8px;
    font-size: 12px;
    font-weight: 500;
}
.pe-search {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 8px 10px 0;
    padding: 0 8px;
    border: 1px solid var(--ink-line);
    border-radius: 4px;
    background: var(--paper, #fff);
}
.pe-search input {
    flex: 1;
    min-width: 0;
    height: 32px;
    border: 0;
    outline: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    user-select: text;
}
.pe-hits {
    margin: 4px 10px 0;
    max-height: 260px;
    overflow-y: auto;
    border: 1px solid var(--ink-line);
    border-radius: 4px;
    background: var(--paper, #fff);
}
.pe-hit,
.pe-var {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 8px;
    align-items: center;
    width: 100%;
    padding: 6px 10px;
    border: 0;
    border-bottom: 1px solid var(--ink-line);
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
}
.pe-hit:hover,
.pe-var:hover {
    background: color-mix(in srgb, var(--accent, #8b5cf6) 10%, transparent);
}
.pe-hit.static {
    cursor: default;
}
.pe-hit.static:hover {
    background: transparent;
}
.pe-var {
    grid-template-columns: minmax(0, 1fr) auto;
    padding-left: 28px;
}
.ttl {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.val,
.pe-sum {
    font-weight: 600;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}
.pe-none,
.pe-empty {
    padding: 8px 10px;
    margin: 0;
}
.pe-err {
    margin: 6px 10px 0;
    color: #c0392b;
}
.pe-list {
    margin-top: 8px;
}
.pe-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    padding: 6px 10px;
    border-top: 1px solid var(--ink-line);
}
.pe-name {
    flex: 1 1 220px;
    min-width: 0;
}
.pe-ctl {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
}
.pe-ctl select,
.pe-jail input {
    height: 26px;
    border: 1px solid var(--ink-line);
    border-radius: 4px;
    background: var(--paper, #fff);
    color: inherit;
    font: inherit;
}
.pe-jail input {
    width: 56px;
    padding: 0 4px;
}
.pe-count {
    display: inline-flex;
    align-items: center;
    gap: 4px;
}
.pe-count button,
.pe-del {
    width: 24px;
    height: 24px;
    line-height: 1;
}
.pe-count span {
    min-width: 18px;
    text-align: center;
    font-weight: 700;
}
.pe-sum {
    min-width: 80px;
    text-align: right;
}
.pe-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    padding: 8px 10px;
    border-top: 1px solid var(--ink-line);
}
.pe-red {
    display: flex;
    align-items: center;
    gap: 8px;
}
.pe-tot {
    display: flex;
    gap: 14px;
    margin-left: auto;
}
.pe-tot b {
    font-size: 14px;
}
</style>
