<script setup lang="ts">
// Fahrzeug-/Einheitensymbol in der eingestellten Farbe (Emergency Dispatch, Livemap, Leitstelle)
import { computed } from 'vue';
import { inkOn, unitIcon } from '../lib/unitIcons';

const props = defineProps<{ icon: string | null | undefined; color?: string | null; size?: number }>();
const s = computed(() => props.size ?? 28);
const bg = computed(() => props.color || 'var(--surface-3)');
const fg = computed(() => (props.color ? inkOn(props.color) : 'var(--text)'));
</script>

<template>
    <span class="uib" :style="{ width: `${s}px`, height: `${s}px`, background: bg, color: fg }" :title="unitIcon(icon).label">
        <svg :width="s * 0.64" :height="s * 0.64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path :d="unitIcon(icon).d" />
        </svg>
    </span>
</template>

<style scoped>
.uib {
    display: inline-grid;
    place-items: center;
    flex: none;
    border-radius: 7px;
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
}
</style>
