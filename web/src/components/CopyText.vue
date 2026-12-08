<script setup lang="ts">
// Nummer/Kennung, die man anklicken und kopieren kann (Stb-, Dok-, Dienstnummer, Kennzeichen …).
// Zeigt kurz „kopiert“. Text bleibt außerdem normal markierbar.
import { ref } from 'vue';
import { copyText } from '../lib/clipboard';

const props = defineProps<{ text: string | number | null | undefined; label?: string }>();
const state = ref<'' | 'ok' | 'fail'>('');
let t: number | undefined;

async function copy(e: Event) {
    e.preventDefault();
    e.stopPropagation();
    if (props.text == null || props.text === '') return;
    state.value = (await copyText(String(props.text))) ? 'ok' : 'fail';
    clearTimeout(t);
    t = window.setTimeout(() => (state.value = ''), 1400);
}
</script>

<template>
    <span v-if="text != null && text !== ''" class="ctext" role="button" tabindex="0" :title="`${label ?? text} kopieren`" @click="copy" @keydown.enter="copy">
        <span class="ct-v">{{ label ?? text }}</span>
        <span v-if="state" class="ct-s" :class="state">{{ state === 'ok' ? 'kopiert' : 'nicht möglich' }}</span>
    </span>
</template>

<style scoped>
.ctext {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    border-radius: 4px;
    cursor: copy;
    user-select: text;
}
.ct-v {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.ctext:hover .ct-v {
    text-decoration: underline dotted;
    text-underline-offset: 3px;
}
.ct-s {
    flex: none;
    padding: 0 5px;
    border-radius: 4px;
    font-size: 11px;
    font-weight: 600;
    background: color-mix(in oklab, var(--ok) 16%, transparent);
    color: var(--ok);
}
.ct-s.fail {
    background: color-mix(in oklab, var(--bad) 16%, transparent);
    color: var(--bad);
}
</style>
