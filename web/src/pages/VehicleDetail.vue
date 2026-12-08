<script setup lang="ts">
import CopyText from '../components/CopyText.vue';
import { ask } from '../lib/dialog';
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import Icon from '../components/Icon.vue';
import VehicleModel from '../components/VehicleModel.vue';
import { del, get, post, put } from '../lib/api';
import { ago, dateTime } from '../lib/format';
import { renderMarkdown } from '../lib/markdown';
import { session } from '../lib/session';
import PhoneLink from '../components/PhoneLink.vue';

const route = useRoute();
const plate = computed(() => String(route.params.plate));
const d = ref<any>(null);
const notes = ref<any[]>([]);
const activity = ref<any[]>([]);
const docs = ref<any[]>([]);
const error = ref('');
const reason = ref('');
const days = ref<number | null>(null);
const showWanted = ref(false);
const noteText = ref('');
const noteAll = ref(false);
const perms = computed(() => new Set(session.me?.perms ?? []));
const TYPES: Record<string, string> = { car: 'PKW', bike: 'Motorrad', boat: 'Boot', heli: 'Hubschrauber', plane: 'Flugzeug', truck: 'LKW' };

async function load() {
    error.value = '';
    try {
        d.value = await get(`/api/vehicles/${encodeURIComponent(plate.value)}`);
        const real = encodeURIComponent(d.value.vehicle.plate);
        [notes.value, activity.value] = await Promise.all([get(`/api/vehicles/${real}/notes`), get(`/api/vehicles/${real}/activity`)]);
        if (perms.value.has('documents.view')) docs.value = await get(`/api/vehicles/${real}/documents`);
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(load);

async function run(fn: () => Promise<unknown>) {
    error.value = '';
    try {
        await fn();
        showWanted.value = false;
        reason.value = '';
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}
const setWanted = () => run(() => put(`/api/vehicles/${encodeURIComponent(d.value.vehicle.plate)}/wanted`, { wanted: !d.value.wanted, reason: reason.value, days: d.value.wanted ? null : days.value }));
const addNote = () => run(() => post(`/api/vehicles/${encodeURIComponent(d.value.vehicle.plate)}/notes`, { content: noteText.value, visibility: noteAll.value ? 'all' : 'faction' })).then(() => (noteText.value = ''));
const deleteNote = async (id: number) => (await ask('Vermerk löschen?')) && run(() => del(`/api/notes/${id}`));
const ACT: Record<string, string> = { wanted_set: 'hat zur Fahndung ausgeschrieben', wanted_cleared: 'hat die Fahndung aufgehoben', note_added: 'hat einen Vermerk angelegt', note_deleted: 'hat einen Vermerk gelöscht' };
</script>

<template>
    <div class="page">
        <router-link to="/vehicles" class="btn ghost sm back"><Icon name="back" :size="14" /> Fahrzeugsuche</router-link>
        <div v-if="error" class="error-box">{{ error }}</div>
        <template v-if="d">
            <div class="vmodel-card">
                <VehicleModel :info="d.vehicle.modelInfo" :raw="d.vehicle.model" size="lg" />
            </div>
            <header class="vhead">
                <span class="plate big"><CopyText :text="d.vehicle.plate" /></span>
                <div class="vmeta">
                    <div class="vm"><span class="l">Typ</span><span>{{ TYPES[d.vehicle.type] ?? d.vehicle.type ?? '–' }}</span></div>
                    <div class="vm">
                        <span class="l">Halter</span>
                        <router-link v-if="d.owner" :to="`/citizens/${encodeURIComponent(d.owner.identifier)}`">{{ d.owner.name }}</router-link>
                        <span v-else>–</span>
                        <span v-if="d.ownerWanted" class="chip bad tiny">Halter zur Fahndung ausgeschrieben</span>
                    </div>
                    <div v-if="d.owner?.phone" class="vm"><span class="l">Telefon Halter</span><PhoneLink :number="d.owner.phone" /></div>
                </div>
                <div class="vact">
                    <router-link v-if="perms.has('documents.create')" :to="{ path: '/documents', query: { new: '1', vehicle: d.vehicle.plate } }" class="btn primary sm">Neues Dokument</router-link>
                    <button v-if="perms.has('vehicles.edit')" class="btn sm" @click="showWanted = !showWanted">{{ d.wanted ? 'Fahndung aufheben' : 'Zur Fahndung ausschreiben' }}</button>
                </div>
            </header>

            <div v-if="d.wanted" class="wanted">
                <span class="wtag">Fahrzeug zur Fahndung ausgeschrieben</span>
                <strong>{{ d.wantedReason }}</strong>
                <span class="faint">seit {{ dateTime(d.wantedAt) }} · {{ d.wantedBy }}<template v-if="d.wantedUntil"> · läuft ab {{ ago(d.wantedUntil) }}</template></span>
            </div>

            <div v-if="showWanted" class="form panel">
                <input v-model="reason" class="input" :placeholder="d.wanted ? 'Grund der Aufhebung' : 'Grund (z. B. als gestohlen gemeldet)'" maxlength="255" />
                <label v-if="!d.wanted" class="row">
                    Automatisch aufheben nach
                    <select v-model="days" class="input sm">
                        <option :value="null">nie</option>
                        <option :value="1">1 Tag</option>
                        <option :value="7">7 Tagen</option>
                        <option :value="30">30 Tagen</option>
                    </select>
                </label>
                <div class="row">
                    <button class="btn primary sm" :disabled="reason.trim().length < 3" @click="setWanted">{{ d.wanted ? 'Aufheben' : 'Ausschreiben' }}</button>
                    <button class="btn ghost sm" @click="showWanted = false">Abbrechen</button>
                </div>
            </div>

            <div class="cols">
                <section>
                    <div class="s-head"><h2>Vermerke</h2></div>
                    <div v-if="perms.has('vehicles.edit')" class="nnew">
                        <textarea v-model="noteText" class="input" rows="2" placeholder="Vermerk hinzufügen…" maxlength="4000" />
                        <div class="row">
                            <label class="row small"><input v-model="noteAll" type="checkbox" class="check" /> Für alle Behörden sichtbar</label>
                            <span class="grow" />
                            <button class="btn sm primary" :disabled="!noteText.trim()" @click="addNote">Speichern</button>
                        </div>
                    </div>
                    <div v-for="n in notes" :key="n.id" class="note">
                        <div class="nh">
                            <strong>{{ n.authorName }}</strong>
                            <span v-if="n.faction" class="faint">· {{ n.faction.label }}</span>
                            <span class="faint">· {{ ago(n.createdAt) }}</span>
                            <span class="grow" />
                            <button v-if="n.canDelete" class="lnk" @click="deleteNote(n.id)">Löschen</button>
                        </div>
                        <div class="md small-md" v-html="renderMarkdown(n.content)" />
                    </div>
                    <p v-if="!notes.length" class="empty">Keine Vermerke.</p>

                    <template v-if="perms.has('documents.view')">
                        <div class="s-head"><h2>Dokumente</h2></div>
                        <ul class="docs">
                            <li v-for="x in docs" :key="x.id">
                                <router-link :to="`/documents/${x.id}`"><span class="faint">Dok-{{ x.id }}</span> {{ x.title }}</router-link>
                                <span class="grow" />
                                <span class="chip" :class="x.closed ? '' : 'ok'">{{ x.closed ? 'Geschlossen' : 'Offen' }}</span>
                            </li>
                        </ul>
                        <p v-if="!docs.length" class="empty">Keine Dokumente.</p>
                    </template>
                </section>
                <section>
                    <div class="s-head"><h2>Verlauf</h2></div>
                    <ol class="timeline">
                        <li v-for="a in activity" :key="a.id">
                            <span class="when faint">{{ dateTime(a.at) }}</span>
                            <span><strong>{{ a.actorName ?? 'System' }}</strong> {{ ACT[a.type] ?? a.type }}</span>
                            <span v-if="a.reason" class="faint">Grund: {{ a.reason }}</span>
                        </li>
                    </ol>
                    <p v-if="!activity.length" class="empty">Noch keine Änderungen.</p>
                </section>
            </div>
        </template>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s5) var(--s6) var(--s7);
    max-width: 1080px;
}
.back {
    margin-bottom: var(--s4);
}
.vmodel-card {
    padding: var(--s5);
    border-radius: var(--r-lg);
    background: var(--surface);
    border: 1px solid var(--line-strong);
    margin-bottom: var(--s3);
}
.vhead {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: var(--s5);
    align-items: center;
    padding: var(--s5);
    border-radius: var(--r-lg);
    background: var(--surface);
    border: 1px solid var(--line-strong);
    margin-bottom: var(--s4);
}
.plate.big {
    font-size: 26px;
    padding: 10px 18px 10px 40px;
}
.vmeta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s5);
}
.vm {
    display: grid;
    gap: 2px;
    font-size: 14px;
    font-weight: 550;
}
.l {
    font-size: 12px;
    color: var(--text-3);
}
.vact {
    display: grid;
    gap: 6px;
}
.tiny {
    height: 20px;
    font-size: 11px;
}
.wanted {
    display: grid;
    gap: 2px;
    padding: 14px 18px;
    margin-bottom: var(--s4);
    border-radius: var(--r);
    border: 1px solid color-mix(in oklab, var(--bad) 50%, transparent);
    background: repeating-linear-gradient(135deg, color-mix(in oklab, var(--bad) 14%, var(--surface)) 0 12px, color-mix(in oklab, var(--bad) 9%, var(--surface)) 12px 24px);
    font-size: 13.5px;
}
.wtag {
    font: 600 11.5px var(--font);
    color: var(--bad);
}
.form {
    display: grid;
    gap: 10px;
    padding: var(--s4);
    margin-bottom: var(--s4);
    max-width: 640px;
}
.row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
}
.input.sm {
    width: 120px;
}
.cols {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--s6);
    margin-top: var(--s4);
}
section {
    display: grid;
    gap: var(--s3);
    align-content: start;
}
.s-head {
    padding-bottom: var(--s2);
    border-bottom: 1px solid var(--line-strong);
}
.nnew {
    display: grid;
    gap: 6px;
}
.note {
    padding: 10px 0;
    border-bottom: 1px solid var(--line);
}
.nh {
    display: flex;
    gap: 6px;
    font-size: 12.5px;
}
.lnk {
    border: 0;
    background: none;
    color: var(--text-3);
    cursor: pointer;
    font: inherit;
    font-size: 12px;
}
.grow {
    flex: 1;
}
.small {
    font-size: 12.5px;
}
.docs {
    list-style: none;
    margin: 0;
    padding: 0;
}
.docs li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    border-bottom: 1px solid var(--line);
    font-size: 13.5px;
}
.timeline {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 10px;
    font-size: 13px;
}
.timeline li {
    display: grid;
    gap: 2px;
    padding-left: 12px;
    border-left: 2px solid var(--line-strong);
}
.when {
    font-size: 11.5px;
}
.empty {
    color: var(--text-3);
    font-size: 13px;
    margin: 0;
}
</style>
