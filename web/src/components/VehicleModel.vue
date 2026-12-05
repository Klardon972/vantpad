<script setup lang="ts">
// Fahrzeugmodell mit Bild (FiveM-Doku) und Bezeichnung; fällt auf ein Symbol zurück, wenn kein Bild existiert.
import { computed, ref, watch } from 'vue';
import Icon from './Icon.vue';

export interface ModelInfo {
    name: string | null;
    label: string;
    manufacturer: string | null;
    className: string | null;
    hash: number | null;
    image: string | null;
    known: boolean;
}

const props = withDefaults(defineProps<{ info?: ModelInfo | null; raw?: string | null; size?: 'sm' | 'lg' }>(), { size: 'sm' });
const failed = ref(false);
watch(
    () => props.info?.image,
    () => (failed.value = false),
);
const label = computed(() => props.info?.label ?? (props.raw ? props.raw : 'Unbekannt'));
const sub = computed(() => [props.info?.manufacturer, props.info?.className].filter(Boolean).join(' · '));
</script>

<template>
    <span class="vmodel" :class="[size, { unknown: info && !info.known }]">
        <span class="pic">
            <img v-if="info?.image && !failed" :src="info.image" :alt="label" loading="lazy" @error="failed = true" />
            <Icon v-else name="vehicles" :size="size === 'lg' ? 56 : 18" />
        </span>
        <span class="txt">
            <span class="lbl">{{ label }}</span>
            <span v-if="sub" class="sub">{{ sub }}</span>
            <span v-if="size === 'lg' && info?.name" class="sub mono">{{ info.name }}</span>
        </span>
    </span>
</template>

<style scoped>
.vmodel {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
}
.pic {
    display: grid;
    place-items: center;
    flex: none;
    border-radius: 8px;
    background: color-mix(in srgb, var(--text, #fff) 5%, transparent);
    color: var(--faint, #888);
    overflow: hidden;
}
.sm .pic {
    width: 64px;
    height: 28px;
}
.lg .pic {
    width: 320px;
    height: 140px;
    border-radius: 12px;
}
.pic img {
    width: 100%;
    height: 100%;
    object-fit: contain;
}
.txt {
    display: flex;
    flex-direction: column;
    min-width: 0;
}
.lbl {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.lg .lbl {
    font-size: 1.35rem;
}
.sub {
    font-size: 0.78rem;
    color: var(--faint, #888);
}
.mono {
    font-family: ui-monospace, monospace;
}
.unknown .lbl {
    color: var(--faint, #888);
    font-weight: 500;
}
@media (max-width: 640px) {
    .lg {
        flex-direction: column;
        align-items: flex-start;
    }
    .lg .pic {
        width: 100%;
        max-width: 320px;
    }
}
</style>
