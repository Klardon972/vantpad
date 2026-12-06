<script setup lang="ts">
import { ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import { post } from '../lib/api';
import { visibleNav } from '../lib/nav';
import { loadMe, session } from '../lib/session';

const accents = ['#8b5cf6', '#6366f1', '#0ea5e9', '#14b8a6', '#f5a524', '#f43f5e'];
const error = ref('');

function moveNav(id: string, dir: -1 | 1) {
    const ids = visibleNav.value.map((n) => n.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    session.prefs.navOrder = ids;
}

async function pickChar(identifier: string | null) {
    try {
        await post('/api/auth/character', { identifier });
        await loadMe();
    } catch (e: any) {
        error.value = e.message;
    }
}
</script>

<template>
    <div class="page">
        <PageHeader sub="Änderungen werden automatisch gespeichert." />

        <section class="row">
            <div>
                <h2>Erscheinungsbild</h2>
                <p class="muted">Hell, dunkel oder wie dein System.</p>
            </div>
            <div class="seg">
                <button v-for="(l, k) in { dark: 'Dunkel', light: 'Hell', system: 'System' }" :key="k" :class="{ on: session.prefs.theme === k }" @click="session.prefs.theme = k">{{ l }}</button>
            </div>
        </section>

        <section class="row">
            <div>
                <h2>Akzentfarbe</h2>
                <p class="muted">Für Markierungen, Schaltflächen und Fokus.</p>
            </div>
            <div class="accents">
                <button v-for="a in accents" :key="a" class="acc" :class="{ on: session.prefs.accent === a }" :style="{ background: a }" :aria-label="a" @click="session.prefs.accent = a" />
                <input v-model="session.prefs.accent" type="color" class="acc custom" title="Eigene Farbe" />
            </div>
        </section>

        <section class="row">
            <div>
                <h2>Darstellung</h2>
                <p class="muted">Kompakt zeigt mehr Zeilen auf einmal.</p>
            </div>
            <div class="seg">
                <button :class="{ on: session.prefs.density === 'comfortable' }" @click="session.prefs.density = 'comfortable'">Ausführlich</button>
                <button :class="{ on: session.prefs.density === 'compact' }" @click="session.prefs.density = 'compact'">Kompakt</button>
            </div>
        </section>

        <section class="row top">
            <div>
                <h2>Navigation</h2>
                <p class="muted">Reihenfolge der Bereiche in der Seitenleiste.</p>
            </div>
            <ul class="order">
                <li v-for="(n, i) in visibleNav" :key="n.id">
                    <span class="faint">{{ i + 1 }}</span>
                    <span class="grow">{{ n.label }}</span>
                    <button class="btn ghost sm" :disabled="i === 0" @click="moveNav(n.id, -1)">↑</button>
                    <button class="btn ghost sm" :disabled="i === visibleNav.length - 1" @click="moveNav(n.id, 1)">↓</button>
                </li>
            </ul>
        </section>

        <section v-if="session.me?.characters.length" class="row top">
            <div>
                <h2>Charakter</h2>
                <p class="muted">Im Browser wählst du, mit welchem Charakter du arbeitest. Fraktion und Rechte richten sich nach ihm. Im Spiel geschieht das automatisch.</p>
            </div>
            <ul class="order">
                <li v-for="c in session.me.characters" :key="c.identifier">
                    <span class="grow">{{ c.firstname }} {{ c.lastname }} <span class="faint">· {{ c.faction ? c.faction.label + (c.rank ? ', ' + c.rank : '') : c.job }}</span></span>
                    <span v-if="session.me.citizen?.identifier === c.identifier" class="chip accent">aktiv</span>
                    <button v-else class="btn sm" @click="pickChar(c.identifier)">Wählen</button>
                </li>
            </ul>
        </section>
        <div v-if="error" class="error-box">{{ error }}</div>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 860px;
}
.row {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: var(--s5);
    align-items: center;
    padding: var(--s5) 0;
    border-bottom: 1px solid var(--line);
}
.row.top {
    align-items: start;
}
.row p {
    margin: 4px 0 0;
    font-size: 13px;
}
.seg {
    display: flex;
    gap: 2px;
    padding: 3px;
    border-radius: var(--r-sm);
    background: var(--surface-2);
    border: 1px solid var(--line);
}
.seg button {
    height: 28px;
    padding: 0 12px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--text-2);
    font: 500 12.5px var(--font);
    cursor: pointer;
}
.seg button.on {
    background: var(--surface-3);
    color: var(--text);
}
.accents {
    display: flex;
    gap: 8px;
}
.acc {
    width: 26px;
    height: 26px;
    border-radius: 50%;
    border: 2px solid transparent;
    cursor: pointer;
    padding: 0;
    outline: 1px solid var(--line-strong);
}
.acc.on {
    border-color: var(--bg);
    outline: 2px solid var(--text);
}
.custom {
    background: conic-gradient(red, yellow, lime, aqua, blue, magenta, red);
    appearance: none;
    overflow: hidden;
}
.custom::-webkit-color-swatch {
    opacity: 0;
}
.order {
    list-style: none;
    margin: 0;
    padding: 0;
    min-width: 300px;
    display: grid;
    gap: 2px;
}
.order li {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 34px;
    font-size: 13px;
}
.grow {
    flex: 1;
}
@media (max-width: 759px) {
    .order {
        min-width: 0;
    }
}
</style>
