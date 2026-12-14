<script setup lang="ts">
import { onLive, usePolling } from '../lib/live';
import { computed, onMounted, ref } from 'vue';
import Icon from '../components/Icon.vue';
import RankBadge from '../components/RankBadge.vue';
import { get, post } from '../lib/api';
import { DISPATCH_STATUS } from '../lib/dispatch';
import { ago, describeAction } from '../lib/format';
import { DEFAULT_WIDGETS, session } from '../lib/session';

// Übersicht: eine nüchterne Dienststellen-Seite. Oben die Lage in einer Zeile, darunter das, was man im Dienst
// wirklich braucht (offene Einsätze, wer ist draußen), rechts Verwaltungsdinge.
const data = ref<any>(null);
const editing = ref(false);

async function load() {
    data.value = await get('/api/dashboard').catch(() => data.value);
}
onMounted(() => load());
onLive(['dispatch', 'notifications', 'wanted', 'orders'], () => load());
usePolling(() => load(), 15_000, 60_000);

const WIDGETS: Record<string, { label: string; show: () => boolean }> = {
    me: { label: 'Lage und Tagesmeldung', show: () => !!data.value?.faction },
    dispatch: { label: 'Offene Einsätze', show: () => Array.isArray(data.value?.dispatches) && !!session.me?.perms.includes('dispatch.view') },
    faction: { label: 'Dienstliste', show: () => !!data.value?.faction && !!session.me?.perms.includes('staff.view') },
    proposals: { label: 'Zur Bestätigung', show: () => (data.value?.proposals?.length ?? 0) > 0 },
    staff: { label: 'Personalbewegungen', show: () => (data.value?.staffChanges?.length ?? 0) > 0 },
    automation: { label: 'Automatische Änderungen', show: () => !!session.me?.account.superadmin },
};
// Neu hinzugekommene Bereiche sind auch bei gespeicherten Einstellungen an, bis man sie ausschaltet
const ADDED_LATER = ['dispatch'];
const enabled = (id: string) => session.prefs.widgets.includes(id) || (ADDED_LATER.includes(id) && !session.prefs.widgets.includes('!' + id));
const on = (id: string) => enabled(id) && WIDGETS[id]?.show();
const ALL = [...new Set([...DEFAULT_WIDGETS, ...ADDED_LATER])];

function toggleWidget(id: string) {
    const w = session.prefs.widgets.filter((x) => x !== id && x !== '!' + id);
    session.prefs.widgets = enabled(id) ? (ADDED_LATER.includes(id) ? [...w, '!' + id] : w) : [...w, id];
}

async function decide(id: number, accept: boolean) {
    await post(`/api/proposals/${id}`, { accept });
    await load();
}

const kindText: Record<string, string> = { hired: 'Eingestellt', left: 'Ausgetreten', promoted: 'Befördert', demoted: 'Zurückgestuft' };

function hours(sec: number | null | undefined) {
    if (sec == null) return '–';
    const m = Math.round(sec / 60);
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h`;
}
function clock(d: string) {
    const t = new Date(d);
    const today = t.toDateString() === new Date().toDateString();
    return today ? t.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : t.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
}

const f = computed(() => data.value?.faction);
const myState = computed(() => (data.value?.me.onDuty ? 'Im Dienst' : data.value?.me.online ? 'Im Spiel, außer Dienst' : 'Nicht im Spiel'));
const onDutyList = computed(() => (f.value?.roster ?? []).filter((r: any) => r.onDuty));
const offDutyList = computed(() => (f.value?.roster ?? []).filter((r: any) => !r.onDuty));
</script>

<template>
    <div class="page dash">
        <div v-if="!data" class="faint">Wird geladen …</div>
        <template v-else>
            <!-- Kopf: Dienststelle und Lage in einer Zeile -->
            <header class="head">
                <div class="unit" :style="{ '--fc': f?.color ?? 'var(--accent)' }">
                    <span class="bar" />
                    <div>
                        <h1>{{ f?.label ?? 'Übersicht' }}</h1>
                        <div class="sub muted">
                            {{ new Date().toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: 'long' }) }}
                            <template v-if="data.server.connected"> · {{ data.server.name ?? 'Spielserver' }}, {{ data.server.players }} im Spiel</template>
                            <span v-else class="warn-text"> · Spielserver meldet sich nicht, Live-Daten fehlen</span>
                        </div>
                    </div>
                </div>
                <button class="btn ghost sm" @click="editing = !editing"><Icon name="settings" :size="15" /> {{ editing ? 'Fertig' : 'Anpassen' }}</button>
            </header>

            <div v-if="editing" class="editor">
                <label v-for="id in ALL" :key="id" class="wtoggle">
                    <input type="checkbox" class="check" :checked="enabled(id)" @change="toggleWidget(id)" />
                    {{ WIDGETS[id]?.label }}
                </label>
            </div>

            <!-- Lage: Kennzahlen als schlichte Leiste, eigene Schicht daneben -->
            <section v-if="on('me')" class="facts">
                <div class="fact">
                    <span class="k">Im Dienst</span><span class="v ok-text">{{ f.onDuty }}</span>
                </div>
                <div class="fact">
                    <span class="k">Außer Dienst</span><span class="v">{{ f.online - f.onDuty }}</span>
                </div>
                <div class="fact">
                    <span class="k">Mitglieder</span><span class="v">{{ f.members }}</span>
                </div>
                <div v-if="f.radio" class="fact">
                    <span class="k">Funk</span><span class="v">{{ f.radio }}</span>
                </div>
                <div class="fact me">
                    <span class="k">Meine Schicht</span>
                    <span class="v small-v"><span class="dot" :class="data.me.onDuty ? 'ok' : data.me.online ? 'warn' : ''" />{{ myState }}</span>
                </div>
                <router-link v-if="data.me.weekSeconds != null && session.me?.modules.includes('timeclock')" to="/timeclock" class="fact link">
                    <span class="k">Diese Woche</span><span class="v">{{ hours(data.me.weekSeconds) }}</span>
                </router-link>
            </section>

            <section v-if="on('me') && f.motd" class="motd">
                <div class="motd-head">
                    <span class="label">Tagesmeldung</span>
                    <span class="faint small">{{ f.motdBy }}<template v-if="f.motdAt">, {{ ago(f.motdAt) }}</template></span>
                </div>
                <p>{{ f.motd }}</p>
            </section>

            <div class="cols">
                <div class="col">
                    <section v-if="on('dispatch')" class="block">
                        <div class="b-head">
                            <h2>Offene Einsätze <span class="count">{{ data.dispatches.length }}</span></h2>
                            <router-link to="/dispatch" class="link-more">Leitstelle <Icon name="chevron" :size="13" /></router-link>
                        </div>
                        <table v-if="data.dispatches.length" class="table compact">
                            <thead>
                                <tr>
                                    <th class="w-no">Nr.</th>
                                    <th>Meldung</th>
                                    <th class="w-plz">PLZ</th>
                                    <th>Status</th>
                                    <th class="w-time">Seit</th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr v-for="d in data.dispatches" :key="d.id" class="clickable" @click="$router.push('/dispatch')">
                                    <td class="faint">{{ d.id }}</td>
                                    <td class="msg">{{ d.message }}</td>
                                    <td>{{ d.postal ?? '–' }}</td>
                                    <td>
                                        <span class="st" :class="DISPATCH_STATUS[d.status]?.tone">{{ DISPATCH_STATUS[d.status]?.label ?? d.status }}</span>
                                        <span v-if="d.units" class="faint small"> · {{ d.units }} {{ d.units === 1 ? 'Einheit' : 'Einheiten' }}</span>
                                    </td>
                                    <td class="faint">{{ clock(d.createdAt) }}</td>
                                </tr>
                            </tbody>
                        </table>
                        <p v-else class="empty">Keine offenen Einsätze.</p>
                    </section>

                    <section v-if="on('faction')" class="block">
                        <div class="b-head">
                            <h2>Dienstliste <span class="count">{{ onDutyList.length }}</span></h2>
                            <router-link to="/staff" class="link-more">Personal <Icon name="chevron" :size="13" /></router-link>
                        </div>
                        <table v-if="f.roster.length" class="table compact">
                            <thead>
                                <tr>
                                    <th>Name</th>
                                    <th>Rang</th>
                                    <th>Rufname</th>
                                    <th class="w-plz">PLZ</th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr v-for="r in onDutyList" :key="r.identifier" class="clickable" @click="$router.push(`/citizens/${encodeURIComponent(r.identifier)}`)">
                                    <td class="name"><span class="dot ok" />{{ r.name }}</td>
                                    <td class="rank"><RankBadge :grade="r.grade" :max="f.maxGrade" :color="f.color" :size="14" /> {{ r.rank }}</td>
                                    <td>{{ r.callsign ?? (r.inVehicle ? 'im Fahrzeug' : '–') }}</td>
                                    <td>{{ r.postal ?? '–' }}</td>
                                </tr>
                                <tr v-if="offDutyList.length" class="sep">
                                    <td colspan="4">Im Spiel, außer Dienst</td>
                                </tr>
                                <tr v-for="r in offDutyList" :key="r.identifier" class="clickable off" @click="$router.push(`/citizens/${encodeURIComponent(r.identifier)}`)">
                                    <td class="name"><span class="dot" />{{ r.name }}</td>
                                    <td class="rank"><RankBadge :grade="r.grade" :max="f.maxGrade" :color="f.color" :size="14" /> {{ r.rank }}</td>
                                    <td>–</td>
                                    <td>{{ r.postal ?? '–' }}</td>
                                </tr>
                            </tbody>
                        </table>
                        <p v-else class="empty">Aus deiner Fraktion ist gerade niemand im Spiel.</p>
                    </section>
                </div>

                <div class="col side">
                    <section v-if="on('proposals')" class="block">
                        <div class="b-head">
                            <h2>Zur Bestätigung <span class="count ember">{{ data.proposals.length }}</span></h2>
                            <router-link to="/automation" class="link-more">Alle <Icon name="chevron" :size="13" /></router-link>
                        </div>
                        <ul class="list">
                            <li v-for="p in data.proposals.slice(0, 5)" :key="p.id" class="prop">
                                <span class="grow">{{ p.title }}</span>
                                <span class="acts">
                                    <button class="btn ghost sm" @click="decide(p.id, false)">Ablehnen</button>
                                    <button class="btn primary sm" @click="decide(p.id, true)">Übernehmen</button>
                                </span>
                            </li>
                        </ul>
                    </section>

                    <section v-if="on('staff')" class="block">
                        <div class="b-head"><h2>Personalbewegungen</h2></div>
                        <ul class="list">
                            <li v-for="(c, i) in data.staffChanges" :key="i">
                                <span class="kind" :class="c.kind">{{ kindText[c.kind] ?? c.kind }}</span>
                                <span class="grow">
                                    {{ c.name }}<span v-if="c.kind === 'promoted' || c.kind === 'demoted'" class="faint"> · Stufe {{ c.oldGrade }} → {{ c.newGrade }}</span>
                                </span>
                                <span class="faint small when">{{ ago(c.at) }}</span>
                            </li>
                        </ul>
                    </section>

                    <section v-if="on('automation')" class="block">
                        <div class="b-head">
                            <h2>Automatisch erledigt</h2>
                            <router-link to="/automation" class="link-more">Protokoll <Icon name="chevron" :size="13" /></router-link>
                        </div>
                        <ul v-if="data.automation.length" class="list">
                            <li v-for="a in data.automation" :key="a.id">
                                <span class="grow">{{ describeAction(a.action, a.data) }}</span>
                                <span class="faint small when">{{ ago(a.at) }}</span>
                            </li>
                        </ul>
                        <p v-else class="empty">Noch keine automatischen Änderungen.</p>
                    </section>
                </div>
            </div>
        </template>
    </div>
</template>

<style scoped>
.dash {
    display: grid;
    gap: var(--s5);
    align-content: start;
}
.small {
    font-size: 12px;
}
.warn-text {
    color: var(--warn);
}
.ok-text {
    color: var(--ok);
}

/* Kopf */
.head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--s4);
}
.unit {
    --fc: var(--accent);
    display: flex;
    align-items: stretch;
    gap: 12px;
    min-width: 0;
}
.unit .bar {
    width: 3px;
    border-radius: 2px;
    background: var(--fc);
    flex: none;
}
.unit h1 {
    font: 650 20px/1.2 var(--font);
    letter-spacing: -0.01em;
}
.sub {
    font-size: 13px;
    margin-top: 2px;
}
.editor {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2) var(--s5);
    padding: var(--s3) 0;
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
}
.wtoggle {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    cursor: pointer;
}

/* Lage-Leiste */
.facts {
    display: flex;
    flex-wrap: wrap;
    border: 1px solid var(--line-strong);
    border-radius: var(--r);
    background: var(--surface);
}
.fact {
    display: grid;
    gap: 2px;
    padding: 10px 18px;
    border-right: 1px solid var(--line);
    min-width: 110px;
}
.fact:last-child {
    border-right: 0;
}
.fact.me {
    margin-left: auto;
    border-left: 1px solid var(--line);
}
.fact.link:hover .v {
    color: var(--accent-2);
}
.k {
    font-size: 12px;
    color: var(--text-3);
}
.v {
    font-size: 20px;
    font-weight: 650;
    line-height: 1.2;
}
.small-v {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 14px;
    font-weight: 600;
    height: 24px;
}

.motd {
    padding: 12px 16px;
    border-left: 3px solid var(--ember);
    background: color-mix(in oklab, var(--ember) 6%, var(--surface));
    border-radius: 0 var(--r-sm) var(--r-sm) 0;
}
.motd-head {
    display: flex;
    justify-content: space-between;
    gap: var(--s3);
}
.motd p {
    margin: 4px 0 0;
    white-space: pre-wrap;
    font-size: 13.5px;
}

/* Spalten */
.cols {
    display: grid;
    grid-template-columns: minmax(0, 1.7fr) minmax(280px, 1fr);
    gap: var(--s6);
    align-items: start;
}
.col {
    display: grid;
    gap: var(--s6);
    min-width: 0;
}
.block {
    display: grid;
    gap: var(--s2);
    min-width: 0;
}
.b-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    padding-bottom: 6px;
}
.b-head h2 {
    display: flex;
    align-items: baseline;
    gap: 8px;
}
.count {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-3);
}
.count.ember {
    color: var(--ember);
}
.link-more {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: 12.5px;
    color: var(--text-2);
}
.link-more:hover {
    color: var(--text);
}

.table.compact td {
    height: 38px;
    font-size: 13.5px;
}
.w-no {
    width: 52px;
}
.w-plz {
    width: 64px;
}
.w-time {
    width: 64px;
}
.msg {
    font-weight: 550;
    max-width: 0;
    width: 50%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.st {
    font-weight: 600;
    font-size: 12.5px;
    color: var(--text-2);
}
.st.accent {
    color: var(--accent-2);
}
.st.warn {
    color: var(--warn);
}
.st.ok {
    color: var(--ok);
}
.st.bad {
    color: var(--bad);
}
.name {
    font-weight: 600;
    white-space: nowrap;
}
.name .dot {
    display: inline-block;
    margin-right: 9px;
    vertical-align: 1px;
}
.rank {
    color: var(--text-2);
    white-space: nowrap;
}
.rank :deep(svg) {
    vertical-align: -2px;
    margin-right: 4px;
}
tr.sep td {
    height: 30px;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-3);
    padding-top: 8px;
}
tr.off td {
    color: var(--text-2);
}
tr.off .name {
    font-weight: 500;
}

.list {
    list-style: none;
    margin: 0;
    padding: 0;
    border-top: 1px solid var(--line-strong);
}
.list li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 38px;
    padding: 6px 0;
    border-bottom: 1px solid var(--line);
    font-size: 13.5px;
}
.list li.prop {
    flex-wrap: wrap;
}
.acts {
    display: flex;
    gap: 4px;
    margin-left: auto;
}
.grow {
    flex: 1;
    min-width: 0;
}
.when {
    white-space: nowrap;
}
.kind {
    width: 98px;
    flex: none;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-2);
}
.kind.hired {
    color: var(--ok);
}
.kind.left {
    color: var(--bad);
}
.kind.promoted {
    color: var(--accent-2);
}
.kind.demoted {
    color: var(--warn);
}
.empty {
    margin: 0;
    padding: var(--s3) 0;
    color: var(--text-3);
    font-size: 13px;
    border-top: 1px solid var(--line-strong);
}
@media (max-width: 1100px) {
    .cols {
        grid-template-columns: 1fr;
    }
}
@media (max-width: 759px) {
    .fact {
        flex: 1 1 33%;
        padding: 8px 12px;
        min-width: 0;
        border-bottom: 1px solid var(--line);
    }
    .fact.me {
        margin-left: 0;
        border-left: 0;
    }
    .table.compact {
        white-space: normal;
    }
}
</style>
