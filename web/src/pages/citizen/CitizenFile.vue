<script setup lang="ts">
// Akte: Vermerke (mit Sichtbarkeit) und Strafen aus dem Strafenrechner inkl. Summen.
import { computed, onMounted, ref } from 'vue';
import { ask } from '../../lib/dialog';
import { del, get, post } from '../../lib/api';
import { useCitizen } from '../../lib/citizen';
import { ago, dateTime } from '../../lib/format';
import { money } from '../../lib/laws';
import { renderMarkdown } from '../../lib/markdown';

const { data, enc, reload } = useCitizen();
const notes = ref<any[]>([]);
const penalties = ref<any[]>([]);
const error = ref('');
const noteText = ref('');
const noteAll = ref(false);
const can = computed(() => data.value.can);

async function load() {
    try {
        const [n, p] = await Promise.all([get<any[]>(`/api/citizens/${enc.value}/notes`), can.value.penalties ? get<any[]>(`/api/citizens/${enc.value}/penalties`).catch(() => []) : []]);
        notes.value = n;
        penalties.value = p;
    } catch (e: any) {
        error.value = e.message;
    }
}
onMounted(load);

async function run(fn: () => Promise<unknown>) {
    error.value = '';
    try {
        await fn();
        await Promise.all([load(), reload()]);
        return true;
    } catch (e: any) {
        error.value = e.message;
        return false;
    }
}
async function addNote() {
    if (await run(() => post(`/api/citizens/${enc.value}/notes`, { content: noteText.value, visibility: noteAll.value ? 'all' : 'faction' }))) noteText.value = '';
}
const deleteNote = async (id: number) => (await ask('Vermerk löschen?')) && run(() => del(`/api/notes/${id}`));

const totals = computed(() => penalties.value.reduce((t, p) => ({ fine: t.fine + p.fine, jail: t.jail + p.jail, points: t.points + p.points }), { fine: 0, jail: 0, points: 0 }));
const lineText = (l: any) => `${l.count > 1 ? `${l.count}× ` : ''}${l.ref ?? ''} ${l.title ?? ''}`.trim();
</script>

<template>
    <div class="file">
        <div v-if="error" class="error-box">{{ error }}</div>

        <section v-if="can.penalties">
            <div class="s-head">
                <h2>Strafen</h2>
                <span class="faint small">{{ penalties.length }}</span>
                <span class="grow" />
                <span v-if="penalties.length" class="sum">
                    Summe <b>{{ money(totals.fine) }}</b> · <b>{{ totals.jail }} HE</b> · <b>{{ totals.points }} P</b>
                </span>
            </div>
            <table v-if="penalties.length" class="table">
                <thead>
                    <tr>
                        <th>Datum</th>
                        <th>Verstöße</th>
                        <th class="r">Bußgeld</th>
                        <th class="r">Haft</th>
                        <th class="r">Punkte</th>
                        <th>Dokument</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="p in penalties" :key="p.id">
                        <td class="muted nowrap" :title="p.creatorName">{{ dateTime(p.createdAt) }}</td>
                        <td>
                            <div v-for="(l, i) in p.lines" :key="i" class="pl">{{ lineText(l) }}</div>
                            <span v-if="p.reduction" class="faint small">Minderung {{ p.reduction }} %</span>
                        </td>
                        <td class="r nowrap">{{ p.fine ? money(p.fine) : '–' }}</td>
                        <td class="r nowrap">{{ p.jail ? `${p.jail} HE` : '–' }}</td>
                        <td class="r">{{ p.points || '–' }}</td>
                        <td class="nowrap">
                            <router-link v-if="p.documentId" :to="`/documents/${p.documentId}`">Dok-{{ p.documentId }}</router-link>
                            <span v-else class="faint">–</span>
                        </td>
                    </tr>
                </tbody>
            </table>
            <p v-else class="empty">Keine Strafen gespeichert. Strafen kommen aus dem Strafenrechner (Ergebnis „In die Akte“).</p>
        </section>

        <section>
            <div class="s-head">
                <h2>Vermerke</h2>
                <span class="faint small">{{ notes.length }}</span>
            </div>
            <div v-if="can.notes" class="nnew">
                <textarea v-model="noteText" class="input" rows="3" placeholder="Vermerk hinzufügen… (Markdown möglich)" maxlength="4000" />
                <div class="row">
                    <label class="row small"><input v-model="noteAll" type="checkbox" class="check" /> Für alle Behörden sichtbar</label>
                    <span class="grow" />
                    <button class="btn sm primary" :disabled="!noteText.trim()" @click="addNote">Speichern</button>
                </div>
            </div>
            <div v-for="n in notes" :key="n.id" class="note">
                <div class="nh">
                    <strong>{{ n.authorName }}</strong>
                    <span v-if="n.faction" class="fchip" :style="{ '--fc': n.faction.color }">{{ n.faction.label }}</span>
                    <span v-if="n.visibility === 'all'" class="faint">· für alle</span>
                    <span class="faint" :title="dateTime(n.createdAt)">· {{ ago(n.createdAt) }}</span>
                    <span class="grow" />
                    <button v-if="n.canDelete" class="lnk" @click="deleteNote(n.id)">Löschen</button>
                </div>
                <div class="md small-md" v-html="renderMarkdown(n.content)" />
            </div>
            <p v-if="!notes.length" class="empty">Keine Vermerke.</p>
        </section>
    </div>
</template>

<style scoped>
.file {
    display: grid;
    gap: var(--s6);
}
section {
    display: grid;
    gap: var(--s3);
    align-content: start;
}
.s-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding-bottom: var(--s2);
    border-bottom: 1px solid var(--line-strong);
}
.sum {
    font-size: 13px;
    color: var(--text-2);
}
.sum b {
    color: var(--text);
}
.r {
    text-align: right;
}
.nowrap {
    white-space: nowrap;
}
.pl {
    font-size: 13px;
}
.nnew {
    display: grid;
    gap: 6px;
    max-width: 760px;
}
.row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
}
.note {
    padding: 10px 0;
    border-bottom: 1px solid var(--line);
}
.nh {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
}
.fchip {
    font-size: 11px;
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid color-mix(in oklab, var(--fc) 50%, transparent);
    color: var(--text-2);
}
.lnk {
    border: 0;
    background: none;
    padding: 0;
    color: var(--accent-2);
    font: inherit;
    font-size: 12.5px;
    cursor: pointer;
}
.grow {
    flex: 1;
}
.small {
    font-size: 12.5px;
}
.empty {
    color: var(--text-3);
    font-size: 13px;
    margin: 0;
}
</style>
