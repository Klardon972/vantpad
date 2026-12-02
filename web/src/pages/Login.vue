<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { auth, post } from '../lib/api';
import { loadMe } from '../lib/session';

const route = useRoute();
const router = useRouter();
const username = ref('');
const password = ref('');
const error = ref('');
const busy = ref(false);

async function submit() {
    busy.value = true;
    error.value = '';
    try {
        const r = await post<{ token: string }>('/api/auth/login', { username: username.value, password: password.value });
        auth.set(r.token);
        await loadMe();
        router.replace(String(route.query.next ?? '/'));
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = false;
    }
}
</script>

<template>
    <div class="wrap">
        <form class="card" @submit.prevent="submit">
            <div class="brand">
                <svg width="28" height="28" viewBox="0 0 32 32"><path d="M6 7h5l5 13.5L21 7h5l-8 19h-4z" fill="currentColor" /><rect x="22" y="22" width="4" height="4" rx="1.2" fill="var(--accent)" /></svg>
                <span>VantPad</span>
            </div>
            <label class="field"><span>Benutzername</span><input v-model.trim="username" class="input" autocomplete="username" autofocus /></label>
            <label class="field"><span>Passwort</span><input v-model="password" class="input" type="password" autocomplete="current-password" /></label>
            <button class="btn primary full" :disabled="busy || !username || !password">{{ busy ? 'Melde an…' : 'Anmelden' }}</button>
            <div v-if="error" class="error-box">{{ error }}</div>
            <p class="faint small">Im Spiel meldest du dich automatisch über das Tablet an.</p>
        </form>
    </div>
</template>

<style scoped>
.wrap {
    position: relative;
    z-index: 1;
    height: 100%;
    display: grid;
    place-items: center;
    padding: var(--s5);
}
.card {
    width: min(380px, 100%);
    display: grid;
    gap: var(--s4);
    padding: var(--s6);
    border-radius: var(--r-lg);
    background: var(--glass);
    backdrop-filter: blur(20px);
    border: 1px solid var(--line);
    box-shadow: var(--shadow);
}
.brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-weight: 600;
    font-size: 17px;
    margin-bottom: var(--s2);
}
.full {
    justify-content: center;
}
.small {
    font-size: 12px;
    margin: 0;
}
</style>
