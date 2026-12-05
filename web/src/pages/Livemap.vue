<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import GtaMap, { type MapItem } from '../components/GtaMap.vue';
import { api, get, post, put } from '../lib/api';
import { DISPATCH_STATUS, UNIT_STATUS } from '../lib/dispatch';
import { ago } from '../lib/format';
import PhoneLink from '../components/PhoneLink.vue';

// Arten von Orten, die man auf der Karte eintragen kann
const CATEGORIES: Record<string, { label: string; color: string; sym: string }> = {
    place: { label: 'Ort', color: '#3b82f6', sym: '◆' },
    meeting: { label: 'Treffpunkt', color: '#22c55e', sym: '⚑' },
    checkpoint: { label: 'Kontrollpunkt', color: '#f59e0b', sym: '▲' },
    danger: { label: 'Gefahr', color: '#f43f5e', sym: '!' },
    other: { label: 'Sonstiges', color: '#a855f7', sym: '●' },
};

const router = useRouter();
const data = ref<any>(null);
const error = ref('');
const notice = ref('');
let timer: number | undefined;

async function load() {
    try {
        data.value = await get('/api/livemap');
        error.value = '';
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(() => {
    load();
    timer = window.setInterval(() => !document.hidden && load(), 3000);
});
onUnmounted(() => clearInterval(timer));

const layers = reactive({ players: true, dispatches: true, markers: true, units: true, hidden: new Set<number>() });
const search = ref('');
const factionById = computed(() => new Map<number, any>((data.value?.factions ?? []).map((f: any) => [f.id, f])));

const items = computed<MapItem[]>(() => {
    const d = data.value;
    if (!d) return [];
    const out: MapItem[] = [];
    if (layers.markers)
        for (const m of d.markers)
            out.push({
                id: `m${m.id}`,
                kind: 'marker',
                x: m.x,
                y: m.y,
                color: m.color,
                label: m.category && CATEGORIES[m.category] ? `${CATEGORIES[m.category].sym} ${m.name}` : m.name,
                radius: m.type === 'circle' ? m.radius : null,
                title: m.description ?? m.name,
                selected: sel.value === `m${m.id}`,
            });
    if (layers.dispatches)
        for (const x of d.dispatches)
            out.push({
                id: `d${x.id}`,
                kind: 'dispatch',
                x: x.x,
                y: x.y,
                color: x.status === 'need_assistance' ? '#f43f5e' : ['new', 'unassigned'].includes(x.status) ? '#f59e0b' : '#3b82f6',
                label: `#${x.id}`,
                title: `${x.message} · ${DISPATCH_STATUS[x.status].label}`,
                pulse: x.status === 'need_assistance',
                selected: sel.value === `d${x.id}`,
            });
    if (layers.players)
        for (const p of d.players) {
            if (layers.hidden.has(p.factionId)) continue;
            out.push({
                id: `p${p.identifier}`,
                kind: 'player',
                x: p.x,
                y: p.y,
                heading: p.heading,
                color: p.unit?.color ?? factionById.value.get(p.factionId)?.color ?? '#3b82f6',
                label: p.emd ? `${p.emd.callsign}${p.emd.status ? ` · S${p.emd.status}` : ''}` : `${p.serviceNo ? `${p.serviceNo} ` : ''}${p.unit ? `${p.unit.initials} ${p.name.split(' ')[0]}` : p.name}`,
                title: `${p.name}${p.emd ? ` · ${p.emd.callsign}${p.emd.statusText ? ` (Status ${p.emd.status}: ${p.emd.statusText})` : ''}` : ''}${p.unit ? ` · ${p.unit.name}` : ''}${p.inVehicle ? ' · im Fahrzeug' : ''}${p.postal ? ` · PLZ ${p.postal}` : ''}`,
                selected: sel.value === `p${p.identifier}` || p.me,
            });
        }
    return out;
});

// Hinweis, wenn keine Kollegen auf der Karte sind
const emptyHint = computed(() => {
    const d = data.value;
    if (!d || d.players.length || !d.gameConnected) return '';
    const w = d.why;
    if (!w?.total) return 'Gerade ist niemand im Spiel online.';
    const parts = [];
    if (w.offDuty) parts.push(`${w.offDuty} außer Dienst`);
    if (w.hidden) parts.push(`${w.hidden} ohne Ortung (Config.TrackedJobs / TrackingItem)`);
    if (w.otherFaction) parts.push(`${w.otherFaction} in anderen Jobs`);
    return `Niemand im Dienst sichtbar: ${parts.join(', ')}. Auf der Karte erscheinen nur Kollegen im Dienst.`;
});

const unitsByStatus = computed(() => {
    const list = data.value?.units ?? [];
    const order = ['busy', 'available', 'on_break', 'unavailable'];
    return [...list].sort((a: any, b: any) => order.indexOf(a.status) - order.indexOf(b.status) || a.name.localeCompare(b.name));
});
// Emergency Dispatch: besetzte Fahrzeuge (Status 3/4/7/8 = im Einsatz, 1/2 = frei, 5/0 = Sprechwunsch/Notruf)
const emdTone = (s: string | null) => (s === '0' || s === '5' ? 'bad' : s === '1' || s === '2' ? 'ok' : s === '6' ? '' : 'warn');
const unitCount = computed(() => (data.value?.units?.length ?? 0) + (data.value?.emdUnits?.length ?? 0));
function gotoUnit(u: any) {
    if (u.position) goto({ x: u.position.x, y: u.position.y });
}

const sel = ref<string | null>(null);
// Schmale Darstellung (Tablet hochkant): Ebenen und Einheiten zugeklappt, per Knopf öffnen
const narrow = ref(window.innerWidth < 760);
const onResize = () => (narrow.value = window.innerWidth < 760);
window.addEventListener('resize', onResize);
onUnmounted(() => window.removeEventListener('resize', onResize));
const showLayers = ref(false);
const showUnits = ref(false);
const topEl = ref<HTMLElement>();
const panelTop = ref(104);
watch([showLayers, showUnits], () => {
    if (topEl.value) panelTop.value = Math.round(topEl.value.getBoundingClientRect().height + 20);
});
const selected = computed(() => {
    const d = data.value;
    if (!d || !sel.value) return null;
    const id = sel.value.slice(1);
    if (sel.value[0] === 'p') return { kind: 'player', v: d.players.find((p: any) => p.identifier === id) };
    if (sel.value[0] === 'd') return { kind: 'dispatch', v: d.dispatches.find((x: any) => x.id === Number(id)) };
    if (sel.value[0] === 'u') return { kind: 'unit', v: d.units.find((u: any) => u.id === Number(id)) };
    if (sel.value[0] === 'e') return { kind: 'emd', v: d.emdUnits?.find((u: any) => u.callsign === id) };
    return { kind: 'marker', v: d.markers.find((m: any) => m.id === Number(id)) };
});
// Mehr Infos zur Auswahl (Telefon, Rang, Einheit mit Besatzung …), beim Anklicken nachgeladen
const info = ref<any>(null);
const infoFor = ref('');
async function loadInfo(key: string) {
    infoFor.value = key;
    info.value = null;
    try {
        const r = key.startsWith('p')
            ? await get(`/api/livemap/person/${encodeURIComponent(key.slice(1))}`)
            : key.startsWith('u')
              ? await get(`/api/livemap/unit/${key.slice(1)}`)
              : key.startsWith('e')
                ? await get(`/api/livemap/emd/${encodeURIComponent(key.slice(1))}`)
                : null;
        if (infoFor.value === key) info.value = r;
    } catch (e: any) {
        if (infoFor.value === key) info.value = { error: e.message };
    }
}
watch(sel, (v) => (v && /^[pue]/.test(v) ? loadInfo(v) : ((info.value = null), (infoFor.value = ''))));
// Einheit / Fahrzeug aus der Liste öffnen
function openUnit(u: any) {
    if (u.position) focus.value = { x: u.position.x, y: u.position.y, zoom: 0 };
    sel.value = `u${u.id}`;
}
function openEmd(u: any) {
    if (u.position) focus.value = { x: u.position.x, y: u.position.y, zoom: 0 };
    sel.value = `e${u.callsign}`;
}
const focus = ref<{ x: number; y: number; zoom?: number } | null>(null);
const results = computed(() => {
    const s = search.value.trim().toLowerCase();
    if (!s || !data.value) return [];
    const r: { id: string; label: string; x: number; y: number }[] = [];
    for (const p of data.value.players) if (p.name.toLowerCase().includes(s) || p.unit?.name.toLowerCase().includes(s)) r.push({ id: `p${p.identifier}`, label: p.name, x: p.x, y: p.y });
    for (const m of data.value.markers) if (m.name.toLowerCase().includes(s)) r.push({ id: `m${m.id}`, label: `Marker: ${m.name}`, x: m.x, y: m.y });
    for (const d of data.value.dispatches) if (`#${d.id} ${d.message}`.toLowerCase().includes(s)) r.push({ id: `d${d.id}`, label: `#${d.id} ${d.message}`, x: d.x, y: d.y });
    return r.slice(0, 8);
});
const postalHits = ref<any[]>([]);
async function searchPostal() {
    const s = search.value.trim();
    postalHits.value = /^\d+[a-z]?$/i.test(s) ? await get(`/api/postals?q=${encodeURIComponent(s)}`).catch(() => []) : [];
}
function goto(r: { id?: string; x: number; y: number }) {
    focus.value = { x: r.x, y: r.y, zoom: 0 };
    if (r.id) sel.value = r.id;
    search.value = '';
    postalHits.value = [];
}

// Kontextmenü
const ctx = ref<{ x: number; y: number; cx: number; cy: number } | null>(null);
const markerForm = ref<any>(null);
function newMarker(at: { x: number; y: number }) {
    markerForm.value = { x: at.x, y: at.y, type: 'dot', category: 'place', name: '', description: '', color: CATEGORIES.place.color, radius: 100, public: false, hours: null };
    ctx.value = null;
}
function editMarker(m: any) {
    markerForm.value = { id: m.id, x: m.x, y: m.y, type: m.type, category: m.category ?? 'other', name: m.name, description: m.description ?? '', color: m.color, radius: m.radius ?? 100, public: m.public, hours: null };
}
function pickCategory(k: string) {
    const f = markerForm.value;
    // Farbe mitziehen, solange sie noch der Standard der vorherigen Art ist
    if (!f.color || Object.values(CATEGORIES).some((c) => c.color === f.color)) f.color = CATEGORIES[k].color;
    f.category = k;
}
async function saveMarker() {
    const f = markerForm.value;
    try {
        if (f.id) {
            await put(`/api/livemap/markers/${f.id}`, { name: f.name, description: f.description || null, color: f.color, category: f.category, radius: f.type === 'circle' ? f.radius : null, public: f.public });
        } else {
            await post('/api/livemap/markers', { ...f, radius: f.type === 'circle' ? f.radius : null, hours: f.hours || null, description: f.description || null });
        }
        markerForm.value = null;
        notice.value = f.id ? 'Gespeichert.' : 'Eingetragen.';
        load();
    } catch (e: any) {
        error.value = e.message;
    }
}
async function removeMarker(id: number) {
    try {
        await api('DELETE', `/api/livemap/markers/${id}`);
        sel.value = null;
        load();
    } catch (e: any) {
        error.value = e.message;
    }
}
async function waypoint(x: number, y: number, label?: string) {
    try {
        await post('/api/livemap/waypoint', { x, y, label });
        notice.value = 'Wegpunkt im Spiel gesetzt.';
    } catch (e: any) {
        error.value = e.message;
    }
    ctx.value = null;
}
// Ohne Rechtsklick: Ort in der Kartenmitte bzw. an der eigenen Position eintragen
function newMarkerHere() {
    const me = data.value?.players.find((p: any) => p.me);
    newMarker(me ? { x: me.x, y: me.y } : (mapRef.value?.center() ?? { x: 0, y: 0 }));
}
const mapRef = ref<any>(null);
function newDispatch(at: { x: number; y: number }) {
    ctx.value = null;
    router.push({ path: '/dispatch', query: { x: String(Math.round(at.x)), y: String(Math.round(at.y)) } });
}
</script>

<template>
    <div class="lm">
        <GtaMap ref="mapRef" :items="items" :focus="focus" class="map" @select="(id) => (sel = id)" @context="(p) => (ctx = { x: p.x, y: p.y, cx: p.clientX, cy: p.clientY })" />

        <div ref="topEl" class="overlay top">
            <div class="panel searchbox">
                <input v-model="search" class="input" placeholder="Person, Einheit, Einsatz oder PLZ suchen" @input="searchPostal" @keydown.enter="results[0] ? goto(results[0]) : postalHits[0] && goto(postalHits[0])" />
                <div v-if="results.length || postalHits.length" class="hits">
                    <button v-for="r in results" :key="r.id" class="btn sm ghost" @click="goto(r)">{{ r.label }}</button>
                    <button v-for="p in postalHits" :key="p.code" class="btn sm ghost" @click="goto(p)">PLZ {{ p.code }}</button>
                </div>
            </div>
            <div v-if="data && narrow" class="narrow-btns">
                <button class="btn sm" :class="{ primary: showLayers }" @click="(showLayers = !showLayers), (showUnits = false)">Ebenen</button>
                <button v-if="layers.units && unitCount" class="btn sm" :class="{ primary: showUnits }" @click="(showUnits = !showUnits), (showLayers = false)">
                    Einheiten ({{ unitCount }})
                </button>
            </div>
            <div v-if="error" class="error-box" @click="error = ''">{{ error }}</div>
            <div v-if="notice" class="panel note" @click="notice = ''">{{ notice }}</div>
            <div v-if="data && !data.gameConnected" class="panel note warn">Spielserver nicht verbunden – keine Live-Positionen. Prüfe vantpad_url und vantpad_token in der server.cfg.</div>
            <div v-else-if="emptyHint" class="panel note">{{ emptyHint }}</div>
        </div>

        <div v-if="data && (!narrow || showLayers)" class="overlay left panel" :style="narrow ? { top: `${panelTop}px` } : undefined">
            <strong>Ebenen</strong>
            <label class="check-row"><input v-model="layers.players" type="checkbox" class="check" /> Kollegen ({{ data.players.length }})</label>
            <label v-for="f in data.factions" v-show="data.factions.length > 1 && layers.players" :key="f.id" class="check-row sub">
                <input type="checkbox" class="check" :checked="!layers.hidden.has(f.id)" @change="layers.hidden.has(f.id) ? layers.hidden.delete(f.id) : layers.hidden.add(f.id)" />
                <span class="sw" :style="{ background: f.color }" /> {{ f.label }}
            </label>
            <label class="check-row"><input v-model="layers.dispatches" type="checkbox" class="check" /> Einsätze ({{ data.dispatches.length }})</label>
            <label class="check-row"><input v-model="layers.markers" type="checkbox" class="check" /> Marker ({{ data.markers.length }})</label>
            <label v-if="data.units" class="check-row"><input v-model="layers.units" type="checkbox" class="check" /> Einheiten ({{ unitCount }})</label>
            <p class="faint small">Rechtsklick (im Tablet: lange drücken) auf die Karte, um einen Ort einzutragen, einen Einsatz zu erstellen oder einen Wegpunkt zu setzen.</p>
            <button v-if="data.can.markers" class="btn sm" @click="newMarkerHere">Ort eintragen</button>
        </div>

        <div v-if="layers.units && unitCount && !selected?.v && (!narrow || showUnits)" class="overlay right panel units" :style="narrow ? { top: `${panelTop}px`, maxHeight: `calc(100% - ${panelTop + 12}px)` } : undefined">
            <strong v-if="data.units.length">Einheiten im Dienst</strong>
            <button v-for="u in unitsByStatus" :key="u.id" class="unit" @click="openUnit(u)">
                <span class="ini" :style="{ background: u.color }">{{ u.initials }}</span>
                <span class="u-main">
                    <span class="u-name">{{ u.name }}</span>
                    <span class="faint small">{{ u.members.join(', ') || 'niemand online' }}</span>
                </span>
                <span class="chip tiny" :class="UNIT_STATUS[u.status]?.tone">{{ UNIT_STATUS[u.status]?.label }}</span>
                <span v-if="u.dispatchIds.length" class="faint small">#{{ u.dispatchIds.join(', #') }}</span>
            </button>
            <template v-if="data.emdUnits?.length">
                <strong class="emd-h">Emergency Dispatch</strong>
                <button v-for="u in data.emdUnits" :key="u.callsign" class="unit" @click="openEmd(u)">
                    <span class="ini emd" :title="u.statusText ?? ''">{{ u.status ?? '–' }}</span>
                    <span class="u-main">
                        <span class="u-name">{{ u.callsign }}</span>
                        <span class="faint small">{{ [u.vehicleType, u.crew.map((c: any) => c.name).join(', '), u.radioChannel ? `Kanal ${u.radioChannel}` : ''].filter(Boolean).join(' · ') }}</span>
                    </span>
                    <span v-if="u.statusText" class="chip tiny" :class="emdTone(u.status)">{{ u.statusText }}</span>
                    <span v-if="u.dispatch" class="faint small">E {{ u.dispatch }}</span>
                </button>
            </template>
        </div>

        <div v-if="selected?.v" class="overlay right panel">
            <button class="close btn sm ghost" @click="sel = null">×</button>
            <template v-if="selected.kind === 'player'">
                <strong>{{ selected.v.name }}</strong>
                <div class="muted small">
                    {{ factionById.get(selected.v.factionId)?.label }}<template v-if="info?.rank"> · {{ info.rank }}</template>
                    <template v-if="info?.serviceNo ?? selected.v.serviceNo"> · DN {{ info?.serviceNo ?? selected.v.serviceNo }}</template>
                </div>
                <div v-if="info?.labels?.length" class="lbls">
                    <span v-for="l in info.labels" :key="l.name" class="lbl" :style="{ '--c': l.color }">{{ l.name }}</span>
                </div>
                <dl v-if="info && !info.error" class="kv">
                    <dt>Telefon</dt><dd><PhoneLink :number="info.phone" /></dd>
                </dl>
                <div v-if="info?.unit" class="sub-box">
                    <div class="row"><span class="ini" :style="{ background: info.unit.color }">{{ info.unit.initials }}</span><strong>{{ info.unit.name }}</strong>
                        <span class="chip tiny" :class="UNIT_STATUS[info.unit.status]?.tone">{{ UNIT_STATUS[info.unit.status]?.label }}</span></div>
                    <div v-for="m in info.unit.members" :key="m.identifier" class="crew">
                        <span class="dot" :class="m.onDuty ? 'ok' : m.online ? 'warn' : ''" />
                        <span class="grow">{{ m.name }}<span v-if="m.rank" class="faint"> · {{ m.rank }}</span></span>
                        <PhoneLink :number="m.phone" />
                    </div>
                    <div v-for="d in info.unit.dispatches" :key="d.id" class="small">Einsatz #{{ d.id }}: {{ d.message }}</div>
                </div>
                <div v-else-if="selected.v.unit" class="small">Einheit: {{ selected.v.unit.name }}</div>
                <div v-if="selected.v.emd" class="small">
                    {{ selected.v.emd.callsign }}<template v-if="selected.v.emd.vehicleType"> ({{ selected.v.emd.vehicleType }})</template>
                    <template v-if="selected.v.emd.status"> · Status {{ selected.v.emd.status }}{{ selected.v.emd.statusText ? `: ${selected.v.emd.statusText}` : '' }}</template>
                    <template v-if="selected.v.emd.radioChannel"> · Funk {{ selected.v.emd.radioChannel }}</template>
                    <template v-if="selected.v.emd.dispatch"> · Einsatz {{ selected.v.emd.dispatch }}</template>
                </div>
                <div v-if="info?.emd?.crew?.length > 1" class="sub-box">
                    <strong class="small">Besatzung {{ info.emd.callsign }}</strong>
                    <div v-for="m in info.emd.crew" :key="m.name" class="crew">
                        <span class="grow">{{ m.name }}<span v-if="m.rank" class="faint"> · {{ m.rank }}</span></span>
                        <PhoneLink :number="m.phone" />
                    </div>
                </div>
                <div class="small">{{ selected.v.inVehicle ? 'Im Fahrzeug' : 'Zu Fuß' }}<template v-if="selected.v.postal"> · PLZ {{ selected.v.postal }}</template></div>
                <div class="row">
                    <button v-if="data.inGame" class="btn sm" @click="waypoint(selected.v.x, selected.v.y, selected.v.name)">Wegpunkt setzen</button>
                    <button class="btn sm ghost" @click="router.push(`/staff/${encodeURIComponent(selected.v.identifier)}`)">Personalakte</button>
                </div>
            </template>
            <template v-else-if="selected.kind === 'unit'">
                <div class="row"><span class="ini" :style="{ background: selected.v.color }">{{ selected.v.initials }}</span><strong>{{ selected.v.name }}</strong></div>
                <span class="chip tiny" :class="UNIT_STATUS[selected.v.status]?.tone">{{ UNIT_STATUS[selected.v.status]?.label }}</span>
                <div v-if="info?.description" class="small muted">{{ info.description }}</div>
                <strong class="small">Besatzung</strong>
                <p v-if="info && !info.members?.length" class="faint small">niemand eingeteilt</p>
                <div v-for="m in info?.members ?? []" :key="m.identifier" class="crew">
                    <span class="dot" :class="m.onDuty ? 'ok' : m.online ? 'warn' : ''" :title="m.onDuty ? 'im Dienst' : m.online ? 'online' : 'offline'" />
                    <span class="grow">{{ m.name }}<span v-if="m.rank" class="faint"> · {{ m.rank }}</span></span>
                    <PhoneLink :number="m.phone" />
                </div>
                <template v-if="info?.dispatches?.length">
                    <strong class="small">Einsätze</strong>
                    <div v-for="d in info.dispatches" :key="d.id" class="small">#{{ d.id }} {{ d.message }}<span v-if="d.state === 'pending'" class="faint"> (angefragt)</span></div>
                </template>
                <div class="row">
                    <button v-if="selected.v.position && data.inGame" class="btn sm" @click="waypoint(selected.v.position.x, selected.v.position.y, selected.v.name)">Wegpunkt</button>
                    <button class="btn sm ghost" @click="router.push('/dispatch')">In Leitstelle</button>
                </div>
            </template>
            <template v-else-if="selected.kind === 'emd'">
                <strong>{{ selected.v.callsign }}</strong>
                <div class="small muted">{{ [selected.v.vehicleType, selected.v.department].filter(Boolean).join(' · ') }}</div>
                <div class="row">
                    <span class="chip tiny" :class="emdTone(selected.v.status)">Status {{ selected.v.status ?? '–' }}{{ selected.v.statusText ? `: ${selected.v.statusText}` : '' }}</span>
                </div>
                <dl class="kv">
                    <template v-if="selected.v.radioChannel"><dt>Funk</dt><dd>{{ selected.v.radioMode ? `${selected.v.radioMode} ` : '' }}{{ selected.v.radioChannel }}</dd></template>
                    <template v-if="selected.v.dispatch"><dt>Einsatz</dt><dd>{{ selected.v.dispatch }}</dd></template>
                </dl>
                <strong class="small">Besatzung</strong>
                <div v-for="m in info?.crew ?? selected.v.crew" :key="m.name" class="crew">
                    <span class="grow">{{ m.name }}<span v-if="m.rank" class="faint"> · {{ m.rank }}</span></span>
                    <PhoneLink v-if="info" :number="m.phone" />
                </div>
                <button v-if="selected.v.position && data.inGame" class="btn sm" @click="waypoint(selected.v.position.x, selected.v.position.y, selected.v.callsign)">Wegpunkt</button>
            </template>
            <template v-else-if="selected.kind === 'dispatch'">
                <strong>Einsatz #{{ selected.v.id }}</strong>
                <span class="chip tiny" :class="DISPATCH_STATUS[selected.v.status].tone">{{ DISPATCH_STATUS[selected.v.status].label }}</span>
                <div>{{ selected.v.message }}</div>
                <div class="faint small">{{ selected.v.postal ? `PLZ ${selected.v.postal} · ` : '' }}{{ ago(selected.v.createdAt) }}</div>
                <div class="row">
                    <button class="btn sm" @click="router.push('/dispatch')">In Leitstelle öffnen</button>
                    <button v-if="data.inGame" class="btn sm" @click="waypoint(selected.v.x, selected.v.y, `Einsatz #${selected.v.id}`)">Wegpunkt</button>
                </div>
            </template>
            <template v-else>
                <strong>{{ selected.v.name }}</strong>
                <span v-if="selected.v.category && CATEGORIES[selected.v.category]" class="chip tiny">{{ CATEGORIES[selected.v.category].label }}</span>
                <div v-if="selected.v.description" class="small">{{ selected.v.description }}</div>
                <div class="faint small">
                    {{ selected.v.creatorName }} · {{ selected.v.public ? 'für alle sichtbar' : 'nur eigene Fraktion' }}
                    <template v-if="selected.v.expiresAt"> · läuft ab {{ ago(selected.v.expiresAt) }}</template>
                </div>
                <div class="row">
                    <button v-if="data.inGame" class="btn sm" @click="waypoint(selected.v.x, selected.v.y, selected.v.name)">Wegpunkt</button>
                    <button v-if="selected.v.canDelete && selected.v.source !== 'game'" class="btn sm" @click="editMarker(selected.v)">Bearbeiten</button>
                    <button v-if="selected.v.canDelete" class="btn sm danger" @click="removeMarker(selected.v.id)">Entfernen</button>
                </div>
            </template>
        </div>

        <div v-if="ctx" class="ctxmenu panel" :style="{ left: ctx.cx + 'px', top: ctx.cy + 'px' }" @mouseleave="ctx = null">
            <button v-if="data?.can.markers" class="btn sm ghost" @click="newMarker(ctx)">Ort / Marker eintragen</button>
            <button v-if="data?.can.dispatch" class="btn sm ghost" @click="newDispatch(ctx)">Einsatz hier erstellen</button>
            <button v-if="data?.inGame" class="btn sm ghost" @click="waypoint(ctx.x, ctx.y)">Wegpunkt im Spiel</button>
            <span v-if="!data?.can.markers && !data?.can.dispatch && !data?.inGame" class="faint small">Keine Aktionen verfügbar.</span>
        </div>

        <div v-if="markerForm" class="modal-bg" @click.self="markerForm = null">
            <form class="modal panel" @submit.prevent="saveMarker">
                <h3>{{ markerForm.id ? 'Ort bearbeiten' : 'Ort eintragen' }}</h3>
                <div class="seg cats">
                    <button v-for="(c, k) in CATEGORIES" :key="k" type="button" :class="{ on: markerForm.category === k }" @click="pickCategory(k)">{{ c.sym }} {{ c.label }}</button>
                </div>
                <label class="field"><span>Name</span><input v-model="markerForm.name" class="input" required maxlength="80" autofocus placeholder="z. B. Treffpunkt Bank, Werkstatt Benny" /></label>
                <label class="field"><span>Beschreibung</span><input v-model="markerForm.description" class="input" maxlength="500" /></label>
                <div class="row">
                    <label class="field">
                        <span>Art</span>
                        <select v-model="markerForm.type" class="input" :disabled="!!markerForm.id">
                            <option value="dot">Punkt</option>
                            <option value="circle">Bereich (Kreis)</option>
                        </select>
                    </label>
                    <label v-if="markerForm.type === 'circle'" class="field"><span>Radius (m)</span><input v-model.number="markerForm.radius" type="number" min="5" max="3000" class="input short" /></label>
                    <label class="field"><span>Farbe</span><input v-model="markerForm.color" type="color" class="color" /></label>
                    <label v-if="!markerForm.id" class="field"><span>Läuft ab nach (h, leer = nie)</span><input v-model.number="markerForm.hours" type="number" min="1" max="720" class="input short" /></label>
                </div>
                <label class="check-row"><input v-model="markerForm.public" type="checkbox" class="check" /> Für alle Fraktionen sichtbar</label>
                <div class="row">
                    <button class="btn primary" type="submit">{{ markerForm.id ? 'Speichern' : 'Eintragen' }}</button>
                    <button class="btn ghost" type="button" @click="markerForm = null">Abbrechen</button>
                </div>
            </form>
        </div>
    </div>
</template>

<style scoped>
.kv {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 2px 10px;
    margin: 0;
    font-size: 12px;
}
.kv dt {
    color: var(--text-muted, #9aa3b2);
}
.kv dd {
    margin: 0;
}
.sub-box {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px;
    border-radius: 8px;
    background: var(--surface-2, rgba(255, 255, 255, 0.04));
}
.crew {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
}
.grow {
    flex: 1;
    min-width: 0;
}
.dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--text-faint, #666);
}
.dot.ok {
    background: #22c55e;
}
.dot.warn {
    background: #f59e0b;
}
.lbls {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}
.lbl {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 999px;
    border: 1px solid var(--c);
    color: var(--c);
}
.cats {
    flex-wrap: wrap;
}
.emd-h {
    margin-top: 8px;
}
.ini.emd {
    background: var(--surface-3);
    color: var(--text);
}
.units {
    max-height: calc(100% - 24px);
    overflow: auto;
    gap: 4px;
}
.unit {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
}
.unit:hover:not(:disabled) {
    background: var(--hover, rgba(255, 255, 255, 0.06));
}
.unit:disabled {
    cursor: default;
    opacity: 0.75;
}
.ini {
    min-width: 30px;
    height: 24px;
    border-radius: 6px;
    display: grid;
    place-items: center;
    font-size: 11px;
    font-weight: 700;
    color: #fff;
}
.u-main {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
}
.u-name {
    font-weight: 600;
}
.lm {
    position: relative;
    height: 100vh;
}
.map {
    position: absolute;
    inset: 0;
    border-radius: 0;
}
.overlay {
    position: absolute;
    z-index: 1000;
}
.top {
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    width: min(520px, 70%);
    display: flex;
    flex-direction: column;
    gap: 6px;
}
.searchbox {
    padding: 6px;
}
.hits {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    margin-top: 4px;
}
.note {
    padding: 8px 12px;
    cursor: pointer;
}
.note.warn {
    border-color: #f59e0b;
}
.left {
    top: 12px;
    left: 12px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 220px;
}
.right {
    top: 12px;
    right: 12px;
    padding: 14px;
    width: 280px;
    display: flex;
    flex-direction: column;
    gap: 6px;
}
.close {
    position: absolute;
    right: 6px;
    top: 6px;
}
.check-row {
    display: flex;
    align-items: center;
    gap: 8px;
}
.sub {
    padding-left: 22px;
}
.sw {
    width: 10px;
    height: 10px;
    border-radius: 3px;
}
.row {
    display: flex;
    gap: 8px;
    align-items: end;
    flex-wrap: wrap;
}
.small {
    font-size: 12px;
}
.tiny {
    height: 20px;
    font-size: 11px;
    align-self: flex-start;
}
.ctxmenu {
    position: fixed;
    z-index: 2000;
    padding: 4px;
    display: flex;
    flex-direction: column;
}
.modal-bg {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    display: grid;
    place-items: center;
    z-index: 3000;
}
.modal {
    width: min(560px, 92vw);
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
}
.short {
    width: 100px;
}
.color {
    width: 44px;
    height: 34px;
    border: 0;
    background: none;
}
/* Schmal (Tablet hochkant): Suche über die ganze Breite, Ebenen/Einheiten darunter als aufklappbare Fenster */
.narrow-btns {
    display: none;
}
@media (max-width: 759px) {
    .top {
        left: 8px;
        right: 8px;
        transform: none;
        width: auto;
    }
    .narrow-btns {
        display: flex;
        gap: 6px;
    }
    .left,
    .right {
        top: 104px;
        left: 8px;
        right: 8px;
        width: auto;
        max-height: calc(100% - 112px);
        overflow: auto;
    }
}
</style>
