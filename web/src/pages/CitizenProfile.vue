<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import CitizenRecord from '../components/CitizenRecord.vue';
import Icon from '../components/Icon.vue';
import { get } from '../lib/api';
import { session } from '../lib/session';

const route = useRoute();
const data = ref<any>(null);
const error = ref('');
const docs = ref<any[]>([]);
const REL: Record<string, string> = { targets: 'Betrifft', mentioned: 'Erwähnt', caused: 'Verursacht' };

async function load() {
    try {
        data.value = await get(`/api/citizens/${encodeURIComponent(String(route.params.id))}`);
        if (session.me?.perms.includes('documents.view')) docs.value = await get(`/api/citizens/${encodeURIComponent(String(route.params.id))}/documents`);
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(load);

const c = computed(() => data.value?.citizen);
const age = computed(() => {
    const d = c.value?.dateofbirth ? new Date(c.value.dateofbirth) : null;
    if (!d || isNaN(d.getTime())) return null;
    return Math.floor((Date.now() - d.getTime()) / (365.25 * 86400000));
});
const dob = computed(() => {
    const d = c.value?.dateofbirth ? new Date(c.value.dateofbirth) : null;
    return d && !isNaN(d.getTime()) ? d.toLocaleDateString('de-DE') : (c.value?.dateofbirth ?? '–');
});
const pinned = computed(() => session.prefs.pinned.some((p) => p.to === route.fullPath));
function togglePin() {
    if (pinned.value) session.prefs.pinned = session.prefs.pinned.filter((p) => p.to !== route.fullPath);
    else session.prefs.pinned = [...session.prefs.pinned, { label: `${c.value.firstname} ${c.value.lastname}`, to: route.fullPath }].slice(-12);
}
function copy(t: string) {
    navigator.clipboard?.writeText(t);
}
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
                        <span v-if="data.online" class="chip ok"><span class="dot ok" /> Im Spiel</span>
                        <span v-if="data.props.wanted" class="chip bad">Fahndung</span>
                        <span v-for="l in data.labels" :key="l.id" class="chip" :style="{ borderColor: l.color, color: l.color }">{{ l.name }}</span>
                    </div>
                    <dl class="idgrid">
                        <div><dt>Geburtsdatum</dt><dd>{{ dob }}<span v-if="age != null" class="faint"> ({{ age }} Jahre)</span></dd></div>
                        <div><dt>Geschlecht</dt><dd>{{ c.sex === 'm' ? 'männlich' : c.sex === 'f' ? 'weiblich' : '–' }}</dd></div>
                        <div><dt>Größe</dt><dd>{{ c.height ? `${c.height} cm` : '–' }}</dd></div>
                        <div><dt>Telefon</dt><dd>{{ c.phone ?? '–' }}</dd></div>
                        <div><dt>Beruf</dt><dd>{{ c.job }}<span class="faint"> (Stufe {{ c.jobGrade }})</span></dd></div>
                        <div>
                            <dt>Kennung</dt>
                            <dd class="ident" :title="c.identifier" @click="copy(c.identifier)">{{ c.identifier }}</dd>
                        </div>
                    </dl>
                </div>
                <div class="idactions">
                    <router-link
                        v-if="session.me?.perms.includes('documents.create')"
                        :to="{ path: '/documents', query: { new: '1', citizen: c.identifier, citizenName: `${c.firstname} ${c.lastname}` } }"
                        class="btn primary sm"
                        >Neues Dokument</router-link
                    >
                    <button class="btn sm" @click="togglePin"><Icon name="pin" :size="14" /> {{ pinned ? 'Nicht mehr anheften' : 'Anheften' }}</button>
                </div>
            </header>

            <CitizenRecord :identifier="c.identifier" :data="data" @reload="load" />

            <div class="sections">
                <section>
                    <div class="s-head">
                        <h2>Lizenzen</h2>
                        <span class="faint small">{{ data.licenses.length }}</span>
                    </div>
                    <ul class="lic">
                        <li v-for="l in data.licenses" :key="l.type"><Icon name="check" :size="14" />{{ l.label }}</li>
                    </ul>
                    <p v-if="!data.licenses.length" class="empty">Keine Lizenzen eingetragen.</p>
                </section>
                <section v-if="session.me?.perms.includes('vehicles.view')">
                    <div class="s-head">
                        <h2>Fahrzeuge</h2>
                        <span class="faint small">{{ data.vehicles.length }}</span>
                    </div>
                    <ul class="veh">
                        <li v-for="v in data.vehicles" :key="v.plate">
                            <router-link :to="`/vehicles/${encodeURIComponent(v.plate)}`"><span class="plate">{{ v.plate }}</span></router-link>
                            <span class="muted">{{ v.type === 'car' ? 'PKW' : (v.type ?? '') }}</span>
                            <span class="faint small">Modell {{ v.model ?? 'unbekannt' }}</span>
                        </li>
                    </ul>
                    <p v-if="!data.vehicles.length" class="empty">Keine Fahrzeuge auf diese Person zugelassen.</p>
                </section>
                <section v-if="session.me?.perms.includes('documents.view')" class="wide">
                    <div class="s-head">
                        <h2>Dokumente</h2>
                        <span class="faint small">{{ docs.length }}</span>
                    </div>
                    <ul class="docs">
                        <li v-for="d in docs" :key="d.id">
                            <router-link :to="`/documents/${d.id}`">
                                <span class="faint">#{{ d.id }}</span>
                                <strong>{{ d.title }}</strong>
                            </router-link>
                            <span v-for="r in d.relations" :key="r" class="relchip">{{ REL[r] ?? r }}</span>
                            <span v-if="d.category" class="faint small">{{ d.category.name }}</span>
                            <span class="grow" />
                            <span class="chip" :class="d.closed ? '' : 'ok'">{{ d.closed ? 'Geschlossen' : 'Offen' }}</span>
                            <span class="faint small">{{ new Date(d.createdAt).toLocaleDateString('de-DE') }}</span>
                        </li>
                    </ul>
                    <p v-if="!docs.length" class="empty">Keine Dokumente mit dieser Person verknüpft.</p>
                </section>
            </div>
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
    margin-bottom: var(--s6);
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
    align-items: center;
    gap: var(--s3);
}
.idtitle h1 {
    font-size: 24px;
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
.ident {
    cursor: copy;
    color: var(--text-2);
    font-weight: 450 !important;
}
.sections {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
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
.wide {
    grid-column: 1 / -1;
}
.docs {
    list-style: none;
    margin: 0;
    padding: 0;
}
.docs li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
    border-bottom: 1px solid var(--line);
    font-size: 13.5px;
}
.docs a {
    display: flex;
    gap: 8px;
    color: var(--text);
    text-decoration: none;
}
.docs a:hover strong {
    color: var(--accent-2);
}
.relchip {
    font-size: 11.5px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--surface-3);
    color: var(--text-2);
}
.grow {
    flex: 1;
}
.lic,
.veh {
    list-style: none;
    margin: 0;
    padding: 0;
}
.lic li {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 40px;
    border-bottom: 1px solid var(--line);
    font-size: 13.5px;
}
.lic li :deep(svg) {
    color: var(--ok);
}
.veh li {
    display: flex;
    align-items: center;
    gap: 14px;
    height: 46px;
    border-bottom: 1px solid var(--line);
    font-size: 13.5px;
}
.empty {
    margin: 0;
    color: var(--text-3);
    font-size: 13px;
}
.small {
    font-size: 12px;
}
.note {
    margin-top: var(--s6);
}
@media (max-width: 900px) {
    .idcard {
        grid-template-columns: 80px 1fr;
    }
    .idactions {
        grid-column: 1 / -1;
    }
    .idgrid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}
</style>
