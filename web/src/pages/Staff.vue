<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import RankBadge from '../components/RankBadge.vue';
import { get } from '../lib/api';
import { ago } from '../lib/format';
import { session } from '../lib/session';

const members = ref<any[]>([]);
const q = ref('');
const onlyOnline = ref(false);
const error = ref('');

onMounted(async () => {
    if (!session.me?.faction) {
        error.value = session.me?.account.superadmin ? 'Wähle eine Fraktion unter „Fraktionen“ oder melde dich mit einem Charakter an.' : 'Du bist in keiner Fraktion.';
        return;
    }
    try {
        members.value = await get(`/api/factions/${session.me.faction.id}/members`);
    } catch (e: any) {
        error.value = e.message;
    }
});

const filtered = computed(() => {
    const t = q.value.trim().toLowerCase();
    return members.value.filter((m) => (!onlyOnline.value || m.online) && (!t || `${m.firstname} ${m.lastname} ${m.rank}`.toLowerCase().includes(t)));
});
const maxGrade = computed(() => Math.max(0, ...members.value.map((m) => m.grade)));
const onDuty = computed(() => members.value.filter((m) => m.onDuty).length);
</script>

<template>
    <div class="page">
        <PageHeader :sub="members.length ? `${members.length} Mitarbeiter · ${onDuty} im Dienst` : undefined">
            <label class="tog"><input v-model="onlyOnline" type="checkbox" class="switch" /> Nur online</label>
            <input v-model="q" class="input search" placeholder="Filtern…" />
        </PageHeader>
        <div v-if="error" class="error-box">{{ error }}</div>
        <table v-else class="table">
            <thead>
                <tr>
                    <th>Name</th>
                    <th>Rang</th>
                    <th>Status</th>
                    <th>Telefon</th>
                    <th>Dabei seit</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="m in filtered" :key="m.identifier" class="clickable" @click="$router.push(`/citizens/${encodeURIComponent(m.identifier)}`)">
                    <td><strong>{{ m.firstname }} {{ m.lastname }}</strong></td>
                    <td><span class="rk"><RankBadge :grade="m.grade" :max="maxGrade" :color="session.me?.faction?.color" :size="16" />{{ m.rank }}</span></td>
                    <td>
                        <span class="st"><span class="dot" :class="m.onDuty ? 'ok' : m.online ? 'warn' : ''" />{{ m.onDuty ? 'Im Dienst' : m.online ? 'Online' : 'Offline' }}</span>
                    </td>
                    <td class="muted">{{ m.phone ?? '–' }}</td>
                    <td class="muted">{{ ago(m.joinedAt) }}</td>
                </tr>
                <tr v-if="!filtered.length">
                    <td colspan="5" class="faint">Keine Mitarbeiter gefunden.</td>
                </tr>
            </tbody>
        </table>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
    max-width: 1100px;
}
.search {
    width: 220px;
}
.tog {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--text-2);
}
.rk {
    display: inline-flex;
    align-items: center;
    gap: 8px;
}
.st {
    display: inline-flex;
    align-items: center;
    gap: 8px;
}
</style>
