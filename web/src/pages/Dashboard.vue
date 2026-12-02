<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import Icon from '../components/Icon.vue';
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

const greeting = computed(() => {
    const h = new Date().getHours();
    const name = session.me?.citizen?.firstname ?? session.me?.account.username ?? '';
    return `${h < 11 ? 'Guten Morgen' : h < 18 ? 'Hallo' : 'Guten Abend'}, ${name}`;
});

const WIDGETS: Record<string, { label: string; show: () => boolean }> = {
    me: { label: 'Mein Status', show: () => !!session.me?.citizen },
    faction: { label: 'Fraktion', show: () => !!data.value?.faction },
    proposals: { label: 'Zur Bestätigung', show: () => (data.value?.proposals?.length ?? 0) > 0 },
    staff: { label: 'Personalbewegungen', show: () => (data.value?.staffChanges?.length ?? 0) > 0 },
    automation: { label: 'Automatische Änderungen', show: () => !!session.me?.account.superadmin },
};

const active = computed(() => session.prefs.widgets.filter((w) => WIDGETS[w]?.show()));

function toggleWidget(id: string) {
    const w = session.prefs.widgets;
    session.prefs.widgets = w.includes(id) ? w.filter((x) => x !== id) : [...w, id];
}
function move(id: string, dir: -1 | 1) {
    const w = [...session.prefs.widgets];
    const i = w.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= w.length) return;
    [w[i], w[j]] = [w[j], w[i]];
    session.prefs.widgets = w;
}

async function decide(id: number, accept: boolean) {
    await post(`/api/proposals/${id}`, { accept });
    await load();
}

const kindLabel: Record<string, string> = { hired: 'eingestellt', left: 'ausgetreten', promoted: 'befördert', demoted: 'degradiert' };
</script>

<template>
    <div class="page">
        <header class="head">
            <div>
                <div class="label">{{ new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }) }}</div>
                <h1>{{ greeting }}</h1>
            </div>
            <div class="head-r">
                <span v-if="data" class="srv" :title="data.server.name ?? ''">
                    <span class="dot" :class="data.server.connected ? 'ok' : 'bad'" />
                    {{ data.server.connected ? `${data.server.players} Spieler online` : 'Spielserver nicht verbunden' }}
                </span>
                <button class="btn ghost sm" @click="editing = !editing">{{ editing ? 'Fertig' : 'Anpassen' }}</button>
            </div>
        </header>

        <div v-if="editing" class="editor panel">
            <div class="label">Widgets</div>
            <div class="wlist">
                <div v-for="id in [...session.prefs.widgets, ...DEFAULT_WIDGETS.filter((d) => !session.prefs.widgets.includes(d))]" :key="id" class="witem">
                    <input type="checkbox" class="switch" :checked="session.prefs.widgets.includes(id)" @change="toggleWidget(id)" />
                    <span>{{ WIDGETS[id]?.label ?? id }}</span>
                    <span class="spacer" />
                    <button class="btn ghost sm" :disabled="!session.prefs.widgets.includes(id)" @click="move(id, -1)">↑</button>
                    <button class="btn ghost sm" :disabled="!session.prefs.widgets.includes(id)" @click="move(id, 1)">↓</button>
                </div>
            </div>
        </div>

        <div v-if="!data" class="faint">Lade…</div>
        <div v-else class="grid">
            <template v-for="w in active" :key="w">
                <!-- Mein Status -->
                <section v-if="w === 'me'" class="tile me">
                    <div class="t-head"><h2>Mein Status</h2></div>
                    <div class="status-line">
                        <span class="dot" :class="data.me.onDuty ? 'ok' : ''" />
                        <strong>{{ data.me.onDuty ? 'Im Dienst' : data.me.online ? 'Außer Dienst' : 'Nicht im Spiel' }}</strong>
                    </div>
                    <dl class="kv">
                        <dt>Rang</dt>
                        <dd>{{ data.me.rank?.label ?? '–' }}</dd>
                        <dt>Charakter</dt>
                        <dd>{{ data.me.citizen.firstname }} {{ data.me.citizen.lastname }}</dd>
                    </dl>
                </section>

                <!-- Fraktion -->
                <section v-else-if="w === 'faction'" class="tile faction" :style="{ '--fc': data.faction.color }">
                    <div class="t-head">
                        <h2>{{ data.faction.label }}</h2>
                        <router-link v-if="session.me?.perms.includes('staff.view')" to="/staff" class="btn ghost sm">Personal <Icon name="chevron" :size="14" /></router-link>
                    </div>
                    <div class="stats">
                        <div>
                            <div class="big">{{ data.faction.onDuty }}</div>
                            <div class="faint">im Dienst</div>
                        </div>
                        <div>
                            <div class="big">{{ data.faction.online }}</div>
                            <div class="faint">online</div>
                        </div>
                        <div>
                            <div class="big">{{ data.faction.members }}</div>
                            <div class="faint">Mitglieder</div>
                        </div>
                    </div>
                </section>

                <!-- Vorschläge -->
                <section v-else-if="w === 'proposals'" class="tile wide">
                    <div class="t-head">
                        <h2>Zur Bestätigung <span class="chip warn">{{ data.proposals.length }}</span></h2>
                        <router-link to="/automation" class="btn ghost sm">Alle <Icon name="chevron" :size="14" /></router-link>
                    </div>
                    <ul class="rows">
                        <li v-for="p in data.proposals.slice(0, 5)" :key="p.id">
                            <Icon name="bolt" :size="16" class="faint" />
                            <span class="grow">{{ p.title }}</span>
                            <button class="btn sm" @click="decide(p.id, false)">Ablehnen</button>
                            <button class="btn primary sm" @click="decide(p.id, true)">Übernehmen</button>
                        </li>
                    </ul>
                </section>

                <!-- Personal -->
                <section v-else-if="w === 'staff'" class="tile">
                    <div class="t-head"><h2>Personalbewegungen</h2></div>
                    <ul class="rows compact">
                        <li v-for="(c, i) in data.staffChanges" :key="i">
                            <span class="grow">
                                <strong>{{ c.name }}</strong>&nbsp;<span class="muted">{{ kindLabel[c.kind] ?? c.kind }}</span>
                                <span v-if="c.kind === 'promoted' || c.kind === 'demoted'" class="faint mono">&nbsp;{{ c.oldGrade }} → {{ c.newGrade }}</span>
                            </span>
                            <span class="faint small">{{ ago(c.at) }}</span>
                        </li>
                    </ul>
                </section>

                <!-- Automatik -->
                <section v-else-if="w === 'automation'" class="tile">
                    <div class="t-head">
                        <h2>Automatische Änderungen</h2>
                        <router-link to="/automation" class="btn ghost sm">Protokoll <Icon name="chevron" :size="14" /></router-link>
                    </div>
                    <ul class="rows compact">
                        <li v-for="a in data.automation" :key="a.id">
                            <span class="grow">{{ describeAction(a.action, a.data) }}</span>
                            <span class="faint small">{{ ago(a.at) }}</span>
                        </li>
                        <li v-if="!data.automation.length" class="faint">Noch nichts automatisch geändert.</li>
                    </ul>
                </section>
            </template>

            <section v-if="!active.length" class="tile wide empty">
                <p class="muted">Keine Widgets aktiv. Über „Anpassen“ kannst du welche einblenden.</p>
            </section>
        </div>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1200px;
}
.head {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    margin-bottom: var(--s5);
}
.head h1 {
    font-size: 22px;
    margin-top: 4px;
}
.head-r {
    display: flex;
    gap: var(--s3);
    align-items: center;
}
.srv {
    display: inline-flex;
    gap: 8px;
    align-items: center;
    font-size: 12.5px;
    color: var(--text-2);
}
.editor {
    padding: var(--s4);
    margin-bottom: var(--s5);
    display: grid;
    gap: var(--s3);
}
.wlist {
    display: grid;
    gap: 4px;
}
.witem {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 13px;
}
.spacer {
    flex: 1;
}
.grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
    gap: var(--s4);
}
.tile {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    padding: var(--s4) var(--s5) var(--s5);
    display: grid;
    gap: var(--s4);
    align-content: start;
}
.tile.wide {
    grid-column: 1 / -1;
}
.t-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 28px;
}
.t-head h2 {
    display: flex;
    gap: 8px;
    align-items: center;
}
.status-line {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 16px;
}
.kv {
    display: grid;
    grid-template-columns: 90px 1fr;
    gap: 6px;
    margin: 0;
    font-size: 13px;
}
.kv dt {
    color: var(--text-3);
}
.kv dd {
    margin: 0;
}
.faction {
    --fc: var(--accent);
    border-top: 2px solid var(--fc);
}
.stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    font-size: 12px;
}
.big {
    font-size: 26px;
    font-weight: 500;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
}
.rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
}
.rows li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    border-top: 1px solid var(--line);
    font-size: 13px;
}
.rows li:first-child {
    border-top: 0;
}
.rows.compact li {
    min-height: 36px;
}
.grow {
    flex: 1;
    min-width: 0;
}
.small {
    font-size: 12px;
    white-space: nowrap;
}
.empty {
    text-align: center;
}
</style>
