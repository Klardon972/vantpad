<script setup lang="ts">
// Fahrzeugsymbol (gefülltes Piktogramm) in der eingestellten Farbe, ohne Kasten
import { computed } from 'vue';
import { unitIcon } from '../lib/unitIcons';

const props = defineProps<{ icon: string | null | undefined; color?: string | null; size?: number }>();
const s = computed(() => props.size ?? 22);
</script>

<template>
    <svg class="uib" :width="s" :height="s" viewBox="0 0 24 24" :style="{ color: color || 'var(--text-2)' }" fill="currentColor" role="img" :aria-label="unitIcon(icon).label">
        <title>{{ unitIcon(icon).label }}</title>
        <path :d="unitIcon(icon).d" />
    </svg>
</template>

<style scoped>
.uib {
    flex: none;
}
</style>
