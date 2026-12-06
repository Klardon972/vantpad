<script setup lang="ts">
// Charakterwahl nach der Anmeldung im Browser: Fraktion und Rang des Charakters bestimmen die Rechte in VantPad.
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Brand from '../components/Brand.vue';
import { auth, post } from '../lib/api';
import { loadMe, session } from '../lib/session';

const route = useRoute();
const router = useRouter();
const error = ref('');
const busy = ref<string | null>(null);

async function pick(identifier: string) {
    busy.value = identifier;
    error.value = '';
    try {
        await post('/api/auth/character', { identifier });
        await loadMe();
        router.replace(String(route.query.next ?? '/'));
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = null;
    }
}

async function logout() {
    await post('/api/auth/logout').catch(() => {});
    auth.set(null);
    session.me = null;
    router.replace('/login');
}
</script>

<template>
    <div class="wrap">
        <div class="box">
            <Brand sub="VantPad" />
            <div>
                <h1>Charakter wählen</h1>
                <p class="muted">Mit welchem Charakter arbeitest du? Rechte und Fraktion richten sich nach seinem Job. Wechseln kannst du jederzeit über deinen Ausweis links oben.</p>
            </div>
            <ul v-if="session.me?.characters.length" class="chars">
                <li v-for="c in session.me.characters" :key="c.identifier">
                    <button class="char" :class="{ active: session.me.citizen?.identifier === c.identifier }" :disabled="!!busy" @click="pick(c.identifier)">
                        <span class="bar" :style="{ background: c.faction?.color ?? 'var(--line-strong)' }" />
                        <span class="who">
                            <span class="name">{{ c.firstname }} {{ c.lastname }}</span>
                            <span class="muted small">
                                <template v-if="c.faction">{{ c.faction.label }}<template v-if="c.rank"> · {{ c.rank }}</template></template>
                                <template v-else>Keine Fraktion in VantPad ({{ c.job }})</template>
                            </span>
                        </span>
                        <span v-if="session.me.citizen?.identifier === c.identifier" class="chip accent">aktuell</span>
                        <span v-else class="go">{{ busy === c.identifier ? '…' : 'Wählen' }}</span>
                    </button>
                </li>
            </ul>
            <p v-else class="muted">Zu deinem Konto wurden keine Charaktere gefunden. Melde dich einmal im Spiel an.</p>
            <div v-if="error" class="error-box">{{ error }}</div>
            <div class="foot">
                <button class="btn ghost sm" @click="logout">Abmelden</button>
                <router-link v-if="session.me?.citizen" :to="String(route.query.next ?? '/')" class="btn ghost sm">Abbrechen</router-link>
            </div>
        </div>
    </div>
</template>

<style scoped>
.wrap {
    position: relative;
    z-index: 1;
    min-height: 100%;
    display: grid;
    place-items: center;
    padding: var(--s5);
}
.box {
    width: min(520px, 100%);
    display: grid;
    gap: var(--s5);
}
h1 {
    font-size: 22px;
}
.box p {
    margin: 6px 0 0;
    font-size: 13.5px;
}
.chars {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--s2);
}
.char {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 14px;
    min-height: 60px;
    padding: 0 16px 0 0;
    border-radius: var(--r);
    border: 1px solid var(--line-strong);
    background: var(--surface);
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
}
.char:hover:not(:disabled) {
    background: var(--surface-2);
    border-color: color-mix(in oklab, var(--text) 22%, transparent);
}
.char.active {
    border-color: var(--accent-line);
}
.bar {
    align-self: stretch;
    width: 4px;
    flex: none;
}
.who {
    flex: 1;
    min-width: 0;
    display: grid;
}
.name {
    font-weight: 650;
    font-size: 15px;
}
.small {
    font-size: 12.5px;
}
.go {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-2);
}
.foot {
    display: flex;
    justify-content: space-between;
}
</style>
