<script setup lang="ts">
// Rangabzeichen: Anzahl gefüllter Winkel = Position des Rangs innerhalb der Fraktion (max. 5 Winkel).
import { computed } from 'vue';
const props = withDefaults(defineProps<{ grade: number; max: number; color?: string; size?: number }>(), { size: 18 });
const total = computed(() => Math.min(5, Math.max(1, props.max + 1)));
const filled = computed(() => (props.max <= 0 ? total.value : Math.round(((props.grade) / props.max) * (total.value - 1)) + 1));
</script>

<template>
    <svg class="badge" :width="size * 0.9" :height="size" viewBox="0 0 18 20" :style="{ '--c': color ?? 'var(--accent)' }" :aria-label="`Rangstufe ${grade}`">
        <path
            v-for="i in total"
            :key="i"
            :d="`M2 ${17 - (i - 1) * 3.4} L9 ${13.6 - (i - 1) * 3.4} L16 ${17 - (i - 1) * 3.4}`"
            :class="{ on: i <= filled }"
            fill="none"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
        />
    </svg>
</template>

<style scoped>
.badge path {
    stroke: var(--line-strong);
}
.badge path.on {
    stroke: var(--c);
}
</style>
