<script setup lang="ts">
/**
 * GTA-V-Karte mit Leaflet. Koordinaten sind Spielkoordinaten (x nach Osten, y nach Norden).
 * Das Kartenbild ist die Spiel-Minimap. Ausdehnung an den 1700 PLZ-Punkten kalibriert (99 % liegen auf Land;
 * die frühere Ausdehnung lag bis zu ~600 m daneben).
 *
 * Übersicht bei vielen Objekten:
 * - Nahe beieinander liegende Objekte gleicher Art werden zu einem Cluster mit Anzahl zusammengefasst,
 *   beim Hineinzoomen lösen sie sich auf. Ausgewählte, hervorgehobene und wichtige Objekte bleiben einzeln.
 * - Beschriftungen erst ab einer Zoomstufe (oder für Auswahl/wichtige Objekte), sich überdeckende werden ausgeblendet.
 * - Bei einer Auswahl wird der Rest abgedunkelt und Einsatz ↔ zugewiesene Einheiten werden mit Linien verbunden.
 * Marker werden nur neu erzeugt, wenn sich ihr Aussehen ändert; bei Positionsupdates wird nur verschoben.
 */
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { MAP_STATUS, MAP_STATUS_ORDER, type MapStatusKey } from '../lib/mapStatus';
import { inkOn, unitIconSvg } from '../lib/unitIcons';

export interface MapItem {
    id: string;
    kind: 'player' | 'dispatch' | 'marker';
    x: number;
    y: number;
    color: string;
    label: string;
    title?: string;
    radius?: number | null;
    pulse?: boolean;
    heading?: number;
    selected?: boolean;
    /** Umrandung (z. B. Fraktionsfarbe); Standard weiß */
    ring?: string;
    /** Status für Cluster-Zusammensetzung */
    status?: MapStatusKey;
    /** Immer einzeln und beschriftet (eigene Position, Notruf …) */
    important?: boolean;
    /** Fahrzeugsymbol (Emergency Dispatch); mit fill = eingestellte Farbe, color bleibt die Statusfarbe (Rand) */
    icon?: string | null;
    fill?: string | null;
    /** Verbundene Objekte (Einsatz → Einheiten); bei Auswahl als Linie gezeigt */
    links?: { to: string; pending?: boolean }[];
}
export interface LegendEntry {
    label: string;
    color: string;
    shape?: 'dot' | 'diamond' | 'zone';
}

const props = withDefaults(defineProps<{ items: MapItem[]; focus?: { x: number; y: number; zoom?: number } | null; cluster?: boolean; legend?: LegendEntry[] | null }>(), {
    focus: null,
    cluster: true,
    legend: null,
});
const emit = defineEmits<{ select: [id: string]; clear: []; context: [pos: { x: number; y: number; clientX: number; clientY: number }] }>();

const BOUNDS: L.LatLngBoundsExpression = [
    [-5140.2, -4230.8],
    [8455.8, 4958.2],
];
const MAX_ZOOM = 1;
/** Ab dieser Zoomstufe werden alle Beschriftungen gezeigt (soweit sie sich nicht überdecken) */
const LABEL_ZOOM = -2;
/** Cluster-Radius in Bildschirmpixeln */
const CLUSTER_PX = 30;

const el = ref<HTMLElement>();
const legendOpen = ref(window.innerWidth >= 760);
let map: L.Map | null = null;

interface Entry {
    it: MapItem;
    layer: L.Layer;
    /** Marker mit Symbol und Beschriftung */
    marker: L.Marker;
    circle?: L.Circle;
    sig: string;
    onMap: boolean;
    labelShown: boolean;
    dim: boolean;
    hl: boolean;
}
const entries = new Map<string, Entry>();
const clusters = new Map<string, { marker: L.Marker; sig: string; tip: string; ids: string[] }>();
let linkLayer: L.LayerGroup | null = null;

function esc(s: string) {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function icon(it: MapItem) {
    const ring = it.ring ? `;--r:${it.ring}` : '';
    if (it.kind === 'player' && it.icon) {
        // Fahrzeug: Symbol im Kästchen, Füllung = eingestellte Farbe (sonst Statusfarbe), Rand = Status
        const bg = it.fill || it.color;
        const fg = it.fill ? inkOn(it.fill) : '#fff';
        const arrow = it.heading != null ? `<i class="hd" style="transform:rotate(${-it.heading}deg)"></i>` : '';
        return L.divIcon({ className: '', html: `<div class="gm-v${it.selected ? ' sel' : ''}" style="--c:${it.color};--f:${bg};--t:${fg}">${arrow}${unitIconSvg(it.icon, 14, 2)}<b>${esc(it.label)}</b></div>`, iconSize: [0, 0] });
    }
    if (it.kind === 'player') {
        const arrow = it.heading != null ? `<i class="hd" style="transform:rotate(${-it.heading}deg)"></i>` : '';
        return L.divIcon({ className: '', html: `<div class="gm-p${it.selected ? ' sel' : ''}" style="--c:${it.color}${ring}">${arrow}<b>${esc(it.label)}</b></div>`, iconSize: [0, 0] });
    }
    if (it.kind === 'dispatch') {
        return L.divIcon({ className: '', html: `<div class="gm-d${it.pulse ? ' pulse' : ''}${it.selected ? ' sel' : ''}" style="--c:${it.color}"><b>${esc(it.label)}</b></div>`, iconSize: [0, 0] });
    }
    if (it.radius) return L.divIcon({ className: '', html: `<div class="gm-z" style="--c:${it.color}"><b>${esc(it.label)}</b></div>`, iconSize: [0, 0] });
    return L.divIcon({ className: '', html: `<div class="gm-m${it.selected ? ' sel' : ''}" style="--c:${it.color}"><span></span><b>${esc(it.label)}</b></div>`, iconSize: [0, 0] });
}

// Textbreite der Beschriftung für die Kollisionsprüfung (ohne Layout-Abfrage im DOM)
const widthCache = new Map<string, number>();
let measureCtx: CanvasRenderingContext2D | null = null;
function labelWidth(s: string) {
    let w = widthCache.get(s);
    if (w == null) {
        measureCtx ??= document.createElement('canvas').getContext('2d');
        if (measureCtx) {
            measureCtx.font = `600 11px ${getComputedStyle(document.body).getPropertyValue('--font') || 'system-ui'}`;
            w = measureCtx.measureText(s).width + 10;
        } else w = s.length * 6.5 + 10;
        widthCache.set(s, w);
    }
    return w;
}

function sync() {
    if (!map) return;
    const seen = new Set<string>();
    for (const it of props.items) {
        seen.add(it.id);
        const s = JSON.stringify([it.kind, it.label, it.color, it.ring, it.radius, it.pulse, it.selected, Math.round((it.heading ?? 0) / 5), !!it.title, it.icon, it.fill]);
        let e = entries.get(it.id);
        if (e && e.sig !== s) {
            e.layer.remove();
            entries.delete(it.id);
            e = undefined;
        }
        if (!e) {
            const marker = L.marker([it.y, it.x], { icon: icon(it), interactive: !it.radius, zIndexOffset: baseZ(it) });
            let layer: L.Layer = marker;
            let circle: L.Circle | undefined;
            if (it.kind === 'marker' && it.radius) {
                // Bereich mit Namen in der Mitte (z. B. Sperrzone), Beschreibung beim Darüberfahren
                circle = L.circle([it.y, it.x], { radius: it.radius, color: it.color, weight: 2, fillOpacity: 0.12 });
                layer = L.featureGroup([circle, marker]);
            }
            if (it.title) layer.bindTooltip(it.title, { direction: 'top', offset: [0, -10] } as any);
            layer.on('click', (ev: L.LeafletEvent) => {
                L.DomEvent.stopPropagation(ev as any);
                emit('select', it.id);
            });
            e = { it, layer, marker, circle, sig: s, onMap: false, labelShown: true, dim: false, hl: false };
            entries.set(it.id, e);
        } else {
            const ll = marker_ll(e);
            if (ll.lat !== it.y || ll.lng !== it.x) {
                e.marker.setLatLng([it.y, it.x]);
                e.circle?.setLatLng([it.y, it.x]);
            }
            // Tooltip (z. B. PLZ beim Fahren) nur austauschen, nicht den Marker neu bauen
            if (it.title && it.title !== e.it.title) e.layer.setTooltipContent(it.title);
            e.it = it;
        }
    }
    for (const [id, e] of entries) {
        if (!seen.has(id)) {
            e.layer.remove();
            entries.delete(id);
        }
    }
    layout();
}
const marker_ll = (e: Entry) => e.marker.getLatLng();
const baseZ = (it: MapItem) => (it.important ? 1500 : it.kind === 'dispatch' ? 500 : it.kind === 'player' ? 1000 : 0);

/** Auswahl + direkt verbundene Objekte (in beide Richtungen) */
function highlightSet() {
    const sel = [...entries.values()].filter((e) => e.it.selected).map((e) => e.it.id);
    const set = new Set<string>(sel);
    if (!set.size) return null;
    for (const e of entries.values()) {
        for (const l of e.it.links ?? []) {
            if (set.has(e.it.id)) set.add(l.to);
            else if (sel.includes(l.to)) set.add(e.it.id);
        }
    }
    return set;
}

const STATUS_RANK: Record<string, number> = Object.fromEntries(MAP_STATUS_ORDER.map((k, i) => [k, i]));

function clusterIcon(kind: MapItem['kind'], members: MapItem[]) {
    const n = members.length;
    if (kind === 'player') {
        // Zusammensetzung nach Status als schmaler Balken unter der Zahl, Rand in der dringendsten Statusfarbe
        const counts = new Map<string, number>();
        for (const m of members) counts.set(m.status ?? 'off', (counts.get(m.status ?? 'off') ?? 0) + 1);
        const keys = [...counts.keys()].sort((a, b) => STATUS_RANK[a] - STATUS_RANK[b]);
        const bar = keys.map((k) => `<i style="flex:${counts.get(k)};background:${MAP_STATUS[k as MapStatusKey]?.color ?? 'var(--text-3)'}"></i>`).join('');
        const top = MAP_STATUS[keys[0] as MapStatusKey]?.color ?? 'var(--text-3)';
        return { html: `<div class="gm-c" style="--c:${top}"><span>${n}</span><em>${bar}</em></div>`, sig: `${n}|${keys.map((k) => `${k}${counts.get(k)}`).join(',')}` };
    }
    if (kind === 'dispatch') {
        const urgent = members.some((m) => m.pulse);
        return { html: `<div class="gm-c gm-cd${urgent ? ' pulse' : ''}"><span>${n}</span></div>`, sig: `${n}|${urgent}` };
    }
    return { html: `<div class="gm-c gm-cm"><span>${n}</span></div>`, sig: `${n}` };
}

function openClusterList(at: L.LatLng, members: MapItem[]) {
    const box = document.createElement('div');
    box.className = 'gm-list';
    for (const m of members.slice(0, 30)) {
        const b = document.createElement('button');
        b.type = 'button';
        b.innerHTML = `<i style="background:${m.color}"></i>${esc(m.title || m.label)}`;
        b.onclick = () => {
            map?.closePopup();
            emit('select', m.id);
        };
        box.appendChild(b);
    }
    L.popup({ className: 'gm-pop', closeButton: false, maxWidth: 280, offset: [0, -8] }).setLatLng(at).setContent(box).openOn(map!);
}

type Box = [number, number, number, number];
const hits = (r: Box, list: Box[]) => list.some((b) => r[0] < b[2] && r[2] > b[0] && r[1] < b[3] && r[3] > b[1]);
/** Fläche der Beschriftung im Bildschirm (passend zu den CSS-Regeln unten) */
function labelBox(it: MapItem, p: L.Point): Box {
    const w = labelWidth(it.label);
    if (it.radius) return [p.x - w / 2, p.y - 9, p.x + w / 2, p.y + 9];
    if (it.kind === 'dispatch') return [p.x + 4, p.y + 10, p.x + 4 + w, p.y + 28];
    if (it.kind === 'marker') return [p.x - w / 2, p.y + 7, p.x + w / 2, p.y + 25];
    return [p.x - w / 2, p.y + 9, p.x + w / 2, p.y + 27];
}

function layout() {
    if (!map) return;
    const zoom = map.getZoom();
    const hl = highlightSet();
    const size = map.getSize();

    // ---- Cluster bilden (gieriges Verfahren über ein Pixelraster, getrennt nach Art)
    const groups: { kind: MapItem['kind']; ids: string[] }[] = [];
    const clustered = new Set<string>();
    if (props.cluster) {
        const pts = new Map<string, L.Point>();
        const grid = new Map<string, string[]>();
        const cand: Entry[] = [];
        for (const e of entries.values()) {
            if (e.it.important || e.it.selected || e.it.radius || hl?.has(e.it.id)) continue;
            const p = map.latLngToLayerPoint([e.it.y, e.it.x]);
            pts.set(e.it.id, p);
            const k = `${e.it.kind}:${Math.floor(p.x / CLUSTER_PX)}:${Math.floor(p.y / CLUSTER_PX)}`;
            (grid.get(k) ?? grid.set(k, []).get(k)!).push(e.it.id);
            cand.push(e);
        }
        cand.sort((a, b) => (a.it.id < b.it.id ? -1 : 1));
        for (const e of cand) {
            if (clustered.has(e.it.id)) continue;
            const p = pts.get(e.it.id)!;
            const cx = Math.floor(p.x / CLUSTER_PX);
            const cy = Math.floor(p.y / CLUSTER_PX);
            const ids = [e.it.id];
            for (let dx = -1; dx <= 1; dx++)
                for (let dy = -1; dy <= 1; dy++)
                    for (const id of grid.get(`${e.it.kind}:${cx + dx}:${cy + dy}`) ?? []) {
                        if (id === e.it.id || clustered.has(id)) continue;
                        if (pts.get(id)!.distanceTo(p) <= CLUSTER_PX) ids.push(id);
                    }
            if (ids.length > 1) {
                for (const id of ids) clustered.add(id);
                groups.push({ kind: e.it.kind, ids });
            }
        }
    }

    // ---- Einzelmarker ein-/ausblenden
    for (const e of entries.values()) {
        const want = !clustered.has(e.it.id);
        if (want !== e.onMap) {
            if (want) e.layer.addTo(map);
            else e.layer.remove();
            e.onMap = want;
            if (want) {
                // Neu eingefügtes Element: Klassen wieder setzen
                e.labelShown = true;
                e.dim = false;
                e.hl = false;
                e.circle?.setStyle({ opacity: 1, fillOpacity: 0.12 });
            }
        }
    }

    // ---- Cluster-Marker (wiederverwenden, solange die Mitglieder gleich bleiben)
    const used = new Set<string>();
    const boxes: Box[] = [];
    // Einzeln gezeigte Symbole und deren erzwungene Beschriftung (Auswahl, wichtig) darf kein Cluster verdecken
    for (const e of entries.values()) {
        if (clustered.has(e.it.id) || e.it.radius) continue;
        const p = map.latLngToContainerPoint([e.it.y, e.it.x]);
        const h = e.it.kind === 'dispatch' ? 14 : 9; // Raute: gedrehtes Quadrat
        boxes.push([p.x - h, p.y - h, p.x + h, p.y + h]);
        if (e.it.selected || e.it.important || hl?.has(e.it.id)) boxes.push(labelBox(e.it, p));
    }
    const keys = new Set(groups.map((g) => `${g.kind}:${[...g.ids].sort().join(',')}`));
    // Cluster nacheinander setzen; liegt der Platz schon belegt, im Kreis darum ausweichen
    const RINGS = [0, 26, 40, 56];
    for (const g of groups) {
        const members = g.ids.map((id) => entries.get(id)!.it);
        const key = `${g.kind}:${[...g.ids].sort().join(',')}`;
        used.add(key);
        const ideal = map.latLngToContainerPoint([members.reduce((s, m) => s + m.y, 0) / members.length, members.reduce((s, m) => s + m.x, 0) / members.length]);
        let cpt = ideal;
        search: for (const r of RINGS) {
            for (let a = 0; a < (r ? 8 : 1); a++) {
                const q = r ? L.point(ideal.x + Math.cos((a * Math.PI) / 4 - Math.PI / 2) * r, ideal.y + Math.sin((a * Math.PI) / 4 - Math.PI / 2) * r) : ideal;
                if (!hits([q.x - 15, q.y - 15, q.x + 15, q.y + 15], boxes)) {
                    cpt = q;
                    break search;
                }
            }
        }
        const cll = map.containerPointToLatLng(cpt);
        const lat = cll.lat;
        const lng = cll.lng;
        const ic = clusterIcon(g.kind, members);
        const tip =
            members
                .slice(0, 8)
                .map((m) => esc(m.label))
                .join('<br>') + (members.length > 8 ? `<br>… und ${members.length - 8} weitere` : '');
        let c = clusters.get(key);
        if (!c) {
            // Nicht mehr gebrauchten Cluster gleicher Art in der Nähe übernehmen statt neu zu erzeugen
            let best: string | null = null;
            let bestD = 60;
            for (const [k, o] of clusters) {
                if (used.has(k) || !k.startsWith(`${g.kind}:`) || keys.has(k)) continue;
                const d = map.latLngToContainerPoint(o.marker.getLatLng()).distanceTo(cpt);
                if (d < bestD) {
                    bestD = d;
                    best = k;
                }
            }
            if (best) {
                c = clusters.get(best)!;
                clusters.delete(best);
                c.ids = g.ids;
                clusters.set(key, c);
            }
        }
        if (c && c.sig !== ic.sig) {
            c.marker.setIcon(L.divIcon({ className: '', html: ic.html, iconSize: [0, 0] }));
            c.sig = ic.sig;
        }
        if (!c) {
            const marker = L.marker([lat, lng], { icon: L.divIcon({ className: '', html: ic.html, iconSize: [0, 0] }), zIndexOffset: g.kind === 'dispatch' ? 600 : g.kind === 'player' ? 900 : 100 });
            const cl = { marker, sig: ic.sig, tip: '', ids: g.ids };
            marker.on('click', (ev: L.LeafletEvent) => {
                L.DomEvent.stopPropagation(ev as any);
                const ms = cl.ids.map((id) => entries.get(id)?.it).filter(Boolean) as MapItem[];
                if (!ms.length || !map) return;
                const b = L.latLngBounds(ms.map((m) => [m.y, m.x] as [number, number]));
                // Liegen sie auch bei größter Zoomstufe noch übereinander: Auswahlliste statt Zoom
                const spread = map.project(b.getNorthEast(), MAX_ZOOM).distanceTo(map.project(b.getSouthWest(), MAX_ZOOM));
                if (map.getZoom() >= MAX_ZOOM - 0.01 || spread < CLUSTER_PX) openClusterList(marker.getLatLng(), ms);
                else map.fitBounds(b.pad(0.4), { maxZoom: MAX_ZOOM });
            });
            c = cl;
            clusters.set(key, c);
            marker.addTo(map);
        } else {
            const ll = c.marker.getLatLng();
            if (ll.lat !== lat || ll.lng !== lng) c.marker.setLatLng([lat, lng]);
        }
        if (c.tip !== tip) {
            c.marker.unbindTooltip();
            c.marker.bindTooltip(tip, { direction: 'top', offset: [0, -14] } as any);
            c.tip = tip;
        }
        boxes.push([cpt.x - 15, cpt.y - 15, cpt.x + 15, cpt.y + 15]);
    }
    for (const [key, c] of clusters) {
        if (!used.has(key)) {
            c.marker.remove();
            clusters.delete(key);
        }
    }

    // ---- Beschriftungen: Priorität, dann Kollisionsprüfung im Bildschirm
    const rank = (e: Entry) => (hl?.has(e.it.id) || e.it.selected ? 0 : e.it.important ? 1 : e.it.kind === 'dispatch' ? 2 : e.it.radius ? 3 : e.it.kind === 'player' ? 4 : 5);
    const visible = [...entries.values()].filter((e) => e.onMap).sort((a, b) => rank(a) - rank(b) || (a.it.id < b.it.id ? -1 : 1));
    for (const e of visible) {
        const p = map.latLngToContainerPoint([e.it.y, e.it.x]);
        const inView = p.x > -100 && p.y > -60 && p.x < size.x + 100 && p.y < size.y + 60;
        const forced = rank(e) <= 1;
        let show = false;
        if (inView && (forced || zoom >= LABEL_ZOOM || (e.it.radius && zoom >= LABEL_ZOOM - 1))) {
            const r = labelBox(e.it, p);
            // Erzwungene Beschriftungen sind oben schon als Hindernis eingetragen
            if (forced) show = true;
            else if (!hits(r, boxes)) {
                show = true;
                boxes.push(r);
            }
        }
        if (show !== e.labelShown) {
            e.marker.getElement()?.classList.toggle('gm-nolabel', !show);
            e.labelShown = show;
        }
    }

    // ---- Abdunkeln und Hervorheben
    for (const e of entries.values()) {
        if (!e.onMap) continue;
        const dim = !!hl && !hl.has(e.it.id) && !e.it.important;
        const isHl = !!hl?.has(e.it.id);
        if (dim !== e.dim) {
            e.marker.getElement()?.classList.toggle('gm-dim', dim);
            e.circle?.setStyle({ opacity: dim ? 0.25 : 1, fillOpacity: dim ? 0.04 : 0.12 });
            e.dim = dim;
        }
        if (isHl !== e.hl) {
            e.marker.setZIndexOffset(isHl ? 2000 : baseZ(e.it));
            e.hl = isHl;
        }
    }
    for (const c of clusters.values()) c.marker.getElement()?.classList.toggle('gm-dim', !!hl);

    // ---- Verbindungslinien Einsatz ↔ Einheiten (nur bei Auswahl)
    linkLayer!.clearLayers();
    if (hl) {
        for (const e of entries.values()) {
            for (const l of e.it.links ?? []) {
                const t = entries.get(l.to);
                if (!t || !(hl.has(e.it.id) && hl.has(l.to))) continue;
                if (!(e.it.selected || t.it.selected)) continue;
                L.polyline(
                    [
                        [e.it.y, e.it.x],
                        [t.it.y, t.it.x],
                    ],
                    { className: `gm-link${l.pending ? ' pending' : ''}`, interactive: false, weight: 2 },
                ).addTo(linkLayer!);
            }
        }
    }
}

onMounted(() => {
    map = L.map(el.value!, { crs: L.CRS.Simple, minZoom: -5, maxZoom: MAX_ZOOM, zoomSnap: 0.25, attributionControl: false, zoomControl: false, maxBounds: L.latLngBounds(BOUNDS).pad(0.3) });
    // Zoomknöpfe unten rechts, damit sie nicht unter den Seitenfenstern oben links liegen
    L.control.zoom({ position: 'bottomright', zoomInTitle: 'Hineinzoomen', zoomOutTitle: 'Herauszoomen' }).addTo(map);
    L.imageOverlay(`${import.meta.env.BASE_URL}map/gta.webp`, BOUNDS).addTo(map);
    linkLayer = L.layerGroup().addTo(map);
    map.fitBounds([
        [-3200, -3000],
        [2000, 3000],
    ]);
    map.on('contextmenu', (e: L.LeafletMouseEvent) => emit('context', { x: e.latlng.lng, y: e.latlng.lat, clientX: e.originalEvent.clientX, clientY: e.originalEvent.clientY }));
    map.on('click', () => emit('clear'));
    // Cluster und Beschriftungen nach Zoom neu berechnen, nach Verschieben nur die Beschriftungen im Bild
    map.on('zoomend moveend resize', layout);
    // Im Tablet gibt es keinen Rechtsklick: lange gedrückt halten (0,6 s, ohne Verschieben) öffnet dasselbe Menü
    let hold: number | undefined;
    let start: L.Point | null = null;
    map.on('mousedown', (e: L.LeafletMouseEvent) => {
        if (e.originalEvent.button !== 0) return;
        start = e.containerPoint;
        clearTimeout(hold);
        hold = window.setTimeout(() => {
            start = null;
            emit('context', { x: e.latlng.lng, y: e.latlng.lat, clientX: e.originalEvent.clientX, clientY: e.originalEvent.clientY });
        }, 600);
    });
    map.on('mousemove', (e: L.LeafletMouseEvent) => {
        if (start && e.containerPoint.distanceTo(start) > 6) clearTimeout(hold);
    });
    map.on('mouseup dragstart zoomstart', () => clearTimeout(hold));
    sync();
});
onUnmounted(() => {
    map?.remove();
    map = null;
    entries.clear();
    clusters.clear();
});
// Die Seiten liefern bei jedem Abruf ein neues Array; ein flacher Watch reicht
watch(() => props.items, sync);
watch(() => props.cluster, layout);
watch(
    () => props.focus,
    (f) => {
        if (f && map) map.setView([f.y, f.x], f.zoom ?? -1);
    },
);
defineExpose({
    invalidate: () => map?.invalidateSize(),
    /** Kartenmitte in Spielkoordinaten */
    center: () => (map ? { x: map.getCenter().lng, y: map.getCenter().lat } : null),
});
</script>

<template>
    <div class="gtamap-wrap">
        <div ref="el" class="gtamap" />
        <div v-if="legend?.length" class="gm-legend" :class="{ open: legendOpen }">
            <button type="button" class="gm-legend-t" :aria-expanded="legendOpen" @click="legendOpen = !legendOpen">Legende</button>
            <ul v-if="legendOpen">
                <li v-for="l in legend" :key="l.label">
                    <i :class="l.shape ?? 'dot'" :style="{ '--c': l.color }" />
                    {{ l.label }}
                </li>
            </ul>
        </div>
    </div>
</template>

<style>
.gtamap-wrap {
    position: relative;
    width: 100%;
    height: 100%;
    flex: 1 1 0;
    min-height: 0;
}
.gtamap {
    width: 100%;
    height: 100%;
    background: #1a3147;
    border-radius: var(--r-md, 8px);
}
.gm-p,
.gm-d,
.gm-m,
.gm-z,
.gm-c {
    position: absolute;
    transform: translate(-50%, -50%);
    white-space: nowrap;
    font: 600 11px/1 var(--font, system-ui);
    transition: opacity 0.15s;
}
.gm-v {
    position: absolute;
    transform: translate(-50%, -50%);
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 6px;
    background: var(--f);
    color: var(--t);
    border: 2px solid var(--c);
    box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.9), 0 1px 4px rgba(0, 0, 0, 0.6);
    white-space: nowrap;
    font: 600 11px/1 var(--font, system-ui);
    transition: opacity 0.15s;
}
.gm-v b {
    position: absolute;
    left: 50%;
    top: 100%;
    transform: translateX(-50%);
    margin-top: 4px;
    padding: 2px 5px;
    border-radius: 4px;
    background: rgba(10, 12, 16, 0.82);
    color: #fff;
}
.gm-v .hd {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 0;
    height: 0;
    margin: -19px 0 0 -4px;
    border: 4px solid transparent;
    border-bottom: 7px solid #fff;
    transform-origin: 4px 19px;
}
.gm-v.sel {
    outline: 3px solid #fff;
    outline-offset: 2px;
}
.gm-p {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--c);
    border: 2px solid var(--r, #fff);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.6);
}
.gm-p b,
.gm-d b,
.gm-m b,
.gm-z b {
    position: absolute;
    left: 50%;
    top: 100%;
    transform: translateX(-50%);
    margin-top: 4px;
    padding: 2px 5px;
    border-radius: 4px;
    background: rgba(10, 12, 16, 0.82);
    color: #fff;
}
.gm-z b {
    top: 50%;
    margin-top: 0;
    transform: translate(-50%, -50%);
    background: rgba(10, 12, 16, 0.7);
    border: 1px solid var(--c);
}
.gm-nolabel b {
    display: none;
}
.gm-dim {
    opacity: 0.28;
}
.gm-p .hd {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 0;
    height: 0;
    margin: -15px 0 0 -4px;
    border: 4px solid transparent;
    border-bottom: 7px solid #fff;
    transform-origin: 4px 15px;
}
.gm-p.sel,
.gm-d.sel,
.gm-m.sel span {
    outline: 3px solid #fff;
    outline-offset: 2px;
}
.gm-d {
    width: 18px;
    height: 18px;
    background: var(--c);
    border: 2px solid #fff;
    transform: translate(-50%, -50%) rotate(45deg);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.6);
}
.gm-d b {
    transform: translateX(-50%) rotate(-45deg);
    top: 120%;
    left: 120%;
}
.gm-d.pulse,
.gm-cd.pulse {
    animation: gm-pulse 1s ease-in-out infinite;
}
@keyframes gm-pulse {
    50% {
        box-shadow: 0 0 0 9px rgba(244, 63, 94, 0.35);
    }
}
.gm-m span {
    display: block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--c);
    border: 2px solid #111;
}
/* Cluster: Kreis mit Anzahl, Rand in der dringendsten Statusfarbe, Balken = Zusammensetzung */
.gm-c {
    min-width: 28px;
    height: 28px;
    padding: 0 6px;
    box-sizing: border-box;
    display: grid;
    place-items: center;
    border-radius: 14px;
    background: rgba(12, 10, 18, 0.9);
    border: 2px solid var(--c, #fff);
    color: #fff;
    font-size: 12px;
    cursor: pointer;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.6);
}
.gm-c em {
    position: absolute;
    left: 5px;
    right: 5px;
    bottom: 3px;
    height: 3px;
    display: flex;
    gap: 1px;
    border-radius: 2px;
    overflow: hidden;
}
.gm-c em i {
    display: block;
}
.gm-c span {
    margin-top: -2px;
}
.gm-cd {
    border-radius: 6px;
    border-color: var(--ember, #f5a524);
}
.gm-cd span {
    margin-top: 0;
}
.gm-cm {
    min-width: 24px;
    height: 24px;
    border-color: #cbd5e1;
    font-size: 11px;
}
.gm-cm span {
    margin-top: 0;
}
/* Verbindung Einsatz ↔ Einheit */
.gm-link {
    stroke: var(--accent, #8b5cf6);
    stroke-opacity: 0.9;
}
.gm-link.pending {
    stroke-dasharray: 5 5;
    stroke-opacity: 0.7;
}
/* Auswahlliste, wenn ein Cluster auch bei größter Zoomstufe zusammenbleibt */
.gm-pop .leaflet-popup-content-wrapper {
    background: var(--surface, #14111d);
    color: var(--text, #ece9f4);
    border: 1px solid var(--line-strong, #333);
    border-radius: var(--r-sm, 7px);
    box-shadow: var(--shadow);
}
.gm-pop .leaflet-popup-tip {
    background: var(--surface, #14111d);
}
.gm-pop .leaflet-popup-content {
    margin: 4px;
}
.gm-list {
    display: flex;
    flex-direction: column;
    max-height: 240px;
    overflow: auto;
}
.gm-list button {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border: 0;
    border-radius: var(--r-xs, 4px);
    background: none;
    color: inherit;
    font: 500 12px/1.3 var(--font, system-ui);
    text-align: left;
    cursor: pointer;
}
.gm-list button:hover {
    background: var(--surface-3, rgba(255, 255, 255, 0.06));
}
.gm-list i {
    flex: none;
    width: 9px;
    height: 9px;
    border-radius: 50%;
}
/* Legende unten links */
.gm-legend {
    position: absolute;
    left: 10px;
    bottom: 10px;
    z-index: 800;
    max-width: calc(100% - 70px);
    background: var(--surface, #14111d);
    border: 1px solid var(--line-strong, #333);
    border-radius: var(--r-sm, 7px);
    font: 500 12px/1.3 var(--font, system-ui);
    color: var(--text, #ece9f4);
}
.gm-legend-t {
    border: 0;
    background: none;
    color: var(--text-2, #aaa);
    font: inherit;
    padding: 6px 10px;
    cursor: pointer;
}
.gm-legend.open .gm-legend-t {
    padding-bottom: 2px;
}
.gm-legend ul {
    list-style: none;
    margin: 0;
    padding: 2px 10px 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
}
.gm-legend li {
    display: flex;
    align-items: center;
    gap: 8px;
}
.gm-legend li i {
    flex: none;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--c);
    border: 1px solid #fff;
}
.gm-legend li i.diamond {
    width: 9px;
    height: 9px;
    border-radius: 1px;
    transform: rotate(45deg);
}
.gm-legend li i.zone {
    background: color-mix(in srgb, var(--c) 20%, transparent);
    border: 2px solid var(--c);
}
</style>
