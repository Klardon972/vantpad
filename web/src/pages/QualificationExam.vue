<script setup lang="ts">
// Zwei Ansichten: /qualifications/:id/exam = Prüfung ablegen, /qualifications/:id/attempts/:aid = Ergebnis ansehen/bewerten.
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import { get, post, put } from '../lib/api';
import { ask } from '../lib/dialog';
import { dateTime } from '../lib/format';
import { ATTEMPT_LABEL, ATTEMPT_TONE } from '../lib/quals';

const route = useRoute();
const router = useRouter();
const id = computed(() => Number(route.params.id));
const aid = computed(() => (route.params.aid ? Number(route.params.aid) : null));
const fq = computed(() => (route.query.faction ? `?faction=${route.query.faction}` : ''));
const exam = ref<any>(null);
const attempt = ref<any>(null);
const answers = reactive<Record<string, any>>({});
const points = reactive<Record<string, number>>({});
const error = ref('');
const busy = ref(false);
const now = ref(Date.now());
let tick: number | undefined;
let autosave: number | undefined;

onMounted(async () => {
    try {
        if (aid.value) {
            attempt.value = await get(`/api/qualifications/${id.value}/attempts/${aid.value}${fq.value}`);
            for (const q of attempt.value.questions) if (q.type === 'text') points[q.id] = attempt.value.grading[q.id] ?? 0;
        } else {
            // Start legt die Prüfung an oder setzt eine laufende fort
            exam.value = await post(`/api/qualifications/${id.value}/exam/start${fq.value}`);
            Object.assign(answers, exam.value.answers ?? {});
            tick = window.setInterval(() => (now.value = Date.now()), 1000);
            autosave = window.setInterval(() => put(`/api/qualifications/${id.value}/exam${fq.value}`, { answers }).catch(() => {}), 20000);
        }
    } catch (e: any) {
        error.value = e.message;
    }
});
onBeforeUnmount(() => {
    clearInterval(tick);
    clearInterval(autosave);
    if (exam.value && !submitted.value) put(`/api/qualifications/${id.value}/exam${fq.value}`, { answers }).catch(() => {});
});

const remaining = computed(() => (exam.value?.deadline ? Math.max(0, new Date(exam.value.deadline).getTime() - now.value) : null));
const clock = computed(() => {
    if (remaining.value == null) return '';
    const s = Math.floor(remaining.value / 1000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
});
const answered = computed(() => (exam.value?.questions ?? []).filter((q: any) => answers[q.id] !== undefined && answers[q.id] !== '' && !(Array.isArray(answers[q.id]) && !answers[q.id].length)).length);

function toggleMulti(qid: number, i: number) {
    const s = new Set<number>(answers[qid] ?? []);
    if (s.has(i)) s.delete(i);
    else s.add(i);
    answers[qid] = [...s].sort();
}

const submitted = ref(false);
const result = ref<any>(null);
async function submit() {
    const open = exam.value.questions.length - answered.value;
    if (!(await ask(open ? `${open} Frage(n) sind noch unbeantwortet. Trotzdem abgeben?` : 'Prüfung jetzt abgeben? Danach sind keine Änderungen mehr möglich.', { confirmLabel: 'Abgeben' })))
        return;
    busy.value = true;
    try {
        result.value = await post(`/api/qualifications/${id.value}/exam/submit${fq.value}`, { answers });
        submitted.value = true;
        clearInterval(tick);
        clearInterval(autosave);
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = false;
    }
}

// ---- Bewertung
const total = computed(() => {
    if (!attempt.value) return 0;
    let s = 0;
    for (const q of attempt.value.questions) s += q.type === 'text' ? Number(points[q.id] ?? attempt.value.grading[q.id] ?? 0) : Number(attempt.value.grading[q.id] ?? 0);
    return s;
});
async function grade() {
    busy.value = true;
    try {
        await post(`/api/qualifications/${id.value}/attempts/${aid.value}/grade${fq.value}`, { points });
        attempt.value = await get(`/api/qualifications/${id.value}/attempts/${aid.value}${fq.value}`);
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = false;
    }
}

function given(q: any) {
    const a = attempt.value.answers[q.id];
    if (a === undefined || a === null || a === '') return '– keine Antwort –';
    if (q.type === 'yesno') return a ? 'Ja' : 'Nein';
    if (q.type === 'single') return q.options[a] ?? '?';
    if (q.type === 'multi') return (a as number[]).map((i) => q.options[i]).join(', ') || '– keine Antwort –';
    return String(a);
}
function correct(q: any) {
    if (q.answer === undefined || q.answer === null) return '';
    if (q.type === 'yesno') return q.answer ? 'Ja' : 'Nein';
    if (q.type === 'single') return q.options[q.answer] ?? '';
    if (q.type === 'multi') return (q.answer as number[]).map((i) => q.options[i]).join(', ');
    return String(q.answer);
}
</script>

<template>
    <div class="page ex">
        <div class="topline">
            <router-link :to="`/qualifications/${id}${fq}`" class="btn ghost sm"><Icon name="back" :size="14" /> Zur Qualifikation</router-link>
            <span class="grow" />
            <template v-if="exam && !submitted">
                <span class="faint small">{{ answered }}/{{ exam.questions.length }} beantwortet</span>
                <span v-if="clock" class="clock" :class="{ low: remaining! < 60000 }">{{ clock }}</span>
                <button class="btn primary sm" :disabled="busy" @click="submit">Abgeben</button>
            </template>
        </div>
        <div v-if="error" class="error-box">{{ error }}</div>

        <!-- Prüfung ablegen -->
        <template v-if="exam">
            <div class="sheet panel">
                <div class="sh">
                    <span class="abbr">{{ exam.qualification.abbreviation }}</span>
                    <div>
                        <h2>Prüfung: {{ exam.qualification.title }}</h2>
                        <p class="faint small">Bestanden ab {{ exam.qualification.passPercent }} %<template v-if="exam.deadline"> · Abgabe bis {{ dateTime(exam.deadline) }}</template> · Antworten werden zwischengespeichert</p>
                    </div>
                </div>

                <div v-if="submitted" class="result">
                    <template v-if="result.status === 'grading'">
                        <h3>Abgegeben</h3>
                        <p class="muted">Die Auswahlfragen sind bewertet ({{ result.points }} von {{ result.maxPoints }} Punkten). Die Freitextantworten bewertet jetzt die Leitung – du siehst das Ergebnis danach in der Qualifikation.</p>
                    </template>
                    <template v-else>
                        <span class="chip big" :class="ATTEMPT_TONE[result.status]">{{ ATTEMPT_LABEL[result.status] }}</span>
                        <p class="muted">{{ result.points }} von {{ result.maxPoints }} Punkten ({{ result.percent }} %).</p>
                    </template>
                    <router-link :to="`/qualifications/${id}${fq}`" class="btn">Zurück zur Qualifikation</router-link>
                </div>

                <ol v-else class="qs">
                    <li v-for="q in exam.questions" :key="q.id" class="q">
                        <div class="qt">
                            <span>{{ q.text }}</span>
                            <span class="faint small">{{ q.points }} P.</span>
                        </div>
                        <div v-if="q.type === 'single'" class="opts">
                            <label v-for="(o, i) in q.options" :key="i" class="opt" :class="{ on: answers[q.id] === i }">
                                <input type="radio" :name="`a${q.id}`" :checked="answers[q.id] === i" @change="answers[q.id] = i" />{{ o }}
                            </label>
                        </div>
                        <div v-else-if="q.type === 'multi'" class="opts">
                            <span class="faint small">Mehrere Antworten möglich</span>
                            <label v-for="(o, i) in q.options" :key="i" class="opt" :class="{ on: (answers[q.id] ?? []).includes(i) }">
                                <input type="checkbox" class="check" :checked="(answers[q.id] ?? []).includes(i)" @change="toggleMulti(q.id, Number(i))" />{{ o }}
                            </label>
                        </div>
                        <div v-else-if="q.type === 'yesno'" class="opts row">
                            <label class="opt" :class="{ on: answers[q.id] === true }"><input type="radio" :name="`a${q.id}`" :checked="answers[q.id] === true" @change="answers[q.id] = true" />Ja</label>
                            <label class="opt" :class="{ on: answers[q.id] === false }"><input type="radio" :name="`a${q.id}`" :checked="answers[q.id] === false" @change="answers[q.id] = false" />Nein</label>
                        </div>
                        <textarea v-else v-model="answers[q.id]" class="input" rows="4" maxlength="4000" placeholder="Deine Antwort …" />
                    </li>
                </ol>
            </div>
        </template>

        <!-- Ergebnis / Bewertung -->
        <template v-if="attempt">
            <div class="sheet panel">
                <div class="sh">
                    <span class="abbr">{{ attempt.qualification.abbreviation }}</span>
                    <div class="grow">
                        <h2>{{ attempt.name }} – {{ attempt.qualification.title }}</h2>
                        <p class="faint small">
                            Abgegeben {{ dateTime(attempt.submittedAt) }} · bestanden ab {{ attempt.qualification.passPercent }} %<template v-if="attempt.gradedByName"> · bewertet von {{ attempt.gradedByName }}</template>
                        </p>
                    </div>
                    <div class="score">
                        <span class="chip" :class="ATTEMPT_TONE[attempt.status]">{{ ATTEMPT_LABEL[attempt.status] }}</span>
                        <b>{{ total }} / {{ attempt.maxPoints }}</b>
                        <span class="faint small">{{ attempt.maxPoints ? Math.round((total / attempt.maxPoints) * 100) : 0 }} %</span>
                    </div>
                </div>
                <ol class="qs">
                    <li v-for="q in attempt.questions" :key="q.id" class="q">
                        <div class="qt">
                            <span>{{ q.text }}</span>
                            <span v-if="q.type !== 'text'" class="chip" :class="attempt.grading[q.id] ? 'ok' : 'bad'">{{ attempt.grading[q.id] ?? 0 }}/{{ q.points }} P.</span>
                        </div>
                        <div class="ans">
                            <span class="faint small">Antwort</span>
                            <div class="given">{{ given(q) }}</div>
                        </div>
                        <div v-if="correct(q)" class="ans">
                            <span class="faint small">{{ q.type === 'text' ? 'Musterlösung' : 'Richtig' }}</span>
                            <div class="right">{{ correct(q) }}</div>
                        </div>
                        <div v-if="q.type === 'text'" class="pts">
                            <template v-if="attempt.can.grade">
                                <span class="small">Punkte</span>
                                <input v-model.number="points[q.id]" type="number" min="0" :max="q.points" step="0.5" class="input" />
                                <span class="faint small">von {{ q.points }}</span>
                            </template>
                            <span v-else class="chip" :class="attempt.grading[q.id] == null ? 'warn' : ''">{{ attempt.grading[q.id] ?? 'offen' }}/{{ q.points }} P.</span>
                        </div>
                    </li>
                </ol>
                <div v-if="attempt.can.grade" class="gradebar">
                    <span class="muted small">Ergebnis nach Bewertung: {{ total }} von {{ attempt.maxPoints }} Punkten ({{ attempt.maxPoints ? Math.round((total / attempt.maxPoints) * 100) : 0 }} %) – {{ (total / attempt.maxPoints) * 100 >= attempt.qualification.passPercent ? 'bestanden, Qualifikation wird erteilt' : 'nicht bestanden' }}</span>
                    <button class="btn primary" :disabled="busy" @click="grade">Bewertung abschließen</button>
                </div>
            </div>
        </template>
    </div>
</template>

<style scoped>
.ex {
    padding: var(--s4) var(--s5) var(--s7);
    max-width: 960px;
}
.topline {
    position: sticky;
    top: 0;
    z-index: 6;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 0 10px;
    background: linear-gradient(var(--bg) 70%, transparent);
}
.grow {
    flex: 1;
}
.small {
    font-size: 12.5px;
}
.clock {
    font: 700 15px var(--font);
    font-variant-numeric: tabular-nums;
    padding: 3px 10px;
    border-radius: 7px;
    background: var(--surface-2);
}
.clock.low {
    color: var(--bad);
}
.error-box {
    margin-bottom: 10px;
}
.sheet {
    padding: 20px 24px;
}
.sh {
    display: flex;
    gap: 14px;
    align-items: flex-start;
    padding-bottom: 14px;
    border-bottom: 1px solid var(--line);
}
.sh h2 {
    margin: 0 0 4px;
    font-size: 18px;
}
.sh p {
    margin: 0;
}
.abbr {
    flex: none;
    font: 700 14px var(--font);
    padding: 7px 11px;
    border-radius: 8px;
    background: var(--accent-soft);
    color: var(--accent-2);
}
.score {
    display: grid;
    justify-items: end;
    gap: 2px;
}
.score b {
    font-size: 18px;
}
.qs {
    margin: 0;
    padding: 0 0 0 22px;
    display: grid;
    gap: 4px;
}
.q {
    padding: 16px 0;
    border-bottom: 1px solid var(--line);
    display: grid;
    gap: 10px;
}
.q::marker {
    font-weight: 700;
    color: var(--text-3);
}
.qt {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 14.5px;
    font-weight: 550;
    white-space: pre-line;
}
.opts {
    display: grid;
    gap: 6px;
}
.opts.row {
    display: flex;
    gap: 8px;
}
.opt {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 12px;
    border-radius: 8px;
    border: 1px solid var(--line);
    cursor: pointer;
    font-size: 13.5px;
}
.opt:hover {
    border-color: var(--line-strong);
}
.opt.on {
    border-color: var(--accent-line);
    background: var(--accent-soft);
}
.opt input[type='radio'] {
    accent-color: var(--accent);
    width: 16px;
    height: 16px;
    margin: 0;
}
.ans {
    display: grid;
    grid-template-columns: 100px 1fr;
    gap: 8px;
    align-items: baseline;
}
.given {
    white-space: pre-wrap;
    font-size: 13.5px;
}
.right {
    color: var(--ok);
    font-size: 13.5px;
    white-space: pre-wrap;
}
.pts {
    display: flex;
    align-items: center;
    gap: 8px;
}
.pts .input {
    width: 80px;
    height: 32px;
}
.gradebar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding-top: 16px;
}
.result {
    display: grid;
    justify-items: start;
    gap: 10px;
    padding: 24px 0 8px;
}
.result h3,
.result p {
    margin: 0;
}
.chip.big {
    height: 28px;
    font-size: 14px;
    padding: 0 14px;
}
</style>
