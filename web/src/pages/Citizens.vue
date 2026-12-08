<script setup lang="ts">
import CopyText from '../components/CopyText.vue';
import { onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import PageHeader from '../components/PageHeader.vue';
import { get } from '../lib/api';
import { session } from '../lib/session';
import PhoneLink from '../components/PhoneLink.vue';

const route = useRoute();
const router = useRouter();
const q = ref(String(route.query.q ?? ''));
const results = ref<any[]>([]);
const loading = ref(false);
const error = ref('');
let timer: number | undefined;
let seq = 0;

async function search() {
    const my = ++seq;
    loading.value = true;
    try {
        const r = await get(`/api/citizens?q=${encodeURIComponent(q.value.trim())}&limit=40`);
        if (my === seq) results.value = r;
    } catch (e: any) {
        error.value = e.message;
    } finally {
        if (my === seq) loading.value = false;
    }
}

watch(q, (v) => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
        router.replace({ query: v ? { q: v } : {} });
        search();
    }, 160);
});
onMounted(search);

const sexLabel = (s: string | null) => (s === 'm' ? 'männlich' : s === 'f' ? 'weiblich' : '–');
</script>

<template>
    <div class="page">
        <PageHeader sub="Suche nach Name, Telefonnummer, Geburtsdatum oder Bürgernummer (Stb-12). Mehrere Wörter grenzen ein.">
            <router-link to="/wanted" class="btn sm">Fahndungsliste</router-link>
            <router-link v-if="session.me?.perms.includes('citizens.labels_manage') || session.me?.account.superadmin" to="/citizens/labels" class="btn sm">Labels</router-link>
        </PageHeader>
        <div class="searchbar">
            <Icon name="search" />
            <input v-model="q" placeholder="z. B. Lena Hoff, 555-01 oder Stb-12" autofocus />
            <span v-if="loading" class="faint small">sucht…</span>
        </div>
        <div v-if="error" class="error-box">{{ error }}</div>
        <table class="table">
            <thead>
                <tr>
                    <th class="numcol">Nr.</th>
                    <th>Name</th>
                    <th>Geburtsdatum</th>
                    <th>Geschlecht</th>
                    <th>Telefon</th>
                    <th>Beruf</th>
                    <th>Punkte</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="c in results" :key="c.identifier" class="clickable" @click="router.push(`/citizens/${encodeURIComponent(c.identifier)}`)">
                    <td class="faint mono" @click.stop><CopyText v-if="c.num" :text="`Stb-${c.num}`" /><template v-else>–</template></td>
                    <td>
                        <strong>{{ c.lastname }}</strong>, {{ c.firstname }}
                        <span v-if="c.wanted" class="chip bad tiny">Fahndung</span>
                        <span v-if="c.online" class="dot ok" title="Im Spiel" style="margin-left: 6px" />
                    </td>
                    <td class="muted">{{ c.dateofbirth ?? '–' }}</td>
                    <td class="muted">{{ sexLabel(c.sex) }}</td>
                    <td class="muted"><PhoneLink :number="c.phone" /></td>
                    <td class="muted">{{ c.job }}</td>
                    <td :class="c.trafficPoints >= 8 ? 'bad-t' : c.trafficPoints >= 5 ? 'warn-t' : 'muted'">{{ c.trafficPoints ?? 0 }}</td>
                </tr>
                <tr v-if="!results.length && !loading">
                    <td colspan="7" class="faint">Keine Personen gefunden.</td>
                </tr>
            </tbody>
        </table>
    </div>
</template>

<style scoped>
.mono {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.numcol {
    width: 80px;
}
.tiny {
    height: 20px;
    font-size: 11px;
    margin-left: 6px;
}
.warn-t {
    color: var(--warn);
}
.bad-t {
    color: var(--bad);
    font-weight: 600;
}
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1100px;
}
.searchbar {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 48px;
    padding: 0 16px;
    margin-bottom: var(--s5);
    border-radius: var(--r);
    border: 1px solid var(--line-strong);
    background: var(--surface);
    color: var(--text-3);
}
.searchbar:focus-within {
    border-color: var(--accent-line);
    box-shadow: 0 0 0 3px var(--accent-soft);
}
.searchbar input {
    flex: 1;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--text);
    font: 400 15px var(--font);
}
.small {
    font-size: 12px;
}
</style>
