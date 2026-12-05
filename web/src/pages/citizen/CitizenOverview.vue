<script setup lang="ts">
// Übersicht: Kerndaten (Fahndung, Punkte, Blutgruppe, Foto, Labels), Lizenzen und die jüngsten Einträge.
import { onMounted, ref } from 'vue';
import CitizenRecord from '../../components/CitizenRecord.vue';
import Icon from '../../components/Icon.vue';
import { get } from '../../lib/api';
import { REL, useCitizen } from '../../lib/citizen';
import { ago } from '../../lib/format';

const { data, enc, reload } = useCitizen();
const recentDocs = ref<any[]>([]);
const recentNotes = ref<any[]>([]);

onMounted(async () => {
    const [d, n] = await Promise.all([
        data.value.can.documents ? get<any[]>(`/api/citizens/${enc.value}/documents`).catch(() => []) : [],
        get<any[]>(`/api/citizens/${enc.value}/notes`).catch(() => []),
    ]);
    recentDocs.value = d.slice(0, 5);
    recentNotes.value = n.slice(0, 3);
});
</script>

<template>
    <div class="ov">
        <CitizenRecord :identifier="data.citizen.identifier" :data="data" @reload="reload" />

        <div class="grid">
            <section>
                <div class="s-head">
                    <h2>Lizenzen</h2>
                    <span class="faint small">{{ data.licenses.length }}</span>
                </div>
                <ul class="lic">
                    <li v-for="l in data.licenses" :key="l.type"><Icon name="check" :size="14" />{{ l.label }}</li>
                </ul>
                <p v-if="!data.licenses.length" class="empty">Keine Lizenzen eingetragen.</p>
            </section>

            <section v-if="data.can.documents">
                <div class="s-head">
                    <h2>Neueste Dokumente</h2>
                    <span class="grow" />
                    <router-link :to="`/citizens/${enc}/documents`" class="more">Alle {{ data.summary.documents }}</router-link>
                </div>
                <ul class="rows">
                    <li v-for="d in recentDocs" :key="d.id">
                        <router-link :to="`/documents/${d.id}`"><span class="faint no">Dok-{{ d.id }}</span> <strong>{{ d.title }}</strong></router-link>
                        <span class="grow" />
                        <span v-if="d.relations?.[0]" class="relchip">{{ REL[d.relations[0]] ?? d.relations[0] }}</span>
                        <span class="faint small">{{ ago(d.createdAt) }}</span>
                    </li>
                </ul>
                <p v-if="!recentDocs.length" class="empty">Keine Dokumente.</p>
            </section>

            <section>
                <div class="s-head">
                    <h2>Neueste Vermerke</h2>
                    <span class="grow" />
                    <router-link :to="`/citizens/${enc}/record`" class="more">Zur Akte</router-link>
                </div>
                <ul class="rows">
                    <li v-for="n in recentNotes" :key="n.id" class="note">
                        <span class="txt">{{ n.content }}</span>
                        <span class="faint small">{{ n.authorName }} · {{ ago(n.createdAt) }}</span>
                    </li>
                </ul>
                <p v-if="!recentNotes.length" class="empty">Keine Vermerke.</p>
            </section>
        </div>
    </div>
</template>

<style scoped>
.ov {
    display: grid;
    gap: var(--s6);
}
.grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
    gap: var(--s6);
}
section {
    display: grid;
    gap: var(--s3);
    align-content: start;
    min-width: 0;
}
.s-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding-bottom: var(--s2);
    border-bottom: 1px solid var(--line-strong);
}
.more {
    font-size: 12.5px;
    color: var(--accent-2);
    text-decoration: none;
}
.grow {
    flex: 1;
}
.lic,
.rows {
    list-style: none;
    margin: 0;
    padding: 0;
}
.lic li {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 40px;
    border-bottom: 1px solid var(--line);
    font-size: 13.5px;
}
.lic li :deep(svg) {
    color: var(--ok);
}
.rows li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
    border-bottom: 1px solid var(--line);
    font-size: 13.5px;
    min-width: 0;
}
.rows a {
    color: var(--text);
    text-decoration: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
}
.rows a:hover strong {
    color: var(--accent-2);
}
.no {
    font-variant-numeric: tabular-nums;
}
.rows li.note {
    display: grid;
    gap: 2px;
    padding: 8px 0;
}
.txt {
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
}
.relchip {
    font-size: 11.5px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--surface-3);
    color: var(--text-2);
    white-space: nowrap;
}
.empty {
    margin: 0;
    color: var(--text-3);
    font-size: 13px;
}
.small {
    font-size: 12px;
    white-space: nowrap;
}
</style>
