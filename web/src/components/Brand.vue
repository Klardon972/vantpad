<script setup lang="ts">
// VantageRP-Logo (Original-Grafik vom Server): silbernes „VANTAGE“, violettes Glitzer-„RP“.
// Im hellen Design eine Fassung mit dunklem „VANTAGE“, damit es auf Weiß lesbar bleibt.
const base = import.meta.env.BASE_URL;
withDefaults(defineProps<{ size?: 'sm' | 'md' | 'lg'; sub?: string }>(), { size: 'md' });
</script>

<template>
    <div class="brand" :class="size">
        <img :src="`${base}brand/logo.png`" alt="VantageRP" class="logo brand-on-dark" />
        <img :src="`${base}brand/logo-dark.png`" alt="VantageRP" class="logo brand-on-light" />
        <div v-if="sub" class="sub">{{ sub }}</div>
    </div>
</template>

<style scoped>
.brand {
    display: grid;
    justify-items: start;
    gap: 4px;
}
.logo {
    display: block;
    height: 30px;
    width: auto;
    max-width: 100%;
    object-fit: contain;
}
.sub {
    font-size: 11.5px;
    color: var(--text-3);
    font-weight: 550;
    padding-left: 2px;
}
.sm .logo {
    height: 20px;
}
.lg .logo {
    height: 64px;
}
.lg .sub {
    font-size: 13px;
}
</style>
