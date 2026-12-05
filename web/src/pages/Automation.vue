<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import { get, post } from '../lib/api';
import { actorLabels, dateTime, describeAction } from '../lib/format';
import { session } from '../lib/session';

const proposals = ref<any[]>([]);
const log = ref<any[]>([]);
const filter = ref<'' | 'automation' | 'user' | 'fivem' | 'system'>('');
const error = ref('');
const expanded = ref<number | null>(null);
const canAudit = () => session.me?.account.superadmin || session.me?.perms.includes('faction.audit');

async function load() {
    try {
        proposals.value = await get('/api/proposals');
        if (canAudit()) log.value = await get(`/api/audit${filter.value ? `?actorType=${filter.value}` : ''}`);
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(load);
watch(filter, load);

async function more() {
    const last = log.value[log.value.length - 1];
    if (!last) return;
    const next = await get(`/api/audit?before=${last.id}${filter.value ? `&actorType=${filter.value}` : ''}`);
    log.value.push(...next);
}

async function decide(id: number, accept: boolean) {
    try {
        await post(`/api/proposals/${id}`, { accept });
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}

const kindLabel: Record<string, string> = { 'faction.new': 'Neuer Job', 'rank.new': 'Neuer Rang', 'rank.removed': 'Rang entfernt' };
</script>

<template>
    <div class="page">
        <PageHeader sub="Was VantPad selbst erkannt und geändert hat. Kritische Änderungen warten auf deine Bestätigung." />
        <div v-if="error" class="error-box">{{ error }}</div>

        <section class="block">
            <h2>Zur Bestätigung <span class="chip" :class="proposals.length ? 'warn' : ''">{{ proposals.length }}</span></h2>
            <div v-if="!proposals.length" class="faint empty">Nichts offen.</div>
            <div v-for="p in proposals" :key="p.id" class="prop">
                <div class="prop-main" @click="expanded = expanded === p.id ? null : p.id">
                    <span class="chip accent">{{ kindLabel[p.kind] ?? p.kind }}</span>
                    <span class="grow">{{ p.title }}</span>
                    <span class="faint small">{{ dateTime(p.createdAt) }}</span>
                    <button class="btn sm" @click.stop="decide(p.id, false)">Ablehnen</button>
                    <button class="btn primary sm" @click.stop="decide(p.id, true)">Übernehmen</button>
                </div>
                <div v-if="expanded === p.id" class="prop-detail">
                    <template v-if="p.kind === 'faction.new'">
                        <div class="faint small">Vorlage {{ p.payload.template }} · {{ p.payload.modules.length }} Module</div>
                        <div v-for="r in p.payload.ranks" :key="r.grade" class="small">
                            <span class="faint">{{ r.grade }}</span> {{ r.label }} – {{ r.perms.length }} Rechte
                        </div>
                    </template>
                    <template v-else-if="p.kind === 'rank.new'">
                        <div class="small">Vorgeschlagene Rechte: {{ p.payload.perms.join(', ') || 'keine' }}</div>
                    </template>
                    <template v-else>
                        <div class="small">Der Rang bleibt bis zur Entscheidung bestehen. Mitglieder mit dieser Stufe erhalten dann die Rechte des nächstniedrigeren Rangs.</div>
                    </template>
                </div>
            </div>
        </section>

        <section v-if="canAudit()" class="block">
            <div class="log-head">
                <h2>Protokoll</h2>
                <div class="seg">
                    <button v-for="(l, k) in { '': 'Alle', automation: 'Automatik', fivem: 'Spielserver', user: 'Personen', system: 'System' }" :key="k" :class="{ on: filter === k }" @click="filter = k as any">{{ l }}</button>
                </div>
            </div>
            <table class="table">
                <thead>
                    <tr>
                        <th>Zeit</th>
                        <th>Quelle</th>
                        <th>Änderung</th>
                        <th>Von</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="l in log" :key="l.id">
                        <td class="faint nowrap">{{ dateTime(l.at) }}</td>
                        <td><span class="chip" :class="{ accent: l.actorType === 'automation' }">{{ actorLabels[l.actorType] }}</span></td>
                        <td>{{ describeAction(l.action, l.data) }}</td>
                        <td class="faint">{{ l.actor ?? '–' }}</td>
                    </tr>
                </tbody>
            </table>
            <button v-if="log.length >= 100" class="btn ghost sm more" @click="more">Ältere laden</button>
        </section>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1100px;
}
.block {
    margin-bottom: var(--s6);
    display: grid;
    gap: var(--s3);
}
h2 {
    display: flex;
    align-items: center;
    gap: 8px;
}
.empty {
    padding: var(--s3) 0;
}
.prop {
    border: 1px solid var(--line);
    border-radius: var(--r);
    background: var(--surface);
}
.prop-main {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 14px;
    cursor: pointer;
}
.prop-detail {
    padding: 4px 14px 14px;
    display: grid;
    gap: 4px;
    border-top: 1px solid var(--line);
    padding-top: 10px;
}
.grow {
    flex: 1;
}
.small {
    font-size: 12.5px;
}
.nowrap {
    white-space: nowrap;
}
.log-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
}
.seg {
    display: flex;
    gap: 2px;
    padding: 2px;
    border-radius: var(--r-sm);
    background: var(--surface-2);
}
.seg button {
    height: 26px;
    padding: 0 10px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--text-2);
    font: 500 12px var(--font);
    cursor: pointer;
}
.seg button.on {
    background: var(--surface-3);
    color: var(--text);
}
.more {
    justify-self: center;
}
@media (max-width: 759px) {
    .log-head {
        flex-wrap: wrap;
        gap: 8px;
    }
}
</style>
