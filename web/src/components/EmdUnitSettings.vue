<script setup lang="ts">
// Leitstelle › Fahrzeuge: alle Fahrzeuge, die Emergency Dispatch je gemeldet hat, und alle Fahrzeugtypen.
// Symbol und Farbe je Typ (gilt für alle Fahrzeuge des Typs) oder je Fahrzeug (überschreibt den Typ).
import { computed, onMounted, ref, watch } from 'vue';
import { api, get, put } from '../lib/api';
import { ask } from '../lib/dialog';
import { ago } from '../lib/format';
import { UNIT_COLORS, UNIT_ICONS, UNIT_ICON_GROUPS, unitIcon } from '../lib/unitIcons';
import UnitIconBadge from './UnitIconBadge.vue';

const props = defineProps<{ query: string }>();
const emit = defineEmits<{ saved: [] }>();

const data = ref<any>(null);
const error = ref('');
const notice = ref('');
const filter = ref('');
const onlyOnline = ref(false);
const groupBy = ref<'type' | 'department'>('type');

async function load() {
    try {
        data.value = await get(`/api/dispatch/emd-units${props.query}`);
        error.value = '';
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(load);
watch(() => props.query, load);

async function run(fn: () => Promise<unknown>, msg: string) {
    try {
        await fn();
        notice.value = msg;
        error.value = '';
        await load();
        emit('saved');
    } catch (e: any) {
        error.value = e.message;
    }
}

const typeOf = (name: string | null) => data.value?.types.find((t: any) => t.vehicleType === name) ?? null;
const units = computed(() => {
    const f = filter.value.trim().toLowerCase();
    return (data.value?.units ?? []).filter(
        (u: any) => (!onlyOnline.value || u.online) && (!f || [u.callsign, u.label, u.vehicleType, u.department].some((x) => x && String(x).toLowerCase().includes(f))),
    );
});
const groups = computed(() => {
    const m = new Map<string, any[]>();
    for (const u of units.value) {
        const k = (groupBy.value === 'type' ? u.vehicleType : u.department) || (groupBy.value === 'type' ? 'Ohne Typ' : 'Ohne Wache');
        (m.get(k) ?? m.set(k, []).get(k)!).push(u);
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], 'de', { numeric: true }));
});

// ---------------------------------------------------------------- Bearbeiten (Typ oder Fahrzeug)
type Edit = { kind: 'type'; vehicleType: string; icon: string | null; color: string | null; suggested: string } | { kind: 'unit'; callsign: string; vehicleType: string | null; icon: string | null; color: string | null; label: string; hidden: boolean };
const edit = ref<Edit | null>(null);
const iconQuery = ref('');

function editType(t: any) {
    edit.value = { kind: 'type', vehicleType: t.vehicleType, icon: t.icon, color: t.color, suggested: t.suggested };
    iconQuery.value = '';
}
function editUnit(u: any) {
    edit.value = { kind: 'unit', callsign: u.callsign, vehicleType: u.vehicleType, icon: u.icon, color: u.color, label: u.label ?? '', hidden: u.hidden };
    iconQuery.value = '';
}
// Was gilt, wenn nichts eigenes gewählt ist (Fahrzeug: Typ, Typ: Vorschlag)
const inherited = computed(() => {
    const e = edit.value;
    if (!e) return { icon: 'car', color: null as string | null, from: '' };
    if (e.kind === 'type') return { icon: e.suggested, color: null, from: 'Vorschlag' };
    const t = typeOf(e.vehicleType);
    const u = data.value?.units.find((x: any) => x.callsign === e.callsign);
    return { icon: t?.icon ?? (u?.icon ? u.effective.icon : null) ?? u?.effective.icon ?? 'car', color: t?.color ?? null, from: e.vehicleType ? `Typ ${e.vehicleType}` : 'Vorschlag' };
});
const preview = computed(() => ({ icon: edit.value?.icon ?? inherited.value.icon, color: edit.value?.color ?? inherited.value.color }));
const iconHits = computed(() => {
    const f = iconQuery.value.trim().toLowerCase();
    return UNIT_ICON_GROUPS.map((g) => ({ g, list: UNIT_ICONS.filter((i) => i.group === g && (!f || i.label.toLowerCase().includes(f) || i.id.includes(f))) })).filter((x) => x.list.length);
});

async function save() {
    const e = edit.value!;
    if (e.kind === 'type') await run(() => put(`/api/dispatch/emd-types${props.query}`, { vehicleType: e.vehicleType, icon: e.icon, color: e.color }), `Fahrzeugtyp ${e.vehicleType} gespeichert.`);
    else await run(() => put(`/api/dispatch/emd-units${props.query}`, { callsign: e.callsign, icon: e.icon, color: e.color, label: e.label.trim() || null, hidden: e.hidden }), `${e.callsign} gespeichert.`);
    edit.value = null;
}
async function forget(u: any) {
    if (!(await ask(`${u.callsign} aus der Liste entfernen? Sobald das Fahrzeug wieder besetzt wird, taucht es erneut auf.`, { confirmLabel: 'Entfernen', danger: true }))) return;
    await run(() => api('DELETE', `/api/dispatch/emd-units${props.query}${props.query ? '&' : '?'}callsign=${encodeURIComponent(u.callsign)}`), `${u.callsign} entfernt.`);
}
</script>

<template>
    <section class="emds">
        <p v-if="error" class="err small">{{ error }}</p>
        <p v-if="notice" class="ok small" @click="notice = ''">{{ notice }}</p>

        <template v-if="data">
            <p class="faint small intro">
                VantPad übernimmt jedes Fahrzeug, sobald es in Emergency Dispatch besetzt wird, und alle Fahrzeugtypen. Symbol und Farbe gelten auf Livemap und Leitstelle.
                Einstellungen am Fahrzeugtyp gelten für alle Fahrzeuge dieses Typs; am einzelnen Fahrzeug überschreiben sie den Typ.
                <span v-if="!data.connected" class="warn-t">Emergency Dispatch meldet gerade nichts (Spielserver nicht verbunden oder Script aus).</span>
            </p>

            <!-- Fahrzeugtypen -->
            <div class="panel block">
                <div class="bh">
                    <h3>Fahrzeugtypen <span class="faint">{{ data.types.length }}</span></h3>
                </div>
                <p v-if="!data.types.length" class="faint small pad">Noch keine Fahrzeugtypen bekannt. Sie erscheinen, sobald Emergency Dispatch läuft.</p>
                <div class="types">
                    <button v-for="t in data.types" :key="t.vehicleType" type="button" class="type" @click="editType(t)">
                        <UnitIconBadge :icon="t.icon ?? t.suggested" :color="t.color" :size="30" />
                        <span class="tt">
                            <strong>{{ t.vehicleType }}</strong>
                            <span class="faint small">{{ t.count }} {{ t.count === 1 ? 'Fahrzeug' : 'Fahrzeuge' }}{{ !t.icon && !t.color ? ' · Vorschlag' : '' }}</span>
                        </span>
                    </button>
                </div>
            </div>

            <!-- Fahrzeuge -->
            <div class="panel block">
                <div class="bh">
                    <h3 class="grow">Fahrzeuge <span class="faint">{{ data.units.length }}</span></h3>
                    <input v-model="filter" class="input sm" placeholder="Funkrufname, Typ, Wache …" />
                    <select v-model="groupBy" class="input sm auto">
                        <option value="type">nach Typ</option>
                        <option value="department">nach Wache</option>
                    </select>
                    <label class="check-row small"><input v-model="onlyOnline" type="checkbox" class="check" /> nur besetzte</label>
                </div>
                <p v-if="!data.units.length" class="faint small pad">Noch kein Fahrzeug gemeldet. Jedes Fahrzeug erscheint hier, sobald es einmal in Emergency Dispatch besetzt wurde.</p>
                <p v-else-if="!units.length" class="faint small pad">Kein Fahrzeug gefunden.</p>
                <div v-for="[name, list] in groups" :key="name" class="grp">
                    <div class="gh small">{{ name }} <span class="faint">{{ list.length }}</span></div>
                    <div v-for="u in list" :key="u.callsign" class="veh" :class="{ hid: u.hidden }">
                        <UnitIconBadge :icon="u.effective.icon" :color="u.effective.color" />
                        <div class="vm">
                            <div class="vt">
                                <strong>{{ u.label || u.callsign }}</strong>
                                <span v-if="u.label" class="faint small">{{ u.callsign }}</span>
                                <span v-if="u.online" class="chip tiny ok">besetzt</span>
                                <span v-if="u.hidden" class="chip tiny">ausgeblendet</span>
                            </div>
                            <div class="faint small">
                                {{ [u.vehicleType, u.department, u.online ? '' : u.lastSeen ? `zuletzt ${ago(u.lastSeen)}` : ''].filter(Boolean).join(' · ') }}
                                <template v-if="u.icon || u.color"> · eigene Darstellung</template>
                            </div>
                        </div>
                        <button class="btn sm ghost" @click="editUnit(u)">Bearbeiten</button>
                        <button v-if="!u.online" class="btn sm ghost" title="Aus der Liste entfernen" @click="forget(u)">Entfernen</button>
                    </div>
                </div>
            </div>
        </template>
        <p v-else-if="!error" class="faint">Lädt …</p>

        <!-- Bearbeiten -->
        <div v-if="edit" class="modal-bg" @click.self="edit = null">
            <form class="modal panel ed" @submit.prevent="save">
                <div class="ed-head">
                    <UnitIconBadge :icon="preview.icon" :color="preview.color" :size="36" />
                    <div class="grow">
                        <h3>{{ edit.kind === 'type' ? `Fahrzeugtyp ${edit.vehicleType}` : edit.label || edit.callsign }}</h3>
                        <p class="faint small">
                            {{ edit.kind === 'type' ? 'Gilt für alle Fahrzeuge dieses Typs, sofern dort nichts Eigenes eingestellt ist.' : `${edit.vehicleType ? `Typ ${edit.vehicleType} · ` : ''}Überschreibt die Einstellung des Typs.` }}
                        </p>
                    </div>
                </div>

                <!-- Vorschau wie auf der Karte -->
                <div class="pv">
                    <span class="pv-map">
                        <svg class="pv-ico" width="30" height="30" viewBox="0 0 24 24" :style="{ color: preview.color || '#34d399' }"><path :d="unitIcon(preview.icon).d" /></svg>
                        <b>{{ edit.kind === 'unit' ? edit.label || edit.callsign : edit.vehicleType }} · S2</b>
                    </span>
                </div>

                <div class="sec">
                    <div class="sh">
                        <span>Symbol</span>
                        <input v-model="iconQuery" class="input sm" placeholder="Symbol suchen …" />
                        <button type="button" class="btn sm ghost" :disabled="!edit.icon" @click="edit.icon = null">Wie {{ inherited.from }}</button>
                    </div>
                    <div v-for="g in iconHits" :key="g.g" class="ig">
                        <div class="faint small">{{ g.g }}</div>
                        <div class="icons">
                            <button v-for="i in g.list" :key="i.id" type="button" class="ico" :class="{ on: edit.icon === i.id, inh: !edit.icon && inherited.icon === i.id }" :title="i.label" @click="edit.icon = i.id">
                                <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path :d="i.d" /></svg>
                                <span>{{ i.label }}</span>
                            </button>
                        </div>
                    </div>
                </div>

                <div class="sec">
                    <div class="sh">
                        <span>Farbe</span>
                        <button type="button" class="btn sm ghost" :disabled="!edit.color" @click="edit.color = null">{{ edit.kind === 'unit' && inherited.color ? `Wie ${inherited.from}` : 'Statusfarbe' }}</button>
                    </div>
                    <div class="colors">
                        <button v-for="c in UNIT_COLORS" :key="c.color" type="button" class="sw" :class="{ on: edit.color === c.color }" :style="{ background: c.color }" :title="c.label" :aria-label="c.label" @click="edit.color = c.color" />
                        <label class="sw custom" title="Eigene Farbe">
                            <input type="color" :value="edit.color ?? '#5b8cff'" @input="edit.color = ($event.target as HTMLInputElement).value" />
                            <span>+</span>
                        </label>
                    </div>
                    <p class="faint small">Ohne Farbe zeigt die Karte die Statusfarbe (frei, im Einsatz, Notruf). Mit Farbe wird der Status als Rand gezeigt.</p>
                </div>

                <template v-if="edit.kind === 'unit'">
                    <label class="field"><span>Anzeigename in VantPad (leer = Funkrufname)</span><input v-model="edit.label" class="input" maxlength="80" :placeholder="edit.callsign" /></label>
                    <label class="check-row"><input v-model="edit.hidden" type="checkbox" class="check" /> In VantPad ausblenden (nicht auf Livemap und in der Leitstelle zeigen)</label>
                </template>

                <div class="row end">
                    <button type="button" class="btn ghost" @click="edit = null">Abbrechen</button>
                    <button type="submit" class="btn primary">Speichern</button>
                </div>
            </form>
        </div>
    </section>
</template>

<style scoped>
.emds {
    display: grid;
    gap: var(--s3);
}
.intro {
    margin: 0;
    max-width: 80ch;
}
.warn-t {
    color: var(--warn);
}
.err {
    color: var(--bad);
    margin: 0;
}
.ok {
    color: var(--ok);
    margin: 0;
    cursor: pointer;
}
.block {
    padding: var(--s3) var(--s4) var(--s4);
}
.bh {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
    margin-bottom: var(--s3);
}
.bh h3 {
    margin: 0;
}
.input.sm {
    height: 30px;
    width: 220px;
    font-size: 13px;
}
.input.auto {
    width: auto;
}
.pad {
    margin: 0;
}
.types {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
    gap: var(--s2);
}
.type {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border: 1px solid var(--line-strong);
    border-radius: var(--r-sm);
    background: var(--surface-2);
    color: var(--text);
    text-align: left;
    cursor: pointer;
    font: inherit;
}
.type:hover {
    border-color: var(--accent-line);
}
.tt {
    display: grid;
    min-width: 0;
}
.grp + .grp {
    margin-top: var(--s3);
}
.gh {
    padding: 0 0 4px;
    margin-bottom: 2px;
    border-bottom: 1px solid var(--line);
    font-weight: 600;
    color: var(--text-2);
}
.veh {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 4px;
    border-bottom: 1px solid var(--line);
}
.veh:last-child {
    border-bottom: 0;
}
.veh.hid {
    opacity: 0.55;
}
.vm {
    flex: 1;
    min-width: 0;
}
.vt {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px;
}

/* Bearbeiten */
.modal-bg {
    position: fixed;
    inset: 0;
    z-index: 100;
    display: grid;
    place-items: center;
    background: rgba(6, 4, 12, 0.55);
    backdrop-filter: blur(3px);
}
.modal {
    padding: 20px;
}
.check-row {
    display: flex;
    align-items: center;
    gap: 8px;
}
.chip.tiny {
    height: 18px;
    padding: 0 6px;
    font-size: 11px;
}
.ed {
    width: min(720px, 94vw);
    max-height: 92vh;
    overflow: auto;
    display: grid;
    gap: var(--s4);
}
.ed-head {
    display: flex;
    gap: 12px;
    align-items: center;
}
.ed-head h3 {
    margin: 0;
}
.ed-head p {
    margin: 2px 0 0;
}
.pv {
    display: grid;
    place-items: center;
    height: 74px;
    border-radius: var(--r-sm);
    background:
        radial-gradient(circle at 30% 40%, rgba(255, 255, 255, 0.04), transparent 60%),
        repeating-linear-gradient(45deg, #1b2230 0 14px, #1d2534 14px 28px);
    border: 1px solid var(--line-strong);
}
.pv-map {
    display: grid;
    justify-items: center;
    gap: 4px;
}
.pv-ico {
    fill: currentColor;
    overflow: visible;
    filter: drop-shadow(0 1px 1.5px rgba(0, 0, 0, 0.55));
}
.pv-ico path {
    stroke: #fff;
    stroke-width: 2.4px;
    stroke-linejoin: round;
    paint-order: stroke;
}
.pv-map b {
    padding: 2px 6px;
    border-radius: 4px;
    background: rgba(10, 12, 16, 0.82);
    color: #fff;
    font: 600 11px var(--font);
}
.sec {
    display: grid;
    gap: 8px;
}
.sh {
    display: flex;
    align-items: center;
    gap: 8px;
    font-weight: 600;
}
.sh > span {
    margin-right: auto;
}
.ig {
    display: grid;
    gap: 4px;
}
.icons {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(92px, 1fr));
    gap: 6px;
}
.ico {
    display: grid;
    justify-items: center;
    gap: 4px;
    padding: 8px 4px 6px;
    border: 1px solid var(--line-strong);
    border-radius: var(--r-sm);
    background: var(--surface-2);
    color: var(--text-2);
    font: 500 11px var(--font);
    cursor: pointer;
}
.ico span {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.ico:hover {
    color: var(--text);
    border-color: var(--accent-line);
}
.ico.inh {
    border-style: dashed;
    border-color: var(--accent-line);
    color: var(--text);
}
.ico.on {
    background: var(--accent-soft);
    border-color: var(--accent);
    color: var(--text);
}
.colors {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}
.sw {
    position: relative;
    width: 28px;
    height: 28px;
    border-radius: 7px;
    border: 1px solid rgba(255, 255, 255, 0.15);
    cursor: pointer;
    padding: 0;
}
.sw.on {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
}
.sw.custom {
    display: grid;
    place-items: center;
    background: var(--surface-2);
    color: var(--text-2);
    overflow: hidden;
}
.sw.custom input {
    position: absolute;
    inset: 0;
    opacity: 0;
    cursor: pointer;
}
.row.end {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
}
.sec p {
    margin: 0;
}
</style>
