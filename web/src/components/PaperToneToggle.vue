<script setup lang="ts">
import { computed } from 'vue';
import { session } from '../lib/session';

/** Schaltet das Papier für Dokumente und Wiki zwischen hell und dunkel (pro Person gespeichert). */
const dark = computed(() => session.prefs.paperTone === 'dark');
function toggle() {
    session.prefs.paperTone = dark.value ? 'light' : 'dark';
}
</script>

<template>
    <button
        type="button"
        class="tone-toggle"
        :class="{ on: dark }"
        :title="dark ? 'Helles Papier' : 'Dunkles Papier'"
        :aria-label="dark ? 'Auf helles Papier umschalten' : 'Auf dunkles Papier umschalten'"
        :aria-pressed="dark"
        @click="toggle"
    >
        <svg v-if="dark" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </svg>
        <svg v-else width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        </svg>
        <span class="tone-label">{{ dark ? 'Hell' : 'Dunkel' }}</span>
    </button>
</template>

<style scoped>
.tone-toggle {
    height: 30px;
    padding: 0 9px;
    border: 1px solid var(--line-strong);
    border-radius: 7px;
    background: var(--surface-2, transparent);
    color: var(--text-2);
    font: 550 12.5px var(--font);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
}
.tone-toggle:hover,
.tone-toggle.on {
    background: var(--surface-3);
    color: var(--text);
}
</style>
