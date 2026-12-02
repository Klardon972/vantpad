<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import Icon from '../components/Icon.vue';
import { get } from '../lib/api';
import { session } from '../lib/session';

const route = useRoute();
const data = ref<any>(null);
const error = ref('');

onMounted(async () => {
    try {
        data.value = await get(`/api/citizens/${encodeURIComponent(String(route.params.id))}`);
    } catch (e: any) {
        error.value = e.message;
    }
});

const c = computed(() => data.value?.citizen);
const age = computed(() => {
    const d = c.value?.dateofbirth ? new Date(c.value.dateofbirth) : null;
    if (!d || isNaN(d.getTime())) return null;
    return Math.floor((Date.now() - d.getTime()) / (365.25 * 86400000));
});
const pinned = computed(() => session.prefs.pinned.some((p) => p.to === route.fullPath));
function togglePin() {
    if (pinned.value) session.prefs.pinned = session.prefs.pinned.filter((p) => p.to !== route.fullPath);
    else session.prefs.pinned = [...session.prefs.pinned, { label: `${c.value.firstname} ${c.value.lastname}`, to: route.fullPath }].slice(-12);
}
</script>

<template>
    <div class="page">
        <router-link to="/citizens" class="btn ghost sm back"><Icon name="back" :size="14" /> Bürger</router-link>
        <div v-if="error" class="error-box">{{ error }}</div>
        <template v-if="c">
            <header class="hero">
                <div class="avatar">{{ (c.firstname[0] ?? '') + (c.lastname[0] ?? '') }}</div>
                <div class="who">
                    <h1>{{ c.firstname }} {{ c.lastname }}</h1>
                    <div class="meta muted">
                        <span v-if="c.dateofbirth" class="mono">{{ c.dateofbirth }}</span>
                        <span v-if="age != null">{{ age }} Jahre</span>
                        <span v-if="c.sex">{{ c.sex === 'm' ? 'männlich' : 'weiblich' }}</span>
                        <span v-if="c.height">{{ c.height }} cm</span>
                        <span v-if="data.online" class="chip ok">im Spiel</span>
                    </div>
                </div>
                <button class="btn sm" @click="togglePin"><Icon name="pin" :size="14" /> {{ pinned ? 'Gelöst' : 'Anheften' }}</button>
            </header>

            <div class="cols">
                <section>
                    <h3 class="label">Stammdaten</h3>
                    <dl class="kv">
                        <dt>Telefon</dt>
                        <dd class="mono">{{ c.phone ?? '–' }}</dd>
                        <dt>Beruf</dt>
                        <dd>{{ c.job }} <span class="faint mono">({{ c.jobGrade }})</span></dd>
                        <dt>Kennung</dt>
                        <dd class="mono faint">{{ c.identifier }}</dd>
                    </dl>
                </section>
                <section>
                    <h3 class="label">Lizenzen</h3>
                    <div class="chips">
                        <span v-for="l in data.licenses" :key="l.type" class="chip">{{ l.label }}</span>
                        <span v-if="!data.licenses.length" class="faint">Keine</span>
                    </div>
                </section>
                <section v-if="session.me?.perms.includes('vehicles.view')">
                    <h3 class="label">Fahrzeuge</h3>
                    <ul class="list">
                        <li v-for="v in data.vehicles" :key="v.plate">
                            <span class="plate mono">{{ v.plate }}</span>
                            <span class="faint">{{ v.model ?? v.type }}</span>
                        </li>
                        <li v-if="!data.vehicles.length" class="faint">Keine</li>
                    </ul>
                </section>
            </div>
            <p class="faint small note">Vermerke, Dokumente und Historie folgen mit dem Bürgerregister-Modul.</p>
        </template>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s5) var(--s6) var(--s7);
    max-width: 1000px;
}
.back {
    margin-bottom: var(--s4);
}
.hero {
    display: flex;
    align-items: center;
    gap: var(--s4);
    padding-bottom: var(--s5);
    border-bottom: 1px solid var(--line);
    margin-bottom: var(--s5);
}
.avatar {
    width: 56px;
    height: 56px;
    border-radius: 14px;
    display: grid;
    place-items: center;
    font-weight: 600;
    font-size: 18px;
    background: var(--surface-2);
    border: 1px solid var(--line-strong);
}
.who {
    flex: 1;
}
.meta {
    display: flex;
    gap: 14px;
    align-items: center;
    margin-top: 4px;
    font-size: 13px;
}
.cols {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: var(--s6);
}
section {
    display: grid;
    gap: var(--s3);
    align-content: start;
}
.kv {
    display: grid;
    grid-template-columns: 80px 1fr;
    gap: 8px;
    margin: 0;
    font-size: 13px;
}
.kv dt {
    color: var(--text-3);
}
.kv dd {
    margin: 0;
    word-break: break-all;
}
.chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}
.list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 8px;
    font-size: 13px;
}
.list li {
    display: flex;
    gap: 10px;
    align-items: center;
}
.plate {
    padding: 2px 8px;
    border-radius: 4px;
    border: 1px solid var(--line-strong);
    background: var(--surface-2);
    font-weight: 500;
}
.small {
    font-size: 12px;
}
.note {
    margin-top: var(--s6);
}
</style>
