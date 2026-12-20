<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Brand from './components/Brand.vue';
import AppDialog from './components/AppDialog.vue';
import CommandPalette from './components/CommandPalette.vue';
import ImageViewer from './components/ImageViewer.vue';
import Icon from './components/Icon.vue';
import NotificationBell from './components/NotificationBell.vue';
import SuperuserSwitch from './components/SuperuserSwitch.vue';
import RankBadge from './components/RankBadge.vue';
import { NUI, auth, post } from './lib/api';
import { visibleNav } from './lib/nav';
import { dialog } from './lib/dialog';
import { session } from './lib/session';

const route = useRoute();
const router = useRouter();
const bare = computed(() => !!route.meta.bare);
const palette = ref(false);
// Schmale Darstellung (Tablet hochkant): Seitenleiste als ausklappbares Menü
const navOpen = ref(false);
watch(() => route.fullPath, () => (navOpen.value = false));
const inTablet = window.parent !== window;
const rotateTablet = () => window.parent.postMessage({ type: 'vantpad:rotate' }, '*');
// Breite Darstellung: Seitenleiste auf Symbole einklappen (gespeichert im Konto)
const collapsed = computed(() => !!session.prefs.navCollapsed);
const toggleCollapsed = () => (session.prefs.navCollapsed = !session.prefs.navCollapsed);
const now = ref(new Date());
let clock: number | undefined;

const me = computed(() => session.me);
const initials = computed(() => {
    const c = me.value?.citizen;
    if (c) return `${c.firstname[0] ?? ''}${c.lastname[0] ?? ''}`.toUpperCase();
    return (me.value?.account.username ?? '?').slice(0, 2).toUpperCase();
});
const displayName = computed(() => {
    const c = me.value?.citizen;
    return c ? `${c.firstname} ${c.lastname}` : (me.value?.account.username ?? '');
});
// Ausweis führt im Browser bei mehreren Charakteren zur Charakterwahl, sonst zu den Einstellungen
const idcardTo = computed(() => ((me.value?.characters.length ?? 0) > 1 ? { path: '/characters', query: { next: route.fullPath } } : '/settings'));
const presence = computed(() => {
    const p = me.value?.presence;
    if (!me.value?.citizen) return { cls: '', text: me.value?.account.superadmin ? 'Verwaltung' : 'Kein Charakter' };
    if (p?.onDuty) return { cls: 'ok', text: 'Im Dienst' };
    if (p?.online) return { cls: 'warn', text: 'Außer Dienst' };
    return { cls: '', text: 'Nicht im Spiel' };
});

// Navigation in Gruppen: Arbeit (Register, Akten), Fraktion (Personal, Verwaltung)
const workIds = new Set(['home', 'citizens', 'vehicles', 'wanted', 'documents', 'dispatch', 'livemap', 'calendar', 'mail', 'laws', 'timeclock', 'patients', 'orders', 'wiki', 'qualifications']);
const navWork = computed(() => visibleNav.value.filter((n) => workIds.has(n.id)));
const navAdmin = computed(() => visibleNav.value.filter((n) => !workIds.has(n.id)));

const pageTitle = computed(() => {
    const hit = [...visibleNav.value].sort((a, b) => b.to.length - a.to.length).find((n) => (n.to === '/' ? route.path === '/' : route.path.startsWith(n.to)));
    if (route.path.startsWith('/settings')) return 'Einstellungen';
    return hit?.label ?? 'VantPad';
});

function onKey(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        palette.value = !palette.value;
    }
    // Strg+B klappt die Seitenleiste ein/aus
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleCollapsed();
    }
    // Im Ingame-Tablet schließt Esc das Tablet (sofern keine Palette offen ist)
    // F6 dreht das Tablet (auch wenn der Fokus in der Oberfläche liegt)
    if (e.key === 'F6' && inTablet) {
        e.preventDefault();
        rotateTablet();
    }
    if (e.key === 'Escape' && navOpen.value) {
        navOpen.value = false;
        return;
    }
    if (e.key === 'Escape' && !palette.value && !dialog.open && window.parent !== window) window.parent.postMessage({ type: 'vantpad:close' }, '*');
}
onMounted(() => {
    window.addEventListener('keydown', onKey);
    clock = window.setInterval(() => (now.value = new Date()), 15000);
});
onUnmounted(() => {
    window.removeEventListener('keydown', onKey);
    clearInterval(clock);
});

async function logout() {
    await post('/api/auth/logout').catch(() => {});
    auth.set(null);
    session.me = null;
    // Im Tablet: Hülle holt einen neuen Anmeldelink, die Anmeldeseite fragt dann das Passwort ab
    if (window.parent !== window) window.parent.postMessage({ type: 'vantpad:relogin' }, '*');
    else router.push('/login');
}

function isActive(to: string) {
    return to === '/' ? route.path === '/' : route.path.startsWith(to);
}
</script>

<template>
    <AppDialog />
    <router-view v-if="bare" />
    <div v-else-if="me" class="shell" :class="{ 'nav-open': navOpen, collapsed }">
        <div class="rail-scrim" @click="navOpen = false" />
        <aside class="rail">
            <router-link to="/" class="brandlink"><Brand sub="VantPad" /></router-link>

            <!-- Dienstausweis -->
            <router-link :to="idcardTo" class="idcard" :title="collapsed ? `${displayName} · ${presence.text}` : me.characters.length > 1 ? 'Charakter wechseln' : 'Einstellungen'" :style="{ '--fc': me.faction?.color ?? 'var(--accent)' }">
                <div class="stripe" />
                <div class="id-top">
                    <div class="avatar">{{ initials }}</div>
                    <div class="id-who">
                        <div class="id-name">{{ displayName }}</div>
                        <div class="id-faction">{{ me.faction?.label ?? (me.account.superuser ? 'Superuser' : 'Ohne Fraktion') }}</div>
                    </div>
                </div>
                <div class="id-bottom">
                    <div v-if="me.rank" class="id-rank">
                        <RankBadge :grade="me.rank.grade" :max="me.rank.maxGrade" :color="me.faction?.color" :size="16" />
                        <span>{{ me.rank.label }}</span>
                    </div>
                    <div v-else class="id-rank faint">{{ me.account.username ?? '' }}</div>
                    <div class="id-state"><span class="dot" :class="presence.cls" />{{ presence.text }}</div>
                </div>
            </router-link>

            <nav>
                <router-link v-for="n in navWork" :key="n.id" :to="n.to" class="nav-item" :class="{ active: isActive(n.to) }" :title="collapsed ? n.label : undefined">
                    <Icon :name="n.icon" />
                    <span>{{ n.label }}</span>
                </router-link>
                <template v-if="navAdmin.length">
                    <div class="nav-sep">Verwaltung</div>
                    <router-link v-for="n in navAdmin" :key="n.id" :to="n.to" class="nav-item" :class="{ active: isActive(n.to) }" :title="collapsed ? n.label : undefined">
                        <Icon :name="n.icon" />
                        <span>{{ n.label }}</span>
                    </router-link>
                </template>
                <template v-if="session.prefs.pinned.length">
                    <div class="nav-sep">Angeheftet</div>
                    <router-link v-for="p in session.prefs.pinned" :key="p.to" :to="p.to" class="nav-item small" :title="collapsed ? p.label : undefined">
                        <Icon name="pin" :size="15" />
                        <span>{{ p.label }}</span>
                    </router-link>
                </template>
            </nav>

            <div class="rail-foot">
                <router-link to="/settings" class="btn ghost sm foot-settings" :class="{ on: isActive('/settings') }" title="Einstellungen"><Icon name="settings" :size="15" /> <span>Einstellungen</span></router-link>
                <div class="foot-btns">
                    <button class="btn ghost sm iconbtn collapse-btn" :title="collapsed ? 'Seitenleiste ausklappen (Strg+B)' : 'Seitenleiste einklappen (Strg+B)'" :aria-label="collapsed ? 'Seitenleiste ausklappen' : 'Seitenleiste einklappen'" @click="toggleCollapsed">
                        <Icon :name="collapsed ? 'chevron' : 'back'" :size="15" />
                    </button>
                    <button class="btn ghost sm iconbtn" title="Abmelden" @click="logout"><Icon name="logout" :size="15" /></button>
                </div>
            </div>
        </aside>

        <div class="stage">
            <div v-if="NUI" class="fallback-bar">Notbetrieb: Der VantPad-Server ist gerade nicht erreichbar. VantPad läuft über den Spielserver, alles wird gespeichert und automatisch übertragen, sobald der Server wieder da ist.</div>
            <header class="topbar">
                <button class="tb-menu iconbtn btn ghost sm" title="Menü" aria-label="Menü" @click="navOpen = !navOpen"><Icon name="menu" :size="18" /></button>
                <div class="tb-title">{{ pageTitle }}</div>
                <button class="search-trigger" @click="palette = true">
                    <Icon name="search" :size="16" />
                    <span class="st-long">Person, Kennzeichen oder Bereich suchen</span>
                    <span class="st-short">Suchen</span>
                    <kbd>Strg K</kbd>
                </button>
                <button v-if="inTablet" class="btn ghost sm iconbtn tb-rotate" title="Tablet drehen: hochkant / quer (F6)" aria-label="Tablet drehen" @click="rotateTablet">
                    <Icon name="rotate" :size="16" />
                </button>
                <SuperuserSwitch />
                <NotificationBell class="tb-bell" />
                <div class="tb-clock">
                    <span class="time">{{ now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) }}</span>
                    <span class="date">{{ now.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' }) }}</span>
                </div>
            </header>
            <main class="main">
                <!-- Kein Übergang: sofortiger Seitenwechsel, und kein Hängenbleiben, wenn das Tablet verborgen ist -->
                <router-view :key="route.path" />
            </main>
        </div>

        <CommandPalette v-model="palette" />
        <ImageViewer />
    </div>
</template>

<style scoped>
.fallback-bar {
    padding: 6px 16px;
    font-size: 12.5px;
    font-weight: 600;
    background: color-mix(in oklab, var(--warn) 22%, transparent);
    color: var(--warn);
    border-bottom: 1px solid color-mix(in oklab, var(--warn) 40%, transparent);
}
.shell {
    position: relative;
    z-index: 1;
    display: grid;
    grid-template-columns: 252px 1fr;
    height: 100%;
}
.rail {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
    padding: var(--s4) var(--s3) var(--s3);
    background: var(--surface);
    border-right: 1px solid var(--line);
    min-height: 0;
}
.brandlink {
    padding: 2px 6px 4px;
}

/* Dienstausweis */
.idcard {
    --fc: var(--accent);
    position: relative;
    display: grid;
    gap: 12px;
    padding: 12px 12px 10px 16px;
    border-radius: var(--r);
    background: var(--bg);
    border: 1px solid var(--line-strong);
    overflow: hidden;
    transition: border-color 0.15s;
}
.idcard:hover {
    border-color: color-mix(in oklab, var(--text) 22%, transparent);
}
.stripe {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 3px;
    background: var(--fc);
}
.id-top {
    display: flex;
    gap: 10px;
    align-items: center;
}
.avatar {
    width: 38px;
    height: 38px;
    flex: none;
    border-radius: 8px;
    display: grid;
    place-items: center;
    font: 650 13px var(--font);
    background: color-mix(in oklab, var(--fc) 18%, var(--surface));
    color: var(--text);
}
.id-who {
    min-width: 0;
}
.id-name {
    font-weight: 650;
    font-size: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.id-faction {
    font-size: 12px;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.id-bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-top: 9px;
    border-top: 1px solid var(--line);
    font-size: 12px;
}
.id-rank {
    display: flex;
    align-items: center;
    gap: 6px;
    font-weight: 600;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.id-state {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--text-2);
    white-space: nowrap;
}

nav {
    display: grid;
    gap: 1px;
    overflow-y: auto;
    align-content: start;
    flex: 1;
}
.nav-sep {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-3);
    padding: 14px 10px 6px;
}
.nav-item {
    display: flex;
    align-items: center;
    gap: 11px;
    height: 34px;
    padding: 0 10px;
    border-radius: var(--r-sm);
    color: var(--text-2);
    font-weight: 550;
    font-size: 13.5px;
    transition:
        background 0.12s,
        color 0.12s;
}
.nav-item:hover {
    background: var(--surface-2);
    color: var(--text);
}
.nav-item.active {
    background: var(--surface-3);
    color: var(--text);
    font-weight: 600;
}
.nav-item.active :deep(svg) {
    color: var(--accent-2);
}
.nav-item.small {
    height: 30px;
    font-size: 13px;
}
.rail-foot {
    display: flex;
    justify-content: space-between;
    padding-top: var(--s2);
    border-top: 1px solid var(--line);
}
.rail-foot .on {
    color: var(--text);
    background: var(--surface-2);
}
.iconbtn {
    width: 30px;
    padding: 0;
}
.foot-btns {
    display: flex;
    gap: 2px;
}

/* ------------------------------------------------------------ Eingeklappt (nur Symbole) */
@media (min-width: 861px) {
    .shell.collapsed {
        grid-template-columns: 64px 1fr;
    }
    .collapsed .rail {
        padding-left: 10px;
        padding-right: 10px;
        overflow: hidden;
    }
    .collapsed .brandlink {
        display: none;
    }
    .collapsed nav {
        scrollbar-width: none;
    }
    .collapsed nav::-webkit-scrollbar {
        display: none;
    }
    .collapsed .idcard {
        padding: 3px;
        justify-items: center;
        border-color: transparent;
        background: none;
    }
    .collapsed .idcard:hover {
        background: var(--surface-2);
    }
    .collapsed .id-who,
    .collapsed .id-bottom,
    .collapsed .stripe {
        display: none;
    }
    .collapsed .avatar {
        width: 36px;
        height: 36px;
        box-shadow: inset 0 -2px 0 var(--fc);
    }
    .collapsed .nav-item {
        justify-content: center;
        padding: 0;
    }
    .collapsed .nav-item span {
        display: none;
    }
    .collapsed .nav-sep {
        font-size: 0;
        padding: 0;
        margin: 8px 6px;
        border-top: 1px solid var(--line);
    }
    .collapsed .rail-foot {
        flex-direction: column;
        align-items: center;
        gap: 2px;
    }
    .collapsed .foot-btns {
        flex-direction: column;
        gap: 2px;
    }
    .collapsed .foot-settings {
        width: 30px;
        padding: 0;
        justify-content: center;
    }
    .collapsed .foot-settings span {
        display: none;
    }
}
@media (max-width: 860px) {
    .collapse-btn {
        display: none;
    }
}

.stage {
    min-width: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
}
.topbar {
    display: flex;
    align-items: center;
    gap: var(--s5);
    height: 60px;
    flex: none;
    padding: 0 var(--s6);
    border-bottom: 1px solid var(--line);
    background: var(--bg);
}
.tb-title {
    font: 650 15px var(--font);
    min-width: 160px;
}
.search-trigger {
    flex: 1;
    max-width: 520px;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 36px;
    padding: 0 12px;
    border-radius: var(--r-sm);
    border: 1px solid var(--line-strong);
    background: var(--bg-tint);
    color: var(--text-3);
    font: 400 13.5px var(--font);
    cursor: pointer;
    transition:
        border-color 0.15s,
        color 0.15s;
}
.search-trigger:hover {
    border-color: var(--accent-line);
    color: var(--text-2);
}
.search-trigger {
    min-width: 0;
    container-type: inline-size;
}
.search-trigger span {
    flex: 1;
    min-width: 0;
    text-align: left;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.st-short {
    display: none;
}
/* Wenig Platz (z. B. Tablet hochkant): kurzer Text statt zerbrochener Buchstabenspalte */
@container (max-width: 300px) {
    .st-long,
    kbd {
        display: none;
    }
    .st-short {
        display: block;
    }
}
/* Mittlere Breite: Kopfzeile verdichten, damit die Suche Platz behält */
@media (min-width: 861px) and (max-width: 1240px) {
    .topbar {
        gap: var(--s3);
        padding: 0 var(--s4);
    }
    .tb-title {
        min-width: 0;
        max-width: 180px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .search-trigger {
        min-width: 120px;
    }
    .tb-clock .date {
        display: none;
    }
    .tb-clock {
        margin-left: 4px;
    }
}
kbd {
    font: 600 10.5px var(--font);
    padding: 2px 6px;
    border-radius: 5px;
    border: 1px solid var(--line-strong);
    background: var(--surface-2);
    color: var(--text-3);
}
.tb-bell {
    margin-left: auto;
}
.tb-clock {
    margin-left: 14px;
    display: grid;
    justify-items: end;
    line-height: 1.15;
}
.time {
    font: 600 15px var(--font);
}
.date {
    font-size: 11.5px;
    color: var(--text-3);
}
.main {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    position: relative;
}
/* ------------------------------------------------------------ Schmal (Tablet hochkant) */
.tb-menu,
.rail-scrim {
    display: none;
}
@media (max-width: 860px) {
    .shell {
        grid-template-columns: 1fr;
    }
    .rail {
        position: fixed;
        z-index: 7000;
        top: 0;
        bottom: 0;
        left: 0;
        width: min(280px, 82vw);
        overflow-y: auto;
        background: var(--bg);
        transform: translateX(-102%);
        transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
        box-shadow: 0 0 40px rgba(0, 0, 0, 0.5);
    }
    .nav-open .rail {
        transform: none;
    }
    .rail-scrim {
        display: block;
        position: fixed;
        inset: 0;
        z-index: 6999;
        background: rgba(6, 4, 12, 0.5);
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.2s;
    }
    .nav-open .rail-scrim {
        opacity: 1;
        pointer-events: auto;
    }
    .tb-menu {
        display: inline-flex;
    }
    .topbar {
        gap: var(--s2);
        padding: 0 var(--s3);
    }
    .tb-title {
        min-width: 0;
        flex: 1;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .search-trigger {
        flex: none;
        width: 36px;
        min-width: 0;
        padding: 0;
        justify-content: center;
        container-type: normal;
    }
    .search-trigger span,
    .search-trigger kbd,
    .search-trigger .st-short,
    .tb-clock .date {
        display: none;
    }
    .tb-bell {
        margin-left: 0;
    }
    .tb-clock {
        margin-left: 4px;
    }
}
</style>
