<script setup lang="ts">
/**
 * Superuser-Modus (wie FiveNet): Wer laut Spielgruppe (z. B. pl, tl) darf, schaltet hier volle Rechte ein und aus
 * und kann als beliebige Fraktion und Rang handeln – zum Einrichten oder um die Sicht einer Fraktion zu prüfen.
 */
import { computed, ref } from 'vue';
import { anchorBelow, openPopover } from '../lib/popover';
import { get, post } from '../lib/api';
import { loadMe, session } from '../lib/session';
import Icon from './Icon.vue';

const btn = ref<HTMLElement>();
const open = computed({ get: () => openPopover.value === 'su', set: (v: boolean) => (openPopover.value = v ? 'su' : null) });
const pos = ref({});
const busy = ref(false);
const error = ref('');
const factions = ref<any[]>([]);
const acc = computed(() => session.me?.account);
const pickFaction = ref<number | null>(null);
const pickGrade = ref<number | null>(null);
const ranks = computed(() => factions.value.find((f) => f.id === pickFaction.value)?.rankList ?? []);

async function toggle() {
    open.value = !open.value;
    if (open.value) {
        pos.value = anchorBelow(btn.value, Math.min(320, window.innerWidth - 16));
        error.value = '';
        pickFaction.value = acc.value?.suFaction ?? null;
        pickGrade.value = acc.value?.suGrade ?? null;
        if (acc.value?.superuser && !factions.value.length) factions.value = await get<any[]>('/api/factions').catch(() => []);
    }
}

async function set(enabled: boolean) {
    busy.value = true;
    error.value = '';
    try {
        await post('/api/auth/superuser', { enabled, factionId: enabled ? pickFaction.value : null, grade: enabled ? pickGrade.value : null });
        await loadMe();
        if (enabled && !factions.value.length) factions.value = await get<any[]>('/api/factions').catch(() => []);
        if (!enabled) open.value = false;
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = false;
    }
}
</script>

<template>
    <div v-if="acc?.canSuperuser" class="su">
        <button ref="btn" class="su-btn" :class="{ on: acc.superuser }" :title="acc.superuser ? 'Superuser-Modus aktiv' : 'Superuser-Modus'" @click="toggle">
            <Icon name="bolt" :size="15" />
            <span>{{ acc.superuser ? 'Superuser' : 'Superuser aus' }}</span>
        </button>
        <Teleport to="body">
        <div v-if="open" class="su-backdrop" @click="open = false" />
        <div v-if="open" class="su-pop panel" :style="pos" @click.stop>
            <strong>Superuser-Modus</strong>
            <p class="muted small">
                Volle Rechte in allen Fraktionen, wie in FiveNet. Verfügbar durch deine Gruppe
                <b>{{ acc.groups.length ? acc.groups.filter((g) => !g.startsWith('ace:')).join(', ') || 'ACE' : 'Verwaltung' }}</b>. Jeder Wechsel wird protokolliert.
            </p>
            <label class="switch-row">
                <input type="checkbox" class="check" :checked="acc.superuser" :disabled="busy" @change="set(!acc.superuser)" />
                <span>{{ acc.superuser ? 'Aktiv' : 'Aus' }}</span>
            </label>
            <template v-if="acc.superuser">
                <label class="field">
                    <span>Handeln als Fraktion</span>
                    <select v-model="pickFaction" class="input" @change="pickGrade = null">
                        <option :value="null">Eigene ({{ session.me?.citizen ? 'Charakter' : 'keine' }})</option>
                        <option v-for="f in factions" :key="f.id" :value="f.id">{{ f.label }}</option>
                    </select>
                </label>
                <label v-if="pickFaction != null" class="field">
                    <span>Rang (Sicht prüfen)</span>
                    <select v-model="pickGrade" class="input">
                        <option :value="null">Volle Rechte</option>
                        <option v-for="r in ranks" :key="r.grade" :value="r.grade">{{ r.label }} ({{ r.grade }})</option>
                    </select>
                </label>
                <p v-if="pickGrade != null" class="faint small">Du siehst VantPad genau wie dieser Rang. Zurück zu vollen Rechten: „Volle Rechte“ wählen.</p>
                <button class="btn sm primary" :disabled="busy" @click="set(true)">Übernehmen</button>
            </template>
            <div v-if="error" class="error-box">{{ error }}</div>
        </div>
        </Teleport>
    </div>
</template>

<style scoped>
.su {
    position: relative;
}
.su-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--text-muted, inherit);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
}
.su-btn.on {
    border-color: #f59e0b;
    background: color-mix(in srgb, #f59e0b 18%, transparent);
    color: #fbbf24;
}
.su-backdrop {
    position: fixed;
    inset: 0;
    z-index: 8000;
}
.su-pop {
    position: fixed;
    z-index: 8001;
    max-height: calc(100vh - 80px);
    overflow: auto;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
}
.switch-row {
    display: flex;
    gap: 8px;
    align-items: center;
}
.small {
    font-size: 12px;
    margin: 0;
}
.field {
    display: flex;
    flex-direction: column;
    gap: 4px;
}
</style>
