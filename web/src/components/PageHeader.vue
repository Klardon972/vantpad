<script setup lang="ts">
// Seitenkopf: Titel steht in der Kopfleiste. Hier nur Kontext (eine Zeile) und Aktionen.
defineProps<{ title?: string; sub?: string }>();
</script>

<template>
    <header class="ph">
        <div class="ph-text">
            <h1 v-if="title">{{ title }}</h1>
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
    min-height: 32px;
}
.ph-text {
    display: grid;
    gap: 4px;
}
.ph p {
    margin: 0;
    font-size: 13.5px;
    max-width: 70ch;
}
.ph-actions {
    display: flex;
    gap: var(--s2);
    align-items: center;
}
@media (max-width: 759px) {
    .ph {
        flex-wrap: wrap;
        align-items: flex-start;
    }
    .ph-actions {
        flex-wrap: wrap;
    }
}
</style>
