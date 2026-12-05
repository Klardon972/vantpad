<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { closeDialog, dialog } from '../lib/dialog';

const inputEl = ref<HTMLInputElement>();
const okEl = ref<HTMLButtonElement>();
watch(
    () => dialog.open,
    async (o) => {
        if (!o) return;
        await nextTick();
        (dialog.input ? inputEl.value : okEl.value)?.focus();
    },
);

function ok() {
    if (dialog.input) {
        if (dialog.input.required && !dialog.input.value.trim()) return inputEl.value?.focus();
        closeDialog(dialog.input.value.trim());
    } else closeDialog(true);
}
function onKey(e: KeyboardEvent) {
    // Esc schließt nur den Dialog, nicht das Tablet
    if (e.key === 'Escape') {
        e.stopPropagation();
        closeDialog(dialog.input ? null : false);
    }
}
</script>

<template>
    <Transition name="dlg">
        <div v-if="dialog.open" class="dlg-bg" @click.self="closeDialog(dialog.input ? null : false)" @keydown.capture="onKey">
            <form class="dlg panel" role="alertdialog" aria-modal="true" @submit.prevent="ok">
                <h3 v-if="dialog.title">{{ dialog.title }}</h3>
                <p class="dlg-text">{{ dialog.text }}</p>
                <input v-if="dialog.input" ref="inputEl" v-model="dialog.input.value" class="input" :placeholder="dialog.input.placeholder" maxlength="255" />
                <div class="dlg-actions">
                    <button type="button" class="btn ghost" @click="closeDialog(dialog.input ? null : false)">Abbrechen</button>
                    <button ref="okEl" type="submit" class="btn" :class="dialog.danger ? 'danger' : 'primary'">{{ dialog.confirmLabel }}</button>
                </div>
            </form>
        </div>
    </Transition>
</template>

<style scoped>
.dlg-bg {
    position: fixed;
    inset: 0;
    z-index: 9000;
    display: grid;
    place-items: center;
    background: rgba(6, 4, 12, 0.55);
    backdrop-filter: blur(3px);
}
.dlg {
    width: min(440px, 92vw);
    padding: 20px;
    display: flex;
    flex-direction: column;
    gap: 14px;
}
.dlg h3 {
    margin: 0;
}
.dlg-text {
    margin: 0;
    line-height: 1.5;
    white-space: pre-line;
}
.dlg-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
}
.dlg-enter-active,
.dlg-leave-active {
    transition: opacity 0.14s ease;
}
.dlg-enter-active .dlg,
.dlg-leave-active .dlg {
    transition: transform 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
}
.dlg-enter-from,
.dlg-leave-to {
    opacity: 0;
}
.dlg-enter-from .dlg,
.dlg-leave-to .dlg {
    transform: translateY(8px) scale(0.98);
}
</style>
