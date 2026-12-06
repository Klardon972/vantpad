<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Brand from '../components/Brand.vue';
import { auth, post } from '../lib/api';
import { loadMe, session } from '../lib/session';
const base = import.meta.env.BASE_URL;

// Anmelden, Registrieren (Token aus /vantpad im Spiel) und Passwort vergessen (neuer Token aus /vantpad)
type Mode = 'login' | 'register' | 'reset';
const route = useRoute();
const router = useRouter();
const mode = ref<Mode>((['register', 'reset'] as Mode[]).includes(route.query.mode as Mode) ? (route.query.mode as Mode) : 'login');
const username = ref('');
const password = ref('');
const password2 = ref('');
const token = ref('');
const error = ref('');
const notice = ref('');
const busy = ref(false);

watch(mode, () => {
    error.value = '';
    password.value = '';
    password2.value = '';
    token.value = '';
});

// Token beim Tippen in Vierergruppen setzen (wie im Spiel angezeigt)
function formatToken(v: string) {
    const raw = v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    token.value = raw.match(/.{1,4}/g)?.join('-') ?? '';
}
const tokenOk = computed(() => token.value.replace(/-/g, '').length === 12);
const pwMismatch = computed(() => mode.value !== 'login' && !!password2.value && password.value !== password2.value);
const pwShort = computed(() => mode.value !== 'login' && !!password.value && password.value.length < 8);
const userOk = computed(() => /^[A-Za-z0-9._-]{3,24}$/.test(username.value));

const canSubmit = computed(() => {
    if (busy.value) return false;
    if (mode.value === 'login') return !!username.value && !!password.value;
    const pw = password.value.length >= 8 && password.value === password2.value;
    return mode.value === 'register' ? tokenOk.value && userOk.value && pw : tokenOk.value && pw;
});

async function enter(t: string) {
    auth.set(t);
    await loadMe();
    const next = String(route.query.next ?? '/');
    // Mehrere Charaktere und noch keiner gewählt → zuerst auswählen
    if ((session.me?.characters.length ?? 0) > 1 && !session.me?.citizen) router.replace({ path: '/characters', query: { next } });
    else router.replace(next);
}

async function submit() {
    busy.value = true;
    error.value = '';
    notice.value = '';
    try {
        if (mode.value === 'login') {
            const r = await post<{ token: string }>('/api/auth/login', { username: username.value, password: password.value });
            await enter(r.token);
        } else if (mode.value === 'register') {
            const r = await post<{ token: string }>('/api/auth/register', { token: token.value, username: username.value, password: password.value });
            await enter(r.token);
        } else {
            const r = await post<{ username: string }>('/api/auth/reset-password', { token: token.value, password: password.value });
            mode.value = 'login';
            username.value = r.username;
            notice.value = 'Passwort geändert. Melde dich jetzt mit dem neuen Passwort an.';
        }
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = false;
    }
}

const title = computed(() => ({ login: 'Anmelden', register: 'Registrieren', reset: 'Neues Passwort' })[mode.value]);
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
                    <h1>{{ title }}</h1>
                    <p v-if="mode === 'login'" class="muted">Mit deinem VantPad-Konto. Deinen Benutzernamen siehst du im Spiel mit <b>/vantpad</b>.</p>
                    <p v-else-if="mode === 'register'" class="muted">Gib im Spiel <b>/vantpad</b> ein. Dort steht dein Registrierungstoken. Das Konto gilt für alle deine Charaktere.</p>
                    <p v-else class="muted">Gib im Spiel <b>/vantpad</b> ein und wähle „Passwort vergessen“. Dort steht der Token für ein neues Passwort.</p>
                </div>

                <label v-if="mode !== 'login'" class="field">
                    <span>Token aus dem Spiel</span>
                    <input :value="token" class="input big token" placeholder="XXXX-XXXX-XXXX" autocomplete="one-time-code" spellcheck="false" autofocus @input="formatToken(($event.target as HTMLInputElement).value)" />
                </label>
                <label v-if="mode !== 'reset'" class="field">
                    <span>Benutzername</span>
                    <input v-model.trim="username" class="input big" autocomplete="username" :autofocus="mode === 'login'" spellcheck="false" />
                    <small v-if="mode === 'register' && username && !userOk" class="hint bad">3 bis 24 Zeichen: Buchstaben ohne Umlaute, Ziffern, Punkt, Bindestrich, Unterstrich.</small>
                </label>
                <label class="field">
                    <span>{{ mode === 'login' ? 'Passwort' : 'Neues Passwort' }}</span>
                    <input v-model="password" class="input big" type="password" :autocomplete="mode === 'login' ? 'current-password' : 'new-password'" />
                    <small v-if="pwShort" class="hint bad">Mindestens 8 Zeichen.</small>
                </label>
                <label v-if="mode !== 'login'" class="field">
                    <span>Passwort wiederholen</span>
                    <input v-model="password2" class="input big" type="password" autocomplete="new-password" />
                    <small v-if="pwMismatch" class="hint bad">Die Passwörter stimmen nicht überein.</small>
                </label>

                <button class="btn primary big" :disabled="!canSubmit">
                    {{ busy ? 'Bitte warten …' : mode === 'login' ? 'Anmelden' : mode === 'register' ? 'Konto anlegen' : 'Passwort speichern' }}
                </button>
                <div v-if="notice" class="notice">{{ notice }}</div>
                <div v-if="error" class="error-box">{{ error }}</div>

                <div class="switch-links">
                    <template v-if="mode === 'login'">
                        <button type="button" class="linkbtn" @click="mode = 'register'">Noch kein Konto? Registrieren</button>
                        <button type="button" class="linkbtn" @click="mode = 'reset'">Passwort vergessen</button>
                    </template>
                    <button v-else type="button" class="linkbtn" @click="mode = 'login'">Zurück zur Anmeldung</button>
                </div>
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
    background: #0a0810;
    border-right: 1px solid var(--line);
}
.emblem {
    position: absolute;
    width: min(70%, 560px);
    left: 50%;
    top: 44%;
    transform: translate(-50%, -50%);
    opacity: 0.85;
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
    overflow-y: auto;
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
.token {
    font: 600 17px/1 Consolas, 'Cascadia Mono', monospace;
    letter-spacing: 0.12em;
}
.btn.big {
    font-size: 14px;
    margin-top: var(--s2);
}
.hint {
    font-size: 12px;
}
.hint.bad {
    color: var(--bad);
}
.notice {
    padding: var(--s3) var(--s4);
    border-radius: var(--r);
    border: 1px solid color-mix(in oklab, var(--ok) 35%, transparent);
    background: color-mix(in oklab, var(--ok) 8%, transparent);
    font-size: 13px;
}
.switch-links {
    display: flex;
    justify-content: space-between;
    gap: var(--s3);
    flex-wrap: wrap;
    padding-top: var(--s2);
    border-top: 1px solid var(--line);
}
.linkbtn {
    padding: 4px 0;
    border: 0;
    background: none;
    color: var(--text-2);
    font: 500 13px var(--font);
    cursor: pointer;
}
.linkbtn:hover {
    color: var(--text);
    text-decoration: underline;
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
