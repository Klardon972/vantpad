<script setup lang="ts">
// Einstieg aus dem Ingame-Tablet: /ingame?t=<Einmal-Token>
// Hinein geht es nur über das eigene Konto: ohne Konto → Hinweis auf /vantpad und Registrierung,
// nach dem Abmelden oder beim ersten Mal → Passwort. Solange man angemeldet bleibt, öffnet das Tablet direkt.
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiError, auth, post } from '../lib/api';
import { loadMe } from '../lib/session';

const base = import.meta.env.BASE_URL;
const route = useRoute();
const router = useRouter();
const t = String(route.query.t ?? '');
type State = 'checking' | 'password' | 'register' | 'error';
const state = ref<State>('checking');
const error = ref('');
const username = ref('');
const password = ref('');
const busy = ref(false);
const pwInput = ref<HTMLInputElement | null>(null);

async function attempt(pw?: string) {
    busy.value = true;
    error.value = '';
    try {
        const r = await post<{ token: string }>('/api/auth/ingame', { token: t, session: auth.token, password: pw ?? null });
        auth.set(r.token);
        await loadMe();
        router.replace(String(route.query.to ?? '/'));
    } catch (e: any) {
        const d = e instanceof ApiError ? e.data : null;
        if (d?.need === 'register') {
            auth.set(null);
            state.value = 'register';
        } else if (d?.need === 'password') {
            // Alte Sitzung (anderes Konto/abgemeldet) verwerfen
            if (!pw) auth.set(null);
            username.value = d.username ?? '';
            state.value = 'password';
            if (pw) error.value = e.message;
            password.value = '';
            setTimeout(() => pwInput.value?.focus(), 30);
        } else {
            state.value = 'error';
            error.value = e.message;
        }
    } finally {
        busy.value = false;
    }
}

onMounted(() => {
    if (!t) {
        state.value = 'error';
        error.value = 'Kein Anmeldelink. Schließe das Tablet und öffne es erneut.';
        return;
    }
    attempt();
});

// Neuer Versuch nach der Registrierung: Hülle fordert einen frischen Anmeldelink an
function relogin() {
    window.parent.postMessage({ type: 'vantpad:relogin' }, '*');
}

// Der Anmeldelink gilt 15 Minuten. Die Seite wird oft schon im Hintergrund vorgeladen – wartet sie länger
// auf das Passwort, rechtzeitig einen frischen Link holen (sonst schlägt die Anmeldung mit „abgelaufen“ fehl).
let refresh = 0;
watch(state, (s) => {
    clearTimeout(refresh);
    if ((s === 'password' || s === 'register') && window.parent !== window) {
        refresh = window.setTimeout(() => {
            if (!password.value) relogin();
        }, 13 * 60_000);
    }
});
onUnmounted(() => clearTimeout(refresh));
</script>

<template>
    <div class="wrap">
        <div v-if="state === 'checking'" class="faint">Melde an …</div>

        <form v-else-if="state === 'password'" class="card" @submit.prevent="attempt(password)">
            <img :src="`${base}brand/logo.png`" alt="" class="logo brand-on-dark" />
            <img :src="`${base}brand/logo-dark.png`" alt="" class="logo brand-on-light" />
            <div>
                <h1>Anmelden</h1>
                <p class="muted">VantPad-Konto <b>{{ username }}</b></p>
            </div>
            <label class="field">
                <span>Passwort</span>
                <input ref="pwInput" v-model="password" class="input big" type="password" autocomplete="current-password" />
            </label>
            <button class="btn primary big" :disabled="busy || !password">{{ busy ? 'Bitte warten …' : 'Anmelden' }}</button>
            <div v-if="error" class="error-box">{{ error }}</div>
            <p class="faint small">Passwort vergessen? Gib im Spiel <b>/vantpad</b> ein und wähle „Passwort vergessen“.</p>
        </form>

        <div v-else-if="state === 'register'" class="card">
            <img :src="`${base}brand/logo.png`" alt="" class="logo brand-on-dark" />
            <img :src="`${base}brand/logo-dark.png`" alt="" class="logo brand-on-light" />
            <div>
                <h1>Noch kein Konto</h1>
                <p class="muted">Das VantPad läuft nur mit deinem eigenen Konto.</p>
            </div>
            <ol class="steps">
                <li>Schließe das Tablet und gib im Chat <b>/vantpad</b> ein.</li>
                <li>Kopiere den Registrierungstoken.</li>
                <li>Öffne VantPad im Browser, wähle „Registrieren“ und lege Benutzername und Passwort fest.</li>
                <li>Danach das Tablet erneut öffnen und mit dem Passwort anmelden.</li>
            </ol>
            <button class="btn big" @click="relogin">Erneut prüfen</button>
        </div>

        <div v-else class="card">
            <div class="error-box">{{ error }}</div>
            <button class="btn big" @click="relogin">Erneut versuchen</button>
        </div>
    </div>
</template>

<style scoped>
.wrap {
    height: 100%;
    display: grid;
    place-items: center;
    position: relative;
    z-index: 1;
    padding: var(--s5);
    overflow-y: auto;
}
.card {
    width: min(380px, 100%);
    display: grid;
    gap: var(--s4);
}
.logo {
    height: 34px;
    width: auto;
    justify-self: start;
}
h1 {
    font-size: 22px;
}
.card p {
    margin: 6px 0 0;
    font-size: 13.5px;
}
.small {
    font-size: 12.5px;
}
.big {
    height: 44px;
}
.steps {
    margin: 0;
    padding-left: 20px;
    display: grid;
    gap: 6px;
    font-size: 13.5px;
    color: var(--text-2);
}
</style>
