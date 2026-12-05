<script setup lang="ts">
import { ask } from '../lib/dialog';
// Kerndaten der Bürgerakte: Fahndung, Punkte, Blutgruppe, Foto, Labels (mit den Formularen zum Ändern).
// Vermerke und Verlauf haben eigene Unterseiten (pages/citizen/CitizenFile.vue, CitizenHistory.vue).
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { del, get, post, put, api } from '../lib/api';
import { ago, dateTime } from '../lib/format';

const props = defineProps<{ identifier: string; data: any }>();
const emit = defineEmits<{ reload: [] }>();
const enc = computed(() => encodeURIComponent(props.identifier));
const p = computed(() => props.data.props);
const can = computed(() => props.data.can);

const allLabels = ref<any[]>([]);
const error = ref('');
const open = ref<'' | 'wanted' | 'points' | 'blood' | 'label' | 'photo'>('');
const reason = ref('');
const days = ref<number | null>(null);
const points = ref(1);
const blood = ref<string | null>(null);
const photo = ref('');
const labelId = ref<number | null>(null);
const route = useRoute();
const router = useRouter();

async function loadExtra() {
    try {
        if (can.value.labels) allLabels.value = await get('/api/citizen-labels');
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(loadExtra);
// Schnellaktion aus dem Kopf: ?form=wanted öffnet direkt das Formular
watch(
    () => route.query.form,
    (f) => {
        if (!f) return;
        if (f === 'wanted' && can.value.wanted && open.value !== 'wanted') openForm('wanted');
        router.replace({ query: {} });
    },
    { immediate: true },
);

function openForm(f: typeof open.value) {
    open.value = open.value === f ? '' : f;
    reason.value = '';
    days.value = null;
    error.value = '';
    blood.value = p.value.bloodType;
    photo.value = p.value.mugshot ?? '';
}
async function run(fn: () => Promise<unknown>) {
    error.value = '';
    try {
        await fn();
        open.value = '';
        emit('reload');
        await loadExtra();
    } catch (e: any) {
        error.value = e.message;
    }
}
const setWanted = (wanted: boolean) => run(() => put(`/api/citizens/${enc.value}/wanted`, { wanted, reason: reason.value, days: wanted ? days.value || null : null }));
const changePoints = (sign: 1 | -1) => run(() => api('PATCH', `/api/citizens/${enc.value}/props`, { reason: reason.value, addPoints: sign * points.value }));
const saveBlood = () => run(() => api('PATCH', `/api/citizens/${enc.value}/props`, { reason: reason.value, bloodType: blood.value }));
const savePhoto = () => run(() => api('PATCH', `/api/citizens/${enc.value}/props`, { reason: reason.value, mugshot: photo.value.trim() || null }));
const addLabel = () => labelId.value && run(() => post(`/api/citizens/${enc.value}/labels`, { labelId: labelId.value, days: days.value || undefined }));
const removeLabel = async (id: number) => (await ask('Label entfernen?')) && run(() => del(`/api/citizens/${enc.value}/labels/${id}`));

const freeLabels = computed(() => allLabels.value.filter((l) => !props.data.labels.some((x: any) => x.id === l.id)));

const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', '0+', '0-'];
</script>

<template>
    <div class="rec">
        <div class="facts">
            <div class="fact">
                <span class="fl">Fahndung</span>
                <span class="fv" :class="{ bad: p.wanted }">{{ p.wanted ? 'Ja' : 'Nein' }}</span>
                <button v-if="can.wanted" class="lnk" @click="openForm('wanted')">{{ p.wanted ? 'Aufheben' : 'Ausschreiben' }}</button>
            </div>
            <div class="fact">
                <span class="fl">Verkehrspunkte</span>
                <span class="fv" :class="{ warn: p.trafficPoints >= 5, bad: p.trafficPoints >= 8 }">{{ p.trafficPoints }}</span>
                <button v-if="can.edit" class="lnk" @click="openForm('points')">Ändern</button>
            </div>
            <div class="fact">
                <span class="fl">Blutgruppe</span>
                <span class="fv">{{ p.bloodType ?? '–' }}</span>
                <button v-if="can.edit" class="lnk" @click="openForm('blood')">Ändern</button>
                <button v-if="can.edit" class="lnk" @click="openForm('photo')">Foto {{ p.mugshot ? 'ändern' : 'setzen' }}</button>
            </div>
            <div class="fact labels">
                <span class="fl">Labels</span>
                <div class="lbls">
                    <span v-for="l in data.labels" :key="l.id" class="lbl" :style="{ '--lc': l.color }" :title="l.expiresAt ? `bis ${dateTime(l.expiresAt)} · ${l.addedBy}` : l.addedBy">
                        {{ l.name }}<template v-if="l.expiresAt"> · {{ ago(l.expiresAt) }}</template>
                        <button v-if="can.labels" @click="removeLabel(l.id)">×</button>
                    </span>
                    <span v-if="!data.labels.length" class="faint">keine</span>
                </div>
                <button v-if="can.labels" class="lnk" @click="openForm('label')">Vergeben</button>
            </div>
        </div>

        <!-- Formulare -->
        <div v-if="open" class="form panel">
            <template v-if="open === 'wanted'">
                <strong>{{ p.wanted ? 'Fahndung aufheben' : 'Zur Fahndung ausschreiben' }}</strong>
                <input v-model="reason" class="input" :placeholder="p.wanted ? 'Grund der Aufhebung (z. B. festgenommen)' : 'Grund (z. B. Haftbefehl wegen Raub)'" maxlength="255" />
                <label v-if="!p.wanted" class="row">
                    Automatisch aufheben nach
                    <select v-model="days" class="input sm">
                        <option :value="null">nie</option>
                        <option :value="1">1 Tag</option>
                        <option :value="3">3 Tagen</option>
                        <option :value="7">7 Tagen</option>
                        <option :value="14">14 Tagen</option>
                        <option :value="30">30 Tagen</option>
                    </select>
                </label>
                <div class="row">
                    <button class="btn primary sm" :class="{ dangerbtn: !p.wanted }" :disabled="reason.trim().length < 3" @click="setWanted(!p.wanted)">{{ p.wanted ? 'Aufheben' : 'Ausschreiben' }}</button>
                    <button class="btn ghost sm" @click="open = ''">Abbrechen</button>
                </div>
            </template>
            <template v-if="open === 'points'">
                <strong>Verkehrspunkte ändern (aktuell {{ p.trafficPoints }})</strong>
                <div class="row">
                    <input v-model.number="points" type="number" min="1" max="50" class="input sm" />
                    <input v-model="reason" class="input" placeholder="Grund (z. B. 30 km/h zu schnell)" maxlength="255" />
                </div>
                <div class="row">
                    <button class="btn primary sm" :disabled="reason.trim().length < 3" @click="changePoints(1)">+ {{ points }} hinzufügen</button>
                    <button class="btn sm" :disabled="reason.trim().length < 3" @click="changePoints(-1)">− {{ points }} abziehen</button>
                    <button class="btn ghost sm" @click="open = ''">Abbrechen</button>
                </div>
            </template>
            <template v-if="open === 'blood'">
                <strong>Blutgruppe</strong>
                <div class="seg">
                    <button v-for="b in BLOOD" :key="b" :class="{ on: blood === b }" @click="blood = b">{{ b }}</button>
                    <button :class="{ on: blood === null }" @click="blood = null">unbekannt</button>
                </div>
                <input v-model="reason" class="input" placeholder="Grund (z. B. Laborbefund)" maxlength="255" />
                <div class="row">
                    <button class="btn primary sm" :disabled="reason.trim().length < 3" @click="saveBlood">Speichern</button>
                    <button class="btn ghost sm" @click="open = ''">Abbrechen</button>
                </div>
            </template>
            <template v-if="open === 'photo'">
                <strong>Foto (Bildlink, https)</strong>
                <input v-model="photo" class="input" placeholder="https://…" maxlength="500" />
                <input v-model="reason" class="input" placeholder="Grund" maxlength="255" />
                <div class="row">
                    <button class="btn primary sm" :disabled="reason.trim().length < 3" @click="savePhoto">Speichern</button>
                    <button class="btn ghost sm" @click="open = ''">Abbrechen</button>
                </div>
            </template>
            <template v-if="open === 'label'">
                <strong>Label vergeben</strong>
                <div v-if="freeLabels.length" class="lbls pick">
                    <button v-for="l in freeLabels" :key="l.id" class="lbl" :class="{ sel: labelId === l.id }" :style="{ '--lc': l.color }" @click="(labelId = l.id), (days = l.defaultDays)">{{ l.name }}</button>
                </div>
                <p v-else class="faint">Keine weiteren Labels vorhanden.<template v-if="can.manageLabels"> Lege unten welche an.</template></p>
                <label class="row">
                    Gültig für
                    <select v-model="days" class="input sm">
                        <option :value="null">unbegrenzt</option>
                        <option :value="1">1 Tag</option>
                        <option :value="7">7 Tage</option>
                        <option :value="14">14 Tage</option>
                        <option :value="30">30 Tage</option>
                        <option :value="90">90 Tage</option>
                    </select>
                </label>
                <div class="row">
                    <button class="btn primary sm" :disabled="!labelId" @click="addLabel">Vergeben</button>
                    <button class="btn ghost sm" @click="open = ''">Abbrechen</button>
                    <router-link v-if="can.manageLabels" to="/citizens/labels" class="btn ghost sm">Labels verwalten</router-link>
                </div>
            </template>
            <div v-if="error" class="error-box">{{ error }}</div>
        </div>
        <div v-else-if="error" class="error-box">{{ error }}</div>

    </div>
</template>

<style scoped>
.rec {
    display: grid;
    gap: var(--s5);
    margin-bottom: var(--s6);
}
.wanted {
    display: flex;
    align-items: center;
    gap: var(--s4);
    padding: 14px 18px;
    border-radius: var(--r);
    border: 1px solid color-mix(in oklab, var(--bad) 50%, transparent);
    background: repeating-linear-gradient(135deg, color-mix(in oklab, var(--bad) 14%, var(--surface)) 0 12px, color-mix(in oklab, var(--bad) 9%, var(--surface)) 12px 24px);
}
.wl {
    flex: 1;
    display: grid;
    gap: 2px;
    font-size: 13.5px;
}
.wtag {
    font: 600 11.5px var(--font);
    color: var(--bad);
    letter-spacing: 0.02em;
}
.facts {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 0.7fr)) minmax(0, 2fr);
    gap: 1px;
    border-radius: var(--r);
    overflow: hidden;
    border: 1px solid var(--line);
    background: var(--line);
}
.fact {
    display: grid;
    gap: 4px;
    align-content: start;
    padding: 12px 16px;
    background: var(--surface);
}
.fl {
    font-size: 12px;
    color: var(--text-3);
    font-weight: 550;
}
.fv {
    font: 500 20px var(--display);
}
.fv.warn {
    color: var(--warn);
}
.fv.bad {
    color: var(--bad);
}
.lnk {
    justify-self: start;
    border: 0;
    background: none;
    padding: 0;
    color: var(--accent-2);
    font: inherit;
    font-size: 12.5px;
    cursor: pointer;
}
.lbls {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    min-height: 28px;
    align-items: center;
}
.lbl {
    --lc: var(--accent);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px solid color-mix(in oklab, var(--lc) 55%, transparent);
    background: color-mix(in oklab, var(--lc) 16%, transparent);
    color: var(--text);
    font: 550 12px var(--font);
}
.lbl button {
    border: 0;
    background: none;
    color: var(--text-2);
    cursor: pointer;
    padding: 0 0 0 4px;
    font-size: 14px;
}
.pick .lbl {
    cursor: pointer;
}
.pick .lbl.sel {
    outline: 2px solid var(--lc);
}
.form {
    display: grid;
    gap: 10px;
    padding: var(--s4);
    max-width: 720px;
}
.row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
}
.row .input {
    flex: 1;
}
.input.sm {
    flex: none;
    width: 120px;
}
.dangerbtn {
    background: var(--bad) !important;
    border-color: var(--bad) !important;
}
.seg {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}
.seg button {
    height: 30px;
    min-width: 44px;
    padding: 0 10px;
    border-radius: var(--r-sm);
    border: 1px solid var(--line-strong);
    background: var(--surface-2);
    color: var(--text);
    font: 600 13px var(--font);
    cursor: pointer;
}
.seg button.on {
    background: var(--accent-soft);
    border-color: var(--accent);
}
.cols {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--s6);
}
section {
    display: grid;
    gap: var(--s3);
    align-content: start;
}
.s-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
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
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
}
.fchip {
    font-size: 11px;
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid color-mix(in oklab, var(--fc) 50%, transparent);
    color: var(--text-2);
}
.grow {
    flex: 1;
}
.small {
    font-size: 12.5px;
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
@media (max-width: 900px) {
    .facts,
    .cols {
        grid-template-columns: 1fr 1fr;
    }
}
</style>
