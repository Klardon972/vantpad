<script setup lang="ts">
import { copyText } from '../lib/clipboard';
import PaperToneToggle from '../components/PaperToneToggle.vue';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AccessEditor from '../components/AccessEditor.vue';
import DocSheet from '../components/DocSheet.vue';
import EntityPicker, { type Picked } from '../components/EntityPicker.vue';
import Icon from '../components/Icon.vue';
import { api, del, get, post, put } from '../lib/api';
import { ask, askText } from '../lib/dialog';
import { ago, dateTime } from '../lib/format';
import { describeDocActivity, REFERENCE_LABELS, REFERENCE_LABELS_IN, RELATION_LABELS, renderMarkdown, REQUEST_LABELS } from '../lib/markdown';

const route = useRoute();
const router = useRouter();
const id = computed(() => Number(route.params.id));
const d = ref<any>(null);
const comments = ref<any[]>([]);
const activity = ref<any[]>([]);
const tab = ref<'links' | 'comments' | 'activity' | 'access'>('comments');
const error = ref('');
const notice = ref('');

async function load() {
    error.value = '';
    try {
        d.value = await get(`/api/documents/${id.value}`);
        if (!d.value.noAccess) {
            [comments.value, activity.value] = await Promise.all([get(`/api/documents/${id.value}/comments`), get(`/api/documents/${id.value}/activity`)]);
        }
    } catch (e: any) {
        error.value = e.message;
        d.value = null;
    }
}
onMounted(load);
watch(id, load);

async function act(fn: () => Promise<unknown>, msg?: string) {
    error.value = '';
    try {
        await fn();
        if (msg) notice.value = msg;
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}

const html = computed(() => (d.value?.content ? renderMarkdown(d.value.content) : ''));
const openRequests = computed(() => (d.value?.requests ?? []).filter((r: any) => r.status === 'open'));
const myOpen = computed(() => openRequests.value.filter((r: any) => r.mine));

// ------------------------------------------------------------ Aktionen
const toggle = () => act(() => post(`/api/documents/${id.value}/toggle`, { closed: !d.value.closed }), d.value.closed ? 'Wieder geöffnet.' : 'Geschlossen.');
const pin = (scope: 'personal' | 'faction') => act(() => post(`/api/documents/${id.value}/pin`, { scope, on: !d.value.pinned[scope] }));
const takeOwnership = async () => (await ask('Besitz dieses Dokuments übernehmen?')) && act(() => post(`/api/documents/${id.value}/owner`, {}), 'Du bist jetzt Besitzer.');
async function remove() {
    if (!(await ask('Dokument in den Papierkorb verschieben?', { danger: true, confirmLabel: 'In den Papierkorb' }))) return;
    await act(() => del(`/api/documents/${id.value}`));
    if (!error.value) router.push('/documents');
}
const restore = () => act(() => post(`/api/documents/${id.value}/restore`), 'Wiederhergestellt.');
function printDoc() {
    window.print();
}
function copyLink() {
    copyText(`${location.origin}/documents/${id.value}`);
    notice.value = 'Link kopiert.';
}

// Erinnerung
const reminderOpen = ref(false);
const reminderAt = ref('');
const reminderMsg = ref('');
function presetReminder(hours: number) {
    const t = new Date(Date.now() + hours * 3600_000);
    t.setSeconds(0, 0);
    reminderAt.value = new Date(t.getTime() - t.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
const saveReminder = () =>
    act(() => put(`/api/documents/${id.value}/reminder`, { at: reminderAt.value ? new Date(reminderAt.value).toISOString() : null, message: reminderMsg.value || undefined }), 'Erinnerung gespeichert.').then(
        () => (reminderOpen.value = false),
    );
const clearReminder = () => act(() => put(`/api/documents/${id.value}/reminder`, { at: null }), 'Erinnerung entfernt.');

// Anfragen
const reqOpen = ref(false);
const reqKind = ref('closure');
const reqMsg = ref('');
const availableRequests = computed(() => {
    if (!d.value) return [];
    const k = [] as string[];
    if (!d.value.can.edit) k.push('update');
    if (!d.value.can.status) k.push(d.value.closed ? 'opening' : 'closure');
    if (!d.value.can.delete) k.push('deletion');
    if (!d.value.isOwner) k.push('owner');
    return k;
});
const sendRequest = (kind: string, message?: string) =>
    act(() => post(`/api/documents/${id.value}/requests`, { kind, message: message || undefined }), 'Anfrage gesendet. Der Besitzer wird benachrichtigt.').then(() => {
        reqOpen.value = false;
        reqMsg.value = '';
    });
const decide = async (rid: number, accept: boolean) => {
    let reason: string | undefined;
    if (!accept) {
        const r = await askText('Anfrage ablehnen. Begründung (optional):', { placeholder: 'z. B. Nicht zuständig', confirmLabel: 'Ablehnen' });
        if (r === null) return;
        reason = r.trim() || undefined;
    }
    return act(() => post(`/api/documents/${id.value}/requests/${rid}`, { accept, reason }), accept ? 'Anfrage genehmigt.' : 'Anfrage abgelehnt.');
};
const cancelRequest = (rid: number) => act(() => del(`/api/documents/${id.value}/requests/${rid}`));

// Kommentare
const newComment = ref('');
const editing = ref<number | null>(null);
const editText = ref('');
const postComment = () => act(() => post(`/api/documents/${id.value}/comments`, { content: newComment.value })).then(() => (newComment.value = ''));
const saveComment = (cid: number) => act(() => api('PATCH', `/api/documents/${id.value}/comments/${cid}`, { content: editText.value })).then(() => (editing.value = null));
const deleteComment = async (cid: number) => (await ask('Kommentar löschen?')) && act(() => del(`/api/documents/${id.value}/comments/${cid}`));

// Verknüpfungen
const relKind = ref<'citizen' | 'vehicle'>('citizen');
const relType = ref('mentioned');
const relPick = ref<Picked[]>([]);
watch(relPick, async (v) => {
    if (!v.length) return;
    const target = v[0].id;
    relPick.value = [];
    await act(() => post(`/api/documents/${id.value}/relations`, { kind: relKind.value, target, relation: relType.value }));
});
const removeRelation = (rid: number) => act(() => del(`/api/documents/${id.value}/relations/${rid}`));
const refType = ref('linked');
const refPick = ref<Picked[]>([]);
watch(refPick, async (v) => {
    if (!v.length) return;
    const targetId = Number(v[0].id);
    refPick.value = [];
    await act(() => post(`/api/documents/${id.value}/references`, { targetId, kind: refType.value }));
});
const removeReference = (rid: number) => act(() => del(`/api/documents/${id.value}/references/${rid}`));

// Zugriff
const saveAccess = (entries: any[]) => act(() => put(`/api/documents/${id.value}/access`, { entries }), 'Zugriff gespeichert.');
</script>

<template>
    <div class="page">
        <router-link to="/documents" class="btn ghost sm back"><Icon name="back" :size="14" /> Alle Dokumente</router-link>
        <div v-if="error" class="error-box">{{ error }}</div>
        <div v-if="notice" class="notice" @click="notice = ''">{{ notice }}</div>

        <!-- Kein Zugriff -->
        <div v-if="d?.noAccess" class="panel noaccess">
            <h2>Kein Zugriff auf Dokument Dok-{{ d.id }}</h2>
            <p class="muted">Dieses Dokument ist für dich nicht freigegeben. Du kannst beim Besitzer Zugriff beantragen.</p>
            <p v-if="d.accessRequested" class="chip warn">Zugriff beantragt – warte auf Entscheidung</p>
            <div v-else class="reqrow">
                <input v-model="reqMsg" class="input" placeholder="Begründung (optional)" maxlength="500" />
                <button class="btn primary" @click="sendRequest('access', reqMsg)">Zugriff anfragen</button>
            </div>
        </div>

        <template v-else-if="d">
            <div v-if="d.deletedAt" class="banner bad">
                Dieses Dokument liegt im Papierkorb (gelöscht {{ ago(d.deletedAt) }}).
                <button class="btn sm" @click="restore">Wiederherstellen</button>
            </div>
            <div v-if="d.draft" class="banner warn">Entwurf – nur für dich und Personen mit Bearbeitungsrecht sichtbar. <router-link :to="`/documents/${d.id}/edit`">Zum Veröffentlichen bearbeiten</router-link></div>

            <header class="dhead">
                <div class="meta-top">
                    <span class="chip" :class="d.closed ? '' : 'ok'">{{ d.closed ? 'Geschlossen' : 'Offen' }}</span>
                    <span v-if="d.state" class="chip accent">{{ d.state }}</span>
                    <span v-if="d.public" class="chip">Öffentlich</span>
                    <span class="faint small">geändert {{ ago(d.updatedAt) }} · {{ d.wordCount }} Wörter · deine Stufe: {{ d.levelLabel }}</span>
                </div>
                <div v-if="!d.deletedAt" class="actions">
                    <router-link v-if="d.can.edit" :to="`/documents/${d.id}/edit`" class="btn primary sm">Bearbeiten</router-link>
                    <button v-if="d.can.status" class="btn sm" @click="toggle">{{ d.closed ? 'Wieder öffnen' : 'Schließen' }}</button>
                    <button class="btn sm" :class="{ on: d.pinned.personal }" @click="pin('personal')"><Icon name="pin" :size="13" /> {{ d.pinned.personal ? 'Angeheftet' : 'Anheften' }}</button>
                    <button v-if="d.can.pinFaction" class="btn sm" :class="{ on: d.pinned.faction }" @click="pin('faction')">{{ d.pinned.faction ? 'Für Fraktion angeheftet' : 'Für Fraktion anheften' }}</button>
                    <button class="btn sm" @click="reminderOpen = !reminderOpen">{{ d.reminder ? `Erinnerung ${dateTime(d.reminder.at)}` : 'Erinnerung' }}</button>
                    <button v-if="availableRequests.length" class="btn sm" @click="reqOpen = !reqOpen">Anfrage stellen</button>
                    <button class="btn ghost sm" @click="copyLink"><Icon name="link" :size="13" /> Link</button>
                    <button class="btn ghost sm" @click="printDoc">Drucken</button>
                    <span class="grow" />
                    <button v-if="d.can.takeOwnership" class="btn ghost sm" @click="takeOwnership">Besitz übernehmen</button>
                    <button v-if="d.can.delete" class="btn ghost sm danger" @click="remove">Löschen</button>
                </div>
                <div v-if="reminderOpen" class="pop panel">
                    <div class="presets">
                        <button class="btn sm" @click="presetReminder(1)">In 1 Stunde</button>
                        <button class="btn sm" @click="presetReminder(24)">Morgen</button>
                        <button class="btn sm" @click="presetReminder(24 * 7)">In 1 Woche</button>
                        <button class="btn sm" @click="presetReminder(24 * 30)">In 1 Monat</button>
                    </div>
                    <div class="reqrow">
                        <input v-model="reminderAt" type="datetime-local" class="input" />
                        <input v-model="reminderMsg" class="input" placeholder="Notiz (optional)" maxlength="255" />
                        <button class="btn primary" :disabled="!reminderAt" @click="saveReminder">Speichern</button>
                        <button v-if="d.reminder" class="btn ghost" @click="clearReminder">Entfernen</button>
                    </div>
                </div>
                <div v-if="reqOpen" class="pop panel">
                    <div class="reqrow">
                        <select v-model="reqKind" class="input">
                            <option v-for="k in availableRequests" :key="k" :value="k">{{ REQUEST_LABELS[k] }}</option>
                        </select>
                        <input v-model="reqMsg" class="input" placeholder="Begründung (optional)" maxlength="500" />
                        <button class="btn primary" @click="sendRequest(reqKind, reqMsg)">Senden</button>
                    </div>
                </div>
            </header>

            <!-- Offene Anfragen an den Besitzer -->
            <section v-if="openRequests.length" class="requests">
                <div v-for="r in openRequests" :key="r.id" class="req">
                    <div>
                        <strong>{{ r.requesterName }}</strong> beantragt <strong>{{ REQUEST_LABELS[r.kind] }}</strong>
                        <span class="faint"> · {{ ago(r.createdAt) }}</span>
                        <div v-if="r.message" class="muted rmsg">„{{ r.message }}“</div>
                    </div>
                    <div class="rbtn">
                        <template v-if="!r.mine">
                            <button class="btn sm primary" @click="decide(r.id, true)">Genehmigen</button>
                            <button class="btn sm" @click="decide(r.id, false)">Ablehnen</button>
                        </template>
                        <button v-else class="btn sm ghost" @click="cancelRequest(r.id)">Zurückziehen</button>
                    </div>
                </div>
            </section>
            <p v-if="myOpen.length && !d.can.access" class="faint small">Deine Anfrage wartet auf Entscheidung.</p>

            <div class="layout">
                <div class="desk">
                    <PaperToneToggle class="desk-tone" />
                    <DocSheet
                        :faction-id="d.factionId"
                        :category="d.category"
                        :number="d.id"
                        :date="d.createdAt"
                        :author="d.creatorName"
                        :author-is-me="d.isOwner"
                        :draft="d.draft"
                        :closed="d.closed"
                    >
                        <template #title>
                            <h1 class="doc-title">{{ d.title }}</h1>
                            <div v-if="d.state" class="doc-state">Stand: {{ d.state }}</div>
                        </template>
                        <div class="paper-body paper-read" v-html="html" />
                        <p v-if="!d.content?.trim()" class="empty">Dieses Dokument hat noch keinen Inhalt.</p>
                    </DocSheet>
                </div>

                <aside class="side">
                    <nav class="tabs">
                        <button :class="{ on: tab === 'comments' }" @click="tab = 'comments'">Kommentare <span class="n">{{ comments.length }}</span></button>
                        <button :class="{ on: tab === 'links' }" @click="tab = 'links'">Verknüpft <span class="n">{{ d.relations.length + d.references.length }}</span></button>
                        <button :class="{ on: tab === 'activity' }" @click="tab = 'activity'">Verlauf</button>
                        <button v-if="d.access" :class="{ on: tab === 'access' }" @click="tab = 'access'">Zugriff</button>
                    </nav>

                    <div v-if="tab === 'comments'" class="tabbody">
                        <div v-for="c in comments" :key="c.id" class="comment">
                            <div class="ch">
                                <strong>{{ c.authorName }}</strong>
                                <span class="faint">{{ ago(c.createdAt) }}<span v-if="c.editedAt"> · bearbeitet</span></span>
                                <span class="grow" />
                                <button v-if="c.canEdit && editing !== c.id" class="lnk" @click="(editing = c.id), (editText = c.content)">Bearbeiten</button>
                                <button v-if="c.canDelete" class="lnk" @click="deleteComment(c.id)">Löschen</button>
                            </div>
                            <div v-if="editing === c.id" class="cedit">
                                <textarea v-model="editText" class="input" rows="3" />
                                <div class="reqrow">
                                    <button class="btn sm primary" @click="saveComment(c.id)">Speichern</button>
                                    <button class="btn sm ghost" @click="editing = null">Abbrechen</button>
                                </div>
                            </div>
                            <div v-else class="md small-md" v-html="renderMarkdown(c.content)" />
                        </div>
                        <p v-if="!comments.length" class="faint small">Noch keine Kommentare.</p>
                        <div v-if="d.can.comment && !d.deletedAt" class="cnew">
                            <textarea v-model="newComment" class="input" rows="3" placeholder="Kommentar schreiben… (Markdown möglich)" maxlength="5000" />
                            <button class="btn sm primary" :disabled="!newComment.trim()" @click="postComment">Kommentieren</button>
                        </div>
                        <p v-else-if="!d.can.comment" class="faint small">Zum Kommentieren brauchst du mindestens die Stufe „Kommentieren“.</p>
                    </div>

                    <div v-if="tab === 'links'" class="tabbody">
                        <h3>Personen und Fahrzeuge</h3>
                        <ul class="links">
                            <li v-for="r in d.relations" :key="r.id">
                                <span class="rel">{{ RELATION_LABELS[r.relation] }}</span>
                                <router-link v-if="r.kind === 'citizen'" :to="`/citizens/${encodeURIComponent(r.target)}`"
                                    >{{ r.name }}<span v-if="r.num" class="faint"> · Stb-{{ r.num }}</span></router-link
                                >
                                <span v-else class="plate">{{ r.target }}</span>
                                <span class="grow" />
                                <button v-if="d.can.edit" class="lnk" @click="removeRelation(r.id)">Entfernen</button>
                            </li>
                        </ul>
                        <p v-if="!d.relations.length" class="faint small">Keine Verknüpfungen.</p>
                        <div v-if="d.can.edit" class="addrow">
                            <select v-model="relKind" class="input">
                                <option value="citizen">Person</option>
                                <option value="vehicle">Fahrzeug</option>
                            </select>
                            <select v-model="relType" class="input">
                                <option v-for="(l, k) in RELATION_LABELS" :key="k" :value="k">{{ l }}</option>
                            </select>
                            <EntityPicker :key="relKind" v-model="relPick" :kind="relKind" :max="1" :placeholder="relKind === 'citizen' ? 'Person suchen' : 'Kennzeichen'" />
                        </div>

                        <h3>Andere Dokumente</h3>
                        <ul class="links">
                            <li v-for="r in d.references" :key="r.id">
                                <span class="rel">{{ (r.dir === 'out' ? REFERENCE_LABELS : REFERENCE_LABELS_IN)[r.kind] }}</span>
                                <router-link v-if="r.title" :to="`/documents/${r.docId}`">Dok-{{ r.docId }} {{ r.title }}</router-link>
                                <span v-else class="faint">Dok-{{ r.docId }} (kein Zugriff)</span>
                                <span class="grow" />
                                <button v-if="d.can.edit" class="lnk" @click="removeReference(r.id)">Entfernen</button>
                            </li>
                        </ul>
                        <p v-if="!d.references.length" class="faint small">Keine Verweise.</p>
                        <div v-if="d.can.edit" class="addrow">
                            <select v-model="refType" class="input">
                                <option v-for="(l, k) in REFERENCE_LABELS" :key="k" :value="k">{{ l }}</option>
                            </select>
                            <EntityPicker v-model="refPick" kind="document" :max="1" placeholder="Titel oder Dok-Nummer" />
                        </div>
                        <p v-if="d.can.edit" class="faint small">„Schließt“ schließt das andere Dokument automatisch.</p>
                    </div>

                    <div v-if="tab === 'activity'" class="tabbody">
                        <ol class="timeline">
                            <li v-for="a in activity" :key="a.id">
                                <span class="when faint">{{ dateTime(a.at) }}</span>
                                <span><strong>{{ a.actorName ?? 'System' }}</strong> {{ describeDocActivity(a.type, a.data) }}</span>
                            </li>
                        </ol>
                    </div>

                    <div v-if="tab === 'access' && d.access" class="tabbody">
                        <AccessEditor :entries="d.access" @save="saveAccess" />
                        <p class="faint small">Der Besitzer und Personen mit „Fremde Dokumente bearbeiten“ haben immer vollen Zugriff. Eine persönliche Sperre gilt auch, wenn die Fraktion freigegeben ist.</p>
                    </div>
                </aside>
            </div>
        </template>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s5) var(--s6) var(--s7);
    max-width: 1320px;
    container-type: inline-size;
}
.back {
    margin-bottom: var(--s4);
}
.notice {
    margin-bottom: var(--s3);
    padding: 10px 14px;
    border-radius: var(--r-sm);
    background: var(--accent-soft);
    border: 1px solid var(--accent-line);
    font-size: 13px;
    cursor: pointer;
}
.banner {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 14px;
    margin-bottom: var(--s3);
    border-radius: var(--r-sm);
    font-size: 13px;
}
.banner.warn {
    background: color-mix(in oklab, var(--warn) 12%, transparent);
    border: 1px solid color-mix(in oklab, var(--warn) 35%, transparent);
}
.banner.bad {
    background: color-mix(in oklab, var(--bad) 12%, transparent);
    border: 1px solid color-mix(in oklab, var(--bad) 35%, transparent);
}
.noaccess {
    padding: var(--s5);
    max-width: 640px;
}
.dhead {
    position: relative;
    margin-bottom: var(--s3);
}
.empty {
    font: italic 15px var(--serif);
    color: var(--ink-3);
}
.meta-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    font-size: 13px;
}
.actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: var(--s3);
}
.actions .on {
    border-color: var(--accent-line);
    background: var(--accent-soft);
}
.grow {
    flex: 1;
}
.danger {
    color: var(--bad);
}
.pop {
    margin-top: var(--s3);
    padding: var(--s3);
    display: grid;
    gap: 10px;
}
.presets {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
}
.reqrow {
    display: flex;
    gap: 8px;
    align-items: center;
}
.reqrow .input {
    flex: 1;
}
.requests {
    display: grid;
    gap: 6px;
    margin-bottom: var(--s4);
}
.req {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding: 10px 14px;
    border-radius: var(--r-sm);
    border: 1px solid color-mix(in oklab, var(--warn) 35%, transparent);
    background: color-mix(in oklab, var(--warn) 7%, var(--surface));
    font-size: 13px;
}
.rmsg {
    margin-top: 2px;
}
.rbtn {
    display: flex;
    gap: 6px;
}
.layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 340px;
    gap: var(--s4);
    align-items: start;
}
@container (max-width: 1100px) {
    .layout {
        grid-template-columns: 1fr;
    }
    .side {
        position: static;
    }
}
.side {
    position: sticky;
    top: 72px;
    border-radius: var(--r);
    background: var(--surface);
    border: 1px solid var(--line);
    overflow: hidden;
}
.tabs {
    display: flex;
    border-bottom: 1px solid var(--line);
}
.tabs button {
    flex: 1;
    height: 40px;
    border: 0;
    background: transparent;
    color: var(--text-2);
    font: 500 12.5px var(--font);
    cursor: pointer;
    border-bottom: 2px solid transparent;
}
.tabs button.on {
    color: var(--text);
    border-bottom-color: var(--accent);
}
.n {
    color: var(--text-3);
    margin-left: 2px;
}
.tabbody {
    padding: var(--s4);
    max-height: calc(100vh - 200px);
    overflow: auto;
    display: grid;
    gap: 10px;
    align-content: start;
}
.tabbody h3 {
    margin: 6px 0 0;
    font-size: 13px;
}
.comment {
    padding-bottom: 10px;
    border-bottom: 1px solid var(--line);
}
.ch {
    display: flex;
    align-items: baseline;
    gap: 8px;
    font-size: 12.5px;
}
.lnk {
    border: 0;
    background: none;
    color: var(--text-3);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    padding: 0;
}
.lnk:hover {
    color: var(--text);
}
.cnew,
.cedit {
    display: grid;
    gap: 8px;
}
.links {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
}
.links li {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
}
.rel {
    font-size: 11.5px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--surface-3);
    color: var(--text-2);
    white-space: nowrap;
}
.addrow {
    display: grid;
    grid-template-columns: auto auto 1fr;
    gap: 6px;
    align-items: start;
}
.addrow:has(> :nth-child(2):last-child) {
    grid-template-columns: auto 1fr;
}
.timeline {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 10px;
    font-size: 13px;
}
.timeline li {
    display: grid;
    gap: 2px;
    padding-left: 12px;
    border-left: 2px solid var(--line-strong);
}
.when {
    font-size: 11.5px;
}
.small {
    font-size: 12.5px;
}
@media print {
    .page > :not(.layout),
    .side,
    .dhead,
    .banner {
        display: none !important;
    }
    .layout {
        display: block;
    }
}
</style>

<style>
/* Lesetypografie für Dokumente (auch in Vorschau und Kommentaren) */
.md {
    font-size: 14.5px;
    line-height: 1.65;
    overflow-wrap: anywhere;
}
.md h1,
.md h2,
.md h3 {
    font-family: var(--display);
    font-weight: 500;
    letter-spacing: -0.01em;
    margin: 1.4em 0 0.5em;
    line-height: 1.25;
}
.md h1 {
    font-size: 22px;
}
.md h2 {
    font-size: 17px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--line);
}
.md h3 {
    font-size: 15px;
}
.md > :first-child {
    margin-top: 0;
}
.md p {
    margin: 0 0 0.8em;
}
.md ul,
.md ol {
    padding-left: 1.4em;
    margin: 0 0 0.8em;
}
.md li.task {
    list-style: none;
    margin-left: -1.3em;
    display: flex;
    gap: 8px;
    align-items: baseline;
}
.md li.task .box {
    flex: none;
    width: 13px;
    height: 13px;
    border: 1.5px solid var(--text-3);
    border-radius: 3px;
    transform: translateY(2px);
}
.md li.task.done .box {
    background: var(--accent);
    border-color: var(--accent);
}
.md blockquote {
    margin: 0 0 0.8em;
    padding: 4px 14px;
    border-left: 3px solid var(--accent-line);
    color: var(--text-2);
}
.md table {
    border-collapse: collapse;
    margin: 0 0 1em;
    width: 100%;
    font-size: 13.5px;
}
.md th,
.md td {
    border: 1px solid var(--line-strong);
    padding: 6px 10px;
    text-align: left;
}
.md th {
    background: var(--surface-2);
}
.md code {
    font-size: 0.9em;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--surface-3);
}
.md hr {
    border: 0;
    border-top: 1px solid var(--line-strong);
    margin: 1.4em 0;
}
.md a {
    color: var(--accent-2);
}
.small-md {
    font-size: 13px;
    line-height: 1.55;
    margin-top: 4px;
}
.small-md p:last-child {
    margin: 0;
}
</style>
