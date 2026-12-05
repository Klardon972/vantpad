<script setup lang="ts">
import { ask } from '../lib/dialog';
// Kalender: Monat, Woche, Liste. Fraktions-, Geburtstags- und persönliche Kalender, Serien, Einladungen und Zusagen.
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AccessEditor from '../components/AccessEditor.vue';
import EntityPicker, { type Picked } from '../components/EntityPicker.vue';
import PageHeader from '../components/PageHeader.vue';
import { del, get, post, put } from '../lib/api';

const route = useRoute();
const router = useRouter();

const CAL_LEVELS = ['Blockiert', 'Ansehen', 'Teilen', 'Bearbeiten', 'Verwalten'];
const REPEAT: Record<string, string> = { day: 'Täglich', week: 'Wöchentlich', month: 'Monatlich', year: 'Jährlich' };
const RSVP: Record<string, string> = { yes: 'Zugesagt', maybe: 'Vielleicht', no: 'Abgesagt', invited: 'Eingeladen' };
const WD = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

const view = ref<'month' | 'week' | 'list'>((localStorage.getItem('vantpad.calview') as any) || 'month');
watch(view, (v) => localStorage.setItem('vantpad.calview', v));
const cursor = ref(startOfDay(new Date()));
const cals = ref<any[]>([]);
const can = ref<any>({});
const items = ref<any[]>([]);
const error = ref('');
const notice = ref('');

function startOfDay(d: Date) {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    return x;
}
function addDays(d: Date, n: number) {
    const x = new Date(d);
    x.setDate(x.getDate() + n);
    return x;
}
function mondayOf(d: Date) {
    return addDays(startOfDay(d), -((d.getDay() + 6) % 7));
}
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

const range = computed(() => {
    const c = cursor.value;
    if (view.value === 'week') {
        const from = mondayOf(c);
        return { from, to: addDays(from, 7) };
    }
    if (view.value === 'list') return { from: startOfDay(c), to: addDays(startOfDay(c), 42) };
    const first = new Date(c.getFullYear(), c.getMonth(), 1);
    const from = mondayOf(first);
    return { from, to: addDays(from, 42) };
});
const title = computed(() => {
    const c = cursor.value;
    if (view.value === 'month') return c.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
    const { from, to } = range.value;
    const f = (d: Date) => d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
    return `${f(from)} – ${f(addDays(to, -1))}`;
});
function move(dir: number) {
    const c = new Date(cursor.value);
    if (view.value === 'month') c.setMonth(c.getMonth() + dir, 1);
    else c.setDate(c.getDate() + dir * (view.value === 'week' ? 7 : 42));
    cursor.value = c;
}

const colorOf = (id: number) => cals.value.find((c) => c.id === id)?.color ?? '#8b5cf6';

async function loadCals() {
    const r = await get('/api/calendars');
    cals.value = r.calendars;
    can.value = r.can;
}
async function load() {
    try {
        const { from, to } = range.value;
        const r = await get(`/api/calendar/entries?from=${from.toISOString()}&to=${to.toISOString()}`);
        items.value = r.items.map((i: any) => ({ ...i, start: new Date(i.startAt), end: new Date(i.endAt) }));
        error.value = '';
    } catch (e: any) {
        error.value = e.message;
    }
}
watch([range], load);
onMounted(async () => {
    try {
        await loadCals();
        await load();
        if (route.query.entry) openEntry(Number(route.query.entry), '');
    } catch (e: any) {
        error.value = e.message;
    }
});

function onDay(d: Date) {
    const s = startOfDay(d);
    const e = addDays(s, 1);
    return items.value.filter((i) => i.start < e && i.end > s && !(i.allDay && i.end.getTime() === s.getTime()));
}
const days = computed(() => {
    const { from, to } = range.value;
    const out: Date[] = [];
    for (let d = from; d < to; d = addDays(d, 1)) out.push(d);
    return out;
});
const listGroups = computed(() =>
    days.value.map((d) => ({ day: d, items: onDay(d) })).filter((g) => g.items.length),
);
const time = (d: Date) => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const dayLabel = (d: Date) => d.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: 'long' });
const today = startOfDay(new Date());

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

// ---------------------------------------------------------------- Termin ansehen
const detail = ref<any>(null);
const detailOcc = ref('');
async function openEntry(id: number | string, occurrence: string) {
    if (typeof id === 'string') return; // Geburtstag
    await act(async () => {
        detail.value = await get(`/api/calendar/entries/${id}`);
        detailOcc.value = occurrence;
    });
}
function closeDetail() {
    detail.value = null;
    if (route.query.entry) router.replace({ query: {} });
}
// Datum des angeklickten Serientermins (Serienbeginn + Versatz)
const occStart = computed(() => (detailOcc.value ? new Date(detailOcc.value + ':00Z') : new Date(detail.value.startAt)));
const occEnd = computed(() => new Date(occStart.value.getTime() + (new Date(detail.value.endAt).getTime() - new Date(detail.value.startAt).getTime())));
const myResponse = computed(() => {
    if (!detail.value) return null;
    const m = detail.value.mine as any[];
    return (m.find((x) => x.occurrence === detailOcc.value) ?? m.find((x) => x.occurrence === ''))?.response ?? null;
});
const rsvpGroups = computed(() => {
    if (!detail.value) return {};
    const out: Record<string, string[]> = {};
    const per = new Map<string, any>();
    for (const r of detail.value.rsvp) if (r.occurrence === '') per.set(r.identifier, r);
    for (const r of detail.value.rsvp) if (detailOcc.value && r.occurrence === detailOcc.value) per.set(r.identifier, r);
    for (const r of per.values()) (out[r.response] ??= []).push(r.name);
    return out;
});
async function rsvp(response: string | null, all: boolean) {
    const id = detail.value.id;
    if (await act(() => post(`/api/calendar/entries/${id}/rsvp`, { response, occurrence: all ? '' : detailOcc.value }), 'Antwort gespeichert.')) {
        await openEntry(id, detailOcc.value);
        await load();
    }
}
const sharePick = ref<Picked[]>([]);
async function share() {
    if (!sharePick.value.length) return;
    const id = detail.value.id;
    if (await act(() => post(`/api/calendar/entries/${id}/share`, { identifiers: sharePick.value.map((p) => p.id) }), 'Eingeladen.')) {
        sharePick.value = [];
        await openEntry(id, detailOcc.value);
    }
}
async function removeEntry() {
    if (!(await ask(`„${detail.value.title}“ löschen? Teilnehmer werden benachrichtigt.${detail.value.repeat ? ' Die ganze Serie wird gelöscht.' : ''}`))) return;
    if (await act(() => del(`/api/calendar/entries/${detail.value.id}`), 'Termin gelöscht.')) {
        closeDetail();
        await load();
    }
}

// ---------------------------------------------------------------- Termin bearbeiten
const editOpen = ref(false);
const form = reactive<any>({});
const invitePick = ref<Picked[]>([]);
// Eigene/abonnierte zuerst, damit der Standard der eigene Fraktionskalender ist
const writable = computed(() =>
    cals.value.filter((c) => c.level >= 3 && c.kind === 'normal' && (!c.closed || c.level >= 4)).sort((a, b) => Number(b.own) - Number(a.own) || Number(b.subscribed) - Number(a.subscribed)),
);
function pad(n: number) {
    return String(n).padStart(2, '0');
}
function local(d: Date, dateOnly = false) {
    const s = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    return dateOnly ? s : `${s}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function openCreate(day?: Date) {
    if (!writable.value.length) {
        error.value = 'Du hast keinen Kalender, in den du schreiben darfst. Lege zuerst einen persönlichen Kalender an.';
        return;
    }
    const s = day ? new Date(day) : new Date();
    if (day) s.setHours(18, 0, 0, 0);
    else s.setMinutes(0, 0, 0), s.setHours(s.getHours() + 1);
    Object.assign(form, {
        id: null,
        calendarId: writable.value[0].id,
        title: '',
        location: '',
        content: '',
        start: local(s),
        end: local(new Date(s.getTime() + 3600_000)),
        allDay: false,
        repeat: '',
        repeatEnd: 'count',
        repeatCount: 4,
        repeatUntil: '',
        reminder: '',
        rsvpOpen: true,
        closed: false,
    });
    invitePick.value = [];
    editOpen.value = true;
}
function openEdit() {
    const d = detail.value;
    const s = new Date(d.startAt);
    const e = new Date(d.endAt);
    Object.assign(form, {
        id: d.id,
        calendarId: d.calendarId,
        title: d.title,
        location: d.location ?? '',
        content: d.content ?? '',
        start: local(s, d.allDay),
        end: local(d.allDay ? addDays(e, -1) : e, d.allDay),
        allDay: d.allDay,
        repeat: d.repeat?.every ?? '',
        repeatEnd: d.repeat?.until ? 'until' : d.repeat?.count ? 'count' : 'never',
        repeatCount: d.repeat?.count ?? 4,
        repeatUntil: d.repeat?.until ? local(new Date(d.repeat.until), true) : '',
        reminder: d.reminderMinutes ?? '',
        rsvpOpen: d.rsvpOpen,
        closed: d.closed,
    });
    invitePick.value = [];
    editOpen.value = true;
}
watch(
    () => form.allDay,
    (v, o) => {
        if (o === undefined || v === o || !form.start) return;
        form.start = v ? form.start.slice(0, 10) : `${form.start.slice(0, 10)}T18:00`;
        form.end = v ? form.end.slice(0, 10) : `${form.end.slice(0, 10)}T19:00`;
    },
);
async function saveEntry() {
    const start = form.allDay ? new Date(`${form.start}T00:00`) : new Date(form.start);
    const end = form.allDay ? addDays(new Date(`${form.end}T00:00`), 1) : new Date(form.end);
    const body = {
        calendarId: form.calendarId,
        title: form.title,
        location: form.location || null,
        content: form.content || null,
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        allDay: form.allDay,
        rsvpOpen: form.rsvpOpen,
        closed: form.closed,
        repeat: form.repeat
            ? {
                  every: form.repeat,
                  count: form.repeatEnd === 'count' ? Number(form.repeatCount) : null,
                  until: form.repeatEnd === 'until' && form.repeatUntil ? new Date(`${form.repeatUntil}T23:59`).toISOString() : null,
              }
            : null,
        reminderMinutes: form.reminder === '' ? null : Number(form.reminder),
        invite: invitePick.value.map((p) => p.id),
    };
    const ok = await act(async () => {
        if (form.id) await put(`/api/calendar/entries/${form.id}`, body);
        else {
            const r = await post('/api/calendar/entries', body);
            form.id = r.id;
        }
    }, 'Termin gespeichert.');
    if (!ok) return;
    editOpen.value = false;
    await load();
    if (detail.value) await openEntry(form.id, '');
}

// ---------------------------------------------------------------- Kalender verwalten
const calOpen = ref(false);
const calForm = reactive<any>({});
function openCal(c?: any) {
    Object.assign(calForm, c ? { id: c.id, name: c.name, description: c.description ?? '', color: c.color, public: c.public, closed: c.closed, faction: c.factionId != null, access: c.access ?? [], fixed: c.isDefault || c.kind === 'birthdays' } : { id: null, name: '', description: '', color: '#8b5cf6', public: false, closed: false, faction: false, access: [], fixed: false });
    calOpen.value = true;
}
async function saveCal() {
    const body = { name: calForm.name, description: calForm.description || null, color: calForm.color, public: calForm.public, closed: calForm.closed, faction: calForm.faction, access: calForm.access };
    if (await act(() => (calForm.id ? put(`/api/calendars/${calForm.id}`, body) : post('/api/calendars', body)), 'Kalender gespeichert.')) {
        calOpen.value = false;
        await loadCals();
        await load();
    }
}
async function removeCal() {
    if (!(await ask(`Kalender „${calForm.name}“ mit allen Terminen löschen?`))) return;
    if (await act(() => del(`/api/calendars/${calForm.id}`), 'Kalender gelöscht.')) {
        calOpen.value = false;
        await loadCals();
        await load();
    }
}
async function toggleSub(c: any) {
    if (c.own) return;
    if (await act(() => post(`/api/calendars/${c.id}/subscribe`, { subscribe: !c.subscribed }))) {
        await loadCals();
        await load();
    }
}
async function toggleMute(c: any) {
    if (await act(() => post(`/api/calendars/${c.id}/subscribe`, { subscribe: true, muted: !c.muted }))) await loadCals();
}
const subscribedCals = computed(() => cals.value.filter((c) => c.subscribed));
const otherCals = computed(() => cals.value.filter((c) => !c.subscribed));
</script>

<template>
    <div class="page">
        <PageHeader :sub="title">
            <div class="seg">
                <button v-for="(l, k) in { month: 'Monat', week: 'Woche', list: 'Liste' }" :key="k" class="btn sm" :class="{ primary: view === k }" @click="view = k as any">{{ l }}</button>
            </div>
            <button class="btn sm" @click="move(-1)">‹</button>
            <button class="btn sm" @click="cursor = startOfDay(new Date())">Heute</button>
            <button class="btn sm" @click="move(1)">›</button>
            <button class="btn sm primary" @click="openCreate()">+ Termin</button>
        </PageHeader>

        <div v-if="error" class="error-box">{{ error }}</div>
        <div v-if="notice" class="notice" @click="notice = ''">{{ notice }}</div>

        <div class="layout">
            <aside class="side panel">
                <h3>Meine Kalender</h3>
                <div v-for="c in subscribedCals" :key="c.id" class="cal">
                    <span class="sw" :style="{ background: c.color }" />
                    <span class="grow" :title="c.description ?? ''">{{ c.name }}</span>
                    <button class="mini" :title="c.muted ? 'Erinnerungen an' : 'Erinnerungen aus'" @click="toggleMute(c)">{{ c.muted ? '🔕' : '🔔' }}</button>
                    <button v-if="c.level >= 4" class="mini" title="Einstellungen" @click="openCal(c)">⚙</button>
                    <button v-if="!c.own" class="mini" title="Abo beenden" @click="toggleSub(c)">×</button>
                </div>
                <template v-if="otherCals.length">
                    <h3 class="mt">Weitere Kalender</h3>
                    <div v-for="c in otherCals" :key="c.id" class="cal">
                        <span class="sw" :style="{ background: c.color }" />
                        <span class="grow">{{ c.name }}</span>
                        <button class="btn sm ghost" @click="toggleSub(c)">Abonnieren</button>
                    </div>
                </template>
                <div class="mt col-btns">
                    <button v-if="can.createPersonal" class="btn sm" @click="openCal()">+ Eigener Kalender</button>
                    <button v-if="can.createFaction" class="btn sm" @click="openCal(); calForm.faction = true">+ Fraktionskalender</button>
                </div>
            </aside>

            <section class="main panel">
                <!-- Monat -->
                <div v-if="view === 'month'" class="month">
                    <div v-for="w in WD" :key="w" class="wd">{{ w }}</div>
                    <div
                        v-for="d in days"
                        :key="d.getTime()"
                        class="day"
                        :class="{ other: d.getMonth() !== cursor.getMonth(), today: sameDay(d, today) }"
                        @dblclick="openCreate(d)"
                    >
                        <div class="num">{{ d.getDate() }}</div>
                        <button
                            v-for="i in onDay(d).slice(0, 4)"
                            :key="i.id + i.occurrence"
                            class="ev"
                            :class="{ allday: i.allDay, declined: i.myRsvp === 'no' }"
                            :style="{ '--c': colorOf(i.calendarId) }"
                            :title="i.title"
                            @click="openEntry(i.id, i.occurrence)"
                        >
                            <span v-if="!i.allDay" class="t">{{ time(i.start) }}</span>{{ i.title }}
                        </button>
                        <button v-if="onDay(d).length > 4" class="more" @click="view = 'list'; cursor = d">+{{ onDay(d).length - 4 }} weitere</button>
                    </div>
                </div>

                <!-- Woche -->
                <div v-else-if="view === 'week'" class="week">
                    <div v-for="d in days" :key="d.getTime()" class="wcol" :class="{ today: sameDay(d, today) }" @dblclick="openCreate(d)">
                        <div class="whead">{{ WD[(d.getDay() + 6) % 7] }} {{ d.getDate() }}.</div>
                        <p v-if="!onDay(d).length" class="faint small">–</p>
                        <button
                            v-for="i in onDay(d)"
                            :key="i.id + i.occurrence"
                            class="ev block"
                            :class="{ declined: i.myRsvp === 'no' }"
                            :style="{ '--c': colorOf(i.calendarId) }"
                            @click="openEntry(i.id, i.occurrence)"
                        >
                            <span class="t">{{ i.allDay ? 'ganztägig' : `${time(i.start)}–${time(i.end)}` }}</span>
                            <strong>{{ i.title }}</strong>
                            <span v-if="i.location" class="faint">{{ i.location }}</span>
                        </button>
                    </div>
                </div>

                <!-- Liste -->
                <div v-else class="list">
                    <p v-if="!listGroups.length" class="faint">Keine Termine in den nächsten sechs Wochen.</p>
                    <div v-for="g in listGroups" :key="g.day.getTime()" class="lg">
                        <h4 :class="{ today: sameDay(g.day, today) }">{{ dayLabel(g.day) }}</h4>
                        <button v-for="i in g.items" :key="i.id + i.occurrence" class="lrow" @click="openEntry(i.id, i.occurrence)">
                            <span class="sw" :style="{ background: colorOf(i.calendarId) }" />
                            <span class="lt">{{ i.allDay ? 'ganztägig' : `${time(i.start)}–${time(i.end)}` }}</span>
                            <span class="grow">
                                <strong>{{ i.title }}</strong>
                                <span v-if="i.location" class="faint"> · {{ i.location }}</span>
                                <span v-if="i.repeat" class="faint"> · {{ REPEAT[i.repeat.every] }}</span>
                            </span>
                            <span v-if="i.myRsvp" class="chip tiny" :class="{ ok: i.myRsvp === 'yes', bad: i.myRsvp === 'no' }">{{ RSVP[i.myRsvp] }}</span>
                        </button>
                    </div>
                </div>
                <p class="faint small hint">Doppelklick auf einen Tag legt dort einen Termin an.</p>
            </section>
        </div>

        <!-- Termin ansehen -->
        <div v-if="detail" class="modal-bg" @click.self="closeDetail">
            <div class="modal panel">
                <div class="row">
                    <span class="sw big" :style="{ background: detail.calendar?.color ?? '#888' }" />
                    <h3 class="grow">{{ detail.title }}</h3>
                    <button class="mini" @click="closeDetail">×</button>
                </div>
                <div class="meta">
                    <div>
                        <template v-if="detail.allDay">{{ occStart.toLocaleDateString('de-DE') }} (ganztägig)</template>
                        <template v-else>{{ occStart.toLocaleString('de-DE', { dateStyle: 'full', timeStyle: 'short' }) }} – {{ time(occEnd) }}</template>
                    </div>
                    <div v-if="detail.repeat" class="faint small">
                        {{ REPEAT[detail.repeat.every] }}<template v-if="detail.repeat.count">, {{ detail.repeat.count }}-mal</template>
                        <template v-if="detail.repeat.until">, bis {{ new Date(detail.repeat.until).toLocaleDateString('de-DE') }}</template>
                    </div>
                    <div v-if="detail.location">📍 {{ detail.location }}</div>
                    <div v-if="detail.calendar" class="faint small">{{ detail.calendar.name }} · angelegt von {{ detail.creatorName }}</div>
                    <div v-if="detail.reminderMinutes" class="faint small">Erinnerung {{ detail.reminderMinutes }} Min. vorher</div>
                </div>
                <p v-if="detail.content" class="content">{{ detail.content }}</p>

                <div v-if="detail.can.rsvp" class="rsvp">
                    <span class="small">Deine Antwort<template v-if="detail.repeat && detailOcc"> (für diesen Termin)</template>:</span>
                    <button v-for="r in ['yes', 'maybe', 'no']" :key="r" class="btn sm" :class="{ primary: myResponse === r }" @click="rsvp(r, !detail.repeat || !detailOcc)">{{ RSVP[r] }}</button>
                    <button v-if="detail.repeat && detailOcc" class="btn sm ghost" @click="rsvp('yes', true)">Allen Terminen zusagen</button>
                </div>
                <div v-if="Object.keys(rsvpGroups).length" class="groups">
                    <div v-for="(names, r) in rsvpGroups" :key="r" class="small"><strong>{{ RSVP[r] }}:</strong> {{ names.join(', ') }}</div>
                </div>
                <div v-if="detail.can.share" class="share">
                    <EntityPicker v-model="sharePick" kind="citizen" placeholder="Person einladen …" />
                    <button class="btn sm" :disabled="!sharePick.length" @click="share">Einladen</button>
                </div>
                <div v-if="detail.can.edit" class="row">
                    <button class="btn sm primary" @click="openEdit">Bearbeiten</button>
                    <button class="btn sm ghost danger" @click="removeEntry">Löschen</button>
                </div>
            </div>
        </div>

        <!-- Termin bearbeiten -->
        <div v-if="editOpen" class="modal-bg" @click.self="editOpen = false">
            <form class="modal panel wide" @submit.prevent="saveEntry">
                <h3>{{ form.id ? 'Termin bearbeiten' : 'Neuer Termin' }}</h3>
                <div class="grid2">
                    <label class="field"><span>Titel</span><input v-model="form.title" class="input" required maxlength="160" autofocus /></label>
                    <label class="field">
                        <span>Kalender</span>
                        <select v-model.number="form.calendarId" class="input">
                            <option v-for="c in writable" :key="c.id" :value="c.id">{{ c.name }}</option>
                        </select>
                    </label>
                </div>
                <label class="check-row"><input v-model="form.allDay" type="checkbox" class="check" /> Ganztägig</label>
                <div class="grid2">
                    <label class="field"><span>Beginn</span><input v-model="form.start" class="input" :type="form.allDay ? 'date' : 'datetime-local'" required /></label>
                    <label class="field"><span>Ende</span><input v-model="form.end" class="input" :type="form.allDay ? 'date' : 'datetime-local'" required /></label>
                </div>
                <label class="field"><span>Ort</span><input v-model="form.location" class="input" maxlength="120" /></label>
                <label class="field"><span>Beschreibung</span><textarea v-model="form.content" class="input" rows="3" /></label>
                <div class="grid2">
                    <label class="field">
                        <span>Wiederholung</span>
                        <select v-model="form.repeat" class="input">
                            <option value="">Keine</option>
                            <option v-for="(l, k) in REPEAT" :key="k" :value="k">{{ l }}</option>
                        </select>
                    </label>
                    <label class="field">
                        <span>Erinnerung</span>
                        <select v-model="form.reminder" class="input">
                            <option value="">Keine</option>
                            <option :value="15">15 Minuten vorher</option>
                            <option :value="30">30 Minuten vorher</option>
                            <option :value="60">1 Stunde vorher</option>
                            <option :value="180">3 Stunden vorher</option>
                            <option :value="1440">1 Tag vorher</option>
                        </select>
                    </label>
                </div>
                <div v-if="form.repeat" class="row">
                    <select v-model="form.repeatEnd" class="input short">
                        <option value="count">Anzahl</option>
                        <option value="until">Bis Datum</option>
                        <option value="never">Ohne Ende</option>
                    </select>
                    <input v-if="form.repeatEnd === 'count'" v-model.number="form.repeatCount" class="input short" type="number" min="2" max="500" />
                    <input v-if="form.repeatEnd === 'until'" v-model="form.repeatUntil" class="input short" type="date" required />
                </div>
                <label class="field">
                    <span>Personen einladen{{ form.id ? ' (zusätzlich)' : '' }}</span>
                    <EntityPicker v-model="invitePick" kind="citizen" placeholder="Name suchen …" />
                </label>
                <label class="check-row"><input v-model="form.rsvpOpen" type="checkbox" class="check" /> Zu- und Absagen erlauben</label>
                <div class="row">
                    <button class="btn primary" type="submit">Speichern</button>
                    <button class="btn ghost" type="button" @click="editOpen = false">Abbrechen</button>
                </div>
            </form>
        </div>

        <!-- Kalender bearbeiten -->
        <div v-if="calOpen" class="modal-bg" @click.self="calOpen = false">
            <form class="modal panel wide" @submit.prevent="saveCal">
                <h3>{{ calForm.id ? 'Kalender bearbeiten' : calForm.faction ? 'Neuer Fraktionskalender' : 'Neuer Kalender' }}</h3>
                <div class="grid2">
                    <label class="field"><span>Name</span><input v-model="calForm.name" class="input" required maxlength="80" /></label>
                    <label class="field"><span>Farbe</span><input v-model="calForm.color" class="input color" type="color" /></label>
                </div>
                <label class="field"><span>Beschreibung</span><input v-model="calForm.description" class="input" maxlength="500" /></label>
                <label class="check-row"><input v-model="calForm.public" type="checkbox" class="check" /> Öffentlich (alle können ihn finden und abonnieren)</label>
                <label class="check-row"><input v-model="calForm.closed" type="checkbox" class="check" /> Geschlossen (nur Verwalter tragen Termine ein)</label>
                <div class="field">
                    <span>Zugriff</span>
                    <AccessEditor :entries="calForm.access" :levels="CAL_LEVELS" autosave @change="calForm.access = $event" />
                </div>
                <div class="row">
                    <button class="btn primary" type="submit">Speichern</button>
                    <button class="btn ghost" type="button" @click="calOpen = false">Abbrechen</button>
                    <button v-if="calForm.id && !calForm.fixed" class="btn ghost danger push" type="button" @click="removeCal">Löschen</button>
                </div>
            </form>
        </div>
    </div>
</template>

<style scoped>
.seg {
    display: flex;
    gap: 2px;
    margin-right: 8px;
}
.notice {
    padding: 8px 12px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--ok) 15%, transparent);
    margin-bottom: 10px;
    cursor: pointer;
}
.layout {
    display: grid;
    grid-template-columns: 240px minmax(0, 1fr);
    gap: 14px;
    align-items: start;
}
.side,
.main {
    padding: 14px;
}
h3 {
    font-size: 13px;
    margin: 0 0 8px;
}
.mt {
    margin-top: 14px;
}
.cal {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    padding: 3px 0;
}
.grow {
    flex: 1;
    min-width: 0;
}
.sw {
    flex: none;
    width: 10px;
    height: 10px;
    border-radius: 3px;
}
.sw.big {
    width: 14px;
    height: 14px;
}
.mini {
    border: 0;
    background: none;
    color: var(--text-3);
    cursor: pointer;
    font-size: 14px;
    padding: 0 2px;
}
.col-btns {
    display: grid;
    gap: 6px;
}
.month {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 1px;
    background: var(--border);
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
}
.wd {
    background: var(--surface-2);
    font-size: 11.5px;
    color: var(--text-2);
    padding: 6px 8px;
}
.day {
    background: var(--surface);
    min-height: 104px;
    padding: 4px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}
.day.other {
    opacity: 0.5;
}
.num {
    font-size: 12px;
    color: var(--text-2);
    padding: 2px 4px;
}
.today .num,
h4.today,
.today .whead {
    color: var(--accent);
    font-weight: 700;
}
.ev {
    display: block;
    text-align: left;
    border: 0;
    border-left: 3px solid var(--c);
    background: color-mix(in srgb, var(--c) 14%, transparent);
    color: var(--text);
    font-size: 11.5px;
    padding: 2px 5px;
    border-radius: 4px;
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.ev.allday {
    background: color-mix(in srgb, var(--c) 30%, transparent);
}
.ev.declined {
    opacity: 0.45;
    text-decoration: line-through;
}
.ev .t {
    color: var(--text-2);
    margin-right: 4px;
}
.ev.block {
    white-space: normal;
    display: grid;
    gap: 2px;
    padding: 6px;
}
.more {
    border: 0;
    background: none;
    color: var(--text-3);
    font-size: 11px;
    text-align: left;
    cursor: pointer;
}
.week {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 8px;
}
.wcol {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-height: 300px;
}
.whead {
    font-size: 12.5px;
    color: var(--text-2);
    padding-bottom: 4px;
    border-bottom: 1px solid var(--border);
}
.lg h4 {
    font-size: 12.5px;
    margin: 12px 0 4px;
    color: var(--text-2);
}
.lrow {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    border: 0;
    background: none;
    color: var(--text);
    padding: 7px 6px;
    border-radius: 6px;
    text-align: left;
    cursor: pointer;
    font-size: 13px;
}
.lrow:hover {
    background: var(--surface-2);
}
.lt {
    width: 100px;
    color: var(--text-2);
    font-size: 12px;
}
.hint {
    margin: 10px 0 0;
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
    max-height: 90vh;
    overflow: auto;
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
}
.modal.wide {
    width: min(640px, 94vw);
}
.modal h3 {
    font-size: 16px;
    margin: 0;
}
.row {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
}
.grid2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
}
.meta {
    display: grid;
    gap: 4px;
    font-size: 13.5px;
}
.content {
    white-space: pre-wrap;
    font-size: 13.5px;
    margin: 0;
}
.rsvp,
.share {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
}
.share > :first-child {
    flex: 1;
}
.groups {
    display: grid;
    gap: 3px;
}
.input.short {
    width: auto;
    max-width: 180px;
}
.input.color {
    padding: 2px;
    height: 36px;
}
.danger {
    color: var(--bad);
}
.push {
    margin-left: auto;
}
.check-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
}
.chip.tiny {
    font-size: 10.5px;
}
@media (max-width: 1000px) {
    .layout {
        grid-template-columns: 1fr;
    }
    .week {
        grid-template-columns: 1fr;
    }
}
</style>
