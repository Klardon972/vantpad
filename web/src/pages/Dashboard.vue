<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import Icon from '../components/Icon.vue';
import RankBadge from '../components/RankBadge.vue';
import { get, post } from '../lib/api';
import { ago, describeAction } from '../lib/format';
import { DEFAULT_WIDGETS, session } from '../lib/session';

const data = ref<any>(null);
const editing = ref(false);
let timer: number | undefined;

async function load() {
    data.value = await get('/api/dashboard').catch(() => data.value);
}
onMounted(() => {
    load();
    timer = window.setInterval(load, 15000);
});
onUnmounted(() => clearInterval(timer));

const firstName = computed(() => session.me?.citizen?.firstname ?? session.me?.account.username ?? '');
const greeting = computed(() => {
    const h = new Date().getHours();
    return h < 5 ? 'Gute Nacht' : h < 11 ? 'Guten Morgen' : h < 18 ? 'Guten Tag' : 'Guten Abend';
});

const WIDGETS: Record<string, { label: string; show: () => boolean }> = {
    me: { label: 'Lage der Fraktion', show: () => !!data.value?.faction },
    faction: { label: 'Wer ist im Dienst', show: () => (data.value?.faction?.roster?.length ?? 0) > 0 || !!data.value?.faction },
    proposals: { label: 'Zur Bestätigung', show: () => (data.value?.proposals?.length ?? 0) > 0 },
    staff: { label: 'Personalbewegungen', show: () => (data.value?.staffChanges?.length ?? 0) > 0 },
    automation: { label: 'Automatische Änderungen', show: () => !!session.me?.account.superadmin },
};
const on = (id: string) => session.prefs.widgets.includes(id) && WIDGETS[id]?.show();

function toggleWidget(id: string) {
    const w = session.prefs.widgets;
    session.prefs.widgets = w.includes(id) ? w.filter((x) => x !== id) : [...w, id];
}

async function decide(id: number, accept: boolean) {
    await post(`/api/proposals/${id}`, { accept });
    await load();
}

const kindText: Record<string, string> = { hired: 'eingestellt', left: 'ausgetreten', promoted: 'befördert', demoted: 'zurückgestuft' };
const kindIcon: Record<string, string> = { hired: 'plus', left: 'x', promoted: 'chevron', demoted: 'chevron' };

// Dienststärke als Balken: Anteil im Dienst / online / offline
const strength = computed(() => {
    const f = data.value?.faction;
    if (!f || !f.members) return { duty: 0, online: 0 };
    return { duty: (f.onDuty / f.members) * 100, online: ((f.online - f.onDuty) / f.members) * 100 };
});
</script>

<template>
    <div class="page dash">
        <section class="hello">
            <div class="hello-text">
                <h1>{{ greeting }}, {{ firstName }}</h1>
                <p class="muted">
                    <template v-if="data?.server.connected">{{ data.server.name ?? 'Spielserver' }} ist verbunden, {{ data.server.players }} {{ data.server.players === 1 ? 'Person' : 'Personen' }} im Spiel.</template>
                    <template v-else-if="data">Der Spielserver meldet sich gerade nicht. Live-Daten fehlen, alles andere funktioniert.</template>
                </p>
            </div>
            <button class="btn ghost sm" @click="editing = !editing"><Icon name="settings" :size="15" /> {{ editing ? 'Fertig' : 'Startseite anpassen' }}</button>
        </section>

        <div v-if="editing" class="editor">
            <label v-for="id in DEFAULT_WIDGETS" :key="id" class="wtoggle">
                <input type="checkbox" class="switch" :checked="session.prefs.widgets.includes(id)" @change="toggleWidget(id)" />
                {{ WIDGETS[id]?.label }}
            </label>
        </div>

        <div v-if="!data" class="faint">Lade Lage…</div>
        <template v-else>
            <!-- Lage der Fraktion: das eine große Element der Startseite -->
            <section v-if="on('me')" class="situation" :style="{ '--fc': data.faction.color }">
                <div class="sit-head">
                    <div>
                        <div class="sit-faction">{{ data.faction.label }}</div>
                        <div class="faint small">{{ data.faction.members }} Mitglieder</div>
                    </div>
                    <router-link v-if="session.me?.perms.includes('staff.view')" to="/staff" class="btn sm">Personal öffnen</router-link>
                </div>
                <div class="sit-numbers">
                    <div class="num duty">
                        <span class="n display">{{ data.faction.onDuty }}</span>
                        <span>im Dienst</span>
                    </div>
                    <div class="num">
                        <span class="n display">{{ data.faction.online - data.faction.onDuty }}</span>
                        <span>online, außer Dienst</span>
                    </div>
                    <div class="num">
                        <span class="n display">{{ data.faction.members - data.faction.online }}</span>
                        <span>nicht im Spiel</span>
                    </div>
                </div>
                <div class="strength" :title="`${data.faction.onDuty} von ${data.faction.members} im Dienst`">
                    <div class="s-duty" :style="{ width: strength.duty + '%' }" />
                    <div class="s-online" :style="{ width: strength.online + '%' }" />
                </div>
                <div class="me-line">
                    <span class="dot" :class="data.me.onDuty ? 'ok' : data.me.online ? 'warn' : ''" />
                    <span>Du bist {{ data.me.onDuty ? 'im Dienst' : data.me.online ? 'im Spiel, aber außer Dienst' : 'gerade nicht im Spiel' }}</span>
                    <template v-if="data.me.rank"><span class="faint">als</span> {{ data.me.rank.label }}</template>
                </div>
            </section>

            <div class="cols">
                <div class="col">
                    <section v-if="on('proposals')" class="block attention">
                        <div class="b-head">
                            <h2>Wartet auf deine Bestätigung</h2>
                            <router-link to="/automation" class="btn ghost sm">Alle {{ data.proposals.length }}</router-link>
                        </div>
                        <ul class="rows">
                            <li v-for="p in data.proposals.slice(0, 5)" :key="p.id">
                                <span class="mark-ember" />
                                <span class="grow">{{ p.title }}</span>
                                <button class="btn ghost sm" @click="decide(p.id, false)">Ablehnen</button>
                                <button class="btn primary sm" @click="decide(p.id, true)">Übernehmen</button>
                            </li>
                        </ul>
                    </section>

                    <section v-if="on('faction')" class="block">
                        <div class="b-head">
                            <h2>Gerade im Spiel</h2>
                            <span class="faint small">aktualisiert alle 15 Sekunden</span>
                        </div>
                        <ul v-if="data.faction?.roster?.length" class="roster">
                            <li v-for="r in data.faction.roster" :key="r.identifier">
                                <RankBadge :grade="r.grade" :max="data.faction.maxGrade" :color="data.faction.color" :size="16" />
                                <router-link :to="`/citizens/${encodeURIComponent(r.identifier)}`" class="grow name">{{ r.name }}</router-link>
                                <span class="muted rank">{{ r.rank }}</span>
                                <span class="state" :class="{ duty: r.onDuty }"><span class="dot" :class="r.onDuty ? 'ok' : 'warn'" />{{ r.onDuty ? (r.inVehicle ? 'Im Dienst, im Fahrzeug' : 'Im Dienst') : 'Außer Dienst' }}</span>
                            </li>
                        </ul>
                        <p v-else class="empty">Aus deiner Fraktion ist gerade niemand im Spiel.</p>
                    </section>
                </div>

                <div class="col side">
                    <section v-if="on('staff')" class="block">
                        <div class="b-head"><h2>Personalbewegungen</h2></div>
                        <ol class="timeline">
                            <li v-for="(c, i) in data.staffChanges" :key="i" :class="c.kind">
                                <span class="t-icon"><Icon :name="kindIcon[c.kind] ?? 'plus'" :size="12" /></span>
                                <div>
                                    <div>
                                        <strong>{{ c.name }}</strong> {{ kindText[c.kind] ?? c.kind }}
                                    </div>
                                    <div class="faint small">
                                        <template v-if="c.kind === 'promoted' || c.kind === 'demoted'">Stufe {{ c.oldGrade }} auf {{ c.newGrade }}, </template>{{ ago(c.at) }}
                                    </div>
                                </div>
                            </li>
                        </ol>
                    </section>

                    <section v-if="on('automation')" class="block">
                        <div class="b-head">
                            <h2>Von VantPad erledigt</h2>
                            <router-link to="/automation" class="btn ghost sm">Protokoll</router-link>
                        </div>
                        <ol class="timeline auto">
                            <li v-for="a in data.automation" :key="a.id">
                                <span class="t-icon"><Icon name="bolt" :size="12" /></span>
                                <div>
                                    <div>{{ describeAction(a.action, a.data) }}</div>
                                    <div class="faint small">{{ ago(a.at) }}</div>
                                </div>
                            </li>
                        </ol>
                        <p v-if="!data.automation.length" class="empty">Noch keine automatischen Änderungen.</p>
                    </section>
                </div>
            </div>
        </template>
    </div>
</template>

<style scoped>
.dash {
    display: grid;
    gap: var(--s5);
    align-content: start;
}
.hello {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: var(--s4);
}
.hello h1 {
    font-size: 26px;
}
.hello p {
    margin: 6px 0 0;
    font-size: 14px;
}
.editor {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2) var(--s5);
    padding: var(--s3) var(--s4);
    border-radius: var(--r);
    background: var(--surface);
    border: 1px solid var(--line);
}
.wtoggle {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 13px;
    cursor: pointer;
}
.small {
    font-size: 12px;
}

/* Lage */
.situation {
    --fc: var(--accent);
    position: relative;
    display: grid;
    gap: var(--s4);
    padding: var(--s5) var(--s6) var(--s4);
    border-radius: var(--r-lg);
    background:
        radial-gradient(600px 200px at 0% 0%, color-mix(in oklab, var(--fc) 18%, transparent), transparent 70%),
        var(--surface);
    border: 1px solid color-mix(in oklab, var(--fc) 20%, var(--line));
    box-shadow: var(--shadow);
    overflow: hidden;
}
.situation::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 4px;
    background: var(--fc);
}
.sit-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
}
.sit-faction {
    font: 600 17px var(--display);
}
.sit-numbers {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--s5);
}
.num {
    display: grid;
    gap: 2px;
    font-size: 13px;
    color: var(--text-2);
}
.num .n {
    font-size: 40px;
    line-height: 1;
    font-weight: 600;
    color: var(--text);
}
.num.duty .n {
    color: var(--ok);
}
.strength {
    display: flex;
    height: 6px;
    border-radius: 6px;
    background: var(--surface-3);
    overflow: hidden;
}
.s-duty {
    background: var(--ok);
    transition: width 0.6s var(--ease);
}
.s-online {
    background: color-mix(in oklab, var(--warn) 70%, transparent);
    transition: width 0.6s var(--ease);
}
.me-line {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    padding-top: var(--s3);
    border-top: 1px solid var(--line);
}

/* Spalten */
.cols {
    display: grid;
    grid-template-columns: minmax(0, 1.6fr) minmax(280px, 1fr);
    gap: var(--s6);
    align-items: start;
}
.col {
    display: grid;
    gap: var(--s6);
}
.block {
    display: grid;
    gap: var(--s3);
}
.b-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    min-height: 28px;
    padding-bottom: var(--s2);
    border-bottom: 1px solid var(--line-strong);
}
.rows {
    list-style: none;
    margin: 0;
    padding: 0;
}
.rows li {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 48px;
    border-bottom: 1px solid var(--line);
    font-size: 13.5px;
}
.mark-ember {
    width: 3px;
    height: 20px;
    border-radius: 2px;
    background: var(--ember);
    flex: none;
}
.grow {
    flex: 1;
    min-width: 0;
}
.roster {
    list-style: none;
    margin: 0;
    padding: 0;
}
.roster li {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 42px;
    border-bottom: 1px solid var(--line);
    font-size: 13.5px;
}
.roster .name {
    font-weight: 600;
}
.roster .name:hover {
    color: var(--accent-2);
}
.rank {
    width: 150px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.state {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 170px;
    color: var(--text-2);
    font-size: 12.5px;
}
.state.duty {
    color: var(--text);
}
.timeline {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    position: relative;
}
.timeline li {
    display: grid;
    grid-template-columns: 22px 1fr;
    gap: 10px;
    padding: 8px 0;
    font-size: 13px;
    position: relative;
}
.timeline li:not(:last-child)::after {
    content: '';
    position: absolute;
    left: 10px;
    top: 30px;
    bottom: -6px;
    width: 1px;
    background: var(--line-strong);
}
.t-icon {
    width: 21px;
    height: 21px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--surface-2);
    border: 1px solid var(--line-strong);
    color: var(--text-2);
}
.timeline li.hired .t-icon {
    color: var(--ok);
    border-color: color-mix(in oklab, var(--ok) 40%, transparent);
}
.timeline li.left .t-icon {
    color: var(--bad);
}
.timeline li.promoted .t-icon {
    color: var(--accent-2);
    transform: rotate(-90deg);
}
.timeline li.demoted .t-icon {
    color: var(--warn);
    transform: rotate(90deg);
}
.timeline.auto .t-icon {
    color: var(--accent-2);
}
.empty {
    margin: 0;
    padding: var(--s3) 0;
    color: var(--text-3);
    font-size: 13px;
}
@media (max-width: 1100px) {
    .cols {
        grid-template-columns: 1fr;
    }
}
</style>
