<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import { api, auth } from '../lib/api';
import { loadMe } from '../lib/session';

const router = useRouter();
const key = ref(sessionStorage.getItem('vantpad.setupKey') ?? '');
const keyOk = ref(false);
const busy = ref(false);
const error = ref('');

type Step = 'db' | 'framework' | 'factions' | 'admin' | 'done';
const step = ref<Step>('db');
const status = ref<any>(null);

const sapi = (method: string, url: string, body?: unknown) => api(method, url, body, { 'x-setup-token': key.value });

async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    busy.value = true;
    error.value = '';
    try {
        return await fn();
    } catch (e: any) {
        error.value = e.message;
    } finally {
        busy.value = false;
    }
}

let poll: number | undefined;
async function refreshStatus() {
    status.value = await api('GET', '/api/setup/status').catch(() => status.value);
    if (status.value?.setupComplete && step.value !== 'done') router.replace('/login');
}
onMounted(async () => {
    await refreshStatus();
    poll = window.setInterval(refreshStatus, 4000);
    if (key.value) await verifyKey();
});
onUnmounted(() => clearInterval(poll));

async function verifyKey() {
    const ok = await run(() => sapi('POST', '/api/setup/verify'));
    if (ok) {
        keyOk.value = true;
        sessionStorage.setItem('vantpad.setupKey', key.value);
        await resume();
    }
}

/** Setzt eine unterbrochene Einrichtung beim ersten offenen Schritt fort. */
async function resume() {
    await refreshStatus();
    const s = status.value?.steps;
    if (s?.migrations && s.framework && s.factions > 0) {
        step.value = 'admin';
    } else if (s?.migrations && s.framework) {
        framework.value = s.framework;
        await confirmFramework();
    } else if (s?.migrations) {
        await detect();
    } else {
        await loadDbSuggestion();
    }
}

// ---------- Schritt 1: Datenbank ----------
const db = reactive({ host: 'localhost', port: 3306, user: 'root', password: '', database: '' });
const suggestion = ref<any>(null);
const manualDb = ref(false);
const migration = ref<any>(null);

async function loadDbSuggestion() {
    const s = await run(() => sapi('GET', '/api/setup/db/suggest'));
    suggestion.value = s;
    if (s && !s.found) {
        Object.assign(db, s.cfg);
        manualDb.value = true;
    }
}

async function connectDb(useSuggested: boolean) {
    const ok = await run(async () => {
        await sapi('POST', '/api/setup/db', useSuggested ? { useSuggested: true } : { cfg: db });
        migration.value = await sapi('POST', '/api/setup/migrate');
        return true;
    });
    if (ok) {
        await refreshStatus();
        await detect();
    }
}

// ---------- Schritt 2: Framework ----------
const detection = ref<any>(null);
const framework = ref<'esx' | 'qbcore' | 'standalone'>('esx');
const fwLabels = { esx: 'ESX', qbcore: 'QBCore', standalone: 'Standalone' };

async function detect() {
    const d = await run(() => sapi('GET', '/api/setup/detect'));
    if (!d) return;
    detection.value = d;
    framework.value = d.framework;
    step.value = 'framework';
}

const citizenCount = ref(0);
async function confirmFramework() {
    const r = await run(() => sapi('POST', '/api/setup/framework', { framework: framework.value }));
    if (!r) return;
    citizenCount.value = r.citizens;
    await loadFactions();
}

function back(to: Step) {
    error.value = '';
    if (to === 'db') loadDbSuggestion();
    if (to === 'framework') detect();
    step.value = to;
}

// ---------- Schritt 3: Fraktionen ----------
const catalog = ref<any>(null);
const suggestions = ref<any[]>([]);
const chosen = reactive(new Set<string>());
const expanded = ref<string | null>(null);

async function loadFactions() {
    const res = await run(async () => {
        const [cat, s] = await Promise.all([sapi('GET', '/api/setup/catalog'), sapi('GET', '/api/setup/factions')]);
        return { cat, s };
    });
    if (!res) return;
    catalog.value = res.cat;
    suggestions.value = res.s.suggestions;
    chosen.clear();
    for (const s of suggestions.value) if (s.recommended || s.alreadyImported) chosen.add(s.job);
    step.value = 'factions';
}

function toggle(job: string) {
    chosen.has(job) ? chosen.delete(job) : chosen.add(job);
}

function setTemplate(s: any, tplId: string) {
    const tpl = catalog.value.templates.find((t: any) => t.id === tplId);
    s.template = tplId;
    s.color = tpl.color;
    s.modules = [...tpl.modules];
    recomputePerms(s);
}

function toggleModule(s: any, m: string) {
    s.modules = s.modules.includes(m) ? s.modules.filter((x: string) => x !== m) : [...s.modules, m];
    recomputePerms(s);
}

/** Gleiche Logik wie auf dem Server: Rechte bis zur Stufe des Rangs, nur für aktive Module. */
function recomputePerms(s: any) {
    const mods = new Set(s.modules);
    for (const r of s.ranks) {
        r.perms = catalog.value.permissions.filter((p: any) => (p.module === 'core' || mods.has(p.module)) && p.level <= r.level).map((p: any) => p.id);
    }
}

function setLevel(s: any, r: any, level: number) {
    r.level = level;
    recomputePerms(s);
}

const levelNames = ['Grundfunktionen', 'Erweitert', 'Verwaltung', 'Führung', 'Leitung'];

async function importFactions() {
    const factions = suggestions.value.filter((s) => chosen.has(s.job));
    const r = await run(() => sapi('POST', '/api/setup/factions', { factions }));
    if (r) {
        importResult.value = r;
        await refreshStatus();
        step.value = 'admin';
    }
}
const importResult = ref<any>(null);

// ---------- Schritt 4: Admin ----------
const admin = reactive({ username: 'admin', password: '', password2: '', license: '' });
const finish = ref<any>(null);
const pwMismatch = computed(() => admin.password2.length > 0 && admin.password !== admin.password2);

async function createAdmin() {
    if (admin.password !== admin.password2) {
        error.value = 'Die Passwörter stimmen nicht überein.';
        return;
    }
    const r = await run(async () => {
        await sapi('POST', '/api/setup/admin', { username: admin.username, password: admin.password, license: admin.license || undefined });
        return sapi('POST', '/api/setup/finish');
    });
    if (r) {
        finish.value = r;
        auth.set(r.token);
        sessionStorage.removeItem('vantpad.setupKey');
        step.value = 'done';
        await refreshStatus();
    }
}

async function enter() {
    await loadMe();
    router.replace('/');
}

const checklist = computed(() => {
    const s = status.value?.steps ?? {};
    return [
        { label: 'Spielserver verbunden', ok: !!status.value?.fivem.connected, optional: true, detail: status.value?.fivem.serverName ?? 'Optional, beschleunigt die Erkennung' },
        { label: 'Datenbank verbunden', ok: !!s.database },
        { label: 'Tabellen angelegt', ok: !!s.migrations },
        { label: 'Framework erkannt', ok: !!s.framework, detail: s.framework ? fwLabels[s.framework as keyof typeof fwLabels] : undefined },
        { label: 'Fraktionen importiert', ok: s.factions > 0, detail: s.factions ? `${s.factions} Fraktionen` : undefined },
        { label: 'Ränge importiert', ok: s.ranks > 0, detail: s.ranks ? `${s.ranks} Ränge` : undefined },
        { label: 'Berechtigungen eingerichtet', ok: s.permissions > 0, detail: s.permissions ? `${s.permissions} Zuweisungen` : undefined },
        { label: 'Administrator angelegt', ok: !!s.admin },
        { label: 'Einrichtung abgeschlossen', ok: !!status.value?.setupComplete || step.value === 'done' },
    ];
});
const progress = computed(() => {
    const req = checklist.value.filter((c) => !c.optional);
    return Math.round((req.filter((c) => c.ok).length / req.length) * 100);
});

function copy(text: string) {
    navigator.clipboard?.writeText(text);
}
</script>

<template>
    <div class="setup">
        <aside class="side">
            <div class="brand">
                <svg width="26" height="26" viewBox="0 0 32 32"><path d="M6 7h5l5 13.5L21 7h5l-8 19h-4z" fill="currentColor" /><rect x="22" y="22" width="4" height="4" rx="1.2" fill="var(--accent)" /></svg>
                <div>
                    <div class="b-name">VantPad</div>
                    <div class="faint b-sub">Einrichtung</div>
                </div>
            </div>

            <div class="progress">
                <div class="p-head">
                    <span class="label">Fortschritt</span>
                    <span class="mono">{{ progress }} %</span>
                </div>
                <div class="bar"><div class="fill" :style="{ width: progress + '%' }" /></div>
            </div>

            <ol class="checklist">
                <li v-for="c in checklist" :key="c.label" :class="{ ok: c.ok }">
                    <span class="tick"><Icon v-if="c.ok" name="check" :size="12" /></span>
                    <div>
                        <div>{{ c.label }}</div>
                        <div v-if="c.detail" class="faint small">{{ c.detail }}</div>
                    </div>
                </li>
            </ol>
        </aside>

        <main class="content">
            <div class="inner" :class="{ wide: step === 'factions' && keyOk }">
                <!-- Einrichtungsschlüssel -->
                <section v-if="!keyOk" class="step">
                    <div class="eyebrow label">Willkommen</div>
                    <h1>VantPad einrichten</h1>
                    <p class="muted lead">VantPad liest deinen Server aus und schlägt Fraktionen, Ränge und Rechte vor. Du prüfst nur noch und bestätigst.</p>
                    <form class="key-form" @submit.prevent="verifyKey">
                        <label class="field">
                            <span>Einrichtungsschlüssel</span>
                            <input v-model.trim="key" class="input mono" placeholder="steht in der Serverkonsole" autofocus />
                        </label>
                        <button class="btn primary" :disabled="!key || busy">Weiter</button>
                    </form>
                    <p class="faint small">Der Schlüssel wird beim ersten Start von VantPad in der Konsole ausgegeben und liegt in <span class="mono">server/setup-token.txt</span>.</p>
                </section>

                <!-- Schritt 1: Datenbank -->
                <section v-else-if="step === 'db'" class="step">
                    <div class="eyebrow label">Schritt 1 von 4</div>
                    <h1>Datenbank</h1>
                    <p class="muted lead">VantPad nutzt die Datenbank deines Spielservers und legt dort nur eigene Tabellen mit dem Präfix <span class="mono">vp_</span> an. Vorhandene Daten werden nicht verändert.</p>

                    <div v-if="suggestion?.found && !manualDb" class="found">
                        <div class="found-head">
                            <span class="dot ok" />
                            <strong>Verbindung gefunden</strong>
                            <span class="faint">aus {{ suggestion.source }}</span>
                        </div>
                        <dl class="kv">
                            <dt>Server</dt>
                            <dd class="mono">{{ suggestion.cfg.host }}:{{ suggestion.cfg.port }}</dd>
                            <dt>Datenbank</dt>
                            <dd class="mono">{{ suggestion.cfg.database }}</dd>
                            <dt>Benutzer</dt>
                            <dd class="mono">{{ suggestion.cfg.user }}</dd>
                            <dt>Version</dt>
                            <dd class="mono">{{ suggestion.version }}</dd>
                        </dl>
                        <div class="actions">
                            <button class="btn primary" :disabled="busy" @click="connectDb(true)">{{ busy ? 'Richte ein…' : 'Verwenden und Tabellen anlegen' }}</button>
                            <button class="btn ghost" @click="manualDb = true">Andere Verbindung</button>
                        </div>
                    </div>

                    <form v-else class="grid-form" @submit.prevent="connectDb(false)">
                        <p v-if="!status?.fivem.connected" class="hint">
                            Tipp: Startest du zuerst die FiveM-Resource <span class="mono">vantpad</span>, liest VantPad die Verbindung automatisch aus deiner <span class="mono">server.cfg</span>.
                        </p>
                        <label class="field wide"><span>Host</span><input v-model="db.host" class="input mono" /></label>
                        <label class="field"><span>Port</span><input v-model.number="db.port" class="input mono" type="number" /></label>
                        <label class="field"><span>Benutzer</span><input v-model="db.user" class="input mono" /></label>
                        <label class="field"><span>Passwort</span><input v-model="db.password" class="input mono" type="password" /></label>
                        <label class="field wide"><span>Datenbank</span><input v-model="db.database" class="input mono" placeholder="z. B. es_extended" /></label>
                        <div class="actions wide">
                            <button class="btn primary" :disabled="busy || !db.database">{{ busy ? 'Verbinde…' : 'Verbinden und Tabellen anlegen' }}</button>
                            <button v-if="suggestion?.found" type="button" class="btn ghost" @click="manualDb = false">Zurück zum Vorschlag</button>
                        </div>
                    </form>
                </section>

                <!-- Schritt 2: Framework -->
                <section v-else-if="step === 'framework'" class="step">
                    <div class="eyebrow label">Schritt 2 von 4</div>
                    <h1>Framework</h1>
                    <p v-if="migration" class="muted lead">
                        {{ migration.applied.length ? `${migration.applied.length} Migration angewendet.` : 'Tabellen waren bereits vorhanden.' }}
                        VantPad hat deine Datenbank untersucht.
                    </p>

                    <div class="detect" :class="detection?.confidence">
                        <div class="found-head">
                            <span class="dot" :class="detection?.confidence === 'low' ? 'warn' : 'ok'" />
                            <strong>{{ detection?.confidence === 'low' ? 'Kein bekanntes Framework gefunden' : `${fwLabels[detection?.framework as 'esx']} erkannt` }}</strong>
                            <span class="chip" :class="detection?.confidence === 'high' ? 'ok' : 'warn'">{{ { high: 'sicher', medium: 'wahrscheinlich', low: 'unsicher' }[detection?.confidence as 'high'] }}</span>
                        </div>
                        <ul class="evidence">
                            <li v-for="e in detection?.evidence" :key="e" class="muted">{{ e }}</li>
                        </ul>
                    </div>

                    <div class="seg">
                        <button v-for="(l, k) in fwLabels" :key="k" class="seg-btn" :class="{ on: framework === k }" @click="framework = k">
                            <strong>{{ l }}</strong>
                            <span class="faint small">{{ { esx: 'es_extended, Legacy', qbcore: 'qb-core, Qbox', standalone: 'Eigene Daten über die Resource' }[k] }}</span>
                        </button>
                    </div>

                    <div class="actions">
                        <button class="btn primary" :disabled="busy" @click="confirmFramework">{{ busy ? 'Lese Jobs…' : 'Weiter' }}</button>
                        <button class="btn ghost" @click="back('db')">Zurück</button>
                    </div>
                </section>

                <!-- Schritt 3: Fraktionen -->
                <section v-else-if="step === 'factions'" class="step">
                    <div class="eyebrow label">Schritt 3 von 4</div>
                    <h1>Fraktionen</h1>
                    <p class="muted lead">
                        {{ suggestions.length }} Jobs gefunden, {{ citizenCount }} Charaktere in der Datenbank. Vorlagen, Module und Rechte pro Rang sind vorbereitet. Du kannst alles später ändern.
                    </p>

                    <div class="factions">
                        <div v-for="s in suggestions" :key="s.job" class="frow" :class="{ on: chosen.has(s.job), open: expanded === s.job }">
                            <div class="fhead" @click="expanded = expanded === s.job ? null : s.job">
                                <input type="checkbox" class="check" :checked="chosen.has(s.job)" @click.stop="toggle(s.job)" />
                                <span class="swatch" :style="{ background: s.color }" />
                                <div class="fname">
                                    <strong>{{ s.label }}</strong>
                                    <span class="mono faint">{{ s.job }}</span>
                                </div>
                                <span class="chip">{{ catalog.templates.find((t: any) => t.id === s.template)?.label }}</span>
                                <span class="faint small num">{{ s.ranks.length }} {{ s.ranks.length === 1 ? 'Rang' : 'Ränge' }}</span>
                                <span class="faint small num">{{ s.members }} {{ s.members === 1 ? 'Mitglied' : 'Mitglieder' }}</span>
                                <span v-if="s.alreadyImported" class="chip accent">vorhanden</span>
                                <Icon name="chevron" :size="16" class="chev" />
                            </div>

                            <div v-if="expanded === s.job" class="fbody">
                                <div class="fcol">
                                    <div class="label">Vorlage</div>
                                    <div class="tpls">
                                        <button v-for="t in catalog.templates" :key="t.id" class="tpl" :class="{ on: s.template === t.id }" @click="setTemplate(s, t.id)">
                                            <span class="swatch sm" :style="{ background: t.color }" />{{ t.label }}
                                        </button>
                                    </div>
                                    <div class="label mt">Module</div>
                                    <div class="mods">
                                        <label v-for="m in catalog.modules" :key="m.id" class="mod" :title="m.description">
                                            <input type="checkbox" class="check" :checked="s.modules.includes(m.id)" @change="toggleModule(s, m.id)" />
                                            {{ m.label }}
                                        </label>
                                    </div>
                                </div>
                                <div class="fcol">
                                    <div class="label">Rechte pro Rang</div>
                                    <table class="table ranks">
                                        <tbody>
                                            <tr v-for="r in s.ranks" :key="r.grade">
                                                <td class="mono faint num">{{ r.grade }}</td>
                                                <td>{{ r.label }}</td>
                                                <td>
                                                    <select class="input sel" :value="r.level" @change="setLevel(s, r, Number(($event.target as HTMLSelectElement).value))">
                                                        <option v-for="(n, i) in levelNames" :key="i" :value="i">{{ n }}</option>
                                                    </select>
                                                </td>
                                                <td class="faint small num">{{ r.perms.length }} Rechte</td>
                                            </tr>
                                            <tr v-if="!s.ranks.length">
                                                <td colspan="4" class="faint">Keine Ränge im Framework hinterlegt.</td>
                                            </tr>
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="actions sticky">
                        <button class="btn primary" :disabled="busy || !chosen.size" @click="importFactions">
                            {{ busy ? 'Importiere…' : `${chosen.size} Fraktion${chosen.size === 1 ? '' : 'en'} übernehmen` }}
                        </button>
                        <button class="btn ghost" @click="back('framework')">Zurück</button>
                        <span class="faint small">Neue Jobs und Ränge erkennt VantPad später automatisch und legt sie dir zur Bestätigung vor.</span>
                    </div>
                </section>

                <!-- Schritt 4: Admin -->
                <section v-else-if="step === 'admin'" class="step">
                    <div class="eyebrow label">Schritt 4 von 4</div>
                    <h1>Administrator</h1>
                    <p v-if="importResult" class="muted lead">{{ importResult.imported }} Fraktionen mit {{ importResult.members }} Mitarbeitern übernommen. Lege jetzt dein Konto für die Weboberfläche an.</p>
                    <form class="grid-form" @submit.prevent="createAdmin">
                        <label class="field wide"><span>Benutzername</span><input v-model.trim="admin.username" class="input" autocomplete="username" /></label>
                        <label class="field"><span>Passwort</span><input v-model="admin.password" class="input" type="password" autocomplete="new-password" placeholder="mind. 8 Zeichen" /></label>
                        <label class="field"><span>Wiederholen</span><input v-model="admin.password2" class="input" :class="{ bad: pwMismatch }" type="password" autocomplete="new-password" /></label>
                        <label class="field wide">
                            <span>FiveM-License <span class="faint">(optional)</span></span>
                            <input v-model.trim="admin.license" class="input mono" placeholder="license:…" />
                            <span class="faint small">Verknüpft das Konto mit deinem Spieler, damit du im Tablet ebenfalls Admin bist.</span>
                        </label>
                        <div class="actions wide">
                            <button class="btn primary" :disabled="busy || admin.password.length < 8 || pwMismatch">{{ busy ? 'Schließe ab…' : 'Einrichtung abschließen' }}</button>
                            <button type="button" class="btn ghost" @click="loadFactions">Fraktionen ändern</button>
                        </div>
                    </form>
                </section>

                <!-- Fertig -->
                <section v-else-if="step === 'done'" class="step">
                    <div class="eyebrow label">Fertig</div>
                    <h1>VantPad ist einsatzbereit</h1>
                    <p class="muted lead">Trage diese zwei Zeilen in deine <span class="mono">server.cfg</span> ein und starte die Resource <span class="mono">vantpad</span>. Danach öffnet F5 im Spiel das Tablet.</p>
                    <div class="code">
                        <pre class="mono">set vantpad_url "{{ finish?.publicUrl }}"
set vantpad_token "{{ finish?.serverToken }}"</pre>
                        <button class="btn sm" @click="copy(`set vantpad_url &quot;${finish?.publicUrl}&quot;\nset vantpad_token &quot;${finish?.serverToken}&quot;`)">Kopieren</button>
                    </div>
                    <p class="faint small">Das Token ist ein Geheimnis. Es berechtigt die Resource, Spielerdaten an VantPad zu senden.</p>
                    <div class="actions"><button class="btn primary" @click="enter">Zu VantPad</button></div>
                </section>

                <transition name="fade">
                    <div v-if="error" class="error-box">{{ error }}</div>
                </transition>
            </div>
        </main>
    </div>
</template>

<style scoped>
.setup {
    position: relative;
    z-index: 1;
    display: grid;
    grid-template-columns: 300px 1fr;
    height: 100%;
}
.side {
    padding: var(--s6) var(--s5);
    border-right: 1px solid var(--line);
    background: var(--glass);
    backdrop-filter: blur(20px);
    display: flex;
    flex-direction: column;
    gap: var(--s6);
}
.brand {
    display: flex;
    gap: 12px;
    align-items: center;
}
.b-name {
    font-weight: 600;
    font-size: 16px;
}
.b-sub {
    font-size: 12px;
}
.p-head {
    display: flex;
    justify-content: space-between;
    margin-bottom: 8px;
    font-size: 12px;
}
.bar {
    height: 4px;
    border-radius: 4px;
    background: var(--surface-3);
    overflow: hidden;
}
.fill {
    height: 100%;
    background: var(--accent);
    transition: width 0.5s var(--ease);
}
.checklist {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 14px;
    font-size: 13px;
    color: var(--text-2);
}
.checklist li {
    display: flex;
    gap: 12px;
    align-items: flex-start;
}
.checklist li.ok {
    color: var(--text);
}
.tick {
    width: 18px;
    height: 18px;
    flex: none;
    border-radius: 50%;
    border: 1.5px solid var(--line-strong);
    display: grid;
    place-items: center;
    margin-top: 1px;
    transition: all 0.2s;
}
li.ok .tick {
    background: var(--ok);
    border-color: transparent;
    color: #0b1a12;
}
.small {
    font-size: 12px;
}
.content {
    overflow-y: auto;
}
.inner {
    max-width: 760px;
    padding: 72px var(--s6) var(--s7);
    display: grid;
    gap: var(--s5);
}
.inner.wide {
    max-width: 1080px;
}
.step {
    display: grid;
    gap: var(--s4);
}
.eyebrow {
    color: var(--accent);
}
.lead {
    margin: 0;
    font-size: 14.5px;
    max-width: 62ch;
}
.key-form {
    display: flex;
    gap: var(--s3);
    align-items: flex-end;
    max-width: 480px;
}
.key-form .field {
    flex: 1;
}
.found,
.detect {
    padding: var(--s4) var(--s5);
    border-radius: var(--r-lg);
    border: 1px solid var(--line);
    background: var(--surface);
    display: grid;
    gap: var(--s4);
}
.found-head {
    display: flex;
    align-items: center;
    gap: 10px;
}
.kv {
    display: grid;
    grid-template-columns: 110px 1fr;
    gap: 6px 16px;
    margin: 0;
    font-size: 13px;
}
.kv dt {
    color: var(--text-3);
}
.kv dd {
    margin: 0;
}
.evidence {
    margin: 0;
    padding-left: 18px;
    font-size: 13px;
    display: grid;
    gap: 4px;
}
.actions {
    display: flex;
    gap: var(--s3);
    align-items: center;
    flex-wrap: wrap;
}
.actions.sticky {
    position: sticky;
    bottom: 0;
    padding: var(--s4) 0;
    background: linear-gradient(transparent, var(--bg) 30%);
}
.grid-form {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--s4);
    max-width: 560px;
}
.wide {
    grid-column: 1 / -1;
}
.hint {
    grid-column: 1 / -1;
    margin: 0;
    font-size: 13px;
    color: var(--text-2);
    padding: 10px 14px;
    border-radius: var(--r);
    background: var(--accent-soft);
}
.input.bad {
    border-color: var(--bad);
}
.seg {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--s2);
}
.seg-btn {
    display: grid;
    gap: 2px;
    text-align: left;
    padding: 12px 14px;
    border-radius: var(--r);
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--text);
    font: inherit;
    cursor: pointer;
    transition: border-color 0.15s;
}
.seg-btn:hover {
    border-color: var(--line-strong);
}
.seg-btn.on {
    border-color: var(--accent-line);
    box-shadow: 0 0 0 3px var(--accent-soft);
}

.factions {
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--surface);
    overflow: hidden;
}
.frow + .frow {
    border-top: 1px solid var(--line);
}
.fhead {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 0 var(--s4);
    height: 54px;
    cursor: pointer;
}
.fhead:hover {
    background: var(--surface-2);
}
.frow:not(.on) .fname,
.frow:not(.on) .swatch {
    opacity: 0.5;
}
.fname {
    flex: 1;
    display: flex;
    gap: 10px;
    align-items: baseline;
    min-width: 0;
}
.num {
    min-width: 84px;
    text-align: right;
}
.swatch {
    width: 10px;
    height: 10px;
    border-radius: 3px;
    flex: none;
}
.swatch.sm {
    width: 8px;
    height: 8px;
}
.chev {
    color: var(--text-3);
    transition: transform 0.18s var(--ease);
}
.frow.open .chev {
    transform: rotate(90deg);
}
.fbody {
    display: grid;
    grid-template-columns: 1fr 1.2fr;
    gap: var(--s5);
    padding: var(--s2) var(--s5) var(--s5) 56px;
    background: var(--surface-2);
    border-top: 1px solid var(--line);
}
.fcol {
    display: grid;
    gap: 10px;
    align-content: start;
    padding-top: var(--s3);
}
.mt {
    margin-top: 8px;
}
.tpls {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}
.tpl {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px;
    border-radius: 99px;
    border: 1px solid var(--line-strong);
    background: transparent;
    color: var(--text-2);
    font: 500 12px var(--font);
    cursor: pointer;
}
.tpl.on {
    color: var(--text);
    border-color: var(--accent-line);
    background: var(--accent-soft);
}
.mods {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px 12px;
}
.mod {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--text-2);
    cursor: pointer;
}
.ranks td {
    height: 40px;
    padding: 0 8px;
}
.ranks .num {
    min-width: 0;
    width: 1%;
    white-space: nowrap;
}
.sel {
    height: 30px;
    font-size: 13px;
    padding: 0 8px;
}
.code {
    position: relative;
    border-radius: var(--r);
    background: var(--surface);
    border: 1px solid var(--line);
}
.code pre {
    margin: 0;
    padding: var(--s4) var(--s5);
    font-size: 13px;
    overflow-x: auto;
}
.code .btn {
    position: absolute;
    top: 10px;
    right: 10px;
}
</style>
