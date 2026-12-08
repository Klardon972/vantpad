<script setup lang="ts">
// Telefonnummer: im Spiel-Tablet anklicken → Tablet schließt, Handy (lb-phone) öffnet sich und ruft an.
// Außerhalb des Spiels (Browser): Nummer kopieren.
import { copyText } from '../lib/clipboard';
import { ref } from 'vue';

const props = defineProps<{ number: string | null | undefined }>();
const inTablet = window.parent !== window;
const done = ref('');

function call() {
    if (!props.number) return;
    if (inTablet) {
        window.parent.postMessage({ type: 'vantpad:call', number: String(props.number) }, '*');
        done.value = 'ruft an …';
    } else {
        copyText(String(props.number));
        done.value = 'kopiert';
    }
    setTimeout(() => (done.value = ''), 2000);
}
</script>

<template>
    <span v-if="number" class="phone" :title="inTablet ? 'Anrufen (öffnet das Handy)' : 'Nummer kopieren'" role="button" tabindex="0" @click.stop="call" @keydown.enter="call">
        <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z" /></svg>
        {{ number }}<span v-if="done" class="faint small"> {{ done }}</span>
    </span>
    <template v-else>–</template>
</template>

<style scoped>
.phone {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--accent);
    cursor: pointer;
    white-space: nowrap;
}
.phone:hover {
    text-decoration: underline;
}
</style>
