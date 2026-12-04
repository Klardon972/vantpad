<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Brand from '../components/Brand.vue';
const base = import.meta.env.BASE_URL;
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
    <div class="login">
        <section class="art">
            <img :src="`${base}brand/emblem.png`" alt="VantageRP" class="emblem" />
            <div class="art-text">
                <Brand size="lg" :emblem="false" />
                <p>Akten, Personal und Leitstelle der Fraktionen von Vantage City.</p>
            </div>
        </section>

        <section class="form-side">
            <form class="form" @submit.prevent="submit">
                <div>
                    <h1>Anmelden</h1>
                    <p class="muted">Mit deinem VantPad-Konto. Im Spiel meldet dich das Tablet automatisch an.</p>
                </div>
                <label class="field"><span>Benutzername</span><input v-model.trim="username" class="input big" autocomplete="username" autofocus /></label>
                <label class="field"><span>Passwort</span><input v-model="password" class="input big" type="password" autocomplete="current-password" /></label>
                <button class="btn primary big" :disabled="busy || !username || !password">{{ busy ? 'Melde an…' : 'Anmelden' }}</button>
                <div v-if="error" class="error-box">{{ error }}</div>
            </form>
        </section>
    </div>
</template>

<style scoped>
.login {
    position: relative;
    z-index: 1;
    height: 100%;
    display: grid;
    grid-template-columns: 1.15fr 1fr;
}
.art {
    position: relative;
    overflow: hidden;
    display: flex;
    align-items: flex-end;
    padding: var(--s7);
    background:
        radial-gradient(70% 60% at 45% 40%, color-mix(in oklab, var(--accent) 26%, transparent), transparent 70%),
        linear-gradient(160deg, #120d1e, #08060d);
    border-right: 1px solid var(--line);
}
.emblem {
    position: absolute;
    width: min(78%, 620px);
    left: 50%;
    top: 44%;
    transform: translate(-50%, -50%);
    opacity: 0.9;
    filter: drop-shadow(0 30px 80px rgba(139, 92, 246, 0.35));
    pointer-events: none;
}
.art-text {
    position: relative;
    display: grid;
    gap: 10px;
}
.art-text p {
    margin: 0;
    max-width: 40ch;
    color: #b7b0c8;
    font-size: 15px;
}
.form-side {
    display: grid;
    place-items: center;
    padding: var(--s6);
}
.form {
    width: min(380px, 100%);
    display: grid;
    gap: var(--s4);
}
.form h1 {
    font-size: 24px;
}
.form p {
    margin: 8px 0 var(--s2);
    font-size: 13.5px;
}
.big {
    height: 44px;
}
.btn.big {
    font-size: 14px;
    margin-top: var(--s2);
}
@media (max-width: 900px) {
    .login {
        grid-template-columns: 1fr;
    }
    .art {
        display: none;
    }
}
</style>
