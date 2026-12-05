<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { del, get, post, put } from '../lib/api';
import { ask } from '../lib/dialog';
import { dateTime } from '../lib/format';
import { BLOOD, SEVERITY, TRANSPORT, localInput } from '../lib/patients';
import { can, session } from '../lib/session';
import PhoneLink from '../components/PhoneLink.vue';

const route = useRoute();
const id = computed(() => String(route.params.identifier));
const data = ref<any>(null);
const error = ref('');
const busy = ref(false);

async function load() {
    try {
        error.value = '';
        data.value = await get(`/api/patients/${encodeURIComponent(id.value)}`);
        Object.assign(info, { ...data.value.info, bloodType: data.value.bloodType ?? '' });
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(load);
watch(id, load);

// Dauerhafte Angaben
const editInfo = ref(false);
const info = reactive({ allergies: '', conditions: '', medication: '', emergencyContact: '', bloodType: '' as string });
async function saveInfo() {
    busy.value = true;
    try {
        await put(`/api/patients/${encodeURIComponent(id.value)}/info`, { ...info, bloodType: info.bloodType || null });
        editInfo.value = false;
        await load();
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = false;
    }
}

// Behandlung
const form = ref<any>(null);
function newTreatment() {
    form.value = { id: null, treatedAt: localInput(), reason: '', location: '', postal: '', findings: '', measures: '', medication: '', severity: 'minor', transport: 'none' };
}
function editTreatment(t: any) {
    form.value = { ...t, treatedAt: localInput(new Date(t.treatedAt)), location: t.location ?? '', postal: t.postal ?? '', findings: t.findings ?? '', measures: t.measures ?? '', medication: t.medication ?? '' };
}
async function saveTreatment() {
    const f = form.value;
    busy.value = true;
    try {
        const body = { ...f, treatedAt: new Date(f.treatedAt).toISOString() };
        if (f.id) await put(`/api/patients/treatments/${f.id}`, body);
        else await post(`/api/patients/${encodeURIComponent(id.value)}/treatments`, body);
        form.value = null;
        await load();
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = false;
    }
}
async function removeTreatment(t: any) {
    if (!(await ask(`Behandlung „${t.reason}“ vom ${dateTime(t.treatedAt)} löschen?`))) return;
    try {
        await del(`/api/patients/treatments/${t.id}`);
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}
const me = computed(() => session.me?.citizen?.identifier ?? `account:${session.me?.account.id}`);
const canChange = (t: any) => data.value?.canEdit && (t.staffKey === me.value || data.value?.canConfidential);

// Vertrauliche Vermerke
const note = ref('');
async function addNote() {
    if (!note.value.trim()) return;
    try {
        await post(`/api/patients/${encodeURIComponent(id.value)}/notes`, { content: note.value });
        note.value = '';
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}
async function removeNote(n: any) {
    if (!(await ask('Vertraulichen Vermerk löschen?'))) return;
    await del(`/api/patients/notes/${n.id}`);
    await load();
}

const docLink = computed(() => {
    const c = data.value?.citizen;
    if (!c) return '';
    return `/documents?new=1&citizen=${encodeURIComponent(c.identifier)}&citizenName=${encodeURIComponent(c.name)}`;
});
const open = ref<number | null>(null);
</script>

<template>
    <div class="page">
        <div v-if="error" class="error-box">{{ error }}</div>
        <template v-if="data">
            <header class="top">
                <div class="who">
                    <h1>{{ data.citizen.name }}</h1>
                    <p class="muted">
                        {{ [data.citizen.number, data.citizen.dateofbirth, data.citizen.sex === 'm' ? 'männlich' : data.citizen.sex === 'f' ? 'weiblich' : null, data.citizen.height ? `${data.citizen.height} cm` : null].filter(Boolean).join(' · ') }}
                    </p>
                </div>
                <div class="actions">
                    <RouterLink v-if="session.me?.modules.includes('citizens') && can('citizens.view')" class="btn ghost sm" :to="`/citizens/${encodeURIComponent(data.citizen.identifier)}`">Bürgerakte</RouterLink>
                    <RouterLink v-if="can('documents.create')" class="btn sm" :to="docLink">Attest / Bericht</RouterLink>
                    <button v-if="data.canEdit" class="btn primary sm" @click="newTreatment">Behandlung eintragen</button>
                </div>
            </header>

            <section class="facts panel">
                <div class="blood">
                    <span class="label">Blutgruppe</span>
                    <strong class="display">{{ data.bloodType ?? '–' }}</strong>
                </div>
                <template v-if="!editInfo">
                    <div class="fact">
                        <span class="label">Allergien</span>
                        <p :class="{ alert: data.info.allergies }">{{ data.info.allergies || 'Keine bekannt' }}</p>
                    </div>
                    <div class="fact">
                        <span class="label">Vorerkrankungen</span>
                        <p>{{ data.info.conditions || 'Keine bekannt' }}</p>
                    </div>
                    <div class="fact">
                        <span class="label">Dauermedikation</span>
                        <p>{{ data.info.medication || '–' }}</p>
                    </div>
                    <div class="fact">
                        <span class="label">Notfallkontakt</span>
                        <p v-if="data.info.emergencyContact">{{ data.info.emergencyContact }}</p>
                        <p v-else><PhoneLink :number="data.citizen.phone" /></p>
                    </div>
                    <div class="fact-foot">
                        <span v-if="data.info.updatedBy" class="faint small">Zuletzt geändert von {{ data.info.updatedBy }}, {{ dateTime(data.info.updatedAt) }}</span>
                        <button v-if="data.canEdit" class="btn ghost sm" @click="editInfo = true">Angaben bearbeiten</button>
                    </div>
                </template>
                <form v-else class="info-form" @submit.prevent="saveInfo">
                    <label class="field">
                        <span>Blutgruppe</span>
                        <select v-model="info.bloodType" class="input">
                            <option value="">unbekannt</option>
                            <option v-for="b in BLOOD" :key="b" :value="b">{{ b }}</option>
                        </select>
                    </label>
                    <label class="field"><span>Allergien</span><textarea v-model="info.allergies" class="input" rows="2" maxlength="2000" /></label>
                    <label class="field"><span>Vorerkrankungen</span><textarea v-model="info.conditions" class="input" rows="2" maxlength="2000" /></label>
                    <label class="field"><span>Dauermedikation</span><textarea v-model="info.medication" class="input" rows="2" maxlength="2000" /></label>
                    <label class="field"><span>Notfallkontakt</span><input v-model="info.emergencyContact" class="input" maxlength="255" /></label>
                    <div class="row-end">
                        <button type="button" class="btn ghost" @click="editInfo = false">Abbrechen</button>
                        <button class="btn primary" :disabled="busy">Speichern</button>
                    </div>
                </form>
            </section>

            <form v-if="form" class="panel tform" @submit.prevent="saveTreatment">
                <h2>{{ form.id ? 'Behandlung bearbeiten' : 'Neue Behandlung' }}</h2>
                <div class="grid">
                    <label class="field wide"><span>Anlass / Diagnose</span><input v-model="form.reason" class="input" required minlength="2" maxlength="255" placeholder="z. B. Verkehrsunfall, Schussverletzung" /></label>
                    <label class="field"><span>Zeitpunkt</span><input v-model="form.treatedAt" type="datetime-local" class="input" required /></label>
                    <label class="field"><span>Ort</span><input v-model="form.location" class="input" maxlength="120" placeholder="Straße / Gebäude" /></label>
                    <label class="field"><span>PLZ</span><input v-model="form.postal" class="input" maxlength="10" /></label>
                    <label class="field">
                        <span>Schwere</span>
                        <select v-model="form.severity" class="input">
                            <option v-for="(s, k) in SEVERITY" :key="k" :value="k">{{ s.label }}</option>
                        </select>
                    </label>
                    <label class="field">
                        <span>Transport</span>
                        <select v-model="form.transport" class="input">
                            <option v-for="(s, k) in TRANSPORT" :key="k" :value="k">{{ s.label }}</option>
                        </select>
                    </label>
                    <label class="field wide"><span>Befund</span><textarea v-model="form.findings" class="input" rows="3" maxlength="5000" /></label>
                    <label class="field wide"><span>Maßnahmen</span><textarea v-model="form.measures" class="input" rows="3" maxlength="5000" /></label>
                    <label class="field wide"><span>Medikamente</span><textarea v-model="form.medication" class="input" rows="2" maxlength="2000" placeholder="Wirkstoff, Dosis, Uhrzeit" /></label>
                </div>
                <p class="faint small">Behandelnd: {{ form.id ? form.staffName : session.me?.citizen ? `${session.me.citizen.firstname} ${session.me.citizen.lastname}` : session.me?.account.username }}</p>
                <div class="row-end">
                    <button type="button" class="btn ghost" @click="form = null">Abbrechen</button>
                    <button class="btn primary" :disabled="busy">Speichern</button>
                </div>
            </form>

            <section class="block">
                <h2>Behandlungen <span class="faint">{{ data.treatments.length }}</span></h2>
                <ul v-if="data.treatments.length" class="tlist">
                    <li v-for="t in data.treatments" :key="t.id" class="treat" :class="{ open: open === t.id }">
                        <button class="thead" @click="open = open === t.id ? null : t.id">
                            <span class="sev" :class="SEVERITY[t.severity]?.cls" />
                            <span class="tmain">
                                <strong>{{ t.reason }}</strong>
                                <span class="faint small">{{ dateTime(t.treatedAt) }} · {{ t.staffName }} · {{ t.factionLabel }}</span>
                            </span>
                            <span v-if="t.transport !== 'none'" class="chip" :class="TRANSPORT[t.transport]?.cls">{{ TRANSPORT[t.transport]?.label }}</span>
                        </button>
                        <div v-if="open === t.id" class="tbody">
                            <dl>
                                <template v-if="t.location || t.postal">
                                    <dt>Ort</dt>
                                    <dd>{{ [t.location, t.postal ? `PLZ ${t.postal}` : null].filter(Boolean).join(', ') }}</dd>
                                </template>
                                <dt>Schwere</dt>
                                <dd>{{ SEVERITY[t.severity]?.label }}</dd>
                                <template v-if="t.findings">
                                    <dt>Befund</dt>
                                    <dd>{{ t.findings }}</dd>
                                </template>
                                <template v-if="t.measures">
                                    <dt>Maßnahmen</dt>
                                    <dd>{{ t.measures }}</dd>
                                </template>
                                <template v-if="t.medication">
                                    <dt>Medikamente</dt>
                                    <dd>{{ t.medication }}</dd>
                                </template>
                            </dl>
                            <div v-if="canChange(t)" class="row-end">
                                <button class="btn ghost sm danger" @click="removeTreatment(t)">Löschen</button>
                                <button class="btn sm" @click="editTreatment(t)">Bearbeiten</button>
                            </div>
                        </div>
                    </li>
                </ul>
                <p v-else class="faint">Noch keine Behandlung eingetragen.</p>
            </section>

            <section v-if="data.notes" class="block conf">
                <h2>Vertrauliche Vermerke <span class="chip bad">nur Leitung</span></h2>
                <form class="note-form" @submit.prevent="addNote">
                    <textarea v-model="note" class="input" rows="2" maxlength="5000" placeholder="Nur für berechtigte Mitglieder deiner Fraktion sichtbar" />
                    <button class="btn sm" :disabled="!note.trim()">Vermerk speichern</button>
                </form>
                <ul class="notes">
                    <li v-for="n in data.notes" :key="n.id" class="note">
                        <p>{{ n.content }}</p>
                        <div class="note-foot">
                            <span class="faint small">{{ n.authorName }} · {{ dateTime(n.createdAt) }}</span>
                            <button class="btn ghost sm danger" @click="removeNote(n)">Löschen</button>
                        </div>
                    </li>
                </ul>
                <p v-if="!data.notes.length" class="faint">Keine Vermerke.</p>
            </section>
        </template>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 960px;
}
.top {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--s3);
    margin-bottom: var(--s5);
}
.top h1 {
    margin: 0 0 4px;
    font-size: 22px;
}
.top p {
    margin: 0;
}
.actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
}
.facts {
    display: grid;
    grid-template-columns: 120px repeat(2, minmax(0, 1fr));
    gap: var(--s4);
    padding: var(--s4);
    margin-bottom: var(--s5);
}
.blood {
    grid-row: span 2;
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 6px;
    border-radius: var(--r);
    background: color-mix(in oklab, var(--bad) 10%, var(--surface-2));
    padding: var(--s3);
}
.blood strong {
    font-size: 30px;
    color: var(--bad);
}
.fact p {
    margin: 4px 0 0;
    white-space: pre-line;
}
.fact p.alert {
    color: var(--bad);
    font-weight: 600;
}
.fact-foot {
    grid-column: 1 / -1;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--s3);
}
.info-form {
    grid-column: 2 / -1;
    display: grid;
    gap: var(--s3);
}
.small {
    font-size: 12px;
}
.row-end {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    flex-wrap: wrap;
}
.tform {
    padding: var(--s4);
    margin-bottom: var(--s5);
    display: grid;
    gap: var(--s3);
}
.tform h2 {
    margin: 0;
}
.grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--s3);
}
.grid .wide {
    grid-column: 1 / -1;
}
.block {
    margin-bottom: var(--s6);
}
h2 {
    margin: 0 0 var(--s3);
    display: flex;
    align-items: center;
    gap: 8px;
}
.tlist,
.notes {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
}
.treat {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--r);
    overflow: hidden;
}
.treat.open {
    border-color: var(--accent-line);
}
.thead {
    all: unset;
    box-sizing: border-box;
    width: 100%;
    display: flex;
    align-items: center;
    gap: var(--s3);
    padding: 10px 14px;
    cursor: pointer;
}
.thead:hover {
    background: var(--surface-2);
}
.tmain {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 2px;
}
.sev {
    width: 4px;
    align-self: stretch;
    border-radius: 4px;
    background: var(--text-3);
    flex: none;
}
.sev.ok {
    background: var(--ok);
}
.sev.warn {
    background: var(--warn);
}
.sev.bad,
.sev.crit {
    background: var(--bad);
}
.tbody {
    padding: 0 14px 12px 30px;
}
dl {
    display: grid;
    grid-template-columns: 110px 1fr;
    gap: 6px var(--s3);
    margin: 0 0 var(--s3);
}
dt {
    color: var(--text-3);
    font-size: 12.5px;
}
dd {
    margin: 0;
    white-space: pre-line;
}
.conf {
    border-top: 1px dashed color-mix(in oklab, var(--bad) 40%, transparent);
    padding-top: var(--s4);
}
.note-form {
    display: grid;
    gap: 8px;
    justify-items: end;
    margin-bottom: var(--s3);
}
.note {
    padding: 10px 14px;
    background: color-mix(in oklab, var(--bad) 5%, var(--surface));
    border: 1px solid var(--line);
    border-radius: var(--r);
}
.note p {
    margin: 0 0 6px;
    white-space: pre-line;
}
.note-foot {
    display: flex;
    justify-content: space-between;
    align-items: center;
}
@media (max-width: 760px) {
    .page {
        padding: var(--s4) var(--s3) var(--s6);
    }
    .facts {
        grid-template-columns: 1fr;
    }
    .blood {
        grid-row: auto;
        grid-auto-flow: column;
        justify-content: start;
        align-items: center;
    }
    .blood strong {
        font-size: 22px;
    }
    .info-form {
        grid-column: auto;
    }
    .grid {
        grid-template-columns: 1fr 1fr;
    }
    .tbody {
        padding-left: 14px;
    }
    dl {
        grid-template-columns: 1fr;
    }
}
</style>
