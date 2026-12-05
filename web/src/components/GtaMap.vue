<script setup lang="ts">
/**
 * GTA-V-Karte mit Leaflet. Koordinaten sind Spielkoordinaten (x nach Osten, y nach Norden).
 * Das Kartenbild ist die Spiel-Minimap. Ausdehnung an den 1700 PLZ-Punkten kalibriert (99 % liegen auf Land;
 * die frühere Ausdehnung lag bis zu ~600 m daneben).
 */
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { onMounted, onUnmounted, ref, watch } from 'vue';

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
}

const props = defineProps<{ items: MapItem[]; focus?: { x: number; y: number; zoom?: number } | null }>();
const emit = defineEmits<{ select: [id: string]; context: [pos: { x: number; y: number; clientX: number; clientY: number }] }>();

const BOUNDS: L.LatLngBoundsExpression = [
    [-5140.2, -4230.8],
    [8455.8, 4958.2],
];
const el = ref<HTMLElement>();
let map: L.Map | null = null;
const layers = new Map<string, L.Layer>();
const sig = new Map<string, string>();

function esc(s: string) {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function icon(it: MapItem) {
    if (it.kind === 'player') {
        const arrow = it.heading != null ? `<i class="hd" style="transform:rotate(${-it.heading}deg)"></i>` : '';
        return L.divIcon({ className: '', html: `<div class="gm-p${it.selected ? ' sel' : ''}" style="--c:${it.color}">${arrow}<b>${esc(it.label)}</b></div>`, iconSize: [0, 0] });
    }
    if (it.kind === 'dispatch') {
        return L.divIcon({ className: '', html: `<div class="gm-d${it.pulse ? ' pulse' : ''}${it.selected ? ' sel' : ''}" style="--c:${it.color}"><b>${esc(it.label)}</b></div>`, iconSize: [0, 0] });
    }
    return L.divIcon({ className: '', html: `<div class="gm-m${it.selected ? ' sel' : ''}" style="--c:${it.color}"><span></span><b>${esc(it.label)}</b></div>`, iconSize: [0, 0] });
}

function sync() {
    if (!map) return;
    const seen = new Set<string>();
    for (const it of props.items) {
        seen.add(it.id);
        const s = JSON.stringify([it.label, it.color, it.radius, it.pulse, it.selected, Math.round(it.heading ?? 0), it.title]);
        let layer = layers.get(it.id);
        if (layer && sig.get(it.id) !== s) {
            layer.remove();
            layer = undefined;
        }
        if (!layer) {
            if (it.kind === 'marker' && it.radius) {
                // Bereich mit Namen in der Mitte (z. B. Sperrzone), Beschreibung beim Darüberfahren
                const circle = L.circle([it.y, it.x], { radius: it.radius, color: it.color, weight: 2, fillOpacity: 0.15 });
                const name = L.marker([it.y, it.x], { icon: icon(it), interactive: false });
                layer = L.featureGroup([circle, name]);
            } else {
                layer = L.marker([it.y, it.x], { icon: icon(it), zIndexOffset: it.kind === 'dispatch' ? 500 : it.kind === 'player' ? 1000 : 0 });
            }
            if (it.title) layer.bindTooltip(it.title, { direction: 'top', offset: [0, -10] } as any);
            layer.on('click', () => emit('select', it.id));
            layer.addTo(map);
            layers.set(it.id, layer);
            sig.set(it.id, s);
        } else if ('setLatLng' in layer) {
            (layer as L.Marker).setLatLng([it.y, it.x]);
        }
    }
    for (const [id, layer] of layers) {
        if (!seen.has(id)) {
            layer.remove();
            layers.delete(id);
            sig.delete(id);
        }
    }
}

onMounted(() => {
    map = L.map(el.value!, { crs: L.CRS.Simple, minZoom: -5, maxZoom: 1, zoomSnap: 0.25, attributionControl: false, maxBounds: L.latLngBounds(BOUNDS).pad(0.3) });
    L.imageOverlay(`${import.meta.env.BASE_URL}map/gta.webp`, BOUNDS).addTo(map);
    map.fitBounds([
        [-3200, -3000],
        [2000, 3000],
    ]);
    map.on('contextmenu', (e: L.LeafletMouseEvent) => emit('context', { x: e.latlng.lng, y: e.latlng.lat, clientX: e.originalEvent.clientX, clientY: e.originalEvent.clientY }));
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
});
watch(() => props.items, sync, { deep: true });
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
    <div ref="el" class="gtamap" />
</template>

<style>
.gtamap {
    width: 100%;
    height: 100%;
    background: #1a3147;
    border-radius: var(--r-md, 8px);
}
.gm-p,
.gm-d,
.gm-m {
    position: absolute;
    transform: translate(-50%, -50%);
    white-space: nowrap;
    font: 600 11px/1 var(--font-sans, system-ui);
}
.gm-p {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--c);
    border: 2px solid #fff;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
}
.gm-p b,
.gm-d b,
.gm-m b {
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
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
}
.gm-d b {
    transform: translateX(-50%) rotate(-45deg);
    top: 120%;
    left: 120%;
}
.gm-d.pulse {
    animation: gm-pulse 1s ease-in-out infinite;
}
@keyframes gm-pulse {
    50% {
        box-shadow: 0 0 0 10px rgba(244, 63, 94, 0.35);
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
</style>
