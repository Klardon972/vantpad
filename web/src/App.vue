<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import CommandPalette from './components/CommandPalette.vue';
import Icon from './components/Icon.vue';
import { auth, post } from './lib/api';
import { visibleNav } from './lib/nav';
import { session } from './lib/session';

const route = useRoute();
const router = useRouter();
const bare = computed(() => !!route.meta.bare);
const palette = ref(false);

const initials = computed(() => {
    const c = session.me?.citizen;
    if (c) return `${c.firstname[0] ?? ''}${c.lastname[0] ?? ''}`.toUpperCase();
    return (session.me?.account.username ?? '?').slice(0, 2).toUpperCase();
});
const displayName = computed(() => {
    const c = session.me?.citizen;
    return c ? `${c.firstname} ${c.lastname}` : (session.me?.account.username ?? '');
});

function onKey(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        palette.value = !palette.value;
    }
}
onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));

async function logout() {
    await post('/api/auth/logout').catch(() => {});
    auth.set(null);
    session.me = null;
    router.push('/login');
}

function isActive(to: string) {
    return to === '/' ? route.path === '/' : route.path.startsWith(to);
}
</script>

<template>
    <router-view v-if="bare" />
    <div v-else-if="session.me" class="shell">
        <aside class="rail">
            <router-link to="/" class="brand" title="VantPad">
                <svg width="22" height="22" viewBox="0 0 32 32"><path d="M6 7h5l5 13.5L21 7h5l-8 19h-4z" fill="currentColor" /><rect x="22" y="22" width="4" height="4" rx="1.2" fill="var(--accent)" /></svg>
                <span>VantPad</span>
            </router-link>

            <button class="search-trigger" @click="palette = true">
                <Icon name="search" :size="16" />
                <span>Suchen</span>
                <kbd>Strg K</kbd>
            </button>

            <nav>
                <router-link v-for="n in visibleNav" :key="n.id" :to="n.to" class="nav-item" :class="{ active: isActive(n.to) }">
                    <Icon :name="n.icon" />
                    <span>{{ n.label }}</span>
                </router-link>
            </nav>

            <div v-if="session.prefs.pinned.length" class="pins">
                <div class="label">Schnellzugriff</div>
                <router-link v-for="p in session.prefs.pinned" :key="p.to" :to="p.to" class="nav-item small">
                    <Icon name="pin" :size="15" />
                    <span>{{ p.label }}</span>
                </router-link>
            </div>

            <div class="me">
                <router-link to="/settings" class="me-link" :class="{ active: isActive('/settings') }">
                    <div class="avatar" :style="session.me.faction ? { '--fc': session.me.faction.color } : {}">{{ initials }}</div>
                    <div class="me-text">
                        <div class="me-name">{{ displayName }}</div>
                        <div class="me-sub">
                            <template v-if="session.me.faction">{{ session.me.rank?.label ?? '–' }} · {{ session.me.faction.label }}</template>
                            <template v-else-if="session.me.account.superadmin">Serveradministrator</template>
                            <template v-else>Keine Fraktion</template>
                        </div>
                    </div>
                </router-link>
                <button class="btn ghost sm icon" title="Abmelden" @click="logout"><Icon name="logout" :size="16" /></button>
            </div>
        </aside>

        <main class="main">
            <router-view v-slot="{ Component }">
                <transition name="fade" mode="out-in">
                    <component :is="Component" :key="route.path" />
                </transition>
            </router-view>
        </main>

        <CommandPalette v-model="palette" />
    </div>
</template>

<style scoped>
.shell {
    position: relative;
    z-index: 1;
    display: grid;
    grid-template-columns: 232px 1fr;
    height: 100%;
}
.rail {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
    padding: var(--s4) var(--s3);
    background: var(--glass);
    backdrop-filter: blur(20px) saturate(140%);
    border-right: 1px solid var(--line);
    min-height: 0;
}
.brand {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 8px;
    font-weight: 600;
    font-size: 15px;
    letter-spacing: -0.01em;
}
.search-trigger {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 34px;
    padding: 0 10px;
    border-radius: var(--r-sm);
    border: 1px solid var(--line);
    background: var(--bg-tint);
    color: var(--text-3);
    font: 400 13px var(--font);
    cursor: pointer;
    transition: border-color 0.15s;
}
.search-trigger:hover {
    border-color: var(--line-strong);
    color: var(--text-2);
}
.search-trigger span {
    flex: 1;
    text-align: left;
}
kbd {
    font: 500 10px var(--mono);
    padding: 2px 5px;
    border-radius: 4px;
    border: 1px solid var(--line-strong);
    color: var(--text-3);
}
nav {
    display: grid;
    gap: 2px;
    overflow-y: auto;
}
.nav-item {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 34px;
    padding: 0 10px;
    border-radius: var(--r-sm);
    color: var(--text-2);
    font-weight: 500;
    font-size: 13.5px;
    transition:
        background 0.12s,
        color 0.12s;
    position: relative;
}
.nav-item:hover {
    background: var(--surface-2);
    color: var(--text);
}
.nav-item.active {
    background: var(--surface-2);
    color: var(--text);
}
.nav-item.active::before {
    content: '';
    position: absolute;
    left: -12px;
    top: 9px;
    bottom: 9px;
    width: 3px;
    border-radius: 0 3px 3px 0;
    background: var(--accent);
}
.nav-item.small {
    height: 30px;
    font-size: 13px;
}
.pins {
    display: grid;
    gap: 2px;
}
.pins .label {
    padding: 0 10px 4px;
}
.me {
    margin-top: auto;
    display: flex;
    align-items: center;
    gap: 4px;
    padding-top: var(--s3);
    border-top: 1px solid var(--line);
}
.me-link {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px;
    border-radius: var(--r-sm);
}
.me-link:hover,
.me-link.active {
    background: var(--surface-2);
}
.avatar {
    --fc: var(--accent);
    width: 32px;
    height: 32px;
    flex: none;
    border-radius: 9px;
    display: grid;
    place-items: center;
    font-size: 12px;
    font-weight: 600;
    background: color-mix(in oklab, var(--fc) 22%, var(--surface-2));
    color: color-mix(in oklab, var(--fc) 70%, var(--text));
    border: 1px solid color-mix(in oklab, var(--fc) 30%, transparent);
}
.me-text {
    min-width: 0;
}
.me-name {
    font-size: 13px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.me-sub {
    font-size: 11.5px;
    color: var(--text-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.btn.icon {
    width: 32px;
    padding: 0;
    justify-content: center;
}
.main {
    min-width: 0;
    overflow-y: auto;
    position: relative;
}
</style>
