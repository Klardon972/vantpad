<script setup lang="ts">
defineProps<{ title: string; sub?: string }>();
</script>

<template>
    <header class="ph">
        <div>
            <h1>{{ title }}</h1>
            <p v-if="sub" class="muted">{{ sub }}</p>
        </div>
        <div class="ph-actions"><slot /></div>
    </header>
</template>

<style scoped>
.ph {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--s4);
    margin-bottom: var(--s5);
}
.ph p {
    margin: 4px 0 0;
    font-size: 13px;
}
.ph-actions {
    display: flex;
    gap: var(--s2);
}
</style>
