<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import EntityPicker, { type Picked } from '../components/EntityPicker.vue';
import PageHeader from '../components/PageHeader.vue';
import { del, get, post, put } from '../lib/api';
import { ask } from '../lib/dialog';
import { dateTime } from '../lib/format';
import { ORDER_STATUS, money, statusOf } from '../lib/patients';
import { can } from '../lib/session';

const route = useRoute();
const router = useRouter();
const board = ref<any>(null);
const error = ref('');
const mine = ref(route.query.mine === '1');
const showAll = ref(false);
const q = ref('');
const tab = ref<'board' | 'stats'>('board');
/** Schmale Ansicht (Tablet): nur eine Spalte, per Reiter wählbar */
const col = ref('open');

async function load() {
    try {
        const p = new URLSearchParams();
        if (mine.value) p.set('mine', '1');
        if (showAll.value) p.set('all', '1');
        if (q.value.trim()) p.set('q', q.value.trim());
        board.value = await get(`/api/orders?${p}`);
    } catch (e: any) {
        error.value = e.message;
    }
}
let qt: number | undefined;
watch(q, () => {
    clearTimeout(qt);
    qt = window.setTimeout(load, 250);
});
watch([mine, showAll], load);
let timer: number | undefined;
onMounted(() => {
    load();
    timer = window.setInterval(() => !detail.value && !form.value && load(), 30_000);
    if (route.query.order) openDetail(Number(route.query.order));
});
onUnmounted(() => clearInterval(timer));

const columns = computed(() =>
    ORDER_STATUS.map((s) => {
        const items = (board.value?.orders ?? []).filter((o: any) => o.status === s.id);
        return { ...s, items, sum: items.reduce((a: number, o: any) => a + o.total, 0) };
    }),
);
const today = new Date().toISOString().slice(0, 10);
const overdue = (o: any) => o.dueDate && o.dueDate < today && ['open', 'in_progress'].includes(o.status);

// ---------- Detail
const detail = ref<any>(null);
const comment = ref('');
async function openDetail(id: number) {
    try {
        detail.value = await get(`/api/orders/${id}`);
        router.replace({ query: { ...route.query, order: String(id) } });
    } catch (e: any) {
        error.value = e.message;
    }
}
function closeDetail() {
    detail.value = null;
    const { order, ...rest } = route.query;
    router.replace({ query: rest });
}
async function setStatus(status: string) {
    try {
        await post(`/api/orders/${detail.value.order.id}/status`, { status });
        await openDetail(detail.value.order.id);
        await load();
    } catch (e: any) {
        error.value = e.message;
    }
}
async function claim() {
    await post(`/api/orders/${detail.value.order.id}/claim`);
    await openDetail(detail.value.order.id);
    await load();
}
async function addComment() {
    if (!comment.value.trim()) return;
    try {
        await post(`/api/orders/${detail.value.order.id}/comments`, { text: comment.value });
        comment.value = '';
        await openDetail(detail.value.order.id);
    } catch (e: any) {
        error.value = e.message;
    }
}
async function remove() {
    if (!(await ask(`Auftrag #${detail.value.order.id} „${detail.value.order.title}“ löschen?`))) return;
    await del(`/api/orders/${detail.value.order.id}`);
    closeDetail();
    await load();
}
const invoiceLink = computed(() => {
    const o = detail.value?.order;
    if (!o) return '';
    const p = new URLSearchParams({ new: '1' });
    if (o.customerIdentifier) {
        p.set('citizen', o.customerIdentifier);
        p.set('citizenName', o.customerName ?? '');
    }
    if (o.plate) p.set('vehicle', o.plate);
    return `/documents?${p}`;
});
const NEXT: Record<string, { to: string; label: string }[]> = {
    open: [{ to: 'in_progress', label: 'Beginnen' }],
    in_progress: [{ to: 'done', label: 'Fertig melden' }],
    done: [{ to: 'paid', label: 'Als bezahlt markieren' }],
    paid: [],
    cancelled: [{ to: 'open', label: 'Wieder öffnen' }],
};
const ACT: Record<string, string> = { created: 'hat den Auftrag angelegt', status: 'Status', assigned: 'zugewiesen an', edited: 'hat den Auftrag bearbeitet', comment: '' };

// ---------- Formular (neu/bearbeiten)
const members = ref<any[]>([]);
const form = ref<any>(null);
const busy = ref(false);
async function ensureMembers() {
    if (!members.value.length) members.value = (await get('/api/orders/members')).members;
}
async function newOrder() {
    await ensureMembers();
    form.value = { id: null, title: '', description: '', customer: [] as Picked[], customerName: '', vehicle: [] as Picked[], assignee: '', dueDate: '', items: [{ label: '', qty: 1, price: 0 }] };
}
async function editOrder() {
    await ensureMembers();
    const o = detail.value.order;
    form.value = {
        id: o.id,
        title: o.title,
        description: o.description ?? '',
        customer: o.customerIdentifier ? [{ id: o.customerIdentifier, label: o.customerName }] : [],
        customerName: o.customerIdentifier ? '' : (o.customerName ?? ''),
        vehicle: o.plate ? [{ id: o.plate, label: o.plate }] : [],
        assignee: o.assignee ?? '',
        dueDate: o.dueDate ?? '',
        items: detail.value.items.map((i: any) => ({ ...i })),
    };
}
const formTotal = computed(() => (form.value?.items ?? []).reduce((s: number, i: any) => s + (Number(i.qty) || 0) * (Number(i.price) || 0), 0));
async function saveOrder() {
    const f = form.value;
    busy.value = true;
    try {
        const body = {
            title: f.title,
            description: f.description,
            customerIdentifier: f.customer[0]?.id ?? null,
            customerName: f.customer[0] ? null : f.customerName,
            plate: f.vehicle[0]?.id ?? null,
            assignee: f.assignee || null,
            dueDate: f.dueDate || null,
            items: f.items.filter((i: any) => i.label.trim()).map((i: any) => ({ label: i.label, qty: Number(i.qty) || 0, price: Number(i.price) || 0 })),
        };
        let id = f.id;
        if (id) await put(`/api/orders/${id}`, body);
        else id = (await post('/api/orders', body)).id;
        form.value = null;
        await load();
        await openDetail(id);
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = false;
    }
}

// ---------- Umsatz
const stats = ref<any>(null);
const weeks = ref(8);
async function loadStats() {
    try {
        stats.value = await get(`/api/orders/stats?weeks=${weeks.value}`);
    } catch (e: any) {
        error.value = e.message;
    }
}
watch(tab, (t) => t === 'stats' && loadStats());
watch(weeks, loadStats);
const maxWeek = computed(() => Math.max(1, ...(stats.value?.byWeek ?? []).map((w: any) => w.revenue)));
const weekLabel = (w: string) => {
    const d = new Date(w + 'T00:00:00');
    return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.`;
};
</script>

<template>
    <div class="page">
        <PageHeader :sub="`Aufträge${board?.faction ? ` · ${board.faction.label}` : ''}: annehmen, bearbeiten, abrechnen.`">
            <div v-if="can('orders.manage')" class="seg">
                <button :class="{ on: tab === 'board' }" @click="tab = 'board'">Aufträge</button>
                <button :class="{ on: tab === 'stats' }" @click="tab = 'stats'">Umsatz</button>
            </div>
            <button v-if="board?.canEdit" class="btn primary" @click="newOrder">Neuer Auftrag</button>
        </PageHeader>
        <div v-if="error" class="error-box" @click="error = ''">{{ error }}</div>

        <template v-if="tab === 'board'">
            <div class="filters">
                <input v-model="q" class="input" placeholder="Suchen: Titel, Kunde, Kennzeichen, #Nr." />
                <label class="toggle"><input v-model="mine" type="checkbox" /> Meine Aufträge</label>
                <label class="toggle"><input v-model="showAll" type="checkbox" /> Ältere abgeschlossene</label>
            </div>
            <div class="coltabs">
                <button v-for="c in columns" :key="c.id" :class="{ on: col === c.id }" @click="col = c.id">
                    {{ c.label }} <span class="faint">{{ c.items.length }}</span>
                </button>
            </div>
            <div class="board">
                <section v-for="c in columns" :key="c.id" class="col" :class="{ shown: col === c.id }">
                    <header>
                        <span class="chip" :class="c.cls">{{ c.label }}</span>
                        <span class="faint small">{{ c.items.length }}<template v-if="c.sum"> · {{ money(c.sum) }}</template></span>
                    </header>
                    <button v-for="o in c.items" :key="o.id" class="card" :class="{ late: overdue(o) }" @click="openDetail(o.id)">
                        <span class="ctitle"><span class="faint">#{{ o.id }}</span> {{ o.title }}</span>
                        <span v-if="o.customerName || o.plate" class="muted small">
                            {{ o.customerName }}<span v-if="o.plate" class="plate mini">{{ o.plate }}</span>
                        </span>
                        <span class="cfoot">
                            <span class="small">{{ money(o.total) }}</span>
                            <span v-if="o.dueDate" class="small" :class="overdue(o) ? 'late-t' : 'faint'">fällig {{ o.dueDate.split('-').reverse().join('.') }}</span>
                            <span class="faint small assignee">{{ o.assigneeName ?? 'nicht zugewiesen' }}</span>
                        </span>
                    </button>
                    <p v-if="!c.items.length" class="faint small empty">Keine Aufträge.</p>
                </section>
            </div>
        </template>

        <template v-else>
            <div class="filters">
                <label class="field inline">
                    <span>Zeitraum</span>
                    <select v-model.number="weeks" class="input">
                        <option :value="4">4 Wochen</option>
                        <option :value="8">8 Wochen</option>
                        <option :value="12">12 Wochen</option>
                        <option :value="26">26 Wochen</option>
                    </select>
                </label>
            </div>
            <div v-if="stats" class="stats">
                <div class="panel kpi">
                    <span class="label">Umsatz (bezahlt)</span>
                    <strong class="display">{{ money(stats.total) }}</strong>
                    <span class="faint small">{{ stats.byWeek.reduce((a: number, w: any) => a + w.count, 0) }} Aufträge in {{ stats.weeks }} Wochen</span>
                </div>
                <div v-for="s in stats.byStatus.filter((x: any) => ['open', 'in_progress', 'done'].includes(x.status))" :key="s.status" class="panel kpi">
                    <span class="label">{{ statusOf(s.status).label }}</span>
                    <strong class="display">{{ s.count }}</strong>
                    <span class="faint small">Wert {{ money(s.value) }}</span>
                </div>
                <div class="panel chart">
                    <h3>Umsatz je Woche</h3>
                    <div v-if="stats.byWeek.length" class="bars">
                        <div v-for="w in stats.byWeek" :key="w.week" class="bar" :title="`${money(w.revenue)} · ${w.count} Aufträge`">
                            <span class="small">{{ money(w.revenue) }}</span>
                            <div class="fill" :style="{ height: `${(w.revenue / maxWeek) * 100}%` }" />
                            <span class="faint small">{{ weekLabel(w.week) }}</span>
                        </div>
                    </div>
                    <p v-else class="faint">Noch keine bezahlten Aufträge im Zeitraum.</p>
                </div>
                <div class="panel chart">
                    <h3>Umsatz je Mitglied</h3>
                    <table v-if="stats.byMember.length" class="table">
                        <thead>
                            <tr>
                                <th>Mitglied</th>
                                <th>Aufträge</th>
                                <th>Umsatz</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="m in stats.byMember" :key="m.member">
                                <td>{{ m.name }}</td>
                                <td>{{ m.count }}</td>
                                <td>{{ money(m.revenue) }}</td>
                            </tr>
                        </tbody>
                    </table>
                    <p v-else class="faint">Keine Daten.</p>
                </div>
            </div>
        </template>

        <!-- Detail -->
        <Transition name="fade">
            <div v-if="detail && !form" class="drawer-bg" @click.self="closeDetail">
                <aside class="drawer panel">
                    <header class="dhead">
                        <div>
                            <span class="faint small">Auftrag #{{ detail.order.id }} · angelegt von {{ detail.order.creatorName }}, {{ dateTime(detail.order.createdAt) }}</span>
                            <h2>{{ detail.order.title }}</h2>
                        </div>
                        <button class="btn ghost sm" aria-label="Schließen" @click="closeDetail">×</button>
                    </header>
                    <div class="dbody">
                        <div class="status-row">
                            <span class="chip" :class="statusOf(detail.order.status).cls">{{ statusOf(detail.order.status).label }}</span>
                            <template v-if="detail.canEdit">
                                <button v-for="n in NEXT[detail.order.status]" :key="n.to" class="btn primary sm" @click="setStatus(n.to)">{{ n.label }}</button>
                                <button v-if="detail.order.status === 'paid' && detail.canManage" class="btn ghost sm" @click="setStatus('done')">Zahlung zurücknehmen</button>
                                <button v-if="!['cancelled', 'paid'].includes(detail.order.status)" class="btn ghost sm danger" @click="setStatus('cancelled')">Stornieren</button>
                            </template>
                        </div>
                        <dl>
                            <dt>Kunde</dt>
                            <dd>
                                <RouterLink v-if="detail.order.customerIdentifier && can('citizens.view')" :to="`/citizens/${encodeURIComponent(detail.order.customerIdentifier)}`">{{ detail.order.customerName }}</RouterLink>
                                <template v-else>{{ detail.order.customerName || '–' }}</template>
                            </dd>
                            <dt>Fahrzeug</dt>
                            <dd><span v-if="detail.order.plate" class="plate">{{ detail.order.plate }}</span><template v-else>–</template></dd>
                            <dt>Zuständig</dt>
                            <dd>
                                {{ detail.order.assigneeName ?? 'niemand' }}
                                <button v-if="detail.canEdit && !detail.order.assignee" class="btn ghost sm" @click="claim">Übernehmen</button>
                            </dd>
                            <dt>Fällig</dt>
                            <dd>{{ detail.order.dueDate ? detail.order.dueDate.split('-').reverse().join('.') : '–' }}</dd>
                            <template v-if="detail.order.paidAt">
                                <dt>Bezahlt</dt>
                                <dd>{{ dateTime(detail.order.paidAt) }}</dd>
                            </template>
                        </dl>
                        <p v-if="detail.order.description" class="desc">{{ detail.order.description }}</p>

                        <table v-if="detail.items.length" class="table items">
                            <thead>
                                <tr>
                                    <th>Position</th>
                                    <th class="num">Menge</th>
                                    <th class="num">Preis</th>
                                    <th class="num">Summe</th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr v-for="i in detail.items" :key="i.id">
                                    <td>{{ i.label }}</td>
                                    <td class="num">{{ i.qty.toLocaleString('de-DE') }}</td>
                                    <td class="num">{{ money(i.price) }}</td>
                                    <td class="num">{{ money(i.qty * i.price) }}</td>
                                </tr>
                            </tbody>
                            <tfoot>
                                <tr>
                                    <td colspan="3">Gesamt</td>
                                    <td class="num"><strong>{{ money(detail.order.total) }}</strong></td>
                                </tr>
                            </tfoot>
                        </table>
                        <p v-else class="faint">Keine Positionen · Gesamt {{ money(detail.order.total) }}</p>

                        <div class="dactions">
                            <button v-if="detail.canEdit && (detail.order.status !== 'paid' || detail.canManage)" class="btn sm" @click="editOrder">Bearbeiten</button>
                            <RouterLink v-if="can('documents.create')" class="btn sm" :to="invoiceLink">Rechnung als Dokument</RouterLink>
                            <button v-if="detail.canManage" class="btn ghost sm danger" @click="remove">Löschen</button>
                        </div>

                        <h3>Verlauf</h3>
                        <ul class="activity">
                            <li v-for="a in detail.activity" :key="a.id" :class="{ comment: a.kind === 'comment' }">
                                <template v-if="a.kind === 'comment'">
                                    <strong>{{ a.actorName }}</strong>
                                    <p>{{ a.text }}</p>
                                </template>
                                <template v-else>
                                    <span><strong>{{ a.actorName }}</strong> {{ ACT[a.kind] + (a.text ? (a.kind === 'status' ? ': ' : ' ') + a.text : '') }}</span>
                                </template>
                                <span class="faint small">{{ dateTime(a.at) }}</span>
                            </li>
                        </ul>
                        <form class="cform" @submit.prevent="addComment">
                            <input v-model="comment" class="input" maxlength="2000" placeholder="Kommentar schreiben…" />
                            <button class="btn sm" :disabled="!comment.trim()">Senden</button>
                        </form>
                    </div>
                </aside>
            </div>
        </Transition>

        <!-- Formular -->
        <Transition name="fade">
            <div v-if="form" class="drawer-bg" @click.self="form = null">
                <form class="drawer panel" @submit.prevent="saveOrder">
                    <header class="dhead">
                        <h2>{{ form.id ? `Auftrag #${form.id} bearbeiten` : 'Neuer Auftrag' }}</h2>
                        <button type="button" class="btn ghost sm" aria-label="Schließen" @click="form = null">×</button>
                    </header>
                    <div class="dbody fgrid">
                        <label class="field wide"><span>Titel</span><input v-model="form.title" class="input" required minlength="2" maxlength="150" placeholder="z. B. Motorschaden, Lackierung, Abschleppen" /></label>
                        <div class="field">
                            <span>Kunde</span>
                            <EntityPicker v-model="form.customer" kind="citizen" :max="1" placeholder="Bürger suchen…" />
                            <input v-if="!form.customer.length" v-model="form.customerName" class="input" maxlength="120" placeholder="…oder Name frei eingeben" />
                        </div>
                        <div class="field">
                            <span>Fahrzeug</span>
                            <EntityPicker v-model="form.vehicle" kind="vehicle" :max="1" placeholder="Kennzeichen suchen…" />
                        </div>
                        <label class="field">
                            <span>Zuständig</span>
                            <select v-model="form.assignee" class="input">
                                <option value="">niemand</option>
                                <option v-for="m in members" :key="m.identifier" :value="m.identifier">{{ m.name }}</option>
                            </select>
                        </label>
                        <label class="field"><span>Fällig am</span><input v-model="form.dueDate" type="date" class="input" /></label>
                        <label class="field wide"><span>Beschreibung</span><textarea v-model="form.description" class="input" rows="3" maxlength="5000" /></label>

                        <div class="field wide">
                            <span>Positionen</span>
                            <div v-for="(i, n) in form.items" :key="n" class="item">
                                <input v-model="i.label" class="input" maxlength="150" placeholder="Bezeichnung" />
                                <input v-model.number="i.qty" class="input num" type="number" min="0" step="0.5" aria-label="Menge" />
                                <input v-model.number="i.price" class="input num" type="number" min="0" step="0.01" aria-label="Preis" />
                                <button type="button" class="btn ghost sm" aria-label="Position entfernen" @click="form.items.splice(n, 1)">×</button>
                            </div>
                            <div class="item-foot">
                                <button type="button" class="btn ghost sm" @click="form.items.push({ label: '', qty: 1, price: 0 })">+ Position</button>
                                <strong>Gesamt {{ money(formTotal) }}</strong>
                            </div>
                        </div>
                    </div>
                    <footer class="dfoot">
                        <button type="button" class="btn ghost" @click="form = null">Abbrechen</button>
                        <button class="btn primary" :disabled="busy">Speichern</button>
                    </footer>
                </form>
            </div>
        </Transition>
    </div>
</template>

<style scoped>
.page {
    padding: var(--s6) var(--s6) var(--s7);
}
.small {
    font-size: 12px;
}
.seg {
    display: inline-flex;
    padding: 3px;
    gap: 2px;
    border-radius: var(--r-sm);
    background: var(--surface-2);
    border: 1px solid var(--line);
}
.seg button {
    all: unset;
    padding: 4px 12px;
    border-radius: 5px;
    font-size: 13px;
    color: var(--text-2);
    cursor: pointer;
}
.seg button.on {
    background: var(--surface-3);
    color: var(--text);
}
.filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s3);
    margin-bottom: var(--s4);
}
.filters > .input {
    max-width: 340px;
}
.field.inline {
    grid-auto-flow: column;
    align-items: center;
}
.toggle {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    font-size: 13px;
    color: var(--text-2);
    cursor: pointer;
    white-space: nowrap;
}
.coltabs {
    display: none;
}
.board {
    display: grid;
    grid-template-columns: repeat(5, minmax(200px, 1fr));
    gap: var(--s3);
    align-items: start;
    overflow-x: auto;
    padding-bottom: var(--s2);
}
.col {
    display: grid;
    gap: 8px;
    padding: var(--s2);
    border-radius: var(--r);
    background: color-mix(in oklab, var(--surface) 60%, transparent);
    border: 1px solid var(--line);
    min-height: 120px;
}
.col header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 2px 4px 4px;
}
.card {
    all: unset;
    box-sizing: border-box;
    display: grid;
    gap: 4px;
    padding: 10px 12px;
    border-radius: var(--r-sm);
    background: var(--surface-2);
    border: 1px solid var(--line);
    cursor: pointer;
    transition: border-color 0.15s, transform 0.1s;
}
.card:hover {
    border-color: var(--accent-line);
}
.card.late {
    border-left: 3px solid var(--bad);
}
.ctitle {
    font-weight: 600;
    font-size: 13.5px;
    line-height: 1.3;
}
.cfoot {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 10px;
    align-items: center;
}
.assignee {
    margin-left: auto;
}
.late-t {
    color: var(--bad);
}
.plate.mini {
    margin-left: 6px;
    font-size: 11px;
    padding: 0 5px;
}
.empty {
    margin: 4px;
}

/* Umsatz */
.stats {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--s3);
}
.kpi {
    padding: var(--s4);
    display: grid;
    gap: 4px;
}
.kpi strong {
    font-size: 22px;
}
.chart {
    grid-column: span 2;
    padding: var(--s4);
}
.chart h3 {
    margin: 0 0 var(--s3);
}
.bars {
    display: flex;
    align-items: flex-end;
    gap: 8px;
    height: 180px;
}
.bar {
    flex: 1;
    min-width: 0;
    height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
    gap: 4px;
}
.bar .fill {
    width: 100%;
    max-width: 44px;
    min-height: 2px;
    border-radius: 6px 6px 2px 2px;
    background: linear-gradient(180deg, var(--accent-2), var(--accent));
}
.bar span {
    white-space: nowrap;
    font-size: 11px;
}

/* Drawer */
.drawer-bg {
    position: fixed;
    inset: 0;
    z-index: 500;
    background: rgba(6, 4, 12, 0.45);
    display: flex;
    justify-content: flex-end;
}
.drawer {
    width: min(560px, 100%);
    height: 100%;
    border-radius: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
}
.dhead {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--s3);
    padding: var(--s4);
    border-bottom: 1px solid var(--line);
}
.dhead h2 {
    margin: 4px 0 0;
}
.dbody {
    flex: 1;
    overflow-y: auto;
    padding: var(--s4);
    display: grid;
    align-content: start;
    gap: var(--s3);
}
.dfoot {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: var(--s3) var(--s4);
    border-top: 1px solid var(--line);
}
.status-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
}
dl {
    display: grid;
    grid-template-columns: 90px 1fr;
    gap: 6px var(--s3);
    margin: 0;
}
dt {
    color: var(--text-3);
    font-size: 12.5px;
}
dd {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
}
.desc {
    margin: 0;
    white-space: pre-line;
    padding: 10px 12px;
    background: var(--surface-2);
    border-radius: var(--r-sm);
}
.items .num,
.num {
    text-align: right;
}
.items tfoot td {
    border-top: 1px solid var(--line-strong);
    padding-top: 8px;
}
.dactions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
}
.dbody h3 {
    margin: var(--s2) 0 0;
}
.activity {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
}
.activity li {
    display: flex;
    justify-content: space-between;
    gap: var(--s3);
    font-size: 13px;
}
.activity li.comment {
    display: grid;
    gap: 2px;
    padding: 8px 10px;
    background: var(--surface-2);
    border-radius: var(--r-sm);
}
.activity p {
    margin: 0;
    white-space: pre-line;
}
.cform {
    display: flex;
    gap: 8px;
}
.fgrid {
    grid-template-columns: 1fr 1fr;
}
.fgrid .wide {
    grid-column: 1 / -1;
}
.item {
    display: grid;
    grid-template-columns: 1fr 70px 100px auto;
    gap: 6px;
}
.item-foot {
    display: flex;
    justify-content: space-between;
    align-items: center;
}

@media (max-width: 1000px) {
    .stats {
        grid-template-columns: 1fr 1fr;
    }
}
@media (max-width: 760px) {
    .page {
        padding: var(--s4) var(--s3) var(--s6);
    }
    .coltabs {
        display: flex;
        gap: 4px;
        overflow-x: auto;
        margin-bottom: var(--s3);
    }
    .coltabs button {
        all: unset;
        padding: 6px 10px;
        border-radius: 999px;
        font-size: 13px;
        white-space: nowrap;
        background: var(--surface-2);
        color: var(--text-2);
        cursor: pointer;
    }
    .coltabs button.on {
        background: var(--accent-soft);
        color: var(--accent-2);
    }
    .board {
        grid-template-columns: 1fr;
    }
    .col {
        display: none;
    }
    .col.shown {
        display: grid;
    }
    .stats,
    .fgrid {
        grid-template-columns: 1fr;
    }
    .chart {
        grid-column: auto;
    }
    .item {
        grid-template-columns: 1fr 56px 80px auto;
    }
}
</style>
