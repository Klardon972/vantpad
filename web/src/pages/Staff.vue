<script setup lang="ts">
import CopyText from '../components/CopyText.vue';
import { ask } from '../lib/dialog';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import EntityPicker, { type Picked } from '../components/EntityPicker.vue';
import Icon from '../components/Icon.vue';
import PageHeader from '../components/PageHeader.vue';
import RankBadge from '../components/RankBadge.vue';
import { api, del, get, post, put } from '../lib/api';
import { ago, dateTime } from '../lib/format';
import { renderMarkdown } from '../lib/markdown';
import { session } from '../lib/session';
import { ACTIVITY, CONDUCT, activityText, date, iso } from '../lib/staff';
import PhoneLink from '../components/PhoneLink.vue';

type Tab = 'overview' | 'colleagues' | 'activity' | 'conduct' | 'labels' | 'stats';
const route = useRoute();
const router = useRouter();
const tab = ref<Tab>((route.query.tab as Tab) || 'overview');
watch(tab, (t) => router.replace({ query: t === 'overview' ? {} : { tab: t } }));

const error = ref('');
const notice = ref('');
const ov = ref<any>(null);
const col = ref<any>(null);
const can = computed(() => ov.value?.can ?? {});
const hasFaction = computed(() => !!session.me?.faction);

async function run(fn: () => Promise<unknown>, ok?: string) {
    error.value = '';
    notice.value = '';
    try {
        await fn();
        if (ok) notice.value = ok;
        return true;
    } catch (e: any) {
        error.value = e.message;
        return false;
    }
}

async function loadOverview() {
    ov.value = await get('/api/staff/overview');
    motd.text = ov.value.motd;
    motd.radio = ov.value.radio;
    limits.past = ov.value.absencePastDays;
    limits.future = ov.value.absenceFutureDays;
}
async function loadColleagues() {
    const p = new URLSearchParams();
    if (f.search.trim()) p.set('search', f.search.trim());
    if (f.label) p.set('label', String(f.label));
    if (f.state === 'absent') p.set('absent', '1');
    if (f.state === 'online') p.set('online', '1');
    col.value = await get(`/api/staff/colleagues?${p}`);
}
onMounted(() => {
    if (!hasFaction.value) {
        error.value = session.me?.account.superadmin ? 'Melde dich mit einem Charakter einer Fraktion an, um das Personal zu sehen.' : 'Du bist in keiner Fraktion.';
        return;
    }
    run(async () => {
        await Promise.all([loadOverview(), loadColleagues()]);
        await loadTab();
    });
});

// ------------------------------------------------------------ Übersicht
const motd = reactive({ edit: false, text: '', radio: '' });
const saveMotd = () => run(async () => {
    await put('/api/staff/motd', { motd: motd.text, radio: motd.radio });
    motd.edit = false;
    await loadOverview();
}, 'Gespeichert.');
const joinRadio = () => run(() => post('/api/staff/radio/join'), `Funk ${ov.value.radio} wird im Spiel eingestellt.`);
const limits = reactive({ past: 7, future: 90 });
const saveLimits = () => run(async () => {
    await put('/api/staff/settings', { absencePastDays: limits.past, absenceFutureDays: limits.future });
    await loadOverview();
}, 'Grenzen gespeichert.');

const absence = reactive({ open: false, from: iso(new Date()), to: iso(new Date()), reason: '' });
function openAbsence() {
    const me = ov.value?.me;
    absence.from = me?.absenceFrom ?? iso(new Date());
    absence.to = me?.absenceTo ?? iso(new Date(Date.now() + 2 * 86400000));
    absence.reason = me?.absenceReason ?? '';
    absence.open = true;
}
const absenceMin = computed(() => iso(new Date(Date.now() - (ov.value?.absencePastDays ?? 7) * 86400000)));
const absenceMax = computed(() => iso(new Date(Date.now() + (ov.value?.absenceFutureDays ?? 90) * 86400000)));
async function saveAbsence(clear = false) {
    const id = encodeURIComponent(ov.value.me.identifier);
    const ok = await run(() => put(`/api/staff/colleagues/${id}/absence`, clear ? { from: null, to: null } : { from: absence.from, to: absence.to, reason: absence.reason }), clear ? 'Abwesenheit entfernt.' : 'Abwesenheit eingetragen.');
    if (ok) {
        absence.open = false;
        await Promise.all([loadOverview(), loadColleagues()]);
    }
}

// ------------------------------------------------------------ Kollegen
const f = reactive({ search: '', label: 0, state: '' as '' | 'absent' | 'online' });
let timer: number | undefined;
watch(() => [f.search, f.label, f.state], () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => run(loadColleagues), 200);
});
const maxGrade = computed(() => Math.max(0, ...(col.value?.ranks ?? []).map((r: any) => r.grade)));
const labelById = computed(() => new Map<number, any>((col.value?.labels ?? []).map((l: any) => [l.id, l])));

const hire = reactive({ open: false, who: [] as Picked[], grade: 0, reason: '', serviceNo: '', labels: [] as number[] });
// Dienstnummer beim Tippen prüfen
const sn = reactive({ checking: false, free: true, takenBy: '' as string | null, next: '' });
let snTimer: number | undefined;
watch(() => hire.serviceNo, (v) => {
    clearTimeout(snTimer);
    sn.takenBy = null;
    if (!v.trim()) return (sn.free = true);
    sn.checking = true;
    snTimer = window.setTimeout(async () => {
        try {
            const r = await get(`/api/staff/service-no?no=${encodeURIComponent(v.trim())}`);
            if (hire.serviceNo === v) Object.assign(sn, { free: r.free, takenBy: r.takenBy, next: r.next });
        } catch (e: any) {
            sn.free = false;
            sn.takenBy = null;
            error.value = e.message;
        } finally {
            sn.checking = false;
        }
    }, 250);
});
const hireRanks = computed(() => (col.value?.ranks ?? []).filter((r: any) => session.me?.account.superadmin || col.value?.myGrade == null || r.grade < col.value.myGrade));
function openHire() {
    hire.who = [];
    hire.grade = hireRanks.value[0]?.grade ?? 0;
    hire.reason = '';
    hire.serviceNo = col.value?.nextServiceNo ?? '';
    hire.labels = [];
    hire.open = true;
}
async function doHire() {
    const r: any = { online: false };
    const ok = await run(async () => Object.assign(r, await post('/api/staff/hire', { identifier: hire.who[0].id, grade: hire.grade, reason: hire.reason, serviceNo: hire.serviceNo.trim() || undefined, labelIds: hire.labels })));
    if (ok) {
        hire.open = false;
        const dn = r.serviceNo ? ` (Dienstnummer ${r.serviceNo})` : '';
        notice.value = r.online ? `${hire.who[0].label}${dn} wurde eingestellt – im Spiel sofort aktiv.` : `${hire.who[0].label}${dn} wurde eingestellt – wirkt beim nächsten Einloggen.`;
        await Promise.all([loadOverview(), loadColleagues()]);
    }
}

// ------------------------------------------------------------ Aktivität
const act = reactive({ items: [] as any[], more: false, kinds: [] as string[], user: '' });
async function loadActivity(more = false) {
    const p = new URLSearchParams({ limit: '50' });
    if (act.kinds.length) p.set('kinds', act.kinds.join(','));
    if (act.user) p.set('user', act.user);
    if (more && act.items.length) p.set('before', String(act.items.at(-1).id));
    const r = await get(`/api/staff/activity?${p}`);
    act.items = more ? [...act.items, ...r.items] : r.items;
    act.more = r.more;
}
const activityKinds = computed(() => Object.keys(ACTIVITY).filter((k) => (k !== 'note' || can.value.notes) && ((k !== 'labels' && k !== 'name') || can.value.labels)));
function toggleKind(k: string) {
    act.kinds = act.kinds.includes(k) ? act.kinds.filter((x) => x !== k) : [...act.kinds, k];
}
watch(() => [act.kinds.join(), act.user], () => tab.value === 'activity' && run(() => loadActivity()));

// ------------------------------------------------------------ Führungsregister
const cd = reactive({ items: [] as any[], types: [] as string[], user: '', expired: false, deleted: false, open: null as any });
async function loadConduct() {
    const p = new URLSearchParams();
    if (cd.types.length) p.set('types', cd.types.join(','));
    if (cd.user) p.set('user', cd.user);
    if (cd.expired) p.set('expired', '1');
    if (cd.deleted) p.set('deleted', '1');
    cd.items = await get(`/api/staff/conduct?${p}`);
}
watch(() => [cd.types.join(), cd.user, cd.expired, cd.deleted], () => tab.value === 'conduct' && run(loadConduct));
const editor = reactive({ open: false, id: 0, identifier: '', type: 'note', message: '', expiresAt: '', draft: false, wasDraft: true });
const lowerColleagues = computed(() => (col.value?.colleagues ?? []).filter((c: any) => session.me?.account.superadmin || (col.value.myGrade != null && c.grade < col.value.myGrade)));
function openEditor(e?: any) {
    Object.assign(editor, e
        ? { open: true, id: e.id, identifier: e.identifier, type: e.type, message: e.message, expiresAt: e.expiresAt ?? '', draft: e.draft, wasDraft: e.draft }
        : { open: true, id: 0, identifier: cd.user || '', type: 'note', message: '', expiresAt: '', draft: false, wasDraft: true });
}
async function saveConduct() {
    const body = { type: editor.type, message: editor.message, expiresAt: editor.expiresAt || null, draft: editor.draft };
    const ok = await run(() => (editor.id ? put(`/api/staff/conduct/${editor.id}`, body) : post('/api/staff/conduct', { ...body, identifier: editor.identifier })), editor.draft ? 'Entwurf gespeichert.' : 'Eintrag gespeichert.');
    if (ok) {
        editor.open = false;
        await loadConduct();
    }
}
const removeConduct = async (e: any) => (await ask(e.draft ? 'Entwurf endgültig löschen?' : 'Eintrag löschen? Er kann später wiederhergestellt werden.')) && run(async () => {
    await del(`/api/staff/conduct/${e.id}`);
    cd.open = null;
    await loadConduct();
});
const restoreConduct = (e: any) => run(async () => {
    await post(`/api/staff/conduct/${e.id}/restore`);
    cd.open = null;
    await loadConduct();
}, 'Wiederhergestellt.');

// ------------------------------------------------------------ Labels
const nl = reactive({ name: '', color: '#2563eb' });
const addLabel = () => run(async () => {
    await post('/api/staff/labels', nl);
    nl.name = '';
    await loadColleagues();
});
const saveLabel = (l: any) => run(async () => {
    await put(`/api/staff/labels/${l.id}`, { name: l.name, color: l.color });
    await loadColleagues();
});
const removeLabel = async (l: any) => (await ask(`Label „${l.name}“ löschen? Es wird bei ${l.members} Kollegen entfernt.`)) && run(async () => {
    await del(`/api/staff/labels/${l.id}`);
    await loadColleagues();
});
async function moveLabel(i: number, d: number) {
    const list = [...col.value.labels];
    const [x] = list.splice(i, 1);
    list.splice(i + d, 0, x);
    col.value.labels = list;
    await run(() => put('/api/staff/labels/order', { ids: list.map((l: any) => l.id) }));
}

// ------------------------------------------------------------ Statistik
const stats = ref<any>(null);
const statDays = ref(90);
async function loadStats() {
    stats.value = await get(`/api/staff/stats?days=${statDays.value}`);
}
watch(statDays, () => run(loadStats));
const chart = computed(() => {
    const s = stats.value?.series ?? [];
    const max = Math.max(1, ...s.map((x: any) => x.count));
    const w = 600;
    const h = 140;
    const step = s.length > 1 ? w / (s.length - 1) : w;
    const pts = s.map((x: any, i: number) => `${(i * step).toFixed(1)},${(h - (x.count / max) * (h - 10)).toFixed(1)}`);
    return { w, h, max, line: pts.join(' '), area: `0,${h} ${pts.join(' ')} ${w},${h}`, events: s.map((x: any, i: number) => ({ ...x, x: i * step })).filter((x: any) => x.hired || x.left) };
});

async function loadTab() {
    if (tab.value === 'activity') await loadActivity();
    if (tab.value === 'conduct' && can.value.conduct) await loadConduct();
    if (tab.value === 'stats') await loadStats();
}
watch(tab, () => run(loadTab));

const sub = computed(() => (ov.value ? `${ov.value.faction.label} · ${ov.value.counts.members} Mitarbeiter · ${ov.value.counts.onDuty} im Dienst` : undefined));
</script>

<template>
    <div class="page">
        <PageHeader :sub="sub">
            <button v-if="can.hire" class="btn sm primary" @click="openHire"><Icon name="plus" :size="14" /> Einstellen</button>
        </PageHeader>
        <nav v-if="ov" class="tabs">
            <button :class="{ on: tab === 'overview' }" @click="tab = 'overview'">Übersicht</button>
            <button :class="{ on: tab === 'colleagues' }" @click="tab = 'colleagues'">Kollegen</button>
            <button :class="{ on: tab === 'activity' }" @click="tab = 'activity'">Aktivität</button>
            <button v-if="can.conduct" :class="{ on: tab === 'conduct' }" @click="tab = 'conduct'">Führungsregister</button>
            <button :class="{ on: tab === 'labels' }" @click="tab = 'labels'">Labels</button>
            <button :class="{ on: tab === 'stats' }" @click="tab = 'stats'">Statistik</button>
        </nav>
        <div v-if="error" class="error-box">{{ error }}</div>
        <div v-if="notice" class="notice" @click="notice = ''">{{ notice }}</div>

        <!-- Übersicht -->
        <template v-if="ov && tab === 'overview'">
            <div class="ov-grid">
                <!-- Kennzahlen zuerst: auf einen Blick, wer da ist -->
                <section class="panel counts strip">
                    <div><strong>{{ ov.counts.members }}</strong><span class="faint">Mitarbeiter</span></div>
                    <div><strong>{{ ov.counts.online }}</strong><span class="faint">online</span></div>
                    <div><strong>{{ ov.counts.onDuty }}</strong><span class="faint">im Dienst</span></div>
                    <div><strong>{{ ov.counts.absent }}</strong><span class="faint">abwesend</span></div>
                </section>
                <section class="panel card motd">
                    <header>
                        <h3>Tagesmeldung</h3>
                        <button v-if="can.motd && !motd.edit" class="btn ghost sm" @click="motd.edit = true">Bearbeiten</button>
                    </header>
                    <template v-if="motd.edit">
                        <textarea v-model="motd.text" class="input" rows="5" maxlength="2000" placeholder="z. B. Briefing heute 20 Uhr im Besprechungsraum" />
                        <label class="field"><span>Funkfrequenz</span><input v-model="motd.radio" class="input" maxlength="20" placeholder="z. B. 101.5" /></label>
                        <div class="row-actions">
                            <button class="btn sm ghost" @click="motd.edit = false">Abbrechen</button>
                            <button class="btn sm primary" @click="saveMotd">Speichern</button>
                        </div>
                    </template>
                    <template v-else>
                        <div v-if="ov.motd" class="md" v-html="renderMarkdown(ov.motd)" />
                        <p v-else class="faint">Keine Tagesmeldung.</p>
                        <p v-if="ov.motdBy" class="faint small">{{ ov.motdBy }} · {{ ago(ov.motdAt) }}</p>
                    </template>
                </section>

                <section class="panel card">
                    <header><h3>Funk</h3></header>
                    <div v-if="ov.radio" class="radio">
                        <span class="freq">{{ ov.radio }}</span>
                        <button class="btn sm" :disabled="!ov.me?.online" :title="ov.me?.online ? '' : 'Nur im Spiel möglich'" @click="joinRadio">Im Spiel beitreten</button>
                    </div>
                    <p v-else class="faint">Keine Funkfrequenz eingetragen.</p>
                    <template v-if="ov.emdRadio">
                        <p class="faint small">Emergency Dispatch – wer gerade auf welchem Kanal ist:</p>
                        <p v-if="!ov.emdRadio.channels.length" class="faint small">Niemand im Funk.</p>
                        <div v-for="ch in ov.emdRadio.channels" :key="ch.channel" class="chan">
                            <span class="freq sm">{{ ch.channel }}</span>
                            <div class="small">
                                <div v-for="n in ch.control" :key="`c${n}`"><strong>Leitstelle</strong> {{ n }}</div>
                                <div v-for="cs in ch.vehicles" :key="cs">
                                    {{ cs }}<span class="faint"> · {{ ov.emdRadio.vehicles.find((v: any) => v.callsign === cs)?.crew.map((c: any) => c.name).join(', ') }}</span>
                                </div>
                            </div>
                        </div>
                    </template>
                </section>

                <section v-if="ov.me" class="panel card">
                    <header><h3>Meine Abwesenheit</h3></header>
                    <p v-if="ov.me.absenceFrom">
                        <strong>{{ date(ov.me.absenceFrom) }} – {{ date(ov.me.absenceTo) }}</strong><br />
                        <span class="muted">{{ ov.me.absenceReason }}</span>
                    </p>
                    <p v-else class="faint">Keine Abwesenheit eingetragen.</p>
                    <div class="row-actions">
                        <button v-if="ov.me.absenceFrom" class="btn sm ghost" @click="saveAbsence(true)">Entfernen</button>
                        <button class="btn sm" @click="openAbsence">{{ ov.me.absenceFrom ? 'Ändern' : 'Abwesenheit eintragen' }}</button>
                    </div>
                </section>

                <section class="panel card">
                    <header><h3>Heute abwesend</h3><span class="chip">{{ ov.absent.length }}</span></header>
                    <ul class="plain">
                        <li v-for="a in ov.absent" :key="a.identifier">
                            <router-link :to="`/staff/${encodeURIComponent(a.identifier)}`">{{ a.name }}</router-link>
                            <span class="faint small"> bis {{ date(a.to) }} · {{ a.reason }}</span>
                        </li>
                        <li v-if="!ov.absent.length" class="faint">Alle da.</li>
                    </ul>
                    <template v-if="ov.upcoming.length">
                        <h4 class="faint small">Demnächst (14 Tage)</h4>
                        <ul class="plain">
                            <li v-for="a in ov.upcoming" :key="a.identifier">
                                {{ a.name }} <span class="faint small">{{ date(a.from) }} – {{ date(a.to) }}</span>
                            </li>
                        </ul>
                    </template>
                </section>

                <section v-if="can.settings" class="panel card">
                    <header><h3>Abwesenheit: Selbsteintrag</h3></header>
                    <div class="grid2">
                        <label class="field"><span>Tage rückwirkend</span><input v-model.number="limits.past" type="number" min="0" max="90" class="input" /></label>
                        <label class="field"><span>Tage im Voraus</span><input v-model.number="limits.future" type="number" min="1" max="365" class="input" /></label>
                    </div>
                    <div class="row-actions"><button class="btn sm" @click="saveLimits">Speichern</button></div>
                </section>
            </div>
        </template>

        <!-- Kollegen -->
        <template v-if="col && tab === 'colleagues'">
            <div class="filters">
                <input v-model="f.search" class="input search" placeholder="Name, Rang, Telefon, Dienstnummer…" />
                <select v-model.number="f.label" class="input">
                    <option :value="0">Alle Labels</option>
                    <option v-for="l in col.labels" :key="l.id" :value="l.id">{{ l.name }}</option>
                </select>
                <div class="seg">
                    <button :class="{ on: f.state === '' }" @click="f.state = ''">Alle</button>
                    <button :class="{ on: f.state === 'online' }" @click="f.state = 'online'">Online</button>
                    <button :class="{ on: f.state === 'absent' }" @click="f.state = 'absent'">Abwesend</button>
                </div>
            </div>
            <table class="table">
                <thead>
                    <tr>
                        <th>DN</th>
                        <th>Name</th>
                        <th>Rang</th>
                        <th>Status</th>
                        <th>Telefon</th>
                        <th>Geburtsdatum</th>
                        <th>Dabei seit</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="m in col.colleagues" :key="m.identifier" class="clickable" @click="$router.push(`/staff/${encodeURIComponent(m.identifier)}`)">
                        <td class="muted dn" @click.stop><CopyText v-if="m.serviceNo" :text="m.serviceNo" /><template v-else>–</template></td>
                        <td>
                            <strong>{{ m.name }}</strong>
                            <span v-if="m.num" class="faint small"> Stb-{{ m.num }}</span>
                            <span v-for="id in m.labels" :key="id" class="lbl" :style="{ '--c': labelById.get(id)?.color }">{{ labelById.get(id)?.name }}</span>
                        </td>
                        <td><span class="rk"><RankBadge :grade="m.grade" :max="maxGrade" :color="session.me?.faction?.color" :size="16" />{{ m.rank }}</span></td>
                        <td>
                            <span v-if="m.absent" class="chip warn" :title="m.absenceReason">abwesend bis {{ date(m.absenceTo) }}</span>
                            <span v-else class="st"><span class="dot" :class="m.onDuty ? 'ok' : m.online ? 'warn' : ''" />{{ m.onDuty ? 'Im Dienst' : m.online ? 'Online' : 'Offline' }}</span>
                        </td>
                        <td class="muted"><PhoneLink :number="m.phone" /></td>
                        <td class="muted">{{ m.dateofbirth ?? '–' }}</td>
                        <td class="muted">{{ ago(m.joinedAt) }}</td>
                    </tr>
                    <tr v-if="!col.colleagues.length">
                        <td colspan="7" class="faint">Keine Kollegen gefunden.</td>
                    </tr>
                </tbody>
            </table>
        </template>

        <!-- Aktivität -->
        <template v-if="tab === 'activity'">
            <div class="filters">
                <select v-model="act.user" class="input">
                    <option value="">Alle Kollegen</option>
                    <option v-for="m in col?.colleagues ?? []" :key="m.identifier" :value="m.identifier">{{ m.name }}</option>
                </select>
                <button v-for="k in activityKinds" :key="k" class="chip as-btn" :class="{ accent: act.kinds.includes(k) }" @click="toggleKind(k)">{{ ACTIVITY[k] }}</button>
            </div>
            <ul class="feed">
                <li v-for="a in act.items" :key="a.id" :class="a.kind">
                    <span class="k">{{ ACTIVITY[a.kind] }}</span>
                    <div>
                        <router-link :to="`/staff/${encodeURIComponent(a.identifier)}`"><strong>{{ a.name }}</strong></router-link>
                        <span class="muted"> {{ activityText(a) }}</span>
                        <div class="faint small">
                            {{ dateTime(a.at) }} · {{ a.actor ?? 'unbekannt' }}<template v-if="a.reason"> · „{{ a.reason }}“</template>
                        </div>
                    </div>
                </li>
                <li v-if="!act.items.length" class="faint">Keine Aktivität.</li>
            </ul>
            <button v-if="act.more" class="btn sm ghost" @click="run(() => loadActivity(true))">Mehr laden</button>
        </template>

        <!-- Führungsregister -->
        <template v-if="tab === 'conduct' && can.conduct">
            <div class="filters">
                <select v-model="cd.user" class="input">
                    <option value="">Alle Kollegen</option>
                    <option v-for="m in col?.colleagues ?? []" :key="m.identifier" :value="m.identifier">{{ m.name }}</option>
                </select>
                <button v-for="(t, k) in CONDUCT" :key="k" class="chip as-btn" :class="cd.types.includes(k) ? t.tone || 'accent' : ''" @click="cd.types = cd.types.includes(k) ? cd.types.filter((x) => x !== k) : [...cd.types, k]">
                    {{ t.label }}
                </button>
                <label class="tog"><input v-model="cd.expired" type="checkbox" class="check" /> abgelaufene</label>
                <label class="tog"><input v-model="cd.deleted" type="checkbox" class="check" /> gelöschte</label>
                <span class="grow" />
                <button class="btn sm primary" @click="openEditor()"><Icon name="plus" :size="14" /> Eintrag</button>
            </div>
            <table class="table">
                <thead>
                    <tr>
                        <th>Art</th>
                        <th>Kollege</th>
                        <th>Eintrag</th>
                        <th>Gültig bis</th>
                        <th>Von</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="e in cd.items" :key="e.id" class="clickable" :class="{ dim: e.expired || e.deletedAt }" @click="cd.open = e">
                        <td>
                            <span class="chip" :class="CONDUCT[e.type].tone">{{ CONDUCT[e.type].label }}</span>
                            <span v-if="e.draft" class="chip">Entwurf</span>
                        </td>
                        <td><strong>{{ e.name }}</strong></td>
                        <td class="clip">{{ e.message }}</td>
                        <td class="muted">{{ e.expiresAt ? date(e.expiresAt) : 'unbegrenzt' }}<span v-if="e.expired" class="faint"> (abgelaufen)</span></td>
                        <td class="muted">{{ e.creatorName }}<br /><span class="faint small">{{ dateTime(e.createdAt) }}</span></td>
                    </tr>
                    <tr v-if="!cd.items.length">
                        <td colspan="5" class="faint">Keine Einträge.</td>
                    </tr>
                </tbody>
            </table>
        </template>

        <!-- Labels -->
        <template v-if="col && tab === 'labels'">
            <p class="muted small">Labels kennzeichnen Kollegen, z. B. Spezialeinheit, Ausbilder oder Probezeit. Die Zahl zeigt, wie viele Kollegen das Label haben.</p>
            <div class="labels">
                <div v-for="(l, i) in col.labels" :key="l.id" class="lrow">
                    <template v-if="can.labels">
                        <input v-model="l.color" type="color" class="color" @change="saveLabel(l)" />
                        <input v-model="l.name" class="input" maxlength="50" @change="saveLabel(l)" />
                    </template>
                    <template v-else>
                        <span class="lbl big" :style="{ '--c': l.color }">{{ l.name }}</span>
                        <span />
                    </template>
                    <button class="chip as-btn" @click="(f.label = l.id), (tab = 'colleagues')">{{ l.members }} Kollegen</button>
                    <span v-if="can.labels" class="ord">
                        <button class="btn ghost sm" :disabled="i === 0" title="Nach oben" @click="moveLabel(Number(i), -1)">↑</button>
                        <button class="btn ghost sm" :disabled="i === col.labels.length - 1" title="Nach unten" @click="moveLabel(Number(i), 1)">↓</button>
                        <button class="btn ghost sm" title="Löschen" @click="removeLabel(l)"><Icon name="x" :size="13" /></button>
                    </span>
                </div>
                <p v-if="!col.labels.length" class="faint">Noch keine Labels.</p>
                <form v-if="can.labels" class="lrow" @submit.prevent="addLabel">
                    <input v-model="nl.color" type="color" class="color" />
                    <input v-model="nl.name" class="input" placeholder="Neues Label" maxlength="50" />
                    <span />
                    <button class="btn sm primary" :disabled="!nl.name.trim()">Anlegen</button>
                </form>
            </div>
        </template>

        <!-- Statistik -->
        <template v-if="stats && tab === 'stats'">
            <div class="filters">
                <div class="seg">
                    <button v-for="d in [30, 90, 180, 365]" :key="d" :class="{ on: statDays === d }" @click="statDays = d">{{ d }} Tage</button>
                </div>
            </div>
            <div class="ov-grid">
                <section class="panel card wide">
                    <header><h3>Mitarbeiterzahl</h3><span class="faint small">max. {{ chart.max }}</span></header>
                    <svg :viewBox="`0 0 ${chart.w} ${chart.h + 4}`" class="chart" preserveAspectRatio="none">
                        <polygon :points="chart.area" class="area" />
                        <polyline :points="chart.line" class="line" />
                        <g v-for="e in chart.events" :key="e.day">
                            <title>{{ date(e.day) }}: {{ e.hired ? `+${e.hired}` : '' }} {{ e.left ? `−${e.left}` : '' }} → {{ e.count }}</title>
                            <circle :cx="e.x" :cy="chart.h - (e.count / chart.max) * (chart.h - 10)" r="3.5" :class="e.left > e.hired ? 'down' : 'up'" />
                        </g>
                    </svg>
                    <div class="axis faint small"><span>{{ date(stats.series[0]?.day) }}</span><span>heute</span></div>
                </section>
                <section class="panel card counts">
                    <div><strong>{{ stats.changes.hired ?? 0 }}</strong><span class="faint">Einstellungen</span></div>
                    <div><strong>{{ stats.changes.left ?? 0 }}</strong><span class="faint">Austritte</span></div>
                    <div><strong>{{ stats.changes.promoted ?? 0 }}</strong><span class="faint">Beförderungen</span></div>
                    <div><strong>{{ stats.changes.demoted ?? 0 }}</strong><span class="faint">Rückstufungen</span></div>
                </section>
                <section class="panel card">
                    <header><h3>Nach Rang</h3></header>
                    <div v-for="r in [...stats.byRank].reverse()" :key="r.grade" class="bar">
                        <span>{{ r.rank }}</span>
                        <span class="track"><span :style="{ width: `${(r.count / Math.max(1, ...stats.byRank.map((x: any) => x.count))) * 100}%` }" /></span>
                        <strong>{{ r.count }}</strong>
                    </div>
                </section>
                <section class="panel card">
                    <header><h3>Nach Label</h3></header>
                    <div v-for="l in stats.labels" :key="l.id" class="bar">
                        <span class="lbl" :style="{ '--c': l.color }">{{ l.name }}</span>
                        <span class="track"><span :style="{ width: `${(l.members / Math.max(1, ...stats.labels.map((x: any) => x.members))) * 100}%`, background: l.color }" /></span>
                        <strong>{{ l.members }}</strong>
                    </div>
                    <p v-if="!stats.labels.length" class="faint">Keine Labels.</p>
                </section>
            </div>
        </template>

        <!-- Abwesenheit eintragen -->
        <div v-if="absence.open" class="modal-bg" @click.self="absence.open = false">
            <form class="modal panel narrow" @submit.prevent="saveAbsence()">
                <h3>Abwesenheit eintragen</h3>
                <div class="grid2">
                    <label class="field"><span>Von</span><input v-model="absence.from" type="date" class="input" :min="can.absences ? undefined : absenceMin" :max="absenceMax" required /></label>
                    <label class="field"><span>Bis</span><input v-model="absence.to" type="date" class="input" :min="absence.from" :max="can.absences ? undefined : absenceMax" required /></label>
                </div>
                <label class="field"><span>Grund</span><input v-model="absence.reason" class="input" maxlength="255" placeholder="z. B. Urlaub" required /></label>
                <p class="faint small">Möglich: bis {{ ov.absencePastDays }} Tage rückwirkend und {{ ov.absenceFutureDays }} Tage im Voraus.</p>
                <div class="row-actions">
                    <button type="button" class="btn sm ghost" @click="absence.open = false">Abbrechen</button>
                    <button class="btn sm primary" :disabled="absence.reason.trim().length < 3">Speichern</button>
                </div>
            </form>
        </div>

        <!-- Einstellen -->
        <div v-if="hire.open" class="modal-bg" @click.self="hire.open = false">
            <form class="modal panel narrow" @submit.prevent="doHire">
                <h3>Mitarbeiter einstellen</h3>
                <label class="field"><span>Person</span><EntityPicker v-model="hire.who" kind="citizen" :max="1" placeholder="Name oder Telefonnummer" /></label>
                <label class="field">
                    <span>Rang</span>
                    <select v-model.number="hire.grade" class="input">
                        <option v-for="r in hireRanks" :key="r.grade" :value="r.grade">{{ r.label }}</option>
                    </select>
                </label>
                <label class="field">
                    <span>Dienstnummer</span>
                    <input v-model="hire.serviceNo" class="input" maxlength="20" placeholder="z. B. 042" :class="{ bad: !sn.free }" />
                    <small v-if="sn.checking" class="faint">wird geprüft …</small>
                    <small v-else-if="sn.takenBy" class="bad-text">Schon vergeben an {{ sn.takenBy }}.<template v-if="sn.next"> Frei wäre z. B. <a href="#" @click.prevent="hire.serviceNo = sn.next">{{ sn.next }}</a>.</template></small>
                    <small v-else-if="hire.serviceNo.trim()" class="ok-text">frei</small>
                    <small v-else class="faint">leer lassen = keine Dienstnummer</small>
                </label>
                <div v-if="can.labels && col?.labels.length" class="field">
                    <span>Labels</span>
                    <div class="pick">
                        <label v-for="l in col.labels" :key="l.id" class="tog">
                            <input v-model="hire.labels" type="checkbox" class="check" :value="l.id" />
                            <span class="lbl" :style="{ '--c': l.color }">{{ l.name }}</span>
                        </label>
                    </div>
                </div>
                <label class="field"><span>Begründung</span><input v-model="hire.reason" class="input" maxlength="255" placeholder="z. B. Bewerbung angenommen" /></label>
                <p class="faint small">Der Job wird direkt im Framework gesetzt. Ist die Person im Spiel, wirkt es sofort, sonst beim nächsten Einloggen.</p>
                <div class="row-actions">
                    <button type="button" class="btn sm ghost" @click="hire.open = false">Abbrechen</button>
                    <button class="btn sm primary" :disabled="!hire.who.length || hire.reason.trim().length < 3 || !sn.free || sn.checking">Einstellen</button>
                </div>
            </form>
        </div>

        <!-- Führungsregister: Ansicht -->
        <div v-if="cd.open" class="modal-bg" @click.self="cd.open = null">
            <div class="modal panel narrow">
                <h3>
                    <span class="chip" :class="CONDUCT[cd.open.type].tone">{{ CONDUCT[cd.open.type].label }}</span>
                    {{ cd.open.name }}
                    <span v-if="cd.open.draft" class="chip">Entwurf</span>
                    <span v-if="cd.open.deletedAt" class="chip bad">gelöscht</span>
                </h3>
                <div class="md" v-html="renderMarkdown(cd.open.message)" />
                <p class="faint small">
                    {{ cd.open.creatorName }} · {{ dateTime(cd.open.createdAt) }} · gültig {{ cd.open.expiresAt ? `bis ${date(cd.open.expiresAt)}` : 'unbegrenzt' }}
                </p>
                <div class="row-actions">
                    <button v-if="cd.open.deletedAt" class="btn sm" @click="restoreConduct(cd.open)">Wiederherstellen</button>
                    <template v-else>
                        <button class="btn sm ghost danger" @click="removeConduct(cd.open)">Löschen</button>
                        <button class="btn sm" @click="(openEditor(cd.open), (cd.open = null))">Bearbeiten</button>
                    </template>
                    <button class="btn sm ghost" @click="cd.open = null">Schließen</button>
                </div>
            </div>
        </div>

        <!-- Führungsregister: Editor -->
        <div v-if="editor.open" class="modal-bg" @click.self="editor.open = false">
            <form class="modal panel narrow" @submit.prevent="saveConduct">
                <h3>{{ editor.id ? 'Eintrag bearbeiten' : 'Neuer Eintrag' }}</h3>
                <label class="field">
                    <span>Kollege</span>
                    <select v-model="editor.identifier" class="input" :disabled="!!editor.id" required>
                        <option value="" disabled>Bitte wählen</option>
                        <option v-for="m in editor.id ? col?.colleagues ?? [] : lowerColleagues" :key="m.identifier" :value="m.identifier">{{ m.name }} ({{ m.rank }})</option>
                        <option v-if="editor.id && !(col?.colleagues ?? []).some((m: any) => m.identifier === editor.identifier)" :value="editor.identifier">ehemaliger Mitarbeiter</option>
                    </select>
                </label>
                <div class="grid2">
                    <label class="field">
                        <span>Art</span>
                        <select v-model="editor.type" class="input">
                            <option v-for="(t, k) in CONDUCT" :key="k" :value="k">{{ t.label }}</option>
                        </select>
                    </label>
                    <label class="field"><span>Gültig bis (leer = unbegrenzt)</span><input v-model="editor.expiresAt" type="date" class="input" /></label>
                </div>
                <label class="field"><span>Text (Markdown)</span><textarea v-model="editor.message" class="input" rows="7" maxlength="10000" /></label>
                <label v-if="editor.wasDraft" class="tog"><input v-model="editor.draft" type="checkbox" class="check" /> Als Entwurf speichern (nur für dich sichtbar)</label>
                <div class="row-actions">
                    <button type="button" class="btn sm ghost" @click="editor.open = false">Abbrechen</button>
                    <button class="btn sm primary" :disabled="!editor.identifier || editor.message.trim().length < 3">Speichern</button>
                </div>
            </form>
        </div>
    </div>
</template>

<style scoped>
.chan {
    display: flex;
    gap: 10px;
    align-items: baseline;
    margin-top: 6px;
}
.freq.sm {
    font-size: 14px;
    min-width: 48px;
}
.dn {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.input.bad {
    border-color: var(--bad, #e11d48);
}
.bad-text {
    color: var(--bad, #e11d48);
}
.ok-text {
    color: var(--ok, #16a34a);
}
.pick {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 12px;
}
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1150px;
}
.tabs,
.seg {
    display: inline-flex;
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow: hidden;
    margin-bottom: var(--s4);
}
.seg {
    margin-bottom: 0;
}
.tabs button,
.seg button {
    background: none;
    border: 0;
    color: inherit;
    padding: 6px 12px;
    cursor: pointer;
    font: inherit;
    font-size: 13px;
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
.ov-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
    gap: var(--s4);
}
.card {
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
}
.card.wide,
.motd,
.strip {
    grid-column: 1 / -1;
}
/* Kennzahlenleiste: Werte nebeneinander, durch Haarlinien getrennt */
.counts.strip {
    padding: 0;
    gap: 0;
}
.counts.strip div {
    padding: 12px 16px;
    text-align: left;
}
.counts.strip div + div {
    border-left: 1px solid var(--line-strong);
}
.card header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}
.card h3 {
    margin: 0;
    font-size: 14px;
}
.card h4 {
    margin: 6px 0 0;
}
.card p {
    margin: 0;
}
.md :deep(p) {
    margin: 0 0 6px;
}
.radio {
    display: flex;
    align-items: center;
    gap: 14px;
}
.freq {
    font-size: 26px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
}
.counts {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    text-align: center;
}
.counts div {
    display: grid;
    gap: 2px;
}
.counts strong {
    font-size: 22px;
}
.plain {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
}
.row-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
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
.search {
    min-width: 240px;
}
.grow {
    flex: 1;
}
.tog {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    color: var(--text-2);
}
.rk,
.st {
    display: inline-flex;
    align-items: center;
    gap: 8px;
}
.lbl {
    display: inline-block;
    margin-left: 6px;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    color: var(--c);
    background: color-mix(in oklab, var(--c) 16%, transparent);
}
.lbl.big {
    margin: 0;
    font-size: 13px;
    padding: 3px 10px;
}
.as-btn {
    border: 0;
    cursor: pointer;
    font: inherit;
    font-size: 12px;
}
.feed {
    list-style: none;
    margin: 0 0 var(--s3);
    padding: 0;
    display: grid;
    gap: 2px;
}
.feed li {
    display: grid;
    grid-template-columns: 120px 1fr;
    gap: 12px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--line);
}
.feed .k {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-3);
}
.feed li.hired .k,
.feed li.promoted .k {
    color: var(--ok);
}
.feed li.left .k,
.feed li.demoted .k {
    color: var(--bad);
}
.feed li.absence .k {
    color: var(--warn);
}
.clip {
    max-width: 420px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
tr.dim td {
    opacity: 0.55;
}
.labels {
    display: grid;
    gap: 6px;
    max-width: 720px;
}
.lrow {
    display: grid;
    grid-template-columns: 44px 1fr 110px 120px;
    gap: 8px;
    align-items: center;
}
.color {
    width: 40px;
    height: 32px;
    border: 0;
    background: none;
    padding: 0;
}
.ord {
    display: flex;
    gap: 2px;
}
.chart {
    width: 100%;
    height: 160px;
}
.chart .area {
    fill: color-mix(in oklab, var(--accent) 18%, transparent);
}
.chart .line {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
}
.chart circle.up {
    fill: var(--ok);
}
.chart circle.down {
    fill: var(--bad);
}
.axis {
    display: flex;
    justify-content: space-between;
}
.bar {
    display: grid;
    grid-template-columns: 150px 1fr 30px;
    gap: 10px;
    align-items: center;
    font-size: 13px;
}
.track {
    height: 8px;
    border-radius: 4px;
    background: var(--surface-3);
    overflow: hidden;
}
.track span {
    display: block;
    height: 100%;
    background: var(--accent);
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
    width: min(560px, 94vw);
    max-height: 92vh;
    overflow: auto;
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 10px;
}
.modal h3 {
    margin: 0;
    font-size: 16px;
    display: flex;
    align-items: center;
    gap: 8px;
}
.grid2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
}
.danger {
    color: var(--bad);
}
.small {
    font-size: 12px;
}
@media (max-width: 760px) {
    .card.wide,
    .motd {
        grid-column: auto;
    }
    .counts.strip div {
        padding: 10px;
    }
    .counts strong {
        font-size: 18px;
    }
}
</style>
