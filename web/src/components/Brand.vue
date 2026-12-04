<script setup lang="ts">
// VantageRP-Marke: Signet (Original-Grafik) + Wortmarke. "VANTAGE" breit und silbern, "RP" violett mit Glitzer
// wie im Server-Logo. Die Wortmarke ist als Schrift gesetzt, damit sie in jeder Größe scharf bleibt.
const base = import.meta.env.BASE_URL;
withDefaults(defineProps<{ size?: 'sm' | 'md' | 'lg'; emblem?: boolean; sub?: string }>(), { size: 'md', emblem: true });
</script>

<template>
    <div class="brand" :class="size">
        <img v-if="emblem" :src="`${base}brand/emblem-128.png`" alt="" class="emblem" />
        <div class="words">
            <div class="mark"><span class="v">VANTAGE</span><span class="rp">RP</span></div>
            <div v-if="sub" class="sub">{{ sub }}</div>
        </div>
    </div>
</template>

<style scoped>
.brand {
    display: flex;
    align-items: center;
    gap: 10px;
}
.emblem {
    width: 38px;
    height: 38px;
    object-fit: contain;
    filter: drop-shadow(0 4px 14px color-mix(in oklab, var(--accent) 45%, transparent));
}
.words {
    display: grid;
    gap: 1px;
    min-width: 0;
}
.mark {
    font: 800 15px/1 var(--display);
    letter-spacing: 0.02em;
    font-stretch: 125%;
    display: flex;
    align-items: baseline;
    white-space: nowrap;
}
.v {
    background: linear-gradient(180deg, #ffffff 15%, #c9c4d8 60%, #ece9f4);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
}
[data-theme='light'] .v {
    background: linear-gradient(180deg, #2a2438, #514a63);
    -webkit-background-clip: text;
    background-clip: text;
}
.rp {
    margin-left: 1px;
    font-style: italic;
    font-weight: 900;
    transform: skewX(-6deg);
    /* Glitzer: Violett-Verlauf plus feine Lichtpunkte, wie im Logo */
    background:
        radial-gradient(1px 1px at 20% 30%, #fff 50%, transparent 51%),
        radial-gradient(1px 1px at 60% 70%, #fff 50%, transparent 51%),
        radial-gradient(1px 1px at 80% 20%, #f3e8ff 50%, transparent 51%),
        radial-gradient(1px 1px at 40% 85%, #f3e8ff 50%, transparent 51%),
        linear-gradient(160deg, #c084fc, #8b5cf6 45%, #6d28d9);
    background-size: 7px 7px, 9px 9px, 11px 11px, 6px 6px, 100% 100%;
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    filter: drop-shadow(0 0 8px rgba(139, 92, 246, 0.45));
}
.sub {
    font-size: 11.5px;
    color: var(--text-3);
    font-weight: 550;
}
.sm .emblem {
    width: 28px;
    height: 28px;
}
.sm .mark {
    font-size: 12px;
}
.lg .emblem {
    width: 64px;
    height: 64px;
}
.lg .mark {
    font-size: 26px;
}
.lg .sub {
    font-size: 13px;
}
</style>
