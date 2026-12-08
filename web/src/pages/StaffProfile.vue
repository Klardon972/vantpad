<script setup lang="ts">
import CopyText from '../components/CopyText.vue';
import { ask } from '../lib/dialog';
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import PageHeader from '../components/PageHeader.vue';
import RankBadge from '../components/RankBadge.vue';
import { del, get, post, put } from '../lib/api';
import { ago, dateTime } from '../lib/format';
import { renderMarkdown } from '../lib/markdown';
import { session } from '../lib/session';
import { ACTIVITY, CONDUCT, activityText, date, hours } from '../lib/staff';
import PhoneLink from '../components/PhoneLink.vue';

const route = useRoute();
const router = useRouter();
const p = ref<any>(null);
const error = ref('');
const notice = ref('');
const tab = ref<'info' | 'activity' | 'timeclock' | 'conduct'>('info');
const ident = computed(() => {
    const r = String(route.params.identifier);
    return r === 'me' ? (session.me?.citizen?.identifier ?? '') : r;
});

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
const enc = () => encodeURIComponent(ident.value);
async function load() {
    p.value = await get(`/api/staff/colleagues/${enc()}`);
    loadQuals();
    await loadTab();
}

// ---- Qualifikationen (nur wenn das Modul aktiv ist)
const quals = ref<any[] | null>(null);
async function loadQuals() {
    quals.value = null;
    if (!session.me?.modules.includes('qualifications') && !session.me?.account.superadmin) return;
    try {
        quals.value = (await get(`/api/qualifications/person/${enc()}`)).items;
    } catch {
        quals.value = null;
    }
}
const QUAL_TONE: Record<string, string> = { granted: 'ok', revoked: 'bad', expired: 'warn' };
const QUAL_LABEL: Record<string, string> = { granted: 'erteilt', revoked: 'entzogen', expired: 'abgelaufen' };
watch(ident, () => {
    tab.value = 'info';
    run(load);
}, { immediate: true });

const maxGrade = computed(() => Math.max(0, ...(p.value?.ranks ?? []).map((r: any) => r.grade)));
const labelById = computed(() => new Map<number, any>((p.value?.allLabels ?? []).map((l: any) => [l.id, l])));
const can = computed(() => p.value?.can ?? {});
const mayEdit = computed(() => !!p.value?.current && !!can.value.editable);
const grantable = computed(() => (p.value?.ranks ?? []).filter((r: any) => can.value.myGrade == null || r.grade < can.value.myGrade));
const conductTotal = computed(() => Object.values(p.value?.conduct ?? {}).reduce((a: number, b: any) => a + Number(b), 0));

// ---- Bearbeiten (je Aktion ein Dialog mit Pflicht-Begründung, wie bei FiveNet, aber gebündelt)
type Dlg = 'absence' | 'note' | 'name' | 'labels' | 'grade' | 'fire' | 'serviceNo' | null;
const dlg = ref<Dlg>(null);
const form = reactive({ from: '', to: '', reason: '', note: '', prefix: '', suffix: '', labels: [] as number[], grade: 0, serviceNo: '' });
// Dienstnummer beim Tippen prüfen (ob schon vergeben)
const sn = reactive({ checking: false, takenBy: null as string | null });
let snTimer: number | undefined;
watch(() => form.serviceNo, (v) => {
    clearTimeout(snTimer);
    sn.takenBy = null;
    if (dlg.value !== 'serviceNo' || !v.trim()) return;
    sn.checking = true;
    snTimer = window.setTimeout(async () => {
        try {
            const r = await get(`/api/staff/service-no?no=${encodeURIComponent(v.trim())}&except=${enc()}`);
            if (form.serviceNo === v) sn.takenBy = r.takenBy;
        } catch (e: any) {
            error.value = e.message;
        } finally {
            sn.checking = false;
        }
    }, 250);
});
function open(d: Exclude<Dlg, null>) {
    Object.assign(form, {
        from: p.value.absenceFrom ?? new Date().toISOString().slice(0, 10),
        to: p.value.absenceTo ?? new Date().toISOString().slice(0, 10),
        reason: d === 'absence' ? (p.value.absenceReason ?? '') : '',
        note: p.value.note ?? '',
        prefix: p.value.prefix ?? '',
        suffix: p.value.suffix ?? '',
        labels: [...p.value.labels],
        grade: p.value.grade,
        serviceNo: p.value.serviceNo ?? '',
    });
    dlg.value = d;
}
async function submit() {
    const id = enc();
    const d = dlg.value;
    const r: any = {};
    const ok = await run(async () => {
        if (d === 'absence') await put(`/api/staff/colleagues/${id}/absence`, { from: form.from, to: form.to, reason: form.reason });
        if (d === 'note') await put(`/api/staff/colleagues/${id}/note`, { note: form.note, reason: form.reason });
        if (d === 'name') await put(`/api/staff/colleagues/${id}/name`, { prefix: form.prefix, suffix: form.suffix, reason: form.reason });
        if (d === 'labels') await put(`/api/staff/colleagues/${id}/labels`, { labelIds: form.labels, reason: form.reason });
        if (d === 'grade') Object.assign(r, await post(`/api/staff/colleagues/${id}/grade`, { grade: form.grade, reason: form.reason }));
        if (d === 'fire') Object.assign(r, await post(`/api/staff/colleagues/${id}/fire`, { reason: form.reason }));
        if (d === 'serviceNo') await put(`/api/staff/colleagues/${id}/service-no`, { serviceNo: form.serviceNo.trim(), reason: form.reason });
    });
    if (!ok) return;
    dlg.value = null;
    if (d === 'grade' || d === 'fire') notice.value = r.online ? 'Im Spiel sofort übernommen.' : 'Gespeichert – wirkt beim nächsten Einloggen der Person.';
    else notice.value = 'Gespeichert.';
    await load();
}
const clearAbsence = () => run(async () => {
    await put(`/api/staff/colleagues/${enc()}/absence`, { from: null, to: null });
    await load();
}, 'Abwesenheit entfernt.');
const reasonOk = computed(() => form.reason.trim().length >= 3);
const DLG_TITLE: Record<string, string> = { absence: 'Abwesenheit', note: 'Personalnotiz', name: 'Namenszusatz', labels: 'Labels', grade: 'Rang ändern', fire: 'Entlassen', serviceNo: 'Dienstnummer' };

// ---- Tabs
const act = ref<any[]>([]);
const tc = reactive({ weekly: [] as any[], entries: [] as any[] });
const conduct = ref<any[]>([]);
async function loadTab() {
    if (!p.value) return;
    if (tab.value === 'activity') act.value = (await get(`/api/staff/activity?user=${enc()}&limit=100`)).items;
    if (tab.value === 'timeclock') {
        const to = new Date().toISOString().slice(0, 10);
        const from = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
        [tc.weekly, tc.entries] = await Promise.all([get(`/api/timeclock/weekly?user=${enc()}`), get(`/api/timeclock/entries?user=${enc()}&from=${from}&to=${to}`)]);
    }
    if (tab.value === 'conduct') conduct.value = await get(`/api/staff/conduct?user=${enc()}&expired=1`);
}
watch(tab, () => run(loadTab));

const editor = reactive({ open: false, id: 0, type: 'note', message: '', expiresAt: '', draft: false, wasDraft: true });
function openEditor(e?: any) {
    Object.assign(editor, e ? { open: true, id: e.id, type: e.type, message: e.message, expiresAt: e.expiresAt ?? '', draft: e.draft, wasDraft: e.draft } : { open: true, id: 0, type: 'note', message: '', expiresAt: '', draft: false, wasDraft: true });
}
async function saveConduct() {
    const body = { type: editor.type, message: editor.message, expiresAt: editor.expiresAt || null, draft: editor.draft };
    const ok = await run(() => (editor.id ? put(`/api/staff/conduct/${editor.id}`, body) : post('/api/staff/conduct', { ...body, identifier: ident.value })), 'Gespeichert.');
    if (ok) {
        editor.open = false;
        await load();
    }
}
const removeConduct = async (e: any) => (await ask(e.draft ? 'Entwurf endgültig löschen?' : 'Eintrag löschen? Er kann wiederhergestellt werden.')) && run(async () => {
    await del(`/api/staff/conduct/${e.id}`);
    await load();
});
const entries = computed(() => tc.entries.map((e: any) => ({ ...e, seconds: Math.max(0, ((e.endedAt ? new Date(e.endedAt).getTime() : Date.now()) - new Date(e.startedAt).getTime()) / 1000) })));
const showTimeclock = computed(() => !!p.value?.timeclock);
</script>

<template>
    <div class="page">
        <PageHeader>
            <router-link to="/staff?tab=colleagues" class="btn sm ghost"><Icon name="back" :size="14" /> Kollegen</router-link>
            <router-link v-if="p" :to="`/citizens/${encodeURIComponent(p.identifier)}`" class="btn sm ghost">Bürgerakte</router-link>
        </PageHeader>
        <div v-if="error" class="error-box">{{ error }}</div>
        <div v-if="notice" class="notice" @click="notice = ''">{{ notice }}</div>

        <template v-if="p">
            <section class="panel head">
                <RankBadge :grade="p.grade" :max="maxGrade" :color="session.me?.faction?.color" :size="40" />
                <div class="who">
                    <h2>{{ p.name }}<span v-if="p.num" class="faint stbno"> <CopyText :text="`Stb-${p.num}`" /></span></h2>
                    <div class="muted">
                        {{ p.rank }}
                        <template v-if="!p.current"> · <span class="chip bad">ausgetreten {{ ago(p.leftAt) }}</span></template>
                        <template v-else>
                            · <span class="dot" :class="p.onDuty ? 'ok' : p.online ? 'warn' : ''" /> {{ p.onDuty ? 'im Dienst' : p.online ? 'online' : 'offline' }}
                        </template>
                        <span v-if="p.absent" class="chip warn">abwesend bis {{ date(p.absenceTo) }}</span>
                    </div>
                    <div class="lbls">
                        <span v-for="id in p.labels" :key="id" class="lbl" :style="{ '--c': labelById.get(id)?.color }">{{ labelById.get(id)?.name }}</span>
                    </div>
                </div>
                <div v-if="mayEdit" class="acts">
                    <button v-if="can.promote" class="btn sm" @click="open('grade')">Rang ändern</button>
                    <button v-if="can.hire" class="btn sm ghost danger" @click="open('fire')">Entlassen</button>
                </div>
            </section>

            <nav class="tabs">
                <button :class="{ on: tab === 'info' }" @click="tab = 'info'">Info</button>
                <button :class="{ on: tab === 'activity' }" @click="tab = 'activity'">Aktivität</button>
                <button v-if="showTimeclock" :class="{ on: tab === 'timeclock' }" @click="tab = 'timeclock'">Dienstzeiten</button>
                <button v-if="p.conduct" :class="{ on: tab === 'conduct' }" @click="tab = 'conduct'">Führungsregister <span v-if="conductTotal" class="chip">{{ conductTotal }}</span></button>
            </nav>

            <div v-if="tab === 'info'" class="grid">
                <section class="panel card">
                    <h3>Angaben</h3>
                    <dl>
                        <dt>Dienstnummer</dt>
                        <dd>
                            {{ p.serviceNo ?? '–' }}
                            <button v-if="mayEdit && can.labels" class="btn ghost sm" @click="open('serviceNo')">Ändern</button>
                        </dd>
                        <dt>Telefon</dt><dd><PhoneLink :number="p.phone" /></dd>
                        <dt>Geburtsdatum</dt><dd>{{ p.dateofbirth ?? '–' }}</dd>
                        <dt>Dabei seit</dt><dd>{{ p.joinedAt ? dateTime(p.joinedAt) : '–' }}</dd>
                        <dt>Namenszusatz</dt>
                        <dd>
                            {{ [p.prefix, '…', p.suffix].filter(Boolean).join(' ') === '…' ? '–' : [p.prefix, '…', p.suffix].filter(Boolean).join(' ') }}
                            <button v-if="mayEdit && can.labels" class="btn ghost sm" @click="open('name')">Ändern</button>
                        </dd>
                        <dt>Labels</dt>
                        <dd>
                            <span v-if="!p.labels.length" class="faint">keine</span>
                            <span v-for="id in p.labels" :key="id" class="lbl" :style="{ '--c': labelById.get(id)?.color }">{{ labelById.get(id)?.name }}</span>
                            <button v-if="mayEdit && can.labels" class="btn ghost sm" @click="open('labels')">Ändern</button>
                        </dd>
                    </dl>
                </section>
                <section class="panel card">
                    <h3>Abwesenheit</h3>
                    <p v-if="p.absenceFrom"><strong>{{ date(p.absenceFrom) }} – {{ date(p.absenceTo) }}</strong><br /><span class="muted">{{ p.absenceReason }}</span></p>
                    <p v-else class="faint">Keine eingetragen.</p>
                    <div v-if="p.current && (p.self || (mayEdit && can.absences))" class="row-actions">
                        <button v-if="p.absenceFrom" class="btn sm ghost" @click="clearAbsence">Entfernen</button>
                        <button class="btn sm" @click="open('absence')">{{ p.absenceFrom ? 'Ändern' : 'Eintragen' }}</button>
                    </div>
                </section>
                <section v-if="p.note !== undefined" class="panel card">
                    <h3>Personalnotiz <span class="faint small">(nur Vorgesetzte)</span></h3>
                    <div v-if="p.note" class="md" v-html="renderMarkdown(p.note)" />
                    <p v-else class="faint">Keine Notiz.</p>
                    <div v-if="mayEdit && can.notes" class="row-actions"><button class="btn sm" @click="open('note')">Bearbeiten</button></div>
                </section>
                <section v-if="p.timeclock" class="panel card">
                    <h3>Dienstzeit (30 Tage)</h3>
                    <p class="big">{{ hours(p.timeclock.seconds30) }}</p>
                    <p class="muted">{{ p.timeclock.shifts30 }} Schichten · zuletzt {{ p.timeclock.last ? ago(p.timeclock.last) : 'nie' }}</p>
                </section>
                <section v-if="quals" class="panel card">
                    <h3>Qualifikationen</h3>
                    <div class="qlist">
                        <router-link
                            v-for="q in quals"
                            :key="q.qualificationId"
                            :to="`/qualifications/${q.qualificationId}`"
                            class="chip"
                            :class="QUAL_TONE[q.status]"
                            :title="`${q.title} – ${QUAL_LABEL[q.status]} ${date(q.grantedAt)} von ${q.grantedByName}${q.expiresAt ? `, gültig bis ${date(q.expiresAt)}` : ''}${q.reason ? `: ${q.reason}` : ''}`"
                        >
                            {{ q.abbreviation }}<span v-if="q.status !== 'granted'" class="qst">({{ QUAL_LABEL[q.status] }})</span>
                        </router-link>
                        <span v-if="!quals.length" class="faint">Keine.</span>
                    </div>
                    <div class="row-actions"><router-link to="/qualifications" class="btn sm ghost">Alle Qualifikationen</router-link></div>
                </section>
                <section v-if="p.conduct" class="panel card">
                    <h3>Führungsregister (gültig)</h3>
                    <div class="cchips">
                        <span v-for="(n, k) in p.conduct" :key="k" class="chip" :class="CONDUCT[k]?.tone">{{ CONDUCT[k]?.label }}: {{ n }}</span>
                        <span v-if="!conductTotal" class="faint">Keine Einträge.</span>
                    </div>
                </section>
            </div>

            <ul v-if="tab === 'activity'" class="feed">
                <li v-for="a in act" :key="a.id" :class="a.kind">
                    <span class="k">{{ ACTIVITY[a.kind] }}</span>
                    <div>
                        <span>{{ activityText(a) || '–' }}</span>
                        <div class="faint small">{{ dateTime(a.at) }} · {{ a.actor ?? 'unbekannt' }}<template v-if="a.reason"> · „{{ a.reason }}“</template></div>
                    </div>
                </li>
                <li v-if="!act.length" class="faint">Keine Aktivität.</li>
            </ul>

            <div v-if="tab === 'timeclock'" class="grid">
                <section class="panel card">
                    <h3>Wochen (8 Wochen)</h3>
                    <table class="table">
                        <thead><tr><th>KW</th><th>Summe</th><th>Ø Schicht</th><th>Längste</th></tr></thead>
                        <tbody>
                            <tr v-for="w in tc.weekly" :key="`${w.year}-${w.week}`">
                                <td>{{ w.week }}/{{ w.year }}</td><td>{{ hours(w.sum) }}</td><td>{{ hours(w.avg) }}</td><td>{{ hours(w.max) }}</td>
                            </tr>
                            <tr v-if="!tc.weekly.length"><td colspan="4" class="faint">Keine Dienstzeiten.</td></tr>
                        </tbody>
                    </table>
                </section>
                <section class="panel card">
                    <h3>Schichten (30 Tage)</h3>
                    <table class="table">
                        <thead><tr><th>Beginn</th><th>Ende</th><th>Dauer</th></tr></thead>
                        <tbody>
                            <tr v-for="e in entries" :key="e.id">
                                <td>{{ dateTime(e.startedAt) }}</td>
                                <td>{{ e.endedAt ? dateTime(e.endedAt) : 'läuft' }}</td>
                                <td>{{ hours(e.seconds) }}</td>
                            </tr>
                            <tr v-if="!entries.length"><td colspan="3" class="faint">Keine Schichten.</td></tr>
                        </tbody>
                    </table>
                    <router-link :to="`/timeclock`" class="small">Alle Dienstzeiten</router-link>
                </section>
            </div>

            <template v-if="tab === 'conduct'">
                <div v-if="mayEdit || (!p.current && can.myGrade == null)" class="row-actions left">
                    <button class="btn sm primary" @click="openEditor()"><Icon name="plus" :size="14" /> Eintrag</button>
                </div>
                <div class="conduct">
                    <article v-for="e in conduct" :key="e.id" class="panel centry" :class="{ dim: e.expired }">
                        <header>
                            <span class="chip" :class="CONDUCT[e.type].tone">{{ CONDUCT[e.type].label }}</span>
                            <span v-if="e.draft" class="chip">Entwurf</span>
                            <span class="faint small">{{ e.creatorName }} · {{ dateTime(e.createdAt) }} · {{ e.expiresAt ? `gültig bis ${date(e.expiresAt)}` : 'unbegrenzt' }}{{ e.expired ? ' (abgelaufen)' : '' }}</span>
                            <span class="grow" />
                            <template v-if="mayEdit">
                                <button class="btn ghost sm" @click="openEditor(e)">Bearbeiten</button>
                                <button class="btn ghost sm danger" @click="removeConduct(e)">Löschen</button>
                            </template>
                        </header>
                        <div class="md" v-html="renderMarkdown(e.message)" />
                    </article>
                    <p v-if="!conduct.length" class="faint">Keine Einträge.</p>
                </div>
            </template>
        </template>

        <!-- Bearbeiten -->
        <div v-if="dlg" class="modal-bg" @click.self="dlg = null">
            <form class="modal panel" @submit.prevent="submit">
                <h3>{{ DLG_TITLE[dlg] }} – {{ p.name }}</h3>
                <template v-if="dlg === 'absence'">
                    <div class="grid2">
                        <label class="field"><span>Von</span><input v-model="form.from" type="date" class="input" :min="p.self && !can.absences ? p.absenceWindow.min : undefined" :max="p.self && !can.absences ? p.absenceWindow.max : undefined" required /></label>
                        <label class="field"><span>Bis</span><input v-model="form.to" type="date" class="input" :min="form.from" :max="p.self && !can.absences ? p.absenceWindow.max : undefined" required /></label>
                    </div>
                </template>
                <label v-if="dlg === 'note'" class="field"><span>Notiz (Markdown)</span><textarea v-model="form.note" class="input" rows="6" maxlength="5000" /></label>
                <div v-if="dlg === 'name'" class="grid2">
                    <label class="field"><span>Vor dem Namen</span><input v-model="form.prefix" class="input" maxlength="30" placeholder="z. B. Dr." /></label>
                    <label class="field"><span>Nach dem Namen</span><input v-model="form.suffix" class="input" maxlength="30" placeholder="z. B. (SEK)" /></label>
                </div>
                <label v-if="dlg === 'serviceNo'" class="field">
                    <span>Dienstnummer (leer = keine)</span>
                    <input v-model="form.serviceNo" class="input" maxlength="20" placeholder="z. B. 042" />
                    <small v-if="sn.checking" class="faint">wird geprüft …</small>
                    <small v-else-if="sn.takenBy" class="bad-text">Schon vergeben an {{ sn.takenBy }}.</small>
                    <small v-else-if="form.serviceNo.trim() && form.serviceNo.trim() !== (p.serviceNo ?? '')" class="ok-text">frei</small>
                </label>
                <div v-if="dlg === 'labels'" class="pick">
                    <label v-for="l in p.allLabels" :key="l.id" class="tog">
                        <input v-model="form.labels" type="checkbox" class="check" :value="l.id" />
                        <span class="lbl" :style="{ '--c': l.color }">{{ l.name }}</span>
                    </label>
                    <p v-if="!p.allLabels.length" class="faint">Noch keine Labels – unter Personal › Labels anlegen.</p>
                </div>
                <label v-if="dlg === 'grade'" class="field">
                    <span>Neuer Rang</span>
                    <select v-model.number="form.grade" class="input">
                        <option v-for="r in grantable" :key="r.grade" :value="r.grade">{{ r.label }}{{ r.grade === p.grade ? ' (aktuell)' : '' }}</option>
                    </select>
                </label>
                <p v-if="dlg === 'fire'" class="muted">{{ p.name }} verliert den Job und wird arbeitslos. Ist die Person im Spiel, wirkt es sofort.</p>
                <label class="field">
                    <span>{{ dlg === 'absence' ? 'Grund' : 'Begründung' }}</span>
                    <input v-model="form.reason" class="input" maxlength="255" required />
                </label>
                <div class="row-actions">
                    <button type="button" class="btn sm ghost" @click="dlg = null">Abbrechen</button>
                    <button class="btn sm" :class="dlg === 'fire' ? 'danger-btn' : 'primary'" :disabled="!reasonOk || (dlg === 'grade' && form.grade === p.grade) || (dlg === 'serviceNo' && (!!sn.takenBy || sn.checking))">
                        {{ dlg === 'fire' ? 'Entlassen' : 'Speichern' }}
                    </button>
                </div>
            </form>
        </div>

        <div v-if="editor.open" class="modal-bg" @click.self="editor.open = false">
            <form class="modal panel" @submit.prevent="saveConduct">
                <h3>{{ editor.id ? 'Eintrag bearbeiten' : 'Neuer Eintrag' }} – {{ p.name }}</h3>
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
                    <button class="btn sm primary" :disabled="editor.message.trim().length < 3">Speichern</button>
                </div>
            </form>
        </div>
    </div>
</template>

<style scoped>
.bad-text {
    color: var(--bad, #e11d48);
}
.ok-text {
    color: var(--ok, #16a34a);
}
.stbno {
    font: 500 13px var(--font);
    margin-left: 8px;
}
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1100px;
}
.notice {
    padding: 8px 12px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    margin-bottom: var(--s3);
    cursor: pointer;
}
.head {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 16px 18px;
    margin-bottom: var(--s4);
}
.who {
    flex: 1;
    display: grid;
    gap: 4px;
}
.who h2 {
    margin: 0;
    font-size: 20px;
}
.who .muted {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
}
.acts {
    display: flex;
    gap: 8px;
}
.tabs {
    display: inline-flex;
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow: hidden;
    margin-bottom: var(--s4);
}
.tabs button {
    background: none;
    border: 0;
    color: inherit;
    padding: 6px 12px;
    cursor: pointer;
    font: inherit;
    font-size: 13px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
}
.tabs button.on {
    background: var(--accent);
    color: var(--accent-ink);
}
.grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
    gap: var(--s4);
}
.card {
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
}
.card h3 {
    margin: 0;
    font-size: 14px;
}
.card p {
    margin: 0;
}
.big {
    font-size: 24px;
    font-weight: 700;
}
dl {
    display: grid;
    grid-template-columns: 120px 1fr;
    gap: 8px 12px;
    margin: 0;
    font-size: 13.5px;
}
dt {
    color: var(--text-3);
}
dd {
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
}
.lbls {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}
.lbl {
    display: inline-block;
    padding: 1px 8px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--c);
    background: color-mix(in oklab, var(--c) 16%, transparent);
}
.cchips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}
.row-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
}
.row-actions.left {
    justify-content: flex-start;
    margin-bottom: var(--s3);
}
.feed {
    list-style: none;
    margin: 0;
    padding: 0;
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
.conduct {
    display: grid;
    gap: 10px;
}
.centry {
    padding: 12px 14px;
}
.centry header {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 6px;
}
.centry.dim {
    opacity: 0.6;
}
.md :deep(p) {
    margin: 0 0 6px;
}
.grow {
    flex: 1;
}
.pick {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
}
.tog {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
}
.danger {
    color: var(--bad);
}
.danger-btn {
    background: var(--bad);
    color: #fff;
    border-color: var(--bad);
}
.small {
    font-size: 12px;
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
}
.grid2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
}
.qlist {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
}
.qlist .chip {
    text-decoration: none;
}
.qst {
    font-weight: 400;
    opacity: 0.8;
}
</style>
