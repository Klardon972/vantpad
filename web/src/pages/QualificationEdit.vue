<script setup lang="ts">
// Qualifikation anlegen/bearbeiten: Angaben, Voraussetzungen, Prüfungseinstellungen und Fragen.
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import { get, post, put } from '../lib/api';
import { EXAM_MODES, QTYPES } from '../lib/quals';

interface Q {
    key: number;
    type: 'single' | 'multi' | 'yesno' | 'text';
    text: string;
    options: string[];
    answer: any;
    points: number;
}

const route = useRoute();
const router = useRouter();
const id = computed(() => (route.params.id ? Number(route.params.id) : null));
const fq = computed(() => (route.query.faction ? `?faction=${route.query.faction}` : ''));
const all = ref<any[]>([]);
const error = ref('');
const busy = ref(false);
const loaded = ref(false);
let seq = 1;
const form = ref({
    abbreviation: '',
    title: '',
    description: '',
    content: '',
    examMode: 'none' as 'none' | 'request' | 'direct',
    passPercent: 70,
    timeLimitMin: null as number | null,
    validDays: null as number | null,
    closed: false,
    requirements: [] as number[],
});
const questions = ref<Q[]>([]);

onMounted(async () => {
    try {
        all.value = (await get(`/api/qualifications${fq.value}`)).items;
        if (id.value) {
            const q = await get(`/api/qualifications/${id.value}${fq.value}`);
            if (!q.can.manage) throw new Error('Du darfst diese Qualifikation nicht bearbeiten.');
            form.value = {
                abbreviation: q.abbreviation,
                title: q.title,
                description: q.description ?? '',
                content: q.content ?? '',
                examMode: q.examMode,
                passPercent: q.passPercent,
                timeLimitMin: q.timeLimitMin,
                validDays: q.validDays,
                closed: q.closed,
                requirements: q.requirements.map((r: any) => r.id),
            };
            questions.value = (q.questions ?? []).map((x: any) => ({ key: seq++, type: x.type, text: x.text, options: x.options?.length ? x.options : [], answer: x.answer, points: x.points }));
        }
        loaded.value = true;
    } catch (e: any) {
        error.value = e.message;
    }
});

const others = computed(() => all.value.filter((q) => q.id !== id.value));
const maxPoints = computed(() => questions.value.reduce((s, q) => s + (Number(q.points) || 0), 0));

function addQuestion(type: Q['type']) {
    questions.value.push({
        key: seq++,
        type,
        text: '',
        options: type === 'single' || type === 'multi' ? ['', ''] : [],
        answer: type === 'single' ? 0 : type === 'multi' ? [] : type === 'yesno' ? true : '',
        points: type === 'text' ? 3 : 1,
    });
}
function move(i: number, d: number) {
    const j = i + d;
    if (j < 0 || j >= questions.value.length) return;
    const l = questions.value;
    [l[i], l[j]] = [l[j], l[i]];
}
function removeOption(q: Q, i: number) {
    q.options.splice(i, 1);
    if (q.type === 'single') q.answer = q.answer === i ? 0 : q.answer > i ? q.answer - 1 : q.answer;
    else q.answer = (q.answer as number[]).filter((x) => x !== i).map((x) => (x > i ? x - 1 : x));
}
function toggleMulti(q: Q, i: number) {
    const a = new Set<number>(q.answer);
    if (a.has(i)) a.delete(i);
    else a.add(i);
    q.answer = [...a].sort();
}
function toggleReq(rid: number) {
    const s = new Set(form.value.requirements);
    if (s.has(rid)) s.delete(rid);
    else s.add(rid);
    form.value.requirements = [...s];
}

async function save() {
    busy.value = true;
    error.value = '';
    try {
        const body = {
            ...form.value,
            description: form.value.description || null,
            content: form.value.content || null,
            faction: route.query.faction ? Number(route.query.faction) : undefined,
            questions: questions.value.map((q) => ({
                type: q.type,
                text: q.text,
                options: q.type === 'single' || q.type === 'multi' ? q.options : undefined,
                answer: q.type === 'text' ? q.answer || null : q.answer,
                points: Number(q.points) || 0,
            })),
        };
        let target = id.value;
        if (id.value) await put(`/api/qualifications/${id.value}${fq.value}`, body);
        else target = (await post<{ id: number }>(`/api/qualifications${fq.value}`, body)).id;
        router.push(`/qualifications/${target}${fq.value}`);
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = false;
    }
}
</script>

<template>
    <div class="page qe">
        <div class="topline">
            <router-link :to="id ? `/qualifications/${id}${fq}` : `/qualifications${fq}`" class="btn ghost sm"><Icon name="back" :size="14" /> Zurück</router-link>
            <span class="grow" />
            <button class="btn primary sm" :disabled="busy || !form.abbreviation.trim() || !form.title.trim()" @click="save">{{ id ? 'Speichern' : 'Anlegen' }}</button>
        </div>
        <div v-if="error" class="error-box">{{ error }}</div>

        <div v-if="loaded" class="cols">
            <section class="panel card">
                <h3>Angaben</h3>
                <div class="row2">
                    <label class="field ab"><span>Kürzel</span><input v-model="form.abbreviation" class="input" maxlength="16" placeholder="z. B. FS-B" /></label>
                    <label class="field"><span>Titel</span><input v-model="form.title" class="input" maxlength="120" placeholder="z. B. Führerschein Streifenwagen" /></label>
                </div>
                <label class="field"><span>Kurzbeschreibung</span><input v-model="form.description" class="input" maxlength="500" /></label>
                <label class="field">
                    <span>Inhalt / Lernstoff <span class="faint">(Markdown)</span></span>
                    <textarea v-model="form.content" class="input" rows="6" placeholder="Was man können muss, Ablauf, Hinweise …" />
                </label>
                <label class="field">
                    <span>Gültigkeit in Tagen <span class="faint">(leer = unbefristet)</span></span>
                    <input :value="form.validDays ?? ''" type="number" min="1" class="input" @input="form.validDays = ($event.target as HTMLInputElement).value ? Number(($event.target as HTMLInputElement).value) : null" />
                </label>
                <label class="tog"><input v-model="form.closed" type="checkbox" class="switch" /> Geschlossen (keine neuen Anträge oder Prüfungen)</label>

                <div class="field">
                    <span>Voraussetzungen</span>
                    <div class="reqs">
                        <button v-for="o in others" :key="o.id" type="button" class="chip" :class="{ accent: form.requirements.includes(o.id) }" :title="o.title" @click="toggleReq(o.id)">
                            <Icon v-if="form.requirements.includes(o.id)" name="check" :size="12" />{{ o.abbreviation }}
                        </button>
                        <span v-if="!others.length" class="faint small">Keine anderen Qualifikationen vorhanden.</span>
                    </div>
                </div>
            </section>

            <section class="panel card">
                <h3>Prüfung</h3>
                <label class="field">
                    <span>Ablauf</span>
                    <select v-model="form.examMode" class="input">
                        <option v-for="(l, k) in EXAM_MODES" :key="k" :value="k">{{ l }}</option>
                    </select>
                </label>
                <template v-if="form.examMode !== 'none'">
                    <div class="row2">
                        <label class="field"><span>Bestanden ab (%)</span><input v-model.number="form.passPercent" type="number" min="0" max="100" class="input" /></label>
                        <label class="field">
                            <span>Zeitlimit (Min.)</span>
                            <input :value="form.timeLimitMin ?? ''" type="number" min="1" class="input" placeholder="ohne" @input="form.timeLimitMin = ($event.target as HTMLInputElement).value ? Number(($event.target as HTMLInputElement).value) : null" />
                        </label>
                    </div>
                    <p class="faint small">Auswahlfragen werden automatisch bewertet. Enthält die Prüfung Freitext, bewertet eine Person mit Vergaberecht die Antworten; erst dann steht das Ergebnis fest.</p>

                    <div class="qhead">
                        <b>{{ questions.length }} Fragen · {{ maxPoints }} Punkte</b>
                    </div>
                    <div v-for="(q, i) in questions" :key="q.key" class="q">
                        <div class="qtop">
                            <span class="num">{{ i + 1 }}</span>
                            <span class="chip">{{ QTYPES[q.type] }}</span>
                            <span class="grow" />
                            <label class="pts">Punkte <input v-model.number="q.points" type="number" min="0" max="100" class="input" /></label>
                            <button type="button" class="btn sm ghost" title="Nach oben" :disabled="i === 0" @click="move(i, -1)">↑</button>
                            <button type="button" class="btn sm ghost" title="Nach unten" :disabled="i === questions.length - 1" @click="move(i, 1)">↓</button>
                            <button type="button" class="btn sm ghost danger" title="Frage entfernen" @click="questions.splice(i, 1)"><Icon name="x" :size="13" /></button>
                        </div>
                        <textarea v-model="q.text" class="input" rows="2" placeholder="Frage" />
                        <template v-if="q.type === 'single' || q.type === 'multi'">
                            <div v-for="(_, oi) in q.options" :key="oi" class="opt">
                                <input
                                    v-if="q.type === 'single'"
                                    type="radio"
                                    :name="`q${q.key}`"
                                    :checked="q.answer === oi"
                                    title="Richtige Antwort"
                                    @change="q.answer = oi"
                                />
                                <input v-else type="checkbox" class="check" :checked="q.answer.includes(oi)" title="Richtige Antwort" @change="toggleMulti(q, oi)" />
                                <input v-model="q.options[oi]" class="input" :placeholder="`Antwort ${oi + 1}`" maxlength="300" />
                                <button type="button" class="btn sm ghost" :disabled="q.options.length <= 2" @click="removeOption(q, oi)"><Icon name="x" :size="12" /></button>
                            </div>
                            <button v-if="q.options.length < 12" type="button" class="btn sm ghost add" @click="q.options.push('')"><Icon name="plus" :size="12" /> Antwort</button>
                            <p class="faint small">Markiere {{ q.type === 'single' ? 'die richtige Antwort' : 'alle richtigen Antworten' }}.</p>
                        </template>
                        <div v-else-if="q.type === 'yesno'" class="yn">
                            Richtige Antwort:
                            <label><input v-model="q.answer" type="radio" :value="true" :name="`q${q.key}`" /> Ja</label>
                            <label><input v-model="q.answer" type="radio" :value="false" :name="`q${q.key}`" /> Nein</label>
                        </div>
                        <textarea v-else v-model="q.answer" class="input" rows="2" placeholder="Musterlösung / Bewertungshinweis (nur für Bewertende sichtbar)" />
                    </div>
                    <div class="addq">
                        <span class="faint small">Frage hinzufügen:</span>
                        <button v-for="(l, k) in QTYPES" :key="k" type="button" class="btn sm" @click="addQuestion(k as Q['type'])">{{ l.split(' (')[0] }}</button>
                    </div>
                </template>
            </section>
        </div>
    </div>
</template>

<style scoped>
.qe {
    padding: var(--s4) var(--s5) var(--s7);
    max-width: 1320px;
}
.topline {
    position: sticky;
    top: 0;
    z-index: 6;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 0 10px;
    background: linear-gradient(var(--bg) 70%, transparent);
}
.grow {
    flex: 1;
}
.small {
    font-size: 12.5px;
}
.error-box {
    margin-bottom: 10px;
}
.cols {
    display: grid;
    grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr);
    gap: var(--s4);
    align-items: start;
}
.card {
    padding: 16px;
    display: grid;
    gap: 12px;
}
.card h3 {
    margin: 0;
}
.card p {
    margin: 0;
}
.row2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
}
.row2 .ab {
    max-width: none;
}
.tog,
.yn {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--text-2);
}
.yn label {
    display: inline-flex;
    gap: 4px;
    align-items: center;
}
.reqs {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
}
.reqs .chip {
    border: 0;
    cursor: pointer;
}
.qhead {
    padding-top: 6px;
    border-top: 1px solid var(--line);
    font-size: 13px;
}
.q {
    display: grid;
    gap: 8px;
    padding: 12px;
    border-radius: var(--r);
    background: var(--surface-2);
    border: 1px solid var(--line);
}
.qtop {
    display: flex;
    align-items: center;
    gap: 6px;
}
.num {
    font: 700 13px var(--font);
    width: 22px;
}
.pts {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--text-3);
}
.pts .input {
    width: 64px;
    height: 28px;
}
.opt {
    display: flex;
    gap: 8px;
    align-items: center;
}
.opt .input {
    height: 32px;
}
.opt input[type='radio'] {
    accent-color: var(--accent);
    width: 17px;
    height: 17px;
}
.add {
    justify-self: start;
}
.addq {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
}
@media (max-width: 1100px) {
    .cols {
        grid-template-columns: 1fr;
    }
}
</style>
