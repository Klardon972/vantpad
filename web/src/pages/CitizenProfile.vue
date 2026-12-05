<script setup lang="ts">
// Bürgerakte: Ausweis-Kopf mit Schnellaktionen, darunter Reiter für die Unterseiten (siehe pages/citizen/*).
import { computed, provide, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import Icon from '../components/Icon.vue';
import { get } from '../lib/api';
import { CITIZEN_KEY } from '../lib/citizen';
import { ago, dateTime } from '../lib/format';
import { money } from '../lib/laws';
import { can as canPerm, session } from '../lib/session';

const route = useRoute();
const data = ref<any>(null);
const error = ref('');
const copied = ref('');
const id = computed(() => String(route.params.id));
const enc = computed(() => encodeURIComponent(id.value));
const base = computed(() => `/citizens/${enc.value}`);

async function load() {
    try {
        error.value = '';
        data.value = await get(`/api/citizens/${enc.value}`);
    } catch (e: any) {
        error.value = e.message;
    }
}
watch(id, load, { immediate: true });
provide(CITIZEN_KEY, { data, enc, reload: load });

const c = computed(() => data.value?.citizen);
const dob = computed(() => {
    const raw = c.value?.dateofbirth;
    const d = raw && /^\d{4}-\d{2}-\d{2}/.test(raw) ? new Date(raw) : null;
    return d && !isNaN(d.getTime()) ? d.toLocaleDateString('de-DE') : (raw ?? '–');
});
const stbNo = computed(() => (data.value?.num ? `Stb-${data.value.num}` : null));

const pinned = computed(() => session.prefs.pinned.some((p) => p.to === base.value));
function togglePin() {
    if (pinned.value) session.prefs.pinned = session.prefs.pinned.filter((p) => p.to !== base.value);
    else session.prefs.pinned = [...session.prefs.pinned, { label: `${c.value.firstname} ${c.value.lastname}${stbNo.value ? ` (${stbNo.value})` : ''}`, to: base.value }].slice(-12);
}
async function copy(t: string, what: string) {
    try {
        await navigator.clipboard?.writeText(t);
        copied.value = what;
        setTimeout(() => copied.value === what && (copied.value = ''), 1400);
    } catch {
        /* Zwischenablage im Spiel ggf. gesperrt */
    }
}

const fullName = computed(() => (c.value ? `${c.value.firstname} ${c.value.lastname}` : ''));
const can = computed(() => data.value?.can ?? {});
const s = computed(() => data.value?.summary ?? {});
const tabs = computed(() =>
    [
        { to: base.value, label: 'Übersicht', exact: true },
        can.value.vehicles && { to: `${base.value}/vehicles`, label: 'Fahrzeuge', n: s.value.vehicles },
        can.value.documents && { to: `${base.value}/documents`, label: 'Dokumente', n: s.value.documents },
        { to: `${base.value}/record`, label: 'Akte', n: (s.value.notes ?? 0) + (s.value.penalties ?? 0) },
        { to: `${base.value}/history`, label: 'Verlauf' },
    ].filter(Boolean) as { to: string; label: string; n?: number; exact?: boolean }[],
);
</script>

<template>
    <div class="page">
        <router-link to="/citizens" class="btn ghost sm back"><Icon name="back" :size="14" /> Zurück zur Suche</router-link>
        <div v-if="error" class="error-box">{{ error }}</div>
        <template v-if="c">
            <!-- Personalausweis-Optik: die Daten, die Beamte am häufigsten abgleichen, auf einen Blick -->
            <header class="idcard">
                <div class="photo" :class="{ wantedph: data.props.wanted }">
                    <img v-if="data.props.mugshot" :src="data.props.mugshot" alt="" referrerpolicy="no-referrer" />
                    <span v-else>{{ (c.firstname[0] ?? '') + (c.lastname[0] ?? '') }}</span>
                </div>
                <div class="idbody">
                    <div class="idtitle">
                        <h1>{{ c.lastname }}, {{ c.firstname }}</h1>
                        <button v-if="stbNo" class="stb" :title="`Bürgernummer ${stbNo} kopieren`" @click="copy(stbNo, 'stb')">
                            {{ stbNo }}<span class="cp">{{ copied === 'stb' ? 'kopiert' : 'kopieren' }}</span>
                        </button>
                        <span v-if="data.online" class="chip ok"><span class="dot ok" /> Im Spiel</span>
                        <span v-if="data.props.wanted" class="chip bad">Fahndung</span>
                        <span v-if="data.job" class="chip fchip" :style="{ '--fc': data.job.color ?? 'var(--accent)' }">{{ data.job.label }}<template v-if="data.job.rank"> · {{ data.job.rank }}</template></span>
                        <span v-for="l in data.labels" :key="l.id" class="chip" :style="{ borderColor: l.color, color: l.color }">{{ l.name }}</span>
                    </div>
                    <dl class="idgrid">
                        <div><dt>Geburtsdatum</dt><dd>{{ dob }}<span v-if="data.age != null" class="faint"> ({{ data.age }} Jahre)</span></dd></div>
                        <div><dt>Geschlecht</dt><dd>{{ c.sex === 'm' ? 'männlich' : c.sex === 'f' ? 'weiblich' : '–' }}</dd></div>
                        <div><dt>Größe</dt><dd>{{ c.height ? `${c.height} cm` : '–' }}</dd></div>
                        <div>
                            <dt>Telefon</dt>
                            <dd>
                                <span v-if="c.phone" class="copyable" title="Nummer kopieren" @click="copy(c.phone, 'phone')">{{ c.phone }}</span>
                                <template v-else>–</template>
                                <span v-if="copied === 'phone'" class="faint"> kopiert</span>
                            </dd>
                        </div>
                        <div>
                            <dt>Beruf</dt>
                            <dd :title="`${c.job} · Stufe ${c.jobGrade}`">{{ data.job?.label ?? c.job }}<span class="faint"> ({{ data.job?.rank ?? `Stufe ${c.jobGrade}` }})</span></dd>
                        </div>
                        <div>
                            <dt>Kennung</dt>
                            <dd class="ident copyable" :title="c.identifier" @click="copy(c.identifier, 'ident')">{{ copied === 'ident' ? 'kopiert' : c.identifier }}</dd>
                        </div>
                    </dl>
                </div>
                <div class="idactions">
                    <router-link
                        v-if="can.createDocument"
                        :to="{ path: '/documents', query: { new: '1', citizen: c.identifier, citizenName: fullName } }"
                        class="btn primary sm"
                        ><Icon name="plus" :size="14" /> Dokument</router-link
                    >
                    <router-link v-if="can.penalties" :to="{ path: '/laws/calculator', query: { citizen: c.identifier, citizenName: fullName } }" class="btn sm"
                        ><Icon name="laws" :size="14" /> Strafe berechnen</router-link
                    >
                    <router-link v-if="can.wanted && !data.props.wanted" :to="{ path: base, query: { form: 'wanted' } }" class="btn sm"><Icon name="bolt" :size="14" /> Fahndung</router-link>
                    <router-link v-if="canPerm('patients.view')" :to="`/patients/${encodeURIComponent(c.identifier)}`" class="btn sm"
                        ><Icon name="patients" :size="14" /> Patientenakte</router-link
                    >
                    <button class="btn sm ghost" @click="togglePin"><Icon name="pin" :size="14" /> {{ pinned ? 'Lösen' : 'Anheften' }}</button>
                </div>
            </header>

            <!-- Fahndungsbanner: auf jeder Unterseite sichtbar -->
            <div v-if="data.props.wanted" class="wanted">
                <span class="wtag">Zur Fahndung ausgeschrieben</span>
                <strong>{{ data.props.wantedReason }}</strong>
                <span class="faint">seit {{ dateTime(data.props.wantedAt) }} · {{ data.props.wantedBy }}<template v-if="data.props.wantedUntil"> · läuft ab {{ ago(data.props.wantedUntil) }}</template></span>
            </div>

            <!-- Kurzüberblick: offene Beträge und Zähler -->
            <div class="stats">
                <div v-if="can.penalties"><span>Bußgelder gesamt</span><b :class="{ warn: s.finesTotal > 0 }">{{ money(s.finesTotal ?? 0) }}</b></div>
                <div v-if="can.penalties"><span>Haft gesamt</span><b>{{ s.jailTotal ?? 0 }} HE</b></div>
                <div><span>Verkehrspunkte</span><b :class="{ warn: data.props.trafficPoints >= 5, bad: data.props.trafficPoints >= 8 }">{{ data.props.trafficPoints }}</b></div>
                <div v-if="can.documents"><span>Dokumente</span><b>{{ s.documents ?? 0 }}</b><small v-if="s.lastDocumentAt" class="faint">zuletzt {{ ago(s.lastDocumentAt) }}</small></div>
                <div><span>Vermerke</span><b>{{ s.notes ?? 0 }}</b></div>
                <div v-if="can.vehicles"><span>Fahrzeuge</span><b>{{ s.vehicles ?? 0 }}</b></div>
            </div>

            <nav class="ctabs" aria-label="Bereiche der Akte">
                <router-link v-for="t in tabs" :key="t.to" :to="t.to" class="ctab" :class="{ on: t.exact ? route.path === t.to : route.path.startsWith(t.to) }">
                    {{ t.label }}<span v-if="t.n" class="n">{{ t.n }}</span>
                </router-link>
            </nav>

            <router-view />
        </template>
    </div>
</template>

<style scoped>
.page {
    max-width: 1080px;
}
.back {
    margin-bottom: var(--s4);
}
.idcard {
    display: grid;
    grid-template-columns: 112px 1fr auto;
    gap: var(--s5);
    padding: var(--s5);
    border-radius: var(--r-lg);
    background:
        repeating-linear-gradient(135deg, transparent 0 14px, color-mix(in oklab, var(--accent) 3%, transparent) 14px 15px),
        linear-gradient(135deg, color-mix(in oklab, var(--accent) 10%, var(--surface)), var(--surface) 55%);
    border: 1px solid var(--line-strong);
    box-shadow: var(--shadow);
    margin-bottom: var(--s4);
}
.photo img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    border-radius: inherit;
}
.wantedph {
    outline: 2px solid var(--bad);
    outline-offset: 2px;
}
.photo {
    width: 112px;
    height: 136px;
    border-radius: var(--r);
    display: grid;
    place-items: center;
    background: linear-gradient(180deg, var(--surface-3), var(--surface-2));
    border: 1px solid var(--line-strong);
    font: 600 30px var(--display);
    color: var(--text-2);
}
.idbody {
    display: grid;
    gap: var(--s4);
    align-content: start;
    min-width: 0;
}
.idtitle {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px var(--s3);
}
.idtitle h1 {
    font-size: 24px;
}
.stb {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    height: 26px;
    padding: 0 10px;
    border-radius: 6px;
    border: 1px dashed var(--line-strong);
    background: var(--surface-2);
    color: var(--text);
    font: 650 13px var(--font);
    font-variant-numeric: tabular-nums;
    cursor: copy;
}
.stb .cp {
    font-size: 11px;
    font-weight: 500;
    color: var(--text-3);
}
.stb:hover {
    border-color: var(--accent-line);
}
.fchip {
    border-color: color-mix(in oklab, var(--fc) 55%, transparent);
    background: color-mix(in oklab, var(--fc) 14%, transparent);
}
.idgrid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 14px 24px;
    margin: 0;
}
.idgrid dt {
    font-size: 12px;
    color: var(--text-3);
    font-weight: 550;
}
.idgrid dd {
    margin: 2px 0 0;
    font-size: 14px;
    font-weight: 550;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.copyable {
    cursor: copy;
}
.ident {
    color: var(--text-2);
    font-weight: 450 !important;
}
.idactions {
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: stretch;
}
.wanted {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 12px;
    padding: 12px 16px;
    margin-bottom: var(--s4);
    border-radius: var(--r);
    border: 1px solid color-mix(in oklab, var(--bad) 50%, transparent);
    background: repeating-linear-gradient(135deg, color-mix(in oklab, var(--bad) 14%, var(--surface)) 0 12px, color-mix(in oklab, var(--bad) 9%, var(--surface)) 12px 24px);
    font-size: 13.5px;
}
.wtag {
    font: 600 11.5px var(--font);
    color: var(--bad);
    letter-spacing: 0.02em;
}
.stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(108px, 1fr));
    gap: 1px;
    border-radius: var(--r);
    overflow: hidden;
    border: 1px solid var(--line);
    background: var(--line);
    margin-bottom: var(--s4);
}
.stats > div {
    display: grid;
    gap: 2px;
    padding: 10px 14px;
    background: var(--surface);
}
.stats span {
    font-size: 12px;
    color: var(--text-3);
    font-weight: 550;
}
.stats b {
    font: 500 18px var(--display);
}
.stats b.warn {
    color: var(--warn);
}
.stats b.bad {
    color: var(--bad);
}
.stats small {
    font-size: 11.5px;
}
.ctabs {
    display: flex;
    gap: 2px;
    border-bottom: 1px solid var(--line-strong);
    margin-bottom: var(--s5);
    overflow-x: auto;
}
.ctab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 10px 14px;
    margin-bottom: -1px;
    border-bottom: 2px solid transparent;
    color: var(--text-2);
    text-decoration: none;
    font: 550 13.5px var(--font);
    white-space: nowrap;
}
.ctab:hover {
    color: var(--text);
}
.ctab.on {
    color: var(--text);
    border-bottom-color: var(--accent);
}
.ctab .n {
    min-width: 20px;
    height: 18px;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--surface-3);
    color: var(--text-2);
    font-size: 11px;
    display: inline-grid;
    place-items: center;
}
@media (max-width: 1100px) {
    .idcard {
        grid-template-columns: 96px 1fr;
    }
    .photo {
        width: 96px;
        height: 118px;
    }
    .idactions {
        grid-column: 1 / -1;
        flex-direction: row;
        flex-wrap: wrap;
    }
}
@media (max-width: 900px) {
    .idgrid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}
</style>
