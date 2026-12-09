<script setup lang="ts">
import { ask, askText } from '../lib/dialog';
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import GtaMap, { type LegendEntry, type MapItem } from '../components/GtaMap.vue';
import PageHeader from '../components/PageHeader.vue';
import { api, get, post, put } from '../lib/api';
import { DISPATCH_STATUS, MODE_LABELS, SOURCE_LABELS, UNIT_STATUS, describeFeed } from '../lib/dispatch';
import { ago, dateTime } from '../lib/format';
import { session } from '../lib/session';
import { MAP_STATUS, MAP_STATUS_ORDER, dispatchColor, fmsStatusKey, unitStatusKey } from '../lib/mapStatus';
import EmdUnitSettings from '../components/EmdUnitSettings.vue';
import UnitIconBadge from '../components/UnitIconBadge.vue';

const route = useRoute();
const router = useRouter();
const tab = ref<'live' | 'archive' | 'units' | 'vehicles' | 'settings'>((route.query.tab as any) ?? 'live');
watch(tab, (t) => router.replace({ query: { ...route.query, tab: t === 'live' ? undefined : t } }));

const st = ref<any>(null);
const error = ref('');
const notice = ref('');
const factionSel = ref<number | null>(null);
const qf = () => (factionSel.value ? `?faction=${factionSel.value}` : '');
let timer: number | undefined;

async function load() {
    try {
        st.value = await get(`/api/dispatch/state${qf()}`);
        if (!factionSel.value && st.value.faction) factionSel.value = st.value.faction.id;
        error.value = '';
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(async () => {
    await load();
    // Aus der Livemap: „Einsatz hier erstellen“
    if (route.query.x && route.query.y && st.value?.can.create) {
        await openCreate({ x: Number(route.query.x), y: Number(route.query.y) });
        router.replace({ query: {} });
    }
    timer = window.setInterval(() => {
        if (!document.hidden) load();
    }, 3000);
});
onUnmounted(() => clearInterval(timer));
watch(factionSel, (n, o) => o && load());

async function act(fn: () => Promise<unknown>, msg?: string) {
    try {
        await fn();
        if (msg) notice.value = msg;
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}
const q = (url: string) => url + qf();

const unitById = computed(() => new Map<number, any>((st.value?.units ?? []).map((u: any) => [u.id, u])));
const mine = computed(() => (st.value?.myUnit ? unitById.value.get(st.value.myUnit) : null));
const myPending = computed(() => (mine.value?.assignments ?? []).filter((a: any) => a.state === 'pending'));
const myActive = computed(() => (mine.value?.assignments ?? []).filter((a: any) => a.state === 'accepted'));
const dispatchById = computed(() => new Map<number, any>((st.value?.dispatches ?? []).map((d: any) => [d.id, d])));
// Suche in der Einsatzliste (Nummer, Text, PLZ, Melder, Einheit)
const dispatchFilter = ref('');
const dispatchesShown = computed(() => {
    const q = dispatchFilter.value.trim().toLowerCase();
    const list = st.value?.dispatches ?? [];
    if (!q) return list;
    return list.filter((d: any) =>
        [`#${d.id}`, d.message, d.postal, d.creatorName, ...d.units.map((u: any) => unitById.value.get(u.unitId)?.name), ...d.units.map((u: any) => unitById.value.get(u.unitId)?.initials)].some((v) => String(v ?? '').toLowerCase().includes(q)),
    );
});

// ---------------------------------------------------------------- Auswahl / Detail
const selected = ref<number | null>(null);
const detail = ref<any>(null);
async function openDispatch(id: number) {
    selected.value = id;
    try {
        detail.value = await get(q(`/api/dispatch/dispatches/${id}`));
    } catch (e: any) {
        error.value = e.message;
    }
}
watch(st, () => {
    if (selected.value && tab.value === 'live') openDispatch(selected.value);
});

const statusForm = reactive({ status: '', reason: '' });
async function setStatus(id: number, status: string, reason?: string) {
    if ((status === 'cancelled' || status === 'completed' || status === 'need_assistance') && reason === undefined) {
        statusForm.status = status;
        statusForm.reason = '';
        return;
    }
    await act(() => post(q(`/api/dispatch/dispatches/${id}/status`), { status, reason: reason || null }));
    statusForm.status = '';
}

// ---------------------------------------------------------------- Neuer Einsatz
const createOpen = ref(false);
const targets = ref<any[]>([]);
const form = reactive({ message: '', description: '', postal: '', x: null as number | null, y: null as number | null, anon: false, targets: [] as number[], useMyPos: true });
async function openCreate(pos?: { x: number; y: number }) {
    createOpen.value = true;
    Object.assign(form, { message: '', description: '', postal: '', x: pos?.x ?? null, y: pos?.y ?? null, anon: false, useMyPos: !pos });
    targets.value = await get('/api/dispatch/targets').catch(() => []);
    form.targets = st.value?.faction ? [st.value.faction.id] : [];
}
async function submitCreate() {
    const body: any = { message: form.message, description: form.description || null, anon: form.anon, targets: form.targets };
    if (form.x != null) Object.assign(body, { x: form.x, y: form.y });
    else if (form.postal) body.postal = form.postal;
    await act(async () => {
        const r = await post<{ id: number; duplicateOf: number | null }>('/api/dispatch/dispatches', body);
        createOpen.value = false;
        notice.value = r.duplicateOf ? `Als weitere Meldung zu Einsatz #${r.duplicateOf} zusammengeführt.` : `Einsatz #${r.id} erstellt.`;
        openDispatch(r.duplicateOf ?? r.id);
    });
}

// ---------------------------------------------------------------- Karte
const showMap = ref(true);
// Ebenen der Leitstellen-Karte; markiert = Einheit, deren Position auf der Karte hervorgehoben ist
const mapLayers = reactive({ dispatches: true, units: true, emd: true, others: true, cluster: true });
const markedUnit = ref<string | null>(null);
const mapCounts = computed(() => ({
    dispatches: (st.value?.dispatches ?? []).filter((d: any) => d.x != null).length,
    units: (st.value?.units ?? []).filter((u: any) => u.position).length,
    emd: (st.value?.emd?.vehicles ?? []).filter((v: any) => v.position).length,
    others: (st.value?.onDuty ?? []).filter((p: any) => !p.unit && p.position).length,
}));
const mapItems = computed<MapItem[]>(() => {
    if (!st.value) return [];
    const items: MapItem[] = [];
    const mark = markedUnit.value;
    if (mapLayers.dispatches)
        for (const d of st.value.dispatches) {
            if (d.x == null) continue;
            items.push({
                id: `d${d.id}`,
                kind: 'dispatch',
                x: d.x,
                y: d.y,
                color: dispatchColor(d.status),
                label: `#${d.id}`,
                title: d.message,
                pulse: d.status === 'need_assistance' || (d.status === 'new' && Date.now() - new Date(d.createdAt).getTime() < 60000),
                important: d.status === 'need_assistance',
                selected: selected.value === d.id,
                // Verbindung zu den zugewiesenen bzw. angefragten Einheiten (gestrichelt = angefragt)
                links: d.units.map((u: any) => ({ to: `u${u.unitId}`, pending: u.state === 'pending' })),
            });
        }
    if (mapLayers.units)
        for (const u of st.value.units) {
            if (!u.position) continue;
            const s = unitStatusKey(u.status);
            items.push({
                id: `u${u.id}`,
                kind: 'player',
                x: u.position.x,
                y: u.position.y,
                color: MAP_STATUS[s].color,
                ring: u.color,
                status: s,
                label: u.initials,
                title: `${u.name} · ${UNIT_STATUS[u.status].label}`,
                selected: mark === `u${u.id}`,
                important: mine.value?.id === u.id,
            });
        }
    // Emergency-Dispatch-Fahrzeuge (Funkrufname + FMS-Status); deren Besatzung nicht noch einmal einzeln zeigen
    const inEmd = new Set<string>();
    for (const v of st.value.emd?.vehicles ?? []) {
        for (const c of v.crew) if (c.identifier) inEmd.add(c.identifier);
        if (!v.position || !mapLayers.emd) continue;
        const s = fmsStatusKey(v.status);
        items.push({
            id: `e${v.callsign}`,
            kind: 'player',
            x: v.position.x,
            y: v.position.y,
            color: MAP_STATUS[s].color,
            icon: v.icon,
            fill: v.color,
            status: s,
            label: `${v.label || v.callsign}${v.status ? ` · S${v.status}` : ''}`,
            title: `${v.callsign}${v.statusText ? ` · ${v.statusText}` : ''} · ${v.crew.map((c: any) => c.name).join(', ')}`,
            selected: mark === `e${v.callsign}`,
            important: s === 'alarm',
        });
    }
    // Kollegen im Dienst ohne Einheit (wie FiveNet-Leitstelle: alle Kräfte auf der Karte)
    if (mapLayers.others)
        for (const p of st.value.onDuty ?? []) {
            if (p.unit || !p.position || inEmd.has(p.identifier)) continue;
            items.push({
                id: `p${p.identifier}`,
                kind: 'player',
                x: p.position.x,
                y: p.position.y,
                heading: p.position.heading,
                color: MAP_STATUS.off.color,
                status: 'off',
                label: p.name.split(' ')[0],
                title: `${p.name} · ohne Einheit${p.position.inVehicle ? ' · im Fahrzeug' : ''}`,
                selected: mark === `p${p.identifier}`,
            });
        }
    return items;
});
const mapLegend = computed<LegendEntry[]>(() => {
    const used = new Set(mapItems.value.map((i) => i.status).filter(Boolean));
    return [
        ...MAP_STATUS_ORDER.filter((k) => used.has(k)).map((k) => ({ label: MAP_STATUS[k].label, color: MAP_STATUS[k].color })),
        ...(mapCounts.value.dispatches
            ? [
                  { label: 'Einsatz offen', color: dispatchColor('new'), shape: 'diamond' as const },
                  { label: 'Einsatz in Bearbeitung', color: dispatchColor('assigned'), shape: 'diamond' as const },
                  { label: 'Verstärkung benötigt', color: dispatchColor('need_assistance'), shape: 'diamond' as const },
              ]
            : []),
    ];
});
// FMS-Status: 1/2 frei (grün), 3/4/7/8 im Einsatz, 5/0 Sprechwunsch/Notruf (rot), 6 nicht einsatzbereit (grau)
const emdTone = (s: string | null) => (s === '0' || s === '5' ? 'bad' : s === '1' || s === '2' ? 'ok' : s === '6' || s == null ? '' : 'warn');
const emdOpen = ref<string | null>(null);
// Sprechwünsche (Status 5) und Notrufe (Status 0) zuerst
const emdSorted = computed(() =>
    [...(st.value?.emd?.vehicles ?? [])].sort((a: any, b: any) => Number(!['0', '5'].includes(a.status)) - Number(!['0', '5'].includes(b.status)) || a.callsign.localeCompare(b.callsign, 'de')),
);
const emdAlerts = computed(() => (st.value?.emd?.vehicles ?? []).filter((v: any) => v.status === '0' || v.status === '5'));
const focus = ref<{ x: number; y: number; zoom?: number } | null>(null);
function onMapSelect(id: string) {
    if (id.startsWith('d')) {
        markedUnit.value = null;
        openDispatch(Number(id.slice(1)));
        return;
    }
    // Einheit / Fahrzeug / Kollege: auf der Karte hervorheben, in der Liste markieren
    markedUnit.value = markedUnit.value === id ? null : id;
    if (id.startsWith('e')) emdOpen.value = id.slice(1);
    if (id.startsWith('u')) document.getElementById(`unit-${id.slice(1)}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function onMapClear() {
    markedUnit.value = null;
}
// Einheit aus der Liste auf der Karte zeigen
function showOnMap(key: string, pos: { x: number; y: number } | null) {
    markedUnit.value = key;
    if (pos) {
        showMap.value = true;
        focus.value = { x: pos.x, y: pos.y, zoom: 0 };
    }
}
const ctxMenu = ref<{ x: number; y: number; cx: number; cy: number } | null>(null);
function onMapContext(p: { x: number; y: number; clientX: number; clientY: number }) {
    if (!st.value?.can.create) return;
    ctxMenu.value = { x: p.x, y: p.y, cx: p.clientX, cy: p.clientY };
}

// ---------------------------------------------------------------- Disponent: Zuweisung
const assignFor = ref<number | null>(null);
async function assign(dispatchId: number, unitId: number, mode: 'request' | 'force') {
    await act(() => post(q(`/api/dispatch/dispatches/${dispatchId}/assign`), { unitId, mode }));
    assignFor.value = null;
}
const memberFor = ref<number | null>(null);
async function panic() {
    if (await ask('Panikknopf auslösen? Alle Kollegen im Dienst werden alarmiert.')) act(() => post('/api/dispatch/panic'), 'Panikknopf ausgelöst.');
}
async function decline(id: number) {
    const r = await askText('Einsatz ablehnen. Grund (optional):', { confirmLabel: 'Ablehnen' });
    if (r === null) return;
    const reason = r || undefined;
    act(() => post(q(`/api/dispatch/dispatches/${id}/decline`), { reason }));
}

// ---------------------------------------------------------------- Archiv
const arch = reactive({ q: '', status: '', from: '', to: '', page: 0 });
const archive = ref<{ total: number; items: any[] }>({ total: 0, items: [] });
async function loadArchive() {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(arch)) if (v !== '' && v != null) p.set(k, String(v));
    if (factionSel.value) p.set('faction', String(factionSel.value));
    try {
        archive.value = await get(`/api/dispatch/archive?${p}`);
    } catch (e: any) {
        error.value = e.message;
    }
}
watch(
    () => [tab.value, arch.status, arch.from, arch.to, arch.page],
    () => tab.value === 'archive' && loadArchive(),
    { immediate: true },
);

// ---------------------------------------------------------------- Einheiten verwalten
const unitForm = ref<any>(null);
const bulk = reactive({ prefix: 'Streife', initials: 'S', from: 1, to: 5, color: '#3b82f6' });
function editUnit(u?: any) {
    unitForm.value = u
        ? { id: u.id, name: u.name, initials: u.initials, color: u.color, description: u.description ?? '', homePostal: u.homePostal ?? '', noAuto: u.noAuto }
        : { id: null, name: '', initials: '', color: '#3b82f6', description: '', homePostal: '', noAuto: false };
}
async function saveUnit() {
    const f = unitForm.value;
    const body = { name: f.name, initials: f.initials, color: f.color, description: f.description || null, homePostal: f.homePostal || null, noAuto: f.noAuto };
    await act(async () => {
        if (f.id) await put(q(`/api/dispatch/units/${f.id}`), body);
        else await post(q('/api/dispatch/units'), body);
        unitForm.value = null;
    }, 'Einheit gespeichert.');
}
async function moveUnit(i: number, dir: -1 | 1) {
    const ids = st.value.units.map((u: any) => u.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await act(() => put(q('/api/dispatch/units-order'), { ids }));
}
async function removeUnit(u: any) {
    if (!(await ask(`Einheit „${u.name}“ löschen?`))) return;
    await act(() => api('DELETE', q(`/api/dispatch/units/${u.id}`)), 'Einheit gelöscht.');
}

// ---------------------------------------------------------------- Einstellungen
const settings = ref<any>(null);
const presetsText = ref('');
watch(tab, (t) => {
    if (t === 'settings' && st.value) {
        settings.value = { ...st.value.settings };
        presetsText.value = st.value.settings.presets.join('\n');
    }
});
async function saveSettings() {
    const body = { ...settings.value, presets: presetsText.value.split('\n').map((s: string) => s.trim()).filter(Boolean) };
    await act(() => put(q('/api/dispatch/settings'), body), 'Einstellungen gespeichert.');
}

const unitName = (id: number | null) => (id ? unitById.value.get(id)?.name : undefined);
const canEditDispatch = (d: any) => st.value?.can.operate || d.creator === session.me?.citizen?.identifier;
const editing = ref<any>(null);
async function saveEdit() {
    const e = editing.value;
    await act(async () => {
        await api('PATCH', q(`/api/dispatch/dispatches/${e.id}`), { message: e.message, description: e.description || null, ...(e.postal !== e.origPostal ? { postal: e.postal || null, x: null, y: null } : {}) });
        editing.value = null;
    }, 'Einsatz gespeichert.');
}
</script>

<template>
    <div class="page">
        <PageHeader sub="Einsätze, Einheiten und Zuweisung. Aktualisiert sich alle 3 Sekunden." />
        <div v-if="error" class="error-box" @click="error = ''">{{ error }}</div>
        <div v-if="notice" class="notice" @click="notice = ''">{{ notice }}</div>

        <template v-if="st">
            <div class="bar">
                <select v-if="st.factions" v-model="factionSel" class="input">
                    <option v-for="f in st.factions" :key="f.id" :value="f.id">{{ f.label }}</option>
                </select>
                <span class="chip" :title="MODE_LABELS[st.mode.effective]">
                    Modus: {{ { manual: 'Manuell', central: 'Zentrale', auto: 'Automatisch' }[st.mode.effective as string] }}
                    <span v-if="st.mode.configured !== st.mode.effective" class="faint">(Ausweichmodus, kein Disponent)</span>
                </span>
                <span class="chip">
                    <span class="dot" :class="st.dispatchers.length ? 'ok' : ''" />
                    {{ st.dispatchers.length ? `Disponent: ${st.dispatchers.map((d: any) => d.name).join(', ')}` : 'Kein Disponent' }}
                </span>
                <span v-if="!st.gameConnected" class="chip warn">Spielserver nicht verbunden</span>
                <span class="grow" />
                <button v-if="st.can.operate" class="btn sm" :class="{ primary: !st.can.dispatcher }" @click="act(() => post(q('/api/dispatch/signon'), { on: !st.can.dispatcher }))">
                    {{ st.can.dispatcher ? 'Als Disponent abmelden' : 'Als Disponent anmelden' }}
                </button>
                <button v-if="st.can.create" class="btn sm primary" @click="openCreate()">Neuer Einsatz</button>
                <nav class="tabs">
                    <button :class="{ on: tab === 'live' }" @click="tab = 'live'">Live</button>
                    <button :class="{ on: tab === 'archive' }" @click="tab = 'archive'">Archiv</button>
                    <button v-if="st.can.units" :class="{ on: tab === 'units' }" @click="tab = 'units'">Einheiten</button>
                    <button v-if="st.can.units" :class="{ on: tab === 'vehicles' }" @click="tab = 'vehicles'">Fahrzeuge</button>
                    <button v-if="st.can.units" :class="{ on: tab === 'settings' }" @click="tab = 'settings'">Einstellungen</button>
                </nav>
            </div>

            <!-- Eigene Einheit -->
            <section v-if="tab === 'live' && session.me?.citizen && st.faction" class="panel mine">
                <template v-if="mine">
                    <span class="badge" :style="{ background: mine.color }">{{ mine.initials }}</span>
                    <div>
                        <strong>{{ mine.name }}</strong>
                        <div class="faint small">{{ mine.members.map((m: any) => m.name).join(', ') }}</div>
                    </div>
                    <div class="seg">
                        <button v-for="(s, k) in UNIT_STATUS" :key="k" :class="{ on: mine.status === k }" @click="act(() => post(q(`/api/dispatch/units/${mine.id}/status`), { status: k }))">{{ s.label }}</button>
                    </div>
                    <span class="grow" />
                    <button class="btn sm ghost" @click="act(() => post('/api/dispatch/units/leave'))">Einheit verlassen</button>
                    <button v-if="st.inGame" class="btn sm danger" @click="panic">Panikknopf</button>
                </template>
                <template v-else>
                    <span class="muted">Du bist in keiner Einheit.</span>
                    <select class="input" @change="act(() => post(q(`/api/dispatch/units/${($event.target as HTMLSelectElement).value}/join`)))">
                        <option value="">Einheit beitreten …</option>
                        <option v-for="u in st.units" :key="u.id" :value="u.id">{{ u.name }} ({{ u.members.length }})</option>
                    </select>
                    <span v-if="!st.units.length" class="faint small">Noch keine Einheiten angelegt.</span>
                </template>
            </section>

            <!-- Anfragen an die eigene Einheit -->
            <section v-for="a in myPending" :key="a.dispatchId" class="panel request">
                <strong>Anfrage: Einsatz #{{ a.dispatchId }}</strong>
                <span>{{ dispatchById.get(a.dispatchId)?.message }}</span>
                <span class="faint small" v-if="a.expiresAt">läuft ab {{ ago(a.expiresAt) }}</span>
                <span class="grow" />
                <button class="btn sm primary" @click="act(() => post(q(`/api/dispatch/dispatches/${a.dispatchId}/take`)), 'Einsatz angenommen.')">Annehmen</button>
                <button class="btn sm" @click="decline(a.dispatchId)">Ablehnen</button>
            </section>

            <!-- LIVE -->
            <div v-if="tab === 'live'" class="live" :class="{ nomap: !showMap }">
                <section class="col">
                    <header class="colhead">
                        <h3>Einsätze <span class="faint">{{ st.dispatches.length }}</span></h3>
                        <button class="btn sm ghost" @click="showMap = !showMap">{{ showMap ? 'Karte ausblenden' : 'Karte zeigen' }}</button>
                    </header>
                    <input v-if="st.dispatches.length > 4" v-model="dispatchFilter" class="input sm" placeholder="Einsätze filtern: #Nr, Text, PLZ, Einheit" />
                    <p v-if="!st.dispatches.length" class="faint">Keine offenen Einsätze.</p>
                    <p v-else-if="!dispatchesShown.length" class="faint small">Kein Einsatz passt zum Filter.</p>
                    <button v-for="d in dispatchesShown" :key="d.id" class="card" :class="{ sel: selected === d.id, mine: myActive.some((a: any) => a.dispatchId === d.id) }" @click="openDispatch(d.id)">
                        <div class="row">
                            <strong>#{{ d.id }}</strong>
                            <span class="chip tiny" :class="DISPATCH_STATUS[d.status].tone">{{ DISPATCH_STATUS[d.status].label }}</span>
                            <span v-if="d.escalated" class="chip tiny bad">eskaliert</span>
                            <span v-if="d.duplicates" class="chip tiny">+{{ d.duplicates }} Meldungen</span>
                            <span class="grow" />
                            <span class="faint small">{{ ago(d.createdAt) }}</span>
                        </div>
                        <div class="msg">{{ d.message }}</div>
                        <div class="row small faint">
                            <span v-if="d.postal">PLZ {{ d.postal }}</span>
                            <span>{{ d.creatorName }}</span>
                            <span class="grow" />
                            <span v-for="u in d.units" :key="u.unitId" class="badge sm" :class="{ pending: u.state === 'pending' }" :style="{ background: unitById.get(u.unitId)?.color ?? '#666' }" :title="u.state === 'pending' ? 'angefragt' : 'zugewiesen'">
                                {{ unitById.get(u.unitId)?.initials ?? '?' }}
                            </span>
                        </div>
                    </button>
                </section>

                <section class="col">
                    <!-- Emergency Dispatch: besetzte Fahrzeuge mit FMS-Status, Funk und Einsatz -->
                    <template v-if="st.emd">
                        <h3>Fahrzeuge <span class="faint">{{ st.emd.vehicles.length }} besetzt · Emergency Dispatch</span></h3>
                        <div v-for="v in emdAlerts" :key="`a${v.callsign}`" class="emd-alert" :class="v.status === '0' ? 'bad' : 'warn'">
                            <strong>{{ v.status === '0' ? 'NOTRUF' : 'Sprechwunsch' }}</strong> {{ v.callsign }}
                            <span class="faint small">{{ v.crew.map((c: any) => c.name).join(', ') }}<template v-if="v.radioChannel"> · Kanal {{ v.radioChannel }}</template></span>
                            <button v-if="v.position" class="btn sm ghost" @click="showOnMap(`e${v.callsign}`, v.position)">Zeigen</button>
                        </div>
                        <p v-if="!st.emd.vehicles.length" class="faint small">Kein Fahrzeug besetzt.</p>
                        <div v-for="v in emdSorted" :key="v.callsign" class="unit emd" :class="{ open: emdOpen === v.callsign, marked: markedUnit === `e${v.callsign}` }" @click="emdOpen = emdOpen === v.callsign ? null : v.callsign">
                            <span class="vico">
                                <UnitIconBadge :icon="v.icon" :color="v.color" />
                                <span class="fms sm" :class="emdTone(v.status)" :title="v.statusText ?? ''">{{ v.status ?? '–' }}</span>
                            </span>
                            <div class="grow">
                                <div class="row">
                                    <strong>{{ v.label || v.callsign }}</strong>
                                    <span v-if="v.label" class="faint small">{{ v.callsign }}</span>
                                    <span v-if="v.statusText" class="faint small">{{ v.statusText }}</span>
                                </div>
                                <div class="small faint">
                                    {{ [v.vehicleType, v.radioChannel ? `Funk ${v.radioMode ? v.radioMode + ' ' : ''}${v.radioChannel}` : '', v.dispatch ? `Einsatz ${v.dispatch}` : ''].filter(Boolean).join(' · ') }}
                                </div>
                                <div v-if="emdOpen === v.callsign" class="small">
                                    <div v-for="c in v.crew" :key="c.source">{{ c.name }}</div>
                                    <button v-if="v.position" class="btn sm ghost" @click.stop="showOnMap(`e${v.callsign}`, v.position)">Auf Karte zeigen</button>
                                </div>
                                <div v-else class="small">{{ v.crew.map((c: any) => c.name).join(', ') }}</div>
                            </div>
                        </div>
                        <template v-if="st.emd.control.length">
                            <h3 class="mt">Leitstellen besetzt</h3>
                            <div v-for="c in st.emd.control" :key="c.name" class="small">{{ c.name }}<span v-if="c.radioChannel" class="faint"> · Kanal {{ c.radioChannel }}</span></div>
                        </template>
                        <template v-if="st.emd.channels.length">
                            <h3 class="mt">Funk</h3>
                            <div v-for="ch in st.emd.channels" :key="ch.channel" class="chan">
                                <span class="chip tiny">{{ ch.channel }}</span>
                                <span class="small">{{ [...ch.control.map((n: string) => `Leitstelle ${n}`), ...ch.vehicles].join(', ') }}</span>
                            </div>
                        </template>
                        <h3 class="mt">Einheiten (VantPad)</h3>
                    </template>
                    <h3 v-else>Einheiten <span class="faint">{{ st.units.filter((u: any) => u.members.length).length }} besetzt</span></h3>
                    <p v-if="!st.units.length" class="faint">
                        Noch keine Einheiten.
                        <a v-if="st.can.units" href="#" @click.prevent="tab = 'units'">Jetzt anlegen</a>
                    </p>
                    <div v-for="u in st.units" :id="`unit-${u.id}`" :key="u.id" class="unit" :class="{ empty: !u.members.length, marked: markedUnit === `u${u.id}` || (detail && detail.units.some((x: any) => x.unitId === u.id)) }">
                        <span class="badge" :style="{ background: u.color }">{{ u.initials }}</span>
                        <div class="grow">
                            <div class="row">
                                <strong>{{ u.name }}</strong>
                                <span class="chip tiny" :class="UNIT_STATUS[u.status].tone">{{ UNIT_STATUS[u.status].label }}</span>
                            </div>
                            <div class="small faint">
                                <template v-if="u.members.length">
                                    <span v-for="m in u.members" :key="m.identifier" class="member">
                                        <span class="dot" :class="m.online ? 'ok' : ''" />{{ m.name }}
                                        <button v-if="st.can.operate" class="x" title="Aus Einheit nehmen" @click="act(() => post(q(`/api/dispatch/units/${u.id}/members`), { identifier: m.identifier, action: 'remove' }))">×</button>
                                    </span>
                                </template>
                                <span v-else>unbesetzt</span>
                                <span v-for="a in u.assignments" :key="a.dispatchId"> · #{{ a.dispatchId }}{{ a.state === 'pending' ? ' (angefragt)' : '' }}</span>
                            </div>
                        </div>
                        <div v-if="st.can.operate" class="unit-actions">
                            <select class="input sm" :value="u.status" @change="act(() => post(q(`/api/dispatch/units/${u.id}/status`), { status: ($event.target as HTMLSelectElement).value }))">
                                <option v-for="(s, k) in UNIT_STATUS" :key="k" :value="k">{{ s.label }}</option>
                            </select>
                            <button class="btn sm ghost" @click="memberFor = memberFor === u.id ? null : u.id">Einteilen</button>
                        </div>
                        <button v-if="u.position && showMap" class="btn sm ghost" title="Auf der Karte zeigen" @click="showOnMap(`u${u.id}`, u.position)">Karte</button>
                        <div v-if="memberFor === u.id" class="assign-list">
                            <p v-if="!st.onDuty.length" class="faint small">Niemand im Dienst.</p>
                            <button v-for="p in st.onDuty" :key="p.identifier" class="btn sm" :disabled="u.members.some((m: any) => m.identifier === p.identifier)" @click="act(() => post(q(`/api/dispatch/units/${u.id}/members`), { identifier: p.identifier, action: 'add' }))">
                                {{ p.name }}<span v-if="p.unit" class="faint"> ({{ p.unit }})</span>
                            </button>
                        </div>
                    </div>

                    <h3 class="mt">Aktivität</h3>
                    <ul class="feed">
                        <li v-for="a in st.feed" :key="a.id">
                            <span class="faint small">{{ dateTime(a.at).split(', ')[1] }}</span>
                            <a v-if="a.dispatchId" href="#" @click.prevent="openDispatch(a.dispatchId)">{{ describeFeed(a, unitName(a.unitId)) }}</a>
                            <span v-else>{{ describeFeed(a, unitName(a.unitId)) }}</span>
                            <span class="faint small"> · {{ a.actor }}</span>
                        </li>
                    </ul>
                </section>

                <section v-if="showMap" class="col mapcol">
                    <div class="mapbar" role="group" aria-label="Ebenen der Karte">
                        <button type="button" class="lchip" :class="{ on: mapLayers.dispatches }" :aria-pressed="mapLayers.dispatches" @click="mapLayers.dispatches = !mapLayers.dispatches">
                            Einsätze <span>{{ mapCounts.dispatches }}</span>
                        </button>
                        <button type="button" class="lchip" :class="{ on: mapLayers.units }" :aria-pressed="mapLayers.units" @click="mapLayers.units = !mapLayers.units">
                            Einheiten <span>{{ mapCounts.units }}</span>
                        </button>
                        <button v-if="st.emd" type="button" class="lchip" :class="{ on: mapLayers.emd }" :aria-pressed="mapLayers.emd" @click="mapLayers.emd = !mapLayers.emd">
                            Fahrzeuge <span>{{ mapCounts.emd }}</span>
                        </button>
                        <button type="button" class="lchip" :class="{ on: mapLayers.others }" :aria-pressed="mapLayers.others" @click="mapLayers.others = !mapLayers.others">
                            Ohne Einheit <span>{{ mapCounts.others }}</span>
                        </button>
                        <button type="button" class="lchip" :class="{ on: mapLayers.cluster }" :aria-pressed="mapLayers.cluster" title="Nahe beieinander liegende Objekte zusammenfassen" @click="mapLayers.cluster = !mapLayers.cluster">
                            Gruppieren
                        </button>
                    </div>
                    <GtaMap :items="mapItems" :focus="focus" :cluster="mapLayers.cluster" :legend="mapLegend" @select="onMapSelect" @clear="onMapClear" @context="onMapContext" />
                    <p class="faint small">Einsatz anklicken: zugewiesene Einheiten werden verbunden, der Rest tritt zurück. Rechtsklick: Einsatz an dieser Stelle erstellen.</p>
                </section>
            </div>

            <!-- Detail -->
            <aside v-if="tab === 'live' && detail" class="drawer panel">
                <header class="row">
                    <h3>Einsatz #{{ detail.id }}</h3>
                    <span class="chip" :class="DISPATCH_STATUS[detail.status].tone">{{ DISPATCH_STATUS[detail.status].label }}</span>
                    <span class="grow" />
                    <button class="btn sm ghost" @click="detail = null; selected = null">Schließen</button>
                </header>
                <template v-if="editing && editing.id === detail.id">
                    <label class="field"><span>Kurzbeschreibung</span><input v-model="editing.message" class="input" /></label>
                    <label class="field"><span>Details</span><textarea v-model="editing.description" class="input" rows="3" /></label>
                    <label class="field"><span>PLZ</span><input v-model="editing.postal" class="input" /></label>
                    <div class="row"><button class="btn sm primary" @click="saveEdit">Speichern</button><button class="btn sm ghost" @click="editing = null">Abbrechen</button></div>
                </template>
                <template v-else>
                    <p class="msg">{{ detail.message }}</p>
                    <p v-if="detail.description" class="desc">{{ detail.description }}</p>
                    <dl class="facts">
                        <dt>Ort</dt>
                        <dd>{{ detail.postal ? `PLZ ${detail.postal}` : 'ohne Ort' }}</dd>
                        <dt>Gemeldet</dt>
                        <dd>{{ dateTime(detail.createdAt) }} · {{ detail.creatorName }} ({{ SOURCE_LABELS[detail.source] }})</dd>
                        <dt v-if="detail.statusReason">Grund</dt>
                        <dd v-if="detail.statusReason">{{ detail.statusReason }}</dd>
                        <dt v-if="detail.duplicateOf">Doppelt zu</dt>
                        <dd v-if="detail.duplicateOf"><a href="#" @click.prevent="openDispatch(detail.duplicateOf)">#{{ detail.duplicateOf }}</a></dd>
                    </dl>
                    <div class="row wrap">
                        <button v-if="detail.x != null" class="btn sm" @click="showMap = true; focus = { x: detail.x, y: detail.y, zoom: -1 }">Auf Karte</button>
                        <button v-if="detail.x != null && st.inGame" class="btn sm" @click="act(() => post(q(`/api/dispatch/dispatches/${detail.id}/waypoint`)), 'Wegpunkt im Spiel gesetzt.')">Wegpunkt setzen</button>
                        <button v-if="mine && st.can.selfAssign && !detail.units.some((u: any) => u.unitId === mine.id) && !['completed', 'cancelled'].includes(detail.status)" class="btn sm primary" @click="act(() => post(q(`/api/dispatch/dispatches/${detail.id}/take`)), 'Einsatz übernommen.')">
                            Übernehmen
                        </button>
                        <button v-if="mine && detail.units.some((u: any) => u.unitId === mine.id && u.state === 'accepted')" class="btn sm ghost" @click="act(() => post(q(`/api/dispatch/dispatches/${detail.id}/unassign`), { unitId: mine.id }))">Einsatz abgeben</button>
                        <button v-if="canEditDispatch(detail)" class="btn sm ghost" @click="editing = { id: detail.id, message: detail.message, description: detail.description ?? '', postal: detail.postal ?? '', origPostal: detail.postal ?? '' }">Bearbeiten</button>
                    </div>
                </template>

                <h4>Status</h4>
                <div class="row wrap">
                    <button v-for="s in st.can.operate ? ['en_route', 'on_scene', 'need_assistance', 'completed', 'cancelled'] : ['en_route', 'on_scene', 'need_assistance', 'completed']" :key="s" class="btn sm" :class="{ primary: detail.status === s }" @click="setStatus(detail.id, s)">
                        {{ DISPATCH_STATUS[s].label }}
                    </button>
                </div>
                <div v-if="statusForm.status" class="statusform">
                    <label class="field">
                        <span>Grund für „{{ DISPATCH_STATUS[statusForm.status].label }}“{{ statusForm.status === 'cancelled' ? ' (Pflicht)' : '' }}</span>
                        <input v-model="statusForm.reason" class="input" list="presets" @keydown.enter="setStatus(detail.id, statusForm.status, statusForm.reason)" />
                        <datalist id="presets"><option v-for="p in st.settings.presets" :key="p" :value="p" /></datalist>
                    </label>
                    <div class="row">
                        <button class="btn sm primary" @click="setStatus(detail.id, statusForm.status, statusForm.reason)">Bestätigen</button>
                        <button class="btn sm ghost" @click="statusForm.status = ''">Abbrechen</button>
                    </div>
                </div>

                <h4>Einheiten</h4>
                <p v-if="!detail.unitInfo.length" class="faint small">Noch keine Einheit.</p>
                <div v-for="u in detail.unitInfo" :key="u.id" class="row">
                    <span class="badge sm" :style="{ background: u.color }">{{ u.initials }}</span>
                    <span>{{ u.name }}</span>
                    <span class="faint small">{{ detail.units.find((x: any) => x.unitId === u.id)?.state === 'pending' ? 'angefragt' : 'zugewiesen' }}</span>
                    <span class="grow" />
                    <button v-if="st.can.operate" class="btn sm ghost" @click="act(() => post(q(`/api/dispatch/dispatches/${detail.id}/unassign`), { unitId: u.id }))">Entfernen</button>
                </div>
                <template v-if="st.can.operate && !['completed', 'cancelled'].includes(detail.status)">
                    <button class="btn sm" @click="assignFor = assignFor === detail.id ? null : detail.id">Einheit zuweisen</button>
                    <div v-if="assignFor === detail.id" class="assign-list">
                        <div v-for="u in st.units.filter((u: any) => u.members.length && u.status !== 'unavailable' && !detail.units.some((x: any) => x.unitId === u.id))" :key="u.id" class="row">
                            <span class="badge sm" :style="{ background: u.color }">{{ u.initials }}</span>
                            <span>{{ u.name }}</span>
                            <span class="chip tiny" :class="UNIT_STATUS[u.status].tone">{{ UNIT_STATUS[u.status].label }}</span>
                            <span class="grow" />
                            <button class="btn sm" title="Einheit muss annehmen" @click="assign(detail.id, Number(u.id), 'request')">Anfragen</button>
                            <button class="btn sm primary" @click="assign(detail.id, Number(u.id), 'force')">Zuweisen</button>
                        </div>
                        <p v-if="!st.units.some((u: any) => u.members.length && u.status !== 'unavailable')" class="faint small">Keine einsatzbereite Einheit.</p>
                    </div>
                </template>

                <template v-if="detail.duplicateList.length">
                    <h4>Weitere Meldungen</h4>
                    <ul class="feed">
                        <li v-for="x in detail.duplicateList" :key="x.id">{{ x.message }} <span class="faint small">· {{ x.creatorName }} · {{ ago(x.createdAt) }}</span></li>
                    </ul>
                </template>

                <h4>Verlauf</h4>
                <ul class="feed">
                    <li v-for="a in detail.activity" :key="a.id">
                        <span class="faint small">{{ dateTime(a.at) }}</span> {{ describeFeed(a, unitName(a.unitId)) }} <span class="faint small">· {{ a.actor }}</span>
                    </li>
                </ul>
            </aside>

            <!-- ARCHIV -->
            <section v-if="tab === 'archive'">
                <div class="filters">
                    <input v-model="arch.q" class="input" placeholder="Suche (Text oder #Nummer)" @keydown.enter="arch.page = 0; loadArchive()" />
                    <select v-model="arch.status" class="input">
                        <option value="">Abgeschlossen + abgebrochen</option>
                        <option v-for="(s, k) in DISPATCH_STATUS" :key="k" :value="k">{{ s.label }}</option>
                    </select>
                    <input v-model="arch.from" type="date" class="input" />
                    <span class="faint">bis</span>
                    <input v-model="arch.to" type="date" class="input" />
                    <button class="btn sm" @click="arch.page = 0; loadArchive()">Suchen</button>
                </div>
                <table class="table">
                    <thead>
                        <tr><th>#</th><th>Einsatz</th><th>Status</th><th>PLZ</th><th>Gemeldet</th><th>Beendet</th></tr>
                    </thead>
                    <tbody>
                        <tr v-for="d in archive.items" :key="d.id" class="clickable" @click="tab = 'live'; openDispatch(d.id)">
                            <td>{{ d.id }}</td>
                            <td>{{ d.message }}<div v-if="d.statusReason" class="faint small">{{ d.statusReason }}</div></td>
                            <td><span class="chip tiny" :class="DISPATCH_STATUS[d.status].tone">{{ DISPATCH_STATUS[d.status].label }}</span></td>
                            <td>{{ d.postal ?? '–' }}</td>
                            <td class="muted">{{ dateTime(d.createdAt) }} · {{ d.creatorName }}</td>
                            <td class="muted">{{ dateTime(d.closedAt) }}</td>
                        </tr>
                    </tbody>
                </table>
                <p v-if="!archive.items.length" class="faint">Keine Einsätze gefunden.</p>
                <div class="row">
                    <span class="faint small">{{ archive.total }} Einsätze</span>
                    <span class="grow" />
                    <button class="btn sm" :disabled="arch.page === 0" @click="arch.page--">Zurück</button>
                    <button class="btn sm" :disabled="(arch.page + 1) * 40 >= archive.total" @click="arch.page++">Weiter</button>
                </div>
            </section>

            <!-- EINHEITEN -->
            <section v-if="tab === 'units'" class="units-admin">
                <div class="row">
                    <button class="btn sm primary" @click="editUnit()">Einheit anlegen</button>
                </div>
                <div class="panel bulk">
                    <strong>Mehrere auf einmal</strong>
                    <input v-model="bulk.prefix" class="input" placeholder="Name" />
                    <input v-model="bulk.initials" class="input short" placeholder="Kürzel" />
                    <input v-model.number="bulk.from" type="number" class="input short" />
                    <span class="faint">bis</span>
                    <input v-model.number="bulk.to" type="number" class="input short" />
                    <input v-model="bulk.color" type="color" class="color" />
                    <button class="btn sm" @click="act(async () => { const r = await post<any>(q('/api/dispatch/units/bulk'), bulk); notice = `${r.created} Einheiten angelegt.`; })">
                        {{ bulk.prefix }} {{ bulk.from }}–{{ bulk.to }} anlegen
                    </button>
                </div>
                <div v-if="unitForm" class="panel form">
                    <label class="field"><span>Name</span><input v-model="unitForm.name" class="input" placeholder="z. B. Adam 12" /></label>
                    <label class="field"><span>Kürzel</span><input v-model="unitForm.initials" class="input short" maxlength="8" /></label>
                    <label class="field"><span>Farbe</span><input v-model="unitForm.color" type="color" class="color" /></label>
                    <label class="field"><span>Heim-PLZ</span><input v-model="unitForm.homePostal" class="input short" /></label>
                    <label class="field wide"><span>Beschreibung</span><input v-model="unitForm.description" class="input" /></label>
                    <label class="check-row"><input v-model="unitForm.noAuto" type="checkbox" class="check" /> Nie automatisch anfragen (z. B. Leitung, Zivil)</label>
                    <div class="row">
                        <button class="btn sm primary" @click="saveUnit">Speichern</button>
                        <button class="btn sm ghost" @click="unitForm = null">Abbrechen</button>
                    </div>
                </div>
                <table class="table">
                    <thead><tr><th></th><th>Einheit</th><th>Beschreibung</th><th>Heim-PLZ</th><th>Automatik</th><th></th></tr></thead>
                    <tbody>
                        <tr v-for="(u, i) in st.units" :key="u.id">
                            <td>
                                <button class="btn sm ghost" :disabled="i === 0" @click="moveUnit(Number(i), -1)">↑</button>
                                <button class="btn sm ghost" :disabled="i === st.units.length - 1" @click="moveUnit(Number(i), 1)">↓</button>
                            </td>
                            <td><span class="badge sm" :style="{ background: u.color }">{{ u.initials }}</span> {{ u.name }}</td>
                            <td class="muted">{{ u.description ?? '–' }}</td>
                            <td>{{ u.homePostal ?? '–' }}</td>
                            <td>{{ u.noAuto ? 'nein' : 'ja' }}</td>
                            <td>
                                <button class="btn sm ghost" @click="editUnit(u)">Bearbeiten</button>
                                <button class="btn sm ghost" @click="removeUnit(u)">Löschen</button>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </section>

            <!-- FAHRZEUGE (Emergency Dispatch) -->
            <EmdUnitSettings v-if="tab === 'vehicles' && st.can.units" :query="qf()" @saved="load" />

            <!-- EINSTELLUNGEN -->
            <section v-if="tab === 'settings' && settings" class="panel settings">
                <label class="field">
                    <span>Modus</span>
                    <select v-model="settings.mode" class="input">
                        <option v-for="(l, k) in MODE_LABELS" :key="k" :value="k">{{ l }}</option>
                    </select>
                </label>
                <label v-if="settings.mode === 'central'" class="field">
                    <span>Wenn kein Disponent angemeldet ist</span>
                    <select v-model="settings.fallbackMode" class="input">
                        <option value="manual">Manuell (Einheiten übernehmen selbst)</option>
                        <option value="auto">Automatisch</option>
                    </select>
                </label>
                <label class="field"><span>Frist zum Annehmen einer Anfrage (Sekunden)</span><input v-model.number="settings.acceptSeconds" type="number" min="10" max="600" class="input short" /></label>
                <label class="field"><span>Eskalation, wenn ein Einsatz so lange ohne Einheit ist (Sekunden)</span><input v-model.number="settings.maxWaitSeconds" type="number" min="30" max="3600" class="input short" /></label>
                <label class="field"><span>Doppelte Meldungen zusammenführen im Umkreis (Meter, 0 = aus)</span><input v-model.number="settings.dedupRadius" type="number" min="0" max="1000" class="input short" /></label>
                <label v-if="settings.dedupRadius" class="field"><span>… wenn innerhalb von (Minuten)</span><input v-model.number="settings.dedupMinutes" type="number" min="1" max="120" class="input short" /></label>
                <label class="check-row"><input v-model="settings.public" type="checkbox" class="check" /> Andere Fraktionen dürfen uns Einsätze schicken</label>
                <label class="check-row"><input v-model="settings.requireUnit" type="checkbox" class="check" /> Mitarbeiter im Dienst ohne Einheit im Spiel erinnern</label>
                <label v-if="settings.requireUnit" class="field"><span>Erinnerung alle (Sekunden)</span><input v-model.number="settings.requireUnitSeconds" type="number" min="60" max="3600" class="input short" /></label>
                <label class="field wide"><span>Vorgefertigte Gründe (eine Zeile pro Grund)</span><textarea v-model="presetsText" rows="6" class="input" /></label>
                <div><button class="btn primary" @click="saveSettings">Speichern</button></div>
            </section>
        </template>

        <!-- Kontextmenü Karte -->
        <div v-if="ctxMenu" class="ctxmenu panel" :style="{ left: ctxMenu.cx + 'px', top: ctxMenu.cy + 'px' }" @mouseleave="ctxMenu = null">
            <button class="btn sm ghost" @click="openCreate({ x: ctxMenu.x, y: ctxMenu.y }); ctxMenu = null">Einsatz hier erstellen</button>
        </div>

        <!-- Neuer Einsatz -->
        <div v-if="createOpen" class="modal-bg" @click.self="createOpen = false">
            <form class="modal panel" @submit.prevent="submitCreate">
                <h3>Neuer Einsatz</h3>
                <label class="field"><span>Was ist passiert?</span><input v-model="form.message" class="input" required minlength="3" maxlength="255" autofocus /></label>
                <label class="field"><span>Details</span><textarea v-model="form.description" class="input" rows="3" /></label>
                <div v-if="form.x != null" class="faint small">
                    Ort: auf der Karte gewählt ({{ Math.round(form.x) }}, {{ Math.round(form.y!) }})
                    <a href="#" @click.prevent="form.x = null; form.y = null">entfernen</a>
                </div>
                <label v-else class="field">
                    <span>PLZ{{ st?.inGame ? ' (leer = deine Position im Spiel)' : '' }}</span>
                    <input v-model="form.postal" class="input short" />
                </label>
                <fieldset v-if="targets.length > 1" class="field">
                    <span>An</span>
                    <label v-for="t in targets" :key="t.id" class="check-row"><input v-model="form.targets" type="checkbox" class="check" :value="t.id" /> {{ t.label }}</label>
                </fieldset>
                <label class="check-row"><input v-model="form.anon" type="checkbox" class="check" /> Anonym (Melder nur für Disponenten sichtbar)</label>
                <div class="row">
                    <button class="btn primary" type="submit">Erstellen</button>
                    <button class="btn ghost" type="button" @click="createOpen = false">Abbrechen</button>
                </div>
            </form>
        </div>
    </div>
</template>

<style scoped>
.unit.emd {
    cursor: pointer;
}
/* Fahrzeugsymbol mit FMS-Status als kleines Schild unten rechts */
.vico {
    position: relative;
    flex: none;
    align-self: flex-start;
}
.fms.sm {
    position: absolute;
    right: -6px;
    bottom: -6px;
    min-width: 17px;
    height: 17px;
    border-radius: 5px;
    font-size: 10.5px;
    box-shadow: 0 0 0 2px var(--surface);
}
.fms {
    min-width: 28px;
    height: 28px;
    border-radius: 6px;
    display: grid;
    place-items: center;
    font-weight: 800;
    background: #64748b;
    color: #fff;
}
.fms.ok {
    background: #16a34a;
}
.fms.warn {
    background: #d97706;
}
.fms.bad {
    background: #e11d48;
    animation: fms-blink 1s steps(2) infinite;
}
@keyframes fms-blink {
    50% {
        opacity: 0.55;
    }
}
.emd-alert {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding: 6px 10px;
    border-radius: 8px;
    border: 1px solid #f59e0b;
    margin-bottom: 6px;
}
.emd-alert.bad {
    border-color: #e11d48;
    background: rgba(225, 29, 72, 0.12);
}
.chan {
    display: flex;
    gap: 8px;
    align-items: baseline;
    margin-bottom: 4px;
}
.page {
    padding: var(--s5) var(--s6) var(--s7);
    position: relative;
}
.bar,
.row,
.filters {
    display: flex;
    align-items: center;
    gap: 8px;
}
.wrap {
    flex-wrap: wrap;
}
.bar {
    flex-wrap: wrap;
    margin-bottom: var(--s4);
}
.grow {
    flex: 1;
}
.small {
    font-size: 12px;
}
.tiny {
    height: 20px;
    font-size: 11px;
}
.mt {
    margin-top: var(--s5);
}
.tabs,
.seg {
    display: flex;
    border: 1px solid var(--line, #333);
    border-radius: 8px;
    overflow: hidden;
}
.tabs button,
.seg button {
    background: none;
    border: 0;
    color: inherit;
    padding: 6px 12px;
    cursor: pointer;
    font: inherit;
}
.tabs button.on,
.seg button.on {
    background: var(--accent);
    color: var(--accent-ink);
}
.notice {
    padding: 8px 12px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    margin-bottom: var(--s3);
    cursor: pointer;
}
.mine,
.request {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 14px;
    margin-bottom: var(--s3);
}
.request {
    border-color: #f59e0b;
}
.badge {
    display: inline-grid;
    place-items: center;
    min-width: 34px;
    height: 34px;
    padding: 0 6px;
    border-radius: 8px;
    color: #fff;
    font-weight: 700;
    font-size: 13px;
}
.badge.sm {
    min-width: 26px;
    height: 22px;
    font-size: 11px;
    border-radius: 5px;
}
.badge.pending {
    opacity: 0.55;
    outline: 1px dashed #fff;
}
.live {
    display: grid;
    grid-template-columns: minmax(280px, 1fr) minmax(280px, 1fr) minmax(360px, 1.4fr);
    gap: var(--s4);
    align-items: start;
}
.live.nomap {
    grid-template-columns: 1fr 1fr;
}
.col {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
}
.colhead {
    display: flex;
    align-items: center;
    justify-content: space-between;
}
h3 {
    margin: 0;
}
h4 {
    margin: var(--s4) 0 var(--s2);
}
.mapcol {
    position: sticky;
    top: var(--s4);
    height: calc(100vh - 220px);
    min-height: 420px;
}
.card {
    text-align: left;
    background: var(--panel, #16191e);
    border: 1px solid var(--line, #2a2f37);
    border-radius: 10px;
    padding: 10px 12px;
    color: inherit;
    font: inherit;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 6px;
}
.card.sel {
    border-color: var(--accent);
}
.card.mine {
    box-shadow: inset 3px 0 0 var(--accent);
}
.msg {
    font-weight: 600;
}
.desc {
    white-space: pre-wrap;
}
.unit {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    padding: 8px 10px;
    border: 1px solid var(--line, #2a2f37);
    border-radius: 10px;
}
.unit.empty {
    opacity: 0.6;
}
.unit.marked {
    border-color: var(--accent-line);
    background: var(--accent-soft);
}
/* Ebenen der Karte als umrandete Chips mit Anzahl */
.mapbar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}
.lchip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 10px;
    border: 1px solid var(--line-strong);
    border-radius: var(--r-xs);
    background: none;
    color: var(--text-3);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
}
.lchip span {
    font-variant-numeric: tabular-nums;
}
.lchip.on {
    border-color: var(--accent-line);
    background: var(--accent-soft);
    color: var(--text);
}
.lchip.on span {
    color: var(--text-2);
}
.unit-actions {
    display: flex;
    gap: 6px;
}
.member {
    margin-right: 8px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
}
.x {
    background: none;
    border: 0;
    color: inherit;
    cursor: pointer;
    opacity: 0.6;
}
.assign-list {
    width: 100%;
    display: flex;
    flex-wrap: wrap;
    flex-direction: column;
    gap: 6px;
    margin-top: 6px;
}
.feed {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
}
.drawer {
    position: fixed;
    right: 16px;
    top: 16px;
    bottom: 16px;
    width: min(440px, 92vw);
    overflow: auto;
    z-index: 50;
    padding: 16px;
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
}
.facts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 4px 12px;
    font-size: 13px;
}
.facts dt {
    color: var(--muted, #8a93a0);
}
.facts dd {
    margin: 0;
}
.statusform {
    margin-top: 8px;
}
.filters {
    margin-bottom: var(--s3);
    flex-wrap: wrap;
}
.units-admin {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
}
.bulk,
.form {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: end;
    padding: 12px;
}
.short {
    width: 90px;
}
.wide {
    flex-basis: 100%;
}
.color {
    width: 44px;
    height: 34px;
    border: 0;
    background: none;
}
.check-row {
    display: flex;
    align-items: center;
    gap: 8px;
}
.settings {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
    max-width: 640px;
}
.ctxmenu {
    position: fixed;
    z-index: 2000;
    padding: 4px;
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
    width: min(520px, 92vw);
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
}
fieldset {
    border: 0;
    padding: 0;
    margin: 0;
}
@media (max-width: 1100px) {
    .live {
        grid-template-columns: 1fr;
    }
}
</style>
