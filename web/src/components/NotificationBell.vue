<script setup lang="ts">
import { onLive, usePolling } from '../lib/live';
// Glocke in der Kopfzeile: fragt alle 30 s neue Benachrichtigungen ab.
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { get, post } from '../lib/api';
import { ago } from '../lib/format';
import { anchorBelow, openPopover } from '../lib/popover';

const router = useRouter();
const btn = ref<HTMLElement>();
const open = computed({ get: () => openPopover.value === 'bell', set: (v: boolean) => (openPopover.value = v ? 'bell' : null) });
const pos = ref({});
const unread = ref(0);
const items = ref<any[]>([]);

async function load() {
    try {
        const r = await get('/api/notifications');
        unread.value = r.unread;
        items.value = r.items;
    } catch {
        /* still bleiben, wenn der Server kurz weg ist */
    }
}
onMounted(() => load());
onLive(['notifications', 'mail'], () => load());
usePolling(() => load(), 30_000, 120_000);

async function go(n: any) {
    open.value = false;
    if (!n.read) await post('/api/notifications/read', { ids: [n.id] }).catch(() => {});
    if (n.link) router.push(n.link);
    load();
}
async function readAll() {
    await post('/api/notifications/read', {}).catch(() => {});
    load();
}
function toggle() {
    open.value = !open.value;
    if (open.value) {
        pos.value = anchorBelow(btn.value, Math.min(360, window.innerWidth - 16));
        load();
    }
}
</script>

<template>
    <div class="bell">
        <button ref="btn" class="bbtn" :class="{ has: unread }" :title="unread ? `${unread} ungelesen` : 'Benachrichtigungen'" @click="toggle">
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <path d="M5 13.5V9a5 5 0 0 1 10 0v4.5l1.5 1.5h-13zM8 16.5a2 2 0 0 0 4 0" />
            </svg>
            <span v-if="unread" class="count">{{ unread > 99 ? '99+' : unread }}</span>
        </button>
        <Teleport to="body">
        <div v-if="open" class="backdrop" @click="open = false" />
        <div v-if="open" class="drop" :style="pos">
            <div class="dh">
                <strong>Benachrichtigungen</strong>
                <button v-if="unread" class="lnk" @click="readAll">Alle gelesen</button>
            </div>
            <ul>
                <li v-for="n in items" :key="n.id" :class="{ unread: !n.read }" @click="go(n)">
                    <span class="t">{{ n.title }}</span>
                    <span v-if="n.body" class="b">{{ n.body }}</span>
                    <span class="w">{{ ago(n.createdAt) }}</span>
                </li>
            </ul>
            <p v-if="!items.length" class="empty">Keine Benachrichtigungen.</p>
        </div>
    </Teleport>
    </div>
</template>

<style scoped>
.bell {
    position: relative;
}
.bbtn {
    position: relative;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: var(--r-sm);
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--text-2);
    cursor: pointer;
}
.bbtn:hover,
.bbtn.has {
    color: var(--text);
}
.count {
    position: absolute;
    top: -5px;
    right: -5px;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 999px;
    background: var(--ember);
    color: #1a1204;
    font: 700 10.5px/18px var(--font);
}
.backdrop {
    position: fixed;
    inset: 0;
    z-index: 8000;
}
.drop {
    position: fixed;
    z-index: 8001;
    max-height: 70vh;
    overflow: auto;
    border-radius: var(--r);
    border: 1px solid var(--line-strong);
    background: var(--surface-2);
    box-shadow: var(--shadow);
}
.dh {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 12px 14px;
    border-bottom: 1px solid var(--line);
    font-size: 13px;
}
.lnk {
    border: 0;
    background: none;
    color: var(--accent-2);
    font: inherit;
    cursor: pointer;
}
ul {
    list-style: none;
    margin: 0;
    padding: 4px;
}
li {
    display: grid;
    gap: 2px;
    padding: 10px 12px;
    border-radius: var(--r-sm);
    cursor: pointer;
    font-size: 13px;
}
li:hover {
    background: var(--surface-3);
}
li.unread {
    box-shadow: inset 2px 0 0 var(--ember);
}
li.unread .t {
    font-weight: 600;
}
.b {
    color: var(--text-2);
    font-size: 12.5px;
}
.w {
    color: var(--text-3);
    font-size: 11.5px;
}
.empty {
    padding: 16px;
    color: var(--text-3);
    font-size: 13px;
    margin: 0;
}
</style>
