<script setup lang="ts">
// Einstieg aus dem Ingame-Tablet: /ingame?t=<Einmal-Token>
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { auth, post } from '../lib/api';
import { loadMe } from '../lib/session';

const route = useRoute();
const router = useRouter();
const error = ref('');

onMounted(async () => {
    const t = String(route.query.t ?? '');
    if (!t) {
        error.value = 'Kein Anmeldelink. Öffne das Tablet im Spiel erneut.';
        return;
    }
    try {
        const r = await post<{ token: string }>('/api/auth/ingame', { token: t });
        auth.set(r.token);
        await loadMe();
        router.replace(String(route.query.to ?? '/'));
    } catch (e: any) {
        error.value = e.message;
    }
});
</script>

<template>
    <div class="wrap">
        <div v-if="error" class="error-box">{{ error }}</div>
        <div v-else class="faint">Melde an…</div>
    </div>
</template>

<style scoped>
.wrap {
    height: 100%;
    display: grid;
    place-items: center;
    position: relative;
    z-index: 1;
}
</style>
