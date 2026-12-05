<script setup lang="ts">
// Qualifikation: Beschreibung, Voraussetzungen, eigener Stand mit Antrag/Prüfung;
// für Berechtigte Anträge, Inhaber (vergeben/entziehen mit Begründung), Prüfungen bewerten und Verlauf.
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import { del, get, post } from '../lib/api';
import { ask, askText } from '../lib/dialog';
import { ago, dateTime } from '../lib/format';
import { renderMarkdown } from '../lib/markdown';
import { ACTIVITY_TEXT, ATTEMPT_LABEL, ATTEMPT_TONE, EXAM_MODES, REQUEST_LABEL, RESULT_LABEL, RESULT_TONE, day } from '../lib/quals';

const route = useRoute();
const router = useRouter();
const id = computed(() => Number(route.params.id));
const fq = computed(() => (route.query.faction ? `?faction=${route.query.faction}` : ''));
const q = ref<any>(null);
const error = ref('');
const notice = ref('');
const tab = ref<'holders' | 'requests' | 'attempts' | 'activity'>('holders');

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
async function load() {
    q.value = await get(`/api/qualifications/${id.value}${fq.value}`);
    if (q.value.can.grant && tab.value === 'holders' && (q.value.requests?.length || q.value.attempts?.some((a: any) => a.status === 'grading')))
        tab.value = q.value.requests?.length ? 'requests' : 'attempts';
}
watch(id, () => run(load), { immediate: true });

const api = (path: string) => `/api/qualifications/${id.value}${path}${fq.value}`;
const grading = computed(() => (q.value?.attempts ?? []).filter((a: any) => a.status === 'grading'));
const holders = computed(() => (q.value?.results ?? []).filter((r: any) => r.status === 'granted'));
const former = computed(() => (q.value?.results ?? []).filter((r: any) => r.status !== 'granted'));
const missing = computed(() => (q.value?.requirements ?? []).filter((r: any) => !r.met));
const has = computed(() => q.value?.mine?.status === 'granted');
const openReq = computed(() => (q.value?.myRequest && ['pending', 'accepted'].includes(q.value.myRequest.status) ? q.value.myRequest : null));
const myGrading = computed(() => (q.value?.myAttempts ?? []).find((a: any) => a.status === 'grading'));
const myRunning = computed(() => (q.value?.myAttempts ?? []).find((a: any) => a.status === 'running'));
const canExam = computed(() => {
    const x = q.value;
    if (!x || has.value || x.examMode === 'none' || x.closed || missing.value.length || myGrading.value || !x.questionCount) return false;
    return x.examMode === 'direct' || openReq.value?.status === 'accepted';
});
const canRequest = computed(() => {
    const x = q.value;
    return !!x && !has.value && x.examMode !== 'direct' && !x.closed && !missing.value.length && !openReq.value;
});

async function request() {
    const comment = await askText(`„${q.value.title}“ beantragen. Kommentar für die Leitung (optional):`, { confirmLabel: 'Beantragen' });
    if (comment === null) return;
    await run(async () => {
        await post(api('/request'), { comment: comment || null });
        await load();
    }, 'Antrag gestellt.');
}
async function cancelRequest() {
    if (!(await ask('Antrag zurückziehen?', { confirmLabel: 'Zurückziehen' }))) return;
    await run(async () => {
        await del(api('/request'));
        await load();
    });
}
async function decide(r: any, accept: boolean) {
    const comment = await askText(accept ? `Antrag von ${r.name} annehmen. Kommentar (optional):` : `Antrag von ${r.name} ablehnen. Begründung (Pflicht):`, {
        required: !accept,
        confirmLabel: accept ? 'Annehmen' : 'Ablehnen',
    });
    if (comment === null) return;
    await run(async () => {
        const res = await post(api(`/requests/${r.id}/decide`), { accept, comment: comment || null });
        await load();
        notice.value = accept ? (res.granted ? `${r.name} hat die Qualifikation erhalten.` : 'Angenommen – die Prüfung ist jetzt freigeschaltet.') : 'Abgelehnt.';
    });
}
async function revoke(r: any) {
    const reason = await askText(`${q.value.abbreviation} bei ${r.name} entziehen. Begründung (Pflicht):`, { required: true, confirmLabel: 'Entziehen' });
    if (!reason) return;
    await run(async () => {
        await post(api('/revoke'), { identifier: r.identifier, reason });
        await load();
    }, 'Entzogen.');
}
async function remove() {
    if (!(await ask(`Qualifikation „${q.value.abbreviation} – ${q.value.title}“ löschen? Inhaber verlieren sie damit.`))) return;
    await run(async () => {
        await del(api(''));
        router.push('/qualifications');
    });
}

// ---- Vergeben
const grantDlg = ref(false);
const colleagues = ref<any[]>([]);
const gform = reactive({ identifier: '', reason: '', expiresAt: '', search: '' });
async function openGrant(identifier = '') {
    Object.assign(gform, { identifier, reason: '', expiresAt: '', search: '' });
    grantDlg.value = true;
    if (!colleagues.value.length) await run(async () => (colleagues.value = (await get(`/api/staff/colleagues${fq.value}`)).colleagues));
}
const pickable = computed(() => {
    const held = new Set(holders.value.map((h: any) => h.identifier));
    const t = gform.search.trim().toLowerCase();
    return colleagues.value.filter((c) => !held.has(c.identifier) && (!t || `${c.name} ${c.rank}`.toLowerCase().includes(t)));
});
async function submitGrant() {
    const ok = await run(async () => {
        await post(api('/grant'), { identifier: gform.identifier, reason: gform.reason, expiresAt: gform.expiresAt || undefined });
        await load();
    }, 'Qualifikation erteilt.');
    if (ok) grantDlg.value = false;
}

const html = computed(() => (q.value?.content ? renderMarkdown(q.value.content) : ''));
</script>

<template>
    <div class="page qd">
        <div class="topline">
            <router-link :to="`/qualifications${fq}`" class="btn ghost sm"><Icon name="back" :size="14" /> Alle Qualifikationen</router-link>
            <span class="grow" />
            <template v-if="q?.can.manage">
                <button class="btn sm ghost danger" @click="remove">Löschen</button>
                <router-link :to="`/qualifications/${id}/edit${fq}`" class="btn sm">Bearbeiten</router-link>
            </template>
        </div>
        <div v-if="error" class="error-box">{{ error }}</div>
        <div v-if="notice" class="notice">{{ notice }}</div>

        <template v-if="q">
            <section class="head panel">
                <span class="abbr">{{ q.abbreviation }}</span>
                <div class="ht">
                    <h2>{{ q.title }}</h2>
                    <p v-if="q.description" class="muted">{{ q.description }}</p>
                    <div class="facts faint">
                        <span>{{ EXAM_MODES[q.examMode] }}</span>
                        <span v-if="q.examMode !== 'none'">· {{ q.questionCount }} Fragen, {{ q.maxPoints }} Punkte, bestanden ab {{ q.passPercent }} %</span>
                        <span v-if="q.examMode !== 'none' && q.timeLimitMin">· {{ q.timeLimitMin }} Min.</span>
                        <span>· {{ q.validDays ? `gültig ${q.validDays} Tage` : 'unbefristet' }}</span>
                        <span v-if="q.closed" class="chip">Geschlossen</span>
                    </div>
                </div>
            </section>

            <div class="cols">
                <div class="left">
                    <section class="panel card me">
                        <h3>Dein Stand</h3>
                        <div v-if="q.mine" class="state">
                            <span class="chip" :class="RESULT_TONE[q.mine.status]">{{ RESULT_LABEL[q.mine.status] }}</span>
                            <span class="muted small">
                                {{ day(q.mine.grantedAt) }} von {{ q.mine.grantedByName }}<template v-if="q.mine.score != null"> · {{ q.mine.score }} %</template>
                                <template v-if="q.mine.expiresAt"> · {{ q.mine.status === 'expired' ? 'abgelaufen am' : 'gültig bis' }} {{ day(q.mine.expiresAt) }}</template>
                            </span>
                            <p v-if="q.mine.reason" class="faint small reason">„{{ q.mine.reason }}“</p>
                        </div>
                        <p v-else class="muted small">Du hast diese Qualifikation noch nicht.</p>

                        <div v-if="q.requirements.length" class="reqs">
                            <span class="faint small">Voraussetzungen:</span>
                            <router-link v-for="r in q.requirements" :key="r.id" :to="`/qualifications/${r.id}${fq}`" class="chip" :class="r.met ? 'ok' : 'bad'">
                                <Icon :name="r.met ? 'check' : 'x'" :size="12" />{{ r.abbreviation }}
                            </router-link>
                        </div>

                        <div v-if="openReq" class="req small">
                            Antrag {{ REQUEST_LABEL[openReq.status].toLowerCase() }} {{ ago(openReq.createdAt) }}<template v-if="openReq.decisionComment"> – „{{ openReq.decisionComment }}“</template>
                        </div>
                        <div v-else-if="q.myRequest?.status === 'denied'" class="req small bad">Letzter Antrag abgelehnt von {{ q.myRequest.decidedByName }}<template v-if="q.myRequest.decisionComment">: „{{ q.myRequest.decisionComment }}“</template></div>
                        <div v-if="myGrading" class="req small">Deine Prüfung wird bewertet ({{ myGrading.points }} von {{ myGrading.maxPoints }} Punkten bisher automatisch).</div>

                        <div class="acts">
                            <button v-if="canRequest" class="btn primary" @click="request">Beantragen</button>
                            <button v-if="openReq?.status === 'pending'" class="btn ghost" @click="cancelRequest">Antrag zurückziehen</button>
                            <router-link v-if="canExam || myRunning" :to="`/qualifications/${id}/exam${fq}`" class="btn primary">{{ myRunning ? 'Prüfung fortsetzen' : 'Prüfung starten' }}</router-link>
                        </div>
                        <div v-if="q.myAttempts.length" class="mine-att">
                            <span class="faint small">Deine Prüfungen</span>
                            <router-link
                                v-for="a in q.myAttempts.filter((x: any) => x.status !== 'running')"
                                :key="a.id"
                                :to="`/qualifications/${id}/attempts/${a.id}${fq}`"
                                class="att-row"
                            >
                                <span class="chip" :class="ATTEMPT_TONE[a.status]">{{ ATTEMPT_LABEL[a.status] }}</span>
                                <span class="small">{{ a.points }}/{{ a.maxPoints }} Punkte</span>
                                <span class="faint small">{{ ago(a.submittedAt) }}</span>
                            </router-link>
                        </div>
                    </section>

                    <!-- eslint-disable-next-line vue/no-v-html -->
                    <section v-if="html" class="panel card"><h3>Inhalt</h3><div class="md" v-html="html" /></section>
                </div>

                <section v-if="q.can.grant || q.can.manage" class="panel card right">
                    <div class="tabs">
                        <button :class="{ on: tab === 'holders' }" @click="tab = 'holders'">Inhaber ({{ holders.length }})</button>
                        <button :class="{ on: tab === 'requests' }" @click="tab = 'requests'">Anträge <span v-if="q.requests.length" class="cnt">{{ q.requests.length }}</span></button>
                        <button v-if="q.examMode !== 'none'" :class="{ on: tab === 'attempts' }" @click="tab = 'attempts'">Prüfungen <span v-if="grading.length" class="cnt">{{ grading.length }}</span></button>
                        <button :class="{ on: tab === 'activity' }" @click="tab = 'activity'">Verlauf</button>
                        <span class="grow" />
                        <button v-if="q.can.grant" class="btn sm primary" @click="openGrant()"><Icon name="plus" :size="13" /> Vergeben</button>
                    </div>

                    <template v-if="tab === 'holders'">
                        <table v-if="holders.length || former.length" class="table">
                            <thead>
                                <tr><th>Person</th><th>Status</th><th>Seit</th><th>Gültig bis</th><th /></tr>
                            </thead>
                            <tbody>
                                <tr v-for="r in [...holders, ...former]" :key="r.identifier" :class="{ dim: r.status !== 'granted' }">
                                    <td>
                                        <router-link :to="`/staff/${encodeURIComponent(r.identifier)}`">{{ r.name }}</router-link>
                                        <div v-if="r.reason" class="faint small trunc" :title="r.reason">{{ r.reason }}</div>
                                    </td>
                                    <td><span class="chip" :class="RESULT_TONE[r.status]">{{ RESULT_LABEL[r.status] }}</span><span v-if="r.score != null" class="faint small"> {{ r.score }} %</span></td>
                                    <td class="small">{{ day(r.grantedAt) }}<div class="faint">{{ r.grantedByName }}</div></td>
                                    <td class="small">{{ r.expiresAt ? day(r.expiresAt) : '–' }}</td>
                                    <td class="act">
                                        <button v-if="q.can.grant && r.status === 'granted'" class="btn sm ghost danger" @click="revoke(r)">Entziehen</button>
                                        <button v-else-if="q.can.grant" class="btn sm ghost" @click="openGrant(r.identifier)">Erneut erteilen</button>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                        <p v-else class="faint small">Noch niemand hat diese Qualifikation.</p>
                    </template>

                    <template v-if="tab === 'requests'">
                        <div v-for="r in q.requests" :key="r.id" class="item">
                            <div>
                                <b>{{ r.name }}</b>
                                <span class="chip" :class="r.status === 'accepted' ? 'accent' : 'warn'">{{ REQUEST_LABEL[r.status] }}</span>
                                <div class="faint small">{{ dateTime(r.createdAt) }}<template v-if="r.comment"> · „{{ r.comment }}“</template></div>
                            </div>
                            <div v-if="r.status === 'pending' && q.can.grant" class="btns">
                                <button class="btn sm ghost danger" @click="decide(r, false)">Ablehnen</button>
                                <button class="btn sm primary" @click="decide(r, true)">{{ q.examMode === 'none' ? 'Annehmen & erteilen' : 'Prüfung freigeben' }}</button>
                            </div>
                            <span v-else class="faint small">wartet auf Prüfung</span>
                        </div>
                        <p v-if="!q.requests.length" class="faint small">Keine offenen Anträge.</p>
                    </template>

                    <template v-if="tab === 'attempts'">
                        <router-link v-for="a in q.attempts" :key="a.id" :to="`/qualifications/${id}/attempts/${a.id}${fq}`" class="item link">
                            <div>
                                <b>{{ a.name }}</b>
                                <div class="faint small">{{ dateTime(a.submittedAt) }} · {{ a.points }}/{{ a.maxPoints }} Punkte</div>
                            </div>
                            <span class="chip" :class="ATTEMPT_TONE[a.status]">{{ a.status === 'grading' ? 'Jetzt bewerten' : ATTEMPT_LABEL[a.status] }}</span>
                        </router-link>
                        <p v-if="!q.attempts.length" class="faint small">Noch keine abgegebenen Prüfungen.</p>
                    </template>

                    <template v-if="tab === 'activity'">
                        <div v-for="a in q.activity" :key="a.id" class="act-row small">
                            <span class="faint when">{{ dateTime(a.createdAt) }}</span>
                            <span>
                                <b>{{ a.actorName }}</b>: {{ ACTIVITY_TEXT[a.action] ?? a.action }}<template v-if="a.name && a.name !== a.actorName"> – {{ a.name }}</template>
                                <span v-if="a.reason" class="faint"> („{{ a.reason }}“)</span>
                            </span>
                        </div>
                    </template>
                </section>
            </div>
        </template>

        <div v-if="grantDlg" class="dlg-bg" @click.self="grantDlg = false">
            <form class="dlg panel" @submit.prevent="submitGrant">
                <h3>{{ q.abbreviation }} vergeben</h3>
                <label class="field">
                    <span>Person</span>
                    <input v-model="gform.search" class="input" placeholder="Kollegen suchen …" />
                    <select v-model="gform.identifier" class="input" size="6">
                        <option v-for="c in pickable" :key="c.identifier" :value="c.identifier">{{ c.name }} – {{ c.rank }}</option>
                    </select>
                </label>
                <label class="field">
                    <span>Begründung (Pflicht)</span>
                    <input v-model="gform.reason" class="input" maxlength="500" placeholder="z. B. Lehrgang am 12.03. erfolgreich abgeschlossen" />
                </label>
                <label class="field">
                    <span>Gültig bis <span class="faint">(leer = {{ q.validDays ? `${q.validDays} Tage` : 'unbefristet' }})</span></span>
                    <input v-model="gform.expiresAt" type="date" class="input" />
                </label>
                <div class="dlg-actions">
                    <button type="button" class="btn ghost" @click="grantDlg = false">Abbrechen</button>
                    <button class="btn primary" :disabled="!gform.identifier || gform.reason.trim().length < 3">Erteilen</button>
                </div>
            </form>
        </div>
    </div>
</template>

<style scoped>
.qd {
    padding: var(--s4) var(--s5) var(--s7);
    max-width: 1320px;
}
.topline {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
}
.grow {
    flex: 1;
}
.small {
    font-size: 12.5px;
}
.notice {
    padding: 8px 12px;
    margin-bottom: 10px;
    border-radius: var(--r);
    background: color-mix(in oklab, var(--ok) 12%, transparent);
    font-size: 13px;
}
.error-box {
    margin-bottom: 10px;
}
.head {
    display: flex;
    gap: 16px;
    align-items: flex-start;
    padding: 18px 20px;
    margin-bottom: var(--s4);
}
.abbr {
    flex: none;
    font: 700 15px var(--font);
    letter-spacing: 0.05em;
    padding: 8px 12px;
    border-radius: 8px;
    background: var(--accent-soft);
    color: var(--accent-2);
}
.ht h2 {
    margin: 0 0 4px;
    font-size: 19px;
}
.ht p {
    margin: 0 0 6px;
}
.facts {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    font-size: 12.5px;
    align-items: center;
}
.cols {
    display: grid;
    grid-template-columns: minmax(300px, 380px) minmax(0, 1fr);
    gap: var(--s4);
    align-items: start;
}
.cols:has(> .left:only-child) {
    grid-template-columns: minmax(0, 760px);
}
.left {
    display: grid;
    gap: var(--s4);
}
.card {
    padding: 16px;
    display: grid;
    gap: 10px;
    align-content: start;
}
.card h3 {
    margin: 0;
}
.state {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
}
.reason {
    width: 100%;
    margin: 0;
}
.reqs {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    align-items: center;
}
.reqs .chip {
    text-decoration: none;
}
.req {
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--surface-2);
}
.req.bad {
    color: var(--bad);
}
.acts {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
}
.acts:empty {
    display: none;
}
.mine-att {
    display: grid;
    gap: 4px;
}
.att-row {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 5px 6px;
    border-radius: 6px;
    color: var(--text);
    text-decoration: none;
}
.att-row:hover {
    background: var(--surface-2);
}
.md :deep(p) {
    margin: 0 0 0.6em;
}
.md {
    font-size: 13.5px;
    line-height: 1.6;
}
.tabs {
    display: flex;
    gap: 2px;
    align-items: center;
    border-bottom: 1px solid var(--line);
    padding-bottom: 8px;
}
.tabs > button:not(.btn) {
    height: 30px;
    padding: 0 10px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text-2);
    font: 550 13px var(--font);
    cursor: pointer;
    display: inline-flex;
    gap: 6px;
    align-items: center;
}
.tabs > button.on {
    background: var(--surface-2);
    color: var(--text);
}
.cnt {
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 9px;
    background: var(--warn);
    color: #000;
    font-size: 11px;
    display: inline-grid;
    place-items: center;
}
.table td {
    height: auto;
    padding-top: 8px;
    padding-bottom: 8px;
}
.table a {
    color: var(--text);
}
tr.dim td {
    opacity: 0.65;
}
.trunc {
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
td.act {
    text-align: right;
}
.item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    padding: 10px 6px;
    border-bottom: 1px solid var(--line);
    color: var(--text);
    text-decoration: none;
}
.item b {
    margin-right: 6px;
}
.item.link:hover {
    background: var(--surface-2);
}
.btns {
    display: flex;
    gap: 6px;
}
.act-row {
    display: grid;
    grid-template-columns: 120px 1fr;
    gap: 8px;
    padding: 6px 0;
    border-bottom: 1px solid var(--line);
}
.dlg-bg {
    position: fixed;
    inset: 0;
    z-index: 8000;
    display: grid;
    place-items: center;
    background: rgba(6, 4, 12, 0.55);
    backdrop-filter: blur(3px);
}
.dlg {
    width: min(460px, 92vw);
    padding: 20px;
    display: grid;
    gap: 12px;
}
.dlg h3 {
    margin: 0;
}
.dlg select[size] {
    height: auto;
    padding: 4px;
}
.dlg-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
}
@media (max-width: 1100px) {
    .cols {
        grid-template-columns: 1fr;
    }
}
</style>
