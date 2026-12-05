<script setup lang="ts">
import { ask } from '../lib/dialog';
// Nachrichten: persönliches Postfach und Fraktionspostfächer, Unterhaltungen mit mehreren Teilnehmern, Dokument-Anhänge.
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AccessEditor from '../components/AccessEditor.vue';
import EntityPicker, { type Picked } from '../components/EntityPicker.vue';
import PageHeader from '../components/PageHeader.vue';
import { del, get, patch, post, put } from '../lib/api';
import { ago, dateTime } from '../lib/format';

const route = useRoute();
const router = useRouter();
const BOX_LEVELS = ['Blockiert', 'Lesen', 'Schreiben', 'Verwalten'];
const FOLDERS: Record<string, string> = { inbox: 'Posteingang', unread: 'Ungelesen', important: 'Wichtig', archived: 'Archiv' };

const boxes = ref<any[]>([]);
const can = ref<any>({});
const boxId = ref<number | null>(route.query.box ? Number(route.query.box) : null);
const folder = ref<string>('inbox');
const search = ref('');
const threads = ref<any[]>([]);
const total = ref(0);
const page = ref(0);
const error = ref('');
const notice = ref('');
const box = computed(() => boxes.value.find((b) => b.id === boxId.value));

async function act(fn: () => Promise<unknown>, msg?: string) {
    try {
        await fn();
        if (msg) notice.value = msg;
        error.value = '';
        return true;
    } catch (e: any) {
        error.value = e.message;
        return false;
    }
}

async function loadBoxes() {
    const r = await get('/api/mail/boxes');
    boxes.value = r.boxes;
    can.value = r.can;
    if (!boxId.value || !box.value) boxId.value = boxes.value[0]?.id ?? null;
}
async function loadThreads() {
    if (!boxId.value) return;
    const q = new URLSearchParams({ box: String(boxId.value), folder: folder.value, page: String(page.value) });
    if (search.value.trim()) q.set('q', search.value.trim());
    const r = await get(`/api/mail/threads?${q}`);
    threads.value = r.items;
    total.value = r.total;
}
let searchTimer: number | undefined;
watch(search, () => {
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => act(loadThreads), 300);
});
watch([boxId, folder, page], () => {
    current.value = null;
    act(loadThreads);
    router.replace({ query: { box: boxId.value ?? undefined } });
});
watch(boxId, () => (page.value = 0));

let timer: number | undefined;
onMounted(async () => {
    await act(async () => {
        await loadBoxes();
        await loadThreads();
        if (route.query.thread) await openThread(Number(route.query.thread));
    });
    timer = window.setInterval(async () => {
        if (document.hidden) return;
        await act(async () => {
            await loadBoxes();
            await loadThreads();
            if (current.value) await openThread(current.value.id, true);
        });
    }, 15000);
});
onUnmounted(() => clearInterval(timer));

// ---------------------------------------------------------------- Unterhaltung
const current = ref<any>(null);
const reply = ref('');
const replyAttach = ref<Picked[]>([]);
const addPeople = ref<string[]>([]);
async function openThread(id: number, silent = false) {
    await act(async () => {
        const t = await get(`/api/mail/threads/${id}?box=${boxId.value}`);
        current.value = t;
        if (!silent) {
            reply.value = '';
            replyAttach.value = [];
            addPeople.value = [];
        }
        const row = threads.value.find((x) => x.id === id);
        if (row?.unread) {
            row.unread = false;
            await loadBoxes();
        }
    });
}
async function sendReply() {
    const id = current.value.id;
    if (
        await act(
            () => post(`/api/mail/threads/${id}/messages`, { box: boxId.value, content: reply.value, attachments: replyAttach.value.map((p) => Number(p.id)), add: addPeople.value }),
            'Gesendet.',
        )
    ) {
        await openThread(id);
        await loadThreads();
    }
}
async function flag(t: any, f: Record<string, boolean>) {
    if (await act(() => patch(`/api/mail/threads/${t.id}`, { box: boxId.value, ...f }))) {
        await loadThreads();
        await loadBoxes();
        if (current.value?.id === t.id) {
            if (f.archived !== undefined && folder.value !== 'important') current.value = null;
            else await openThread(t.id, true);
        }
    }
}
async function leave() {
    if (!(await ask('Unterhaltung verlassen? Neue Nachrichten erhältst du dann nicht mehr.'))) return;
    if (await act(() => post(`/api/mail/threads/${current.value.id}/leave`, { box: boxId.value }), 'Unterhaltung verlassen.')) {
        current.value = null;
        await loadThreads();
    }
}
async function deleteMsg(m: any) {
    if (!(await ask('Nachricht löschen?'))) return;
    if (await act(() => del(`/api/mail/messages/${m.id}`))) await openThread(current.value.id, true);
}
async function blockSender(m: any) {
    const p = current.value.participants.find((x: any) => x.id === m.mailboxId);
    if (!p || !(await ask(`${p.label} (${p.address}) blockieren? Neue Unterhaltungen von dort kommen dann nicht mehr an.`))) return;
    await act(() => post(`/api/mail/boxes/${boxId.value}/block`, { address: p.address, block: true }), `${p.label} blockiert.`);
}

// ---------------------------------------------------------------- Empfängersuche
const recQ = ref('');
const recResults = ref<any[]>([]);
let recTimer: number | undefined;
watch(recQ, (v) => {
    clearTimeout(recTimer);
    if (!v.trim()) {
        recResults.value = [];
        return;
    }
    recTimer = window.setTimeout(async () => {
        try {
            recResults.value = await get(`/api/mail/recipients?q=${encodeURIComponent(v.trim())}`);
        } catch {
            recResults.value = [];
        }
    }, 200);
});
function pickRecipient(list: any[], r: any) {
    if (!list.some((x) => x.value === r.value)) list.push(r);
    recQ.value = '';
    recResults.value = [];
}

// ---------------------------------------------------------------- Neue Nachricht
const composeOpen = ref(false);
const compose = reactive<any>({ subject: '', recipients: [] as any[], content: '', broadcast: false, attachments: [] as Picked[] });
const templates = ref<any[]>([]);
async function openCompose(to?: any) {
    Object.assign(compose, { subject: '', recipients: to ? [to] : [], content: '', broadcast: false, attachments: [] });
    templates.value = [];
    composeOpen.value = true;
    try {
        templates.value = (await get(`/api/mail/boxes/${boxId.value}/settings`)).templates;
    } catch {
        /* Vorlagen optional */
    }
}
async function sendNew() {
    const body = {
        box: boxId.value,
        subject: compose.subject,
        recipients: compose.broadcast ? [] : compose.recipients.map((r: any) => r.value),
        broadcast: compose.broadcast,
        content: compose.content,
        attachments: compose.attachments.map((p: Picked) => Number(p.id)),
    };
    let id = 0;
    let delivered = 0;
    if (
        await act(async () => {
            const r = await post('/api/mail/threads', body);
            id = r.id;
            delivered = r.delivered;
        })
    ) {
        notice.value = delivered ? `Gesendet an ${delivered} Postfach/Postfächer.` : 'Gespeichert, aber bei keinem Empfänger angekommen (blockiert oder deaktiviert).';
        composeOpen.value = false;
        folder.value = 'inbox';
        await loadThreads();
        await openThread(id);
    }
}

// ---------------------------------------------------------------- Postfach-Einstellungen
const settingsOpen = ref(false);
const settings = ref<any>(null);
const sigDraft = ref('');
const accessDraft = ref<any[]>([]);
const tplForm = reactive({ id: undefined as number | undefined, title: '', content: '' });
async function openSettings() {
    await act(async () => {
        settings.value = await get(`/api/mail/boxes/${boxId.value}/settings`);
        sigDraft.value = settings.value.box.signature ?? '';
        accessDraft.value = settings.value.access ?? [];
        Object.assign(tplForm, { id: undefined, title: '', content: '' });
        settingsOpen.value = true;
    });
}
async function saveSettings() {
    const body: any = { signature: sigDraft.value };
    if (settings.value.access) body.access = accessDraft.value;
    if (await act(() => put(`/api/mail/boxes/${boxId.value}`, body), 'Einstellungen gespeichert.')) await openSettings();
}
async function saveTpl() {
    if (await act(() => post(`/api/mail/boxes/${boxId.value}/templates`, { ...tplForm }), 'Vorlage gespeichert.')) await openSettings();
}
async function deleteTpl(id: number) {
    if (await act(() => del(`/api/mail/boxes/${boxId.value}/templates/${id}`))) await openSettings();
}
async function unblock(address: string) {
    if (await act(() => post(`/api/mail/boxes/${boxId.value}/block`, { address, block: false }))) await openSettings();
}
const PAGE = 30;
</script>

<template>
    <div class="page">
        <PageHeader :sub="box ? `${box.label} · ${box.address}` : ''">
            <button v-if="box && box.level >= 3" class="btn sm" @click="openSettings">Einstellungen</button>
            <button v-if="box && box.level >= 2" class="btn sm primary" @click="openCompose()">+ Neue Nachricht</button>
        </PageHeader>
        <div v-if="error" class="error-box">{{ error }}</div>
        <div v-if="notice" class="notice" @click="notice = ''">{{ notice }}</div>
        <p v-if="!boxes.length && !error" class="faint">Kein Postfach verfügbar.</p>

        <div v-if="boxes.length" class="layout">
            <aside class="side panel">
                <h3>Postfächer</h3>
                <button v-for="b in boxes" :key="b.id" class="nav-item" :class="{ active: b.id === boxId }" @click="boxId = b.id">
                    <span class="grow">
                        {{ b.label }}
                        <span class="faint small block">{{ b.kind === 'faction' ? 'Fraktion' : 'Persönlich' }} · {{ b.address }}</span>
                    </span>
                    <span v-if="b.unread" class="count">{{ b.unread }}</span>
                </button>
                <h3 class="mt">Ordner</h3>
                <button v-for="(l, k) in FOLDERS" :key="k" class="nav-item" :class="{ active: folder === k }" @click="folder = k">{{ l }}</button>
            </aside>

            <section class="threads panel">
                <input v-model="search" class="input" placeholder="Betreff oder Inhalt suchen …" />
                <p v-if="!threads.length" class="faint small pad">Keine Unterhaltungen in „{{ FOLDERS[folder] }}“.</p>
                <button v-for="t in threads" :key="t.id" class="thread" :class="{ unread: t.unread, active: current?.id === t.id }" @click="openThread(t.id)">
                    <div class="trow">
                        <strong class="grow ell">{{ t.subject }}</strong>
                        <span v-if="t.important" title="Wichtig">★</span>
                        <span class="faint small">{{ ago(t.lastMessageAt) }}</span>
                    </div>
                    <div class="small faint ell">
                        <span v-if="t.broadcast" class="chip tiny">Rundschreiben</span>
                        {{ t.participants.join(', ') || 'nur du' }}
                    </div>
                    <div class="small ell preview">{{ t.lastAuthor }}: {{ t.preview ?? '(gelöscht)' }}</div>
                </button>
                <div v-if="total > PAGE" class="row pad">
                    <button class="btn sm" :disabled="page === 0" @click="page--">‹</button>
                    <span class="small faint">Seite {{ page + 1 }} / {{ Math.ceil(total / PAGE) }}</span>
                    <button class="btn sm" :disabled="(page + 1) * PAGE >= total" @click="page++">›</button>
                </div>
            </section>

            <section class="view panel">
                <p v-if="!current" class="faint">Wähle links eine Unterhaltung.</p>
                <template v-else>
                    <div class="vhead">
                        <h2 class="grow">{{ current.subject }}</h2>
                        <button class="btn sm ghost" :title="current.important ? 'Nicht mehr wichtig' : 'Als wichtig markieren'" @click="flag(current, { important: !current.important })">{{ current.important ? '★' : '☆' }}</button>
                        <button class="btn sm ghost" @click="flag(current, { archived: !current.archived })">{{ current.archived ? 'Zurück in Posteingang' : 'Archivieren' }}</button>
                        <button class="btn sm ghost" @click="flag(current, { muted: !current.muted })">{{ current.muted ? 'Benachrichtigen' : 'Stumm' }}</button>
                        <button class="btn sm ghost" @click="flag(current, { unread: true })">Ungelesen</button>
                        <button v-if="!current.left" class="btn sm ghost danger" @click="leave">Verlassen</button>
                    </div>
                    <div class="parts small">
                        <span v-for="p in current.participants" :key="p.id" class="chip tiny" :class="{ faint: p.left }" :title="p.address">{{ p.label }}{{ p.left ? ' (ausgetreten)' : '' }}</span>
                    </div>
                    <div class="msgs">
                        <div v-for="m in current.messages" :key="m.id" class="msg" :class="{ system: m.system, mine: m.mailboxId === boxId }">
                            <template v-if="m.system">
                                <span class="small faint">{{ m.content }} · {{ dateTime(m.createdAt) }}</span>
                            </template>
                            <template v-else>
                                <div class="mhead">
                                    <strong>{{ m.authorName }}</strong>
                                    <span class="faint small">{{ dateTime(m.createdAt) }}</span>
                                    <span class="grow" />
                                    <button v-if="m.mailboxId !== boxId && box?.level >= 3" class="mini" title="Absender blockieren" @click="blockSender(m)">⊘</button>
                                    <button v-if="m.canDelete" class="mini" title="Löschen" @click="deleteMsg(m)">🗑</button>
                                </div>
                                <p v-if="m.deleted" class="faint small">Nachricht gelöscht.</p>
                                <p v-else class="body">{{ m.content }}</p>
                                <div v-if="m.attachments.length" class="atts">
                                    <template v-for="a in m.attachments" :key="a.id">
                                        <RouterLink v-if="a.visible" :to="`/documents/${a.id}`" class="chip">📄 {{ a.title }}</RouterLink>
                                        <span v-else class="chip faint" title="Du hast keinen Zugriff auf dieses Dokument">📄 Dokument Dok-{{ a.id }} (kein Zugriff)</span>
                                    </template>
                                </div>
                            </template>
                        </div>
                    </div>
                    <p v-if="current.left" class="faint small">Du hast diese Unterhaltung verlassen.</p>
                    <p v-else-if="current.broadcast && !current.can.reply" class="faint small">Rundschreiben – Antworten bitte direkt an den Absender.</p>
                    <form v-if="current.can.reply" class="reply" @submit.prevent="sendReply">
                        <textarea v-model="reply" class="input" rows="4" placeholder="Antwort schreiben …" required />
                        <div class="row">
                            <div class="grow"><EntityPicker v-model="replyAttach" kind="document" placeholder="Dokument anhängen …" /></div>
                            <button class="btn primary" type="submit">Senden</button>
                        </div>
                        <div v-if="current.can.addPeople" class="row small">
                            <span class="faint">Hinzufügen:</span>
                            <span v-for="a in addPeople" :key="a" class="chip tiny">{{ a }} <button class="mini" type="button" @click="addPeople = addPeople.filter((x) => x !== a)">×</button></span>
                            <div class="rec">
                                <input v-model="recQ" class="input sm" placeholder="Person oder Postfach …" />
                                <div v-if="recResults.length" class="drop panel">
                                    <button v-for="r in recResults" :key="r.value" type="button" class="opt" @click="!addPeople.includes(r.value) && addPeople.push(r.value); recQ = ''">
                                        {{ r.label }} <span class="faint small">{{ r.address || 'noch ohne Postfach' }}</span>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </form>
                </template>
            </section>
        </div>

        <!-- Neue Nachricht -->
        <div v-if="composeOpen" class="modal-bg" @click.self="composeOpen = false">
            <form class="modal panel" @submit.prevent="sendNew">
                <h3>Neue Nachricht <span class="faint small">von {{ box?.address }}</span></h3>
                <label v-if="box?.kind === 'faction' && can.broadcast" class="check-row"><input v-model="compose.broadcast" type="checkbox" class="check" /> Rundschreiben an alle Mitglieder der Fraktion</label>
                <div v-if="!compose.broadcast" class="field">
                    <span>An</span>
                    <div class="recips">
                        <span v-for="r in compose.recipients" :key="r.value" class="chip">{{ r.label }} <button class="mini" type="button" @click="compose.recipients = compose.recipients.filter((x: any) => x.value !== r.value)">×</button></span>
                        <div class="rec grow">
                            <input v-model="recQ" class="input" placeholder="Name oder Adresse …" />
                            <div v-if="recResults.length" class="drop panel">
                                <button v-for="r in recResults" :key="r.value" type="button" class="opt" @click="pickRecipient(compose.recipients, r)">
                                    {{ r.label }} <span class="faint small">{{ r.address || 'Postfach wird angelegt' }}{{ r.kind === 'faction' ? ' · Fraktion' : '' }}</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
                <label class="field"><span>Betreff</span><input v-model="compose.subject" class="input" required maxlength="200" /></label>
                <div v-if="templates.length" class="row small">
                    <span class="faint">Vorlage:</span>
                    <button v-for="t in templates" :key="t.id" type="button" class="btn sm ghost" @click="compose.content = t.content">{{ t.title }}</button>
                </div>
                <label class="field"><span>Nachricht</span><textarea v-model="compose.content" class="input" rows="7" required /></label>
                <label class="field"><span>Dokumente anhängen</span><EntityPicker v-model="compose.attachments" kind="document" :max="10" placeholder="Dokument suchen …" /></label>
                <p v-if="box?.signature" class="faint small">Signatur wird angehängt.</p>
                <div class="row">
                    <button class="btn primary" type="submit" :disabled="!compose.broadcast && !compose.recipients.length">Senden</button>
                    <button class="btn ghost" type="button" @click="composeOpen = false">Abbrechen</button>
                </div>
            </form>
        </div>

        <!-- Einstellungen -->
        <div v-if="settingsOpen && settings" class="modal-bg" @click.self="settingsOpen = false">
            <div class="modal panel wide">
                <h3>Postfach „{{ settings.box.label }}“</h3>
                <label class="field"><span>Signatur</span><textarea v-model="sigDraft" class="input" rows="3" maxlength="1000" /></label>
                <div v-if="settings.access" class="field">
                    <span>Zusätzlicher Zugriff {{ settings.box.kind === 'person' ? '(z. B. Vertretung)' : '' }}</span>
                    <AccessEditor :entries="accessDraft" :levels="BOX_LEVELS" autosave @change="accessDraft = $event" />
                </div>
                <button class="btn primary sm self-start" @click="saveSettings">Speichern</button>

                <h4>Vorlagen</h4>
                <div v-for="t in settings.templates" :key="t.id" class="row small">
                    <span class="grow">{{ t.title }}</span>
                    <button class="btn sm ghost" @click="Object.assign(tplForm, t)">Bearbeiten</button>
                    <button class="btn sm ghost danger" @click="deleteTpl(t.id)">Löschen</button>
                </div>
                <form class="tpl" @submit.prevent="saveTpl">
                    <input v-model="tplForm.title" class="input" placeholder="Titel der Vorlage" required maxlength="100" />
                    <textarea v-model="tplForm.content" class="input" rows="3" placeholder="Text" required />
                    <div class="row">
                        <button class="btn sm" type="submit">{{ tplForm.id ? 'Vorlage aktualisieren' : 'Vorlage hinzufügen' }}</button>
                        <button v-if="tplForm.id" class="btn sm ghost" type="button" @click="Object.assign(tplForm, { id: undefined, title: '', content: '' })">Neu</button>
                    </div>
                </form>

                <h4>Blockiert</h4>
                <p v-if="!settings.blocked.length" class="faint small">Niemand blockiert.</p>
                <div v-for="b in settings.blocked" :key="b.id" class="row small">
                    <span class="grow">{{ b.label }} <span class="faint">{{ b.address }}</span></span>
                    <button class="btn sm ghost" @click="unblock(b.address)">Freigeben</button>
                </div>
                <div class="row"><button class="btn ghost" @click="settingsOpen = false">Schließen</button></div>
            </div>
        </div>
    </div>
</template>

<style scoped>
.notice {
    padding: 8px 12px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--ok) 15%, transparent);
    margin-bottom: 10px;
    cursor: pointer;
}
.layout {
    display: grid;
    grid-template-columns: 220px 340px minmax(0, 1fr);
    gap: 14px;
    align-items: start;
}
.side,
.threads,
.view {
    padding: 12px;
}
.threads {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: calc(100vh - 170px);
    overflow: auto;
}
.view {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 400px;
}
h3 {
    font-size: 13px;
    margin: 0 0 6px;
}
h4 {
    font-size: 13px;
    margin: 8px 0 0;
}
.mt {
    margin-top: 14px;
}
.nav-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    text-align: left;
    border: 0;
    background: none;
    color: var(--text);
    padding: 6px 8px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 13px;
}
.nav-item:hover {
    background: var(--surface-2);
}
.nav-item.active {
    background: var(--surface-3);
}
.block {
    display: block;
}
.count {
    background: var(--accent);
    color: #fff;
    border-radius: 999px;
    font-size: 11px;
    padding: 0 7px;
}
.grow {
    flex: 1;
    min-width: 0;
}
.ell {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.pad {
    padding: 8px 4px;
}
.thread {
    display: grid;
    gap: 2px;
    text-align: left;
    border: 0;
    background: none;
    color: var(--text);
    padding: 8px;
    border-radius: 6px;
    cursor: pointer;
    border-left: 3px solid transparent;
}
.thread:hover {
    background: var(--surface-2);
}
.thread.active {
    background: var(--surface-3);
}
.thread.unread {
    border-left-color: var(--accent);
}
.thread:not(.unread) strong {
    font-weight: 500;
}
.trow {
    display: flex;
    gap: 6px;
    align-items: center;
}
.preview {
    color: var(--text-2);
}
.vhead {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
}
.vhead h2 {
    font-size: 17px;
    margin: 0;
}
.parts {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
}
.msgs {
    display: flex;
    flex-direction: column;
    gap: 10px;
}
.msg {
    background: var(--surface-2);
    border-radius: 8px;
    padding: 10px 12px;
}
.msg.mine {
    background: color-mix(in srgb, var(--accent) 10%, var(--surface-2));
}
.msg.system {
    background: none;
    padding: 0 12px;
    text-align: center;
}
.mhead {
    display: flex;
    gap: 8px;
    align-items: center;
}
.body {
    white-space: pre-wrap;
    margin: 6px 0 0;
    font-size: 13.5px;
}
.atts {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 8px;
}
.mini {
    border: 0;
    background: none;
    color: var(--text-3);
    cursor: pointer;
    font-size: 13px;
    padding: 0 2px;
}
.reply {
    display: grid;
    gap: 8px;
    border-top: 1px solid var(--border);
    padding-top: 10px;
}
.row {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
}
.rec {
    position: relative;
}
.drop {
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    min-width: 260px;
    z-index: 20;
    display: grid;
    padding: 4px;
    margin-top: 2px;
}
.opt {
    text-align: left;
    border: 0;
    background: none;
    color: var(--text);
    padding: 6px 8px;
    border-radius: 4px;
    cursor: pointer;
}
.opt:hover {
    background: var(--surface-2);
}
.recips {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    align-items: center;
}
.danger {
    color: var(--bad);
}
.self-start {
    align-self: flex-start;
}
.tpl {
    display: grid;
    gap: 6px;
}
.modal-bg {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    display: grid;
    place-items: center;
    z-index: 100;
}
.modal {
    width: min(600px, 92vw);
    max-height: 90vh;
    overflow: auto;
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
}
.modal.wide {
    width: min(680px, 94vw);
}
.modal h3 {
    font-size: 16px;
    margin: 0;
}
.check-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
}
.chip.tiny {
    font-size: 10.5px;
}
@media (max-width: 1200px) {
    .layout {
        grid-template-columns: 200px minmax(0, 1fr);
    }
    .view {
        grid-column: 1 / -1;
    }
}
</style>
