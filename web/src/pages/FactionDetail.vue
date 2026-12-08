<script setup lang="ts">
import { ask, askText } from '../lib/dialog';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import Icon from '../components/Icon.vue';
import PageHeader from '../components/PageHeader.vue';
import { del, get, patch, post, put } from '../lib/api';
import { loadMe, session } from '../lib/session';

const route = useRoute();
const id = computed(() => Number(route.params.id));
const data = ref<any>(null);
const catalog = ref<{ modules: any[]; permissions: any[] } | null>(null);
const tab = ref<'ranks' | 'modules' | 'overrides'>('ranks');
const error = ref('');
const saved = ref('');
const draft = reactive<Record<number, Set<string>>>({});
const dirty = reactive(new Set<number>());

async function load() {
    error.value = '';
    try {
        const [d, c] = await Promise.all([get(`/api/factions/${id.value}`), catalog.value ?? get('/api/catalog')]);
        data.value = d;
        catalog.value = c;
        for (const r of d.ranks) draft[r.id] = new Set(r.perms);
        dirty.clear();
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(load);
watch(id, load);

// Rechte nach Modul gruppiert, nur für aktive Module
const groups = computed(() => {
    if (!catalog.value || !data.value) return [];
    const active = new Set(data.value.faction.modules);
    const mods = [{ id: 'core', label: 'Fraktion' }, ...catalog.value.modules.filter((m) => active.has(m.id))];
    return mods.map((m) => ({ ...m, perms: catalog.value!.permissions.filter((p) => p.module === m.id) })).filter((g) => g.perms.length);
});

function toggle(rankId: number, perm: string) {
    const s = draft[rankId];
    s.has(perm) ? s.delete(perm) : s.add(perm);
    dirty.add(rankId);
}

/** Recht ab diesem Rang für alle höheren Ränge setzen (häufigster Fall). */
function fillUp(rankIndex: number, perm: string) {
    const ranks = data.value.ranks;
    const on = !draft[ranks[rankIndex].id].has(perm);
    for (let i = rankIndex; i < ranks.length; i++) {
        const s = draft[ranks[i].id];
        on ? s.add(perm) : s.delete(perm);
        dirty.add(ranks[i].id);
    }
}

async function saveRanks() {
    error.value = '';
    try {
        for (const rankId of dirty) await put(`/api/factions/${id.value}/ranks/${rankId}/perms`, { perms: [...draft[rankId]] });
        saved.value = `${dirty.size} ${dirty.size === 1 ? 'Rang' : 'Ränge'} gespeichert`;
        setTimeout(() => (saved.value = ''), 2500);
        await load();
        await loadMe();
    } catch (e: any) {
        error.value = e.message;
    }
}

async function applySuggestion() {
    const s = await get(`/api/factions/${id.value}/suggest-perms`);
    for (const r of s.ranks) {
        draft[r.id] = new Set(r.perms);
        dirty.add(r.id);
    }
}

async function renameRank(r: any) {
    const label = await askText('Neue Bezeichnung für den Rang', { value: r.label, required: true, confirmLabel: 'Umbenennen' });
    if (!label || label === r.label) return;
    await patch(`/api/factions/${id.value}/ranks/${r.id}`, { label }).catch((e) => (error.value = e.message));
    await load();
}

const newRank = reactive({ grade: 0, label: '' });
async function addRank() {
    try {
        await post(`/api/factions/${id.value}/ranks`, { grade: newRank.grade, label: newRank.label });
        newRank.label = '';
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}
async function removeRank(r: any) {
    if (!(await ask(`Rang „${r.label}“ löschen?`))) return;
    await del(`/api/factions/${id.value}/ranks/${r.id}`).catch((e) => (error.value = e.message));
    await load();
}

async function toggleModule(m: string) {
    const mods: string[] = data.value.faction.modules;
    const next = mods.includes(m) ? mods.filter((x) => x !== m) : [...mods, m];
    try {
        await patch(`/api/factions/${id.value}`, { modules: next });
        data.value.faction.modules = next;
        // Beim Einschalten bekommen die Ränge die passenden Rechte; Rechte-Tabelle neu laden
        if (next.length > mods.length) await load();
        await loadMe();
    } catch (e: any) {
        error.value = e.message;
    }
}

async function saveMeta() {
    try {
        await patch(`/api/factions/${id.value}`, { label: data.value.faction.label, color: data.value.faction.color });
        saved.value = 'Gespeichert';
        setTimeout(() => (saved.value = ''), 2000);
        await loadMe();
    } catch (e: any) {
        error.value = e.message;
    }
}

// Sonderrechte
const overrides = ref<any[]>([]);
const members = ref<any[]>([]);
const ov = reactive({ identifier: '', perm: '', mode: 'grant', reason: '' });
async function loadOverrides() {
    [overrides.value, members.value] = await Promise.all([get(`/api/factions/${id.value}/overrides`), get(`/api/factions/${id.value}/members`)]);
}
watch(tab, (t) => t === 'overrides' && loadOverrides());
async function addOverride() {
    try {
        await put(`/api/factions/${id.value}/overrides`, ov);
        ov.reason = '';
        await loadOverrides();
    } catch (e: any) {
        error.value = e.message;
    }
}
async function removeOverride(o: any) {
    await put(`/api/factions/${id.value}/overrides`, { identifier: o.identifier, perm: o.perm, mode: 'remove' });
    await loadOverrides();
}
const permLabel = (p: string) => catalog.value?.permissions.find((x) => x.id === p)?.label ?? p;
</script>

<template>
    <div class="page">
        <div v-if="!data && error" class="error-box">{{ error }}</div>
        <template v-if="data">
            <PageHeader :title="data.faction.label" :sub="`Job ${data.faction.job} · ${data.ranks.length} Ränge`">
                <router-link v-if="session.me?.account.superadmin" to="/factions" class="btn ghost sm"><Icon name="back" :size="14" /> Alle Fraktionen</router-link>
            </PageHeader>

            <div class="tabs">
                <button :class="{ on: tab === 'ranks' }" @click="tab = 'ranks'">Ränge & Rechte</button>
                <button :class="{ on: tab === 'modules' }" @click="tab = 'modules'">Module & Darstellung</button>
                <button v-if="data.canManage" :class="{ on: tab === 'overrides' }" @click="tab = 'overrides'">Sonderrechte</button>
            </div>

            <!-- Ränge & Rechte -->
            <section v-if="tab === 'ranks'">
                <div class="toolbar">
                    <p class="faint small">Klick setzt ein Recht für einen Rang. Umschalt+Klick setzt es für diesen und alle höheren Ränge. Änderungen wirken sofort nach dem Speichern.</p>
                    <div class="spacer" />
                    <button v-if="data.canManage" class="btn sm" @click="applySuggestion">Vorschlag anwenden</button>
                    <button v-if="data.canManage" class="btn primary sm" :disabled="!dirty.size" @click="saveRanks">Speichern{{ dirty.size ? ` (${dirty.size})` : '' }}</button>
                </div>

                <div class="matrix-wrap panel">
                    <table class="matrix">
                        <thead>
                            <tr>
                                <th class="pcol" />
                                <th v-for="r in data.ranks" :key="r.id" class="rcol">
                                    <div class="rname" :title="r.label">
                                        <span class="faint">{{ r.grade }}</span>
                                        <button class="link" :disabled="!data.canManage" @click="renameRank(r)">{{ r.label }}</button>
                                    </div>
                                    <div v-if="r.missingInFramework" class="chip warn tiny">fehlt im Framework</div>
                                    <div v-else-if="r.source === 'manual'" class="chip tiny">manuell</div>
                                </th>
                            </tr>
                        </thead>
                        <tbody v-for="g in groups" :key="g.id">
                            <tr class="grow-row">
                                <td :colspan="data.ranks.length + 1" class="label">{{ g.label }}</td>
                            </tr>
                            <tr v-for="p in g.perms" :key="p.id">
                                <td class="pcol">
                                    {{ p.label }}
                                    <span v-if="p.critical" class="chip warn tiny" title="Kritische Berechtigung">kritisch</span>
                                </td>
                                <td v-for="(r, ri) in data.ranks" :key="r.id" class="cell">
                                    <input
                                        type="checkbox"
                                        class="check"
                                        :checked="draft[r.id]?.has(p.id)"
                                        :disabled="!data.canManage"
                                        @click.prevent="($event as MouseEvent).shiftKey ? fillUp(Number(ri), p.id) : toggle(r.id, p.id)"
                                    />
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>

                <form v-if="data.canManage" class="add-rank" @submit.prevent="addRank">
                    <span class="label">Eigener Rang</span>
                    <input v-model.number="newRank.grade" type="number" class="input sm-in" min="0" placeholder="Stufe" />
                    <input v-model.trim="newRank.label" class="input" placeholder="Bezeichnung" />
                    <button class="btn sm" :disabled="!newRank.label">Hinzufügen</button>
                    <template v-for="r in data.ranks.filter((x: any) => x.source === 'manual' || x.missingInFramework)" :key="r.id">
                        <button type="button" class="btn ghost sm danger" @click="removeRank(r)">{{ r.label }} löschen</button>
                    </template>
                </form>
            </section>

            <!-- Module -->
            <section v-else-if="tab === 'modules'" class="mods-tab">
                <div class="panel meta">
                    <label class="field"><span>Name</span><input v-model="data.faction.label" class="input" :disabled="!data.canSettings" /></label>
                    <label class="field"><span>Farbe</span><input v-model="data.faction.color" type="color" class="color" :disabled="!data.canSettings" /></label>
                    <button class="btn sm" :disabled="!data.canSettings" @click="saveMeta">Speichern</button>
                </div>
                <p class="faint small mod-hint">Eingeschaltete Bereiche erscheinen in der Seitenleiste. Beim Einschalten bekommen alle Ränge passende Rechte (anpassbar unter „Ränge & Rechte“).</p>
                <div class="panel modlist">
                    <label v-for="m in catalog?.modules" :key="m.id" class="modrow">
                        <div>
                            <div>{{ m.label }}</div>
                            <div class="faint small">{{ m.description }}</div>
                        </div>
                        <input type="checkbox" class="switch" :checked="data.faction.modules.includes(m.id)" :disabled="!data.canSettings" @change="toggleModule(m.id)" />
                    </label>
                </div>
            </section>

            <!-- Sonderrechte -->
            <section v-else-if="tab === 'overrides'">
                <form class="ov-form panel" @submit.prevent="addOverride">
                    <select v-model="ov.identifier" class="input">
                        <option value="" disabled>Person wählen</option>
                        <option v-for="m in members" :key="m.identifier" :value="m.identifier">{{ m.firstname }} {{ m.lastname }} · {{ m.rank }}</option>
                    </select>
                    <select v-model="ov.perm" class="input">
                        <option value="" disabled>Berechtigung</option>
                        <optgroup v-for="g in groups" :key="g.id" :label="g.label">
                            <option v-for="p in g.perms" :key="p.id" :value="p.id">{{ p.label }}</option>
                        </optgroup>
                    </select>
                    <select v-model="ov.mode" class="input">
                        <option value="grant">zusätzlich erlauben</option>
                        <option value="deny">verbieten</option>
                    </select>
                    <input v-model="ov.reason" class="input" placeholder="Begründung (optional)" />
                    <button class="btn primary sm" :disabled="!ov.identifier || !ov.perm">Hinzufügen</button>
                </form>
                <table class="table">
                    <thead>
                        <tr>
                            <th>Person</th>
                            <th>Berechtigung</th>
                            <th>Art</th>
                            <th>Begründung</th>
                            <th />
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="o in overrides" :key="o.identifier + o.perm">
                            <td>{{ o.name }}</td>
                            <td>{{ permLabel(o.perm) }}</td>
                            <td><span class="chip" :class="o.mode === 'grant' ? 'ok' : 'bad'">{{ o.mode === 'grant' ? 'erlaubt' : 'verboten' }}</span></td>
                            <td class="muted">{{ o.reason ?? '–' }}</td>
                            <td><button class="btn ghost sm" @click="removeOverride(o)">Entfernen</button></td>
                        </tr>
                        <tr v-if="!overrides.length">
                            <td colspan="5" class="faint">Keine Sonderrechte vergeben.</td>
                        </tr>
                    </tbody>
                </table>
            </section>

            <transition name="fade">
                <div v-if="saved" class="toast">{{ saved }}</div>
            </transition>
            <div v-if="error" class="error-box mt">{{ error }}</div>
        </template>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
}
.tabs {
    display: flex;
    gap: 2px;
    border-bottom: 1px solid var(--line);
    margin-bottom: var(--s4);
}
.tabs button {
    height: 36px;
    padding: 0 14px;
    border: 0;
    background: transparent;
    color: var(--text-2);
    font: 500 13px var(--font);
    cursor: pointer;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
}
.tabs button.on {
    color: var(--text);
    border-bottom-color: var(--accent);
}
.toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
    margin-bottom: var(--s3);
}
.toolbar p {
    margin: 0;
    flex: 1 1 320px;
    max-width: 70ch;
}
.spacer {
    flex: 1;
}
.small {
    font-size: 12px;
}
.matrix-wrap {
    overflow: auto;
    max-height: calc(100vh - 260px);
}
.matrix {
    border-collapse: separate;
    border-spacing: 0;
    font-size: 13px;
    min-width: 100%;
}
.matrix th,
.matrix td {
    border-bottom: 1px solid var(--line);
}
.matrix thead th {
    position: sticky;
    top: 0;
    background: var(--surface);
    z-index: 2;
    padding: 12px 8px;
    vertical-align: bottom;
    font-weight: 500;
}
.pcol {
    position: sticky;
    left: 0;
    background: var(--surface);
    z-index: 1;
    min-width: 260px;
    padding: 0 16px;
    text-align: left;
}
thead .pcol {
    z-index: 3;
}
.rcol {
    min-width: 108px;
    text-align: center;
}
.rname {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
}
.link {
    border: 0;
    background: none;
    color: var(--text);
    font: 500 12.5px var(--font);
    cursor: pointer;
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.link:hover:not(:disabled) {
    color: var(--accent);
}
.link:disabled {
    cursor: default;
}
.tiny {
    height: 18px;
    font-size: 10.5px;
    margin-top: 4px;
}
.cell {
    text-align: center;
    height: 36px;
}
.matrix tbody tr:hover td {
    background: var(--surface-2);
}
.grow-row td {
    padding: 14px 16px 6px;
    background: var(--surface) !important;
    position: sticky;
    left: 0;
}
.add-rank {
    display: flex;
    align-items: center;
    gap: var(--s2);
    margin-top: var(--s4);
    flex-wrap: wrap;
}
.add-rank .input {
    width: 220px;
}
.sm-in {
    width: 80px !important;
}
.mods-tab {
    display: grid;
    gap: var(--s4);
    max-width: 720px;
}
.meta {
    display: flex;
    gap: var(--s3);
    align-items: flex-end;
    padding: var(--s4);
}
.meta .field:first-child {
    flex: 1;
}
.color {
    width: 48px;
    height: var(--row);
    border: 1px solid var(--line-strong);
    border-radius: var(--r-sm);
    background: none;
    padding: 2px;
}
.modlist {
    padding: 4px var(--s4);
}
.modrow {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s4);
    min-height: 56px;
    border-bottom: 1px solid var(--line);
    cursor: pointer;
}
.modrow:last-child {
    border-bottom: 0;
}
.ov-form {
    display: grid;
    grid-template-columns: 1.2fr 1.2fr 0.9fr 1.2fr auto;
    gap: var(--s2);
    padding: var(--s3);
    margin-bottom: var(--s4);
}
.toast {
    position: fixed;
    bottom: 24px;
    right: 24px;
    padding: 10px 16px;
    border-radius: var(--r);
    background: var(--surface-3);
    border: 1px solid var(--line-strong);
    font-size: 13px;
    box-shadow: var(--shadow);
}
.mt {
    margin-top: var(--s4);
}
</style>
