<script setup lang="ts">
import { ask, askText } from '../lib/dialog';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import { api, del, get, post } from '../lib/api';
import { dateTime } from '../lib/format';
import { session } from '../lib/session';

const all = computed(() => !!session.me?.account.superadmin || !!session.me?.perms.includes('timeclock.all'));
const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const f = reactive({ from: iso(new Date(Date.now() - 6 * 86400000)), to: iso(new Date()), user: '' });
const tab = ref<'overview' | 'entries' | 'inactive'>('overview');
const summary = ref<any>(null);
const daily = ref<any[]>([]);
const entries = ref<any[]>([]);
const inactive = ref<any[]>([]);
const inactiveDays = ref(14);
const weekly = ref<any[]>([]);
const error = ref('');
const notice = ref('');

function qs(extra: Record<string, string> = {}) {
    const p = new URLSearchParams({ from: f.from, to: f.to, ...extra });
    if (f.user) p.set('user', f.user);
    return p.toString();
}
async function load() {
    error.value = '';
    try {
        [summary.value, daily.value, entries.value] = await Promise.all([get(`/api/timeclock/summary?${qs()}`), get(`/api/timeclock/daily?${qs()}`), get(`/api/timeclock/entries?${qs()}`)]);
        const who = f.user || (!all.value ? session.me?.citizen?.identifier : '');
        weekly.value = who ? await get(`/api/timeclock/weekly?user=${encodeURIComponent(who)}`) : [];
        if (all.value && tab.value === 'inactive') inactive.value = await get(`/api/timeclock/inactive?days=${inactiveDays.value}`);
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(load);
watch(() => [f.from, f.to, f.user, tab.value, inactiveDays.value], load);

function preset(days: number) {
    f.to = iso(new Date());
    f.from = iso(new Date(Date.now() - (days - 1) * 86400000));
}
function presetWeek() {
    const d = new Date();
    const dow = (d.getDay() + 6) % 7;
    f.from = iso(new Date(d.getTime() - dow * 86400000));
    f.to = iso(new Date());
}

const hours = (s: number) => {
    const h = Math.floor(s / 3600);
    const m = Math.round((s % 3600) / 60);
    return `${h} h ${String(m).padStart(2, '0')} min`;
};
const series = computed(() => {
    const map = new Map(daily.value.map((d) => [d.day, d]));
    const out: { day: string; seconds: number; people: number }[] = [];
    for (let t = new Date(f.from + 'T00:00:00Z').getTime(); t <= new Date(f.to + 'T00:00:00Z').getTime(); t += 86400000) {
        const k = new Date(t).toISOString().slice(0, 10);
        out.push(map.get(k) ?? { day: k, seconds: 0, people: 0 });
    }
    return out;
});
const maxDay = computed(() => Math.max(3600, ...series.value.map((d) => d.seconds)));
const maxPerson = computed(() => Math.max(1, ...(summary.value?.people ?? []).map((p: any) => p.seconds)));
const REASON: Record<string, string> = { off_duty: 'Dienstende', left: 'Spiel verlassen', job_changed: 'Jobwechsel', server_offline: 'Server offline', manual: 'Nachtrag' };
const toLocal = (d: string | Date) => {
    const x = new Date(d);
    return new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

// Nachtrag / Korrektur
const form = ref<{ id: number | null; identifier: string; name: string; start: string; end: string; note: string } | null>(null);
function addFor(p: { identifier: string; name: string }) {
    const end = new Date();
    form.value = { id: null, identifier: p.identifier, name: p.name, start: toLocal(new Date(end.getTime() - 3600_000)), end: toLocal(end), note: '' };
}
function editEntry(e: any) {
    form.value = { id: e.id, identifier: e.identifier, name: e.name, start: toLocal(e.startedAt), end: toLocal(e.endedAt), note: '' };
}
async function saveForm() {
    if (!form.value) return;
    const body = { identifier: form.value.identifier, startedAt: new Date(form.value.start).toISOString(), endedAt: new Date(form.value.end).toISOString(), note: form.value.note };
    try {
        if (form.value.id) await api('PUT', `/api/timeclock/entries/${form.value.id}`, body);
        else await post('/api/timeclock/entries', body);
        notice.value = form.value.id ? 'Eintrag korrigiert.' : 'Nachtrag gespeichert.';
        form.value = null;
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}
async function removeEntry(e: any) {
    const note = await askText('Dienstzeit löschen. Begründung (Pflicht):', { required: true, confirmLabel: 'Löschen' });
    if (!note) return;
    try {
        await api('DELETE', `/api/timeclock/entries/${e.id}`, { note });
        await load();
    } catch (err: any) {
        error.value = err.message;
    }
}
void del;
</script>

<template>
    <div class="page">
        <PageHeader :sub="all ? 'Automatisch erfasst, sobald jemand im Spiel in den Dienst geht.' : 'Deine automatisch erfassten Dienstzeiten.'" />
        <div v-if="error" class="error-box">{{ error }}</div>
        <div v-if="notice" class="notice" @click="notice = ''">{{ notice }}</div>

        <nav v-if="all" class="tabs pagetabs">
            <button :class="{ on: tab === 'overview' }" @click="tab = 'overview'">Übersicht</button>
            <button :class="{ on: tab === 'entries' }" @click="tab = 'entries'">Einträge</button>
            <button :class="{ on: tab === 'inactive' }" @click="tab = 'inactive'">Inaktiv</button>
        </nav>

        <div class="filters">
            <div class="seg">
                <button @click="presetWeek">Diese Woche</button>
                <button @click="preset(7)">7 Tage</button>
                <button @click="preset(30)">30 Tage</button>
            </div>
            <input v-model="f.from" type="date" class="input" />
            <span class="faint">bis</span>
            <input v-model="f.to" type="date" class="input" />
            <select v-if="all && summary" v-model="f.user" class="input">
                <option value="">Alle Mitarbeiter</option>
                <option v-for="p in [...summary.people, ...summary.idle]" :key="p.identifier" :value="p.identifier">{{ p.name }}</option>
            </select>
        </div>

        <template v-if="summary && tab === 'overview'">
            <div class="kpis">
                <div class="kpi"><span class="v">{{ hours(summary.total) }}</span><span class="l">Dienstzeit gesamt</span></div>
                <div class="kpi"><span class="v">{{ summary.people.reduce((a: number, p: any) => a + p.shifts, 0) }}</span><span class="l">Schichten</span></div>
                <div class="kpi"><span class="v">{{ summary.people.filter((p: any) => p.active).length }}</span><span class="l">gerade im Dienst</span></div>
                <div v-if="all && !f.user" class="kpi"><span class="v">{{ summary.idle.length }}</span><span class="l">ohne Dienst im Zeitraum</span></div>
            </div>

            <section class="panel box">
                <h2>Stunden pro Tag</h2>
                <div class="bars">
                    <div v-for="d in series" :key="d.day" class="bar" :title="`${new Date(d.day).toLocaleDateString('de-DE')}: ${hours(d.seconds)} · ${d.people} Personen`">
                        <span :style="{ height: `${(d.seconds / maxDay) * 100}%` }" />
                        <em v-if="series.length <= 14">{{ new Date(d.day).toLocaleDateString('de-DE', { weekday: 'short' }) }}</em>
                    </div>
                </div>
            </section>

            <section class="panel box">
                <h2>{{ all && !f.user ? 'Mitarbeiter' : 'Zusammenfassung' }}</h2>
                <div v-for="p in summary.people" :key="p.identifier" class="prow">
                    <span class="pn">
                        <span v-if="p.active" class="dot ok" title="Im Dienst" />
                        <a v-if="all" href="#" @click.prevent="f.user = p.identifier">{{ p.name }}</a>
                        <span v-else>{{ p.name }}</span>
                    </span>
                    <span class="pb"><span :style="{ width: `${(p.seconds / maxPerson) * 100}%` }" /></span>
                    <span class="ph">{{ hours(p.seconds) }}</span>
                    <span class="faint ps">{{ p.shifts }} Schicht{{ p.shifts === 1 ? '' : 'en' }}</span>
                    <button v-if="all" class="btn ghost sm" @click="addFor(p)">Nachtragen</button>
                </div>
                <template v-if="all && !f.user && summary.idle.length">
                    <div class="idlehead faint">Ohne Dienst im Zeitraum</div>
                    <div v-for="p in summary.idle" :key="p.identifier" class="prow idle">
                        <span class="pn">{{ p.name }}</span>
                        <span class="pb" />
                        <span class="ph faint">–</span>
                        <span />
                        <button class="btn ghost sm" @click="addFor(p)">Nachtragen</button>
                    </div>
                </template>
                <p v-if="!summary.people.length && !summary.idle.length" class="faint">Keine Dienstzeiten im Zeitraum.</p>
            </section>

            <section v-if="weekly.length" class="panel box">
                <h2>Letzte Wochen</h2>
                <table class="table">
                    <thead>
                        <tr>
                            <th>Kalenderwoche</th>
                            <th>Summe</th>
                            <th>Ø pro Schicht</th>
                            <th>Längste Schicht</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="w in weekly" :key="`${w.year}-${w.week}`">
                            <td>KW {{ w.week }} / {{ w.year }}</td>
                            <td>{{ hours(w.sum) }}</td>
                            <td class="muted">{{ hours(w.avg) }}</td>
                            <td class="muted">{{ hours(w.max) }}</td>
                        </tr>
                    </tbody>
                </table>
            </section>
        </template>

        <section v-if="(tab === 'entries' || !all) && entries.length" class="panel box">
            <h2>Einträge</h2>
            <table class="table">
                <thead>
                    <tr>
                        <th v-if="all">Name</th>
                        <th>Beginn</th>
                        <th>Ende</th>
                        <th>Dauer</th>
                        <th>Art</th>
                        <th v-if="all" />
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="e in entries" :key="e.id">
                        <td v-if="all">{{ e.name }}</td>
                        <td>{{ dateTime(e.startedAt) }}</td>
                        <td>
                            <span v-if="e.endedAt">{{ dateTime(e.endedAt) }}</span>
                            <span v-else class="chip ok">läuft</span>
                        </td>
                        <td>{{ hours((new Date(e.endedAt ?? Date.now()).getTime() - new Date(e.startedAt).getTime()) / 1000) }}</td>
                        <td class="muted">
                            {{ e.source === 'manual' ? 'Nachtrag' : REASON[e.endReason] ?? 'automatisch' }}
                            <span v-if="e.note" class="faint" :title="e.createdBy">· {{ e.note }}</span>
                        </td>
                        <td v-if="all" class="acts">
                            <template v-if="e.endedAt">
                                <button class="btn ghost sm" @click="editEntry(e)">Korrigieren</button>
                                <button class="btn ghost sm" @click="removeEntry(e)">Löschen</button>
                            </template>
                        </td>
                    </tr>
                </tbody>
            </table>
        </section>
        <p v-else-if="tab === 'entries'" class="faint">Keine Einträge im Zeitraum.</p>

        <section v-if="tab === 'inactive'" class="panel box">
            <div class="ih">
                <h2>Ohne Dienst seit</h2>
                <select v-model.number="inactiveDays" class="input">
                    <option v-for="d in [3, 7, 14, 21, 30]" :key="d" :value="d">{{ d }} Tagen</option>
                </select>
            </div>
            <table v-if="inactive.length" class="table">
                <thead>
                    <tr>
                        <th>Name</th>
                        <th>Rang</th>
                        <th>Letzter Dienst</th>
                        <th>Dabei seit</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="p in inactive" :key="p.identifier" class="clickable" @click="$router.push(`/citizens/${encodeURIComponent(p.identifier)}`)">
                        <td>{{ p.name }}</td>
                        <td class="muted">{{ p.rank }}</td>
                        <td>{{ p.last ? dateTime(p.last) : 'nie erfasst' }}</td>
                        <td class="muted">{{ new Date(p.joinedAt).toLocaleDateString('de-DE') }}</td>
                    </tr>
                </tbody>
            </table>
            <p v-else class="faint">Alle waren in diesem Zeitraum im Dienst.</p>
        </section>

        <div v-if="form" class="overlay" @click.self="form = null">
            <div class="dialog panel">
                <h2>{{ form.id ? 'Eintrag korrigieren' : 'Dienstzeit nachtragen' }} · {{ form.name }}</h2>
                <div class="frow">
                    <label class="field"><span>Beginn</span><input v-model="form.start" type="datetime-local" class="input" /></label>
                    <label class="field"><span>Ende</span><input v-model="form.end" type="datetime-local" class="input" /></label>
                </div>
                <label class="field"><span>Begründung (wird protokolliert)</span><input v-model="form.note" class="input" maxlength="255" placeholder="z. B. Streife ohne Tablet" /></label>
                <div class="frow end">
                    <button class="btn ghost" @click="form = null">Abbrechen</button>
                    <button class="btn primary" :disabled="form.note.trim().length < 3" @click="saveForm">Speichern</button>
                </div>
            </div>
        </div>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1180px;
}
.notice {
    margin-bottom: var(--s3);
    padding: 10px 14px;
    border-radius: var(--r-sm);
    background: var(--accent-soft);
    border: 1px solid var(--accent-line);
    font-size: 13px;
    cursor: pointer;
}
.filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: var(--s4);
}
.filters .input {
    width: auto;
}
.seg {
    display: flex;
    gap: 2px;
    padding: 3px;
    border-radius: var(--r-sm);
    background: var(--surface-2);
    border: 1px solid var(--line);
}
.seg button,
.tabs button {
    height: 28px;
    padding: 0 12px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--text-2);
    font: 500 12.5px var(--font);
    cursor: pointer;
}
.seg button:hover {
    color: var(--text);
}
.tabs {
    display: flex;
    gap: 2px;
}
.tabs button.on {
    background: var(--surface-3);
    color: var(--text);
}
/* Reiter oberhalb der Filter: wählen die Ansicht, Filter gelten für alle */
.pagetabs {
    width: fit-content;
    max-width: 100%;
    padding: 3px;
    margin-bottom: var(--s3);
    border-radius: var(--r-sm);
    border: 1px solid var(--line);
}
.grow {
    flex: 1;
}
.kpis {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: var(--s4);
    margin-bottom: var(--s4);
}
.kpi {
    display: grid;
    gap: 2px;
    padding: var(--s4);
    border-radius: var(--r);
    background: var(--surface);
    border: 1px solid var(--line);
}
.v {
    font: 650 24px var(--font);
}
.l {
    color: var(--text-2);
    font-size: 13px;
}
.box {
    padding: var(--s4) var(--s5);
    margin-bottom: var(--s4);
}
.box h2 {
    margin: 0 0 var(--s3);
    font-size: 14px;
}
.bars {
    display: flex;
    align-items: end;
    gap: 4px;
    height: 150px;
}
.bar {
    flex: 1;
    height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: end;
    align-items: center;
    gap: 4px;
}
.bar span {
    width: 100%;
    min-height: 2px;
    border-radius: 3px 3px 0 0;
    background: var(--accent);
}
.bar em {
    font-style: normal;
    font-size: 11px;
    color: var(--text-3);
}
.prow {
    display: grid;
    grid-template-columns: 200px 1fr 110px 90px auto;
    gap: 12px;
    align-items: center;
    min-height: 38px;
    font-size: 13.5px;
    border-bottom: 1px solid var(--line);
}
.pn {
    display: flex;
    align-items: center;
    gap: 8px;
}
.pn a {
    color: var(--text);
}
.pb {
    height: 8px;
    border-radius: 4px;
    background: var(--surface-3);
    overflow: hidden;
}
.pb span {
    display: block;
    height: 100%;
    background: var(--accent);
}
.ph {
    text-align: right;
    font-variant-numeric: tabular-nums;
}
.ps {
    font-size: 12px;
}
.idle {
    color: var(--text-2);
}
.idlehead {
    margin-top: var(--s4);
    font-size: 12px;
}
.acts {
    text-align: right;
    white-space: nowrap;
}
.ih {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: var(--s3);
}
.ih h2 {
    margin: 0;
}
.ih .input {
    width: auto;
}
.overlay {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: grid;
    place-items: start center;
    padding-top: 12vh;
    background: rgba(5, 3, 10, 0.6);
}
.dialog {
    width: min(560px, 94vw);
    padding: var(--s5);
    display: grid;
    gap: var(--s4);
}
.dialog h2 {
    margin: 0;
}
.frow {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--s3);
}
.frow.end {
    display: flex;
    justify-content: end;
}
@media (max-width: 759px) {
    /* Personenliste: Name und Balken oben, Zahlen darunter */
    .prow {
        grid-template-columns: minmax(0, 1fr) auto;
        row-gap: 4px;
        padding: 6px 0;
    }
    .prow > :nth-child(2) {
        grid-column: 1 / -1;
        order: 3;
    }
    .prow > * {
        min-width: 0;
    }
}
</style>
