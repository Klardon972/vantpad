/**
 * KI-Assistent: Anbindung an einen KI-Dienst (Anthropic oder OpenAI-kompatibel, z. B. OpenAI, OpenRouter, Ollama, LM Studio).
 * Die KI legt nichts selbst an. Sie liefert einen Vorschlag (Liste von Aktionen), den ein Superuser prüft und bestätigt.
 * Angelegt wird danach über die normalen Schnittstellen, mit denselben Prüfungen und Rechten wie von Hand.
 */
import { z } from 'zod';
import { HttpError } from '../context.js';
import type { Pool, Row } from '../db/pool.js';
import { TEMPLATE_VARS } from './doctemplate.js';

export type AiProvider = 'anthropic' | 'openai';
export interface AiSettings {
    enabled: boolean;
    provider: AiProvider;
    /** Nur OpenAI-kompatibel: Basisadresse, z. B. https://api.openai.com/v1 oder http://127.0.0.1:11434/v1 */
    baseUrl: string;
    model: string;
    apiKey: string;
}

const DEFAULTS: AiSettings = { enabled: false, provider: 'anthropic', baseUrl: '', model: '', apiKey: '' };

export async function getAiSettings(pool: Pool): Promise<AiSettings> {
    const [r] = await pool.query<Row[]>("SELECT v FROM vp_settings WHERE k = 'ai'");
    if (!r[0]) return { ...DEFAULTS };
    const v = typeof r[0].v === 'string' ? JSON.parse(r[0].v) : r[0].v;
    return { ...DEFAULTS, ...v };
}

export async function saveAiSettings(pool: Pool, s: AiSettings) {
    await pool.query("INSERT INTO vp_settings (k, v) VALUES ('ai', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [JSON.stringify(s)]);
}

/** Für die Oberfläche: den Schlüssel nie zurückgeben, nur ob einer da ist und seine letzten Zeichen. */
export function publicAiSettings(s: AiSettings) {
    const { apiKey, ...rest } = s;
    return { ...rest, hasKey: !!apiKey, keyHint: apiKey ? `…${apiKey.slice(-4)}` : null };
}

// ------------------------------------------------------------------ Aktionen, die die KI vorschlagen darf
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/).catch('#8b5cf6');
export const aiActionSchema = z.discriminatedUnion('type', [
    z.object({
        type: z.literal('category'),
        name: z.string().trim().min(1).max(64),
        description: z.string().max(255).nullish(),
        color: color.optional(),
    }),
    z.object({
        type: z.literal('template'),
        title: z.string().trim().min(1).max(120),
        description: z.string().max(255).nullish(),
        color: color.optional(),
        category: z.string().max(64).nullish(),
        contentTitle: z.string().max(255).default(''),
        content: z.string().min(1).max(200_000),
        state: z.string().max(48).default(''),
    }),
    z.object({
        type: z.literal('wiki'),
        title: z.string().trim().min(1).max(160),
        description: z.string().max(255).nullish(),
        content: z.string().min(1).max(500_000),
    }),
    z.object({
        type: z.literal('document'),
        title: z.string().trim().min(1).max(255),
        category: z.string().max(64).nullish(),
        content: z.string().min(1).max(500_000),
    }),
]);
export type AiAction = z.infer<typeof aiActionSchema>;

export interface AiPlan {
    summary: string;
    actions: AiAction[];
    /** Aktionen, die die KI geliefert hat, die aber nicht gültig waren */
    rejected: number;
}

function systemPrompt(ctx: { faction: string | null; categories: string[] }) {
    const vars = TEMPLATE_VARS.flatMap((g) => g.vars.map((v) => `{{${v.key}}} = ${v.label}`)).join('\n');
    return `Du bist der KI-Assistent von VantPad, einem Verwaltungs-Tablet für Fraktionen (Polizei, Rettungsdienst, Justiz, Werkstatt …) auf dem GTA-RP-Server VantageRP in der fiktiven Stadt Vantage City. Ein Serveradministrator gibt dir Aufträge. Du schlägst Inhalte vor, die er danach prüft und anlegt.

Antworte AUSSCHLIESSLICH mit einem JSON-Objekt, ohne Text davor oder danach, in dieser Form:
{"summary": "ein bis zwei Sätze, was du vorschlägst", "actions": [ ... ]}

Mögliche Aktionen:
- {"type":"category","name":"…","description":"…","color":"#RRGGBB"}  Dokumentkategorie
- {"type":"template","title":"…","description":"…","color":"#RRGGBB","category":"Name einer Kategorie oder null","contentTitle":"Titel des neuen Dokuments, darf Platzhalter enthalten","content":"Markdown-Inhalt","state":"Bearbeitungsstand oder leer"}  Dokumentvorlage
- {"type":"wiki","title":"…","description":"…","content":"Markdown"}  Wiki-Seite der Fraktion
- {"type":"document","title":"…","category":"Name oder null","content":"Markdown"}  Dokument (wird als Entwurf angelegt)

Regeln:
- Schreibe auf Deutsch, sachlich und amtlich, passend zu Vantage City. Keine echten Personen oder realen Behördendaten.
- Inhalte sind Markdown: Überschriften (##), Listen, Tabellen, **fett**. Kein HTML.
- In Vorlagen kannst du Platzhalter verwenden (Mustache-Syntax). Verfügbar:
${vars}
  Wiederholungen: {{#citizens}}- {{name}}, geb. {{dob}}\\n{{/citizens}}, ebenso {{#vehicles}} … {{/vehicles}} und {{#documents}} … {{/documents}}.
  Abschnitt nur wenn vorhanden: {{#vehicle}} … {{/vehicle}}, nur wenn nicht vorhanden: {{^vehicle}} … {{/vehicle}}.
- Felder, die beim Ausfüllen frei ergänzt werden, kennzeichnest du als „…“ oder „[bitte ausfüllen]“.
- Lege eine Kategorie nur an, wenn sie gebraucht wird und noch nicht existiert. Vorhandene Kategorien: ${ctx.categories.length ? ctx.categories.join(', ') : 'keine'}.
- Zielfraktion: ${ctx.faction ?? 'keine bestimmte (gilt für alle)'}.
- Höchstens 10 Aktionen. Wenn der Auftrag unklar ist, liefere trotzdem einen sinnvollen Vorschlag und schreibe in die summary, was du angenommen hast.`;
}

/** Erstes JSON-Objekt aus einer Antwort lesen (manche Modelle setzen ```json-Blöcke oder Text drumherum). */
export function extractJson(text: string): any {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
    const src = fenced ? fenced[1] : text;
    const start = src.indexOf('{');
    const end = src.lastIndexOf('}');
    if (start < 0 || end <= start) throw new HttpError(502, 'Die KI hat keinen verwertbaren Vorschlag geliefert. Bitte den Auftrag genauer formulieren.');
    try {
        return JSON.parse(src.slice(start, end + 1));
    } catch {
        throw new HttpError(502, 'Die Antwort der KI war kein gültiges JSON. Bitte erneut versuchen.');
    }
}

async function callProvider(s: AiSettings, system: string, user: string, maxTokens: number): Promise<string> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 120_000);
    try {
        let res: Response;
        if (s.provider === 'anthropic') {
            res = await fetch((s.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '') + '/v1/messages', {
                method: 'POST',
                signal: ctrl.signal,
                headers: { 'content-type': 'application/json', 'x-api-key': s.apiKey, 'anthropic-version': '2023-06-01' },
                body: JSON.stringify({ model: s.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
            });
        } else {
            if (!s.baseUrl) throw new HttpError(400, 'Für OpenAI-kompatible Dienste fehlt die Adresse (z. B. https://api.openai.com/v1).');
            res = await fetch(s.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
                method: 'POST',
                signal: ctrl.signal,
                headers: { 'content-type': 'application/json', ...(s.apiKey ? { authorization: `Bearer ${s.apiKey}` } : {}) },
                body: JSON.stringify({
                    model: s.model,
                    max_tokens: maxTokens,
                    messages: [
                        { role: 'system', content: system },
                        { role: 'user', content: user },
                    ],
                }),
            });
        }
        const text = await res.text();
        if (!res.ok) {
            let msg = text.slice(0, 300);
            try {
                const j = JSON.parse(text);
                msg = j.error?.message ?? j.error ?? j.message ?? msg;
            } catch {}
            if (res.status === 401 || res.status === 403) throw new HttpError(502, `Der KI-Dienst hat den API-Schlüssel abgelehnt (${res.status}): ${msg}`);
            throw new HttpError(502, `Der KI-Dienst meldet einen Fehler (${res.status}): ${msg}`);
        }
        const j = JSON.parse(text);
        const out = s.provider === 'anthropic' ? (j.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('') : (j.choices?.[0]?.message?.content ?? '');
        if (!out) throw new HttpError(502, 'Der KI-Dienst hat eine leere Antwort geliefert.');
        return String(out);
    } catch (e: any) {
        if (e instanceof HttpError) throw e;
        if (e?.name === 'AbortError') throw new HttpError(504, 'Der KI-Dienst hat nicht rechtzeitig geantwortet (2 Minuten).');
        throw new HttpError(502, `Der KI-Dienst ist nicht erreichbar: ${e?.cause?.code ?? e?.message ?? e}`);
    } finally {
        clearTimeout(timer);
    }
}

function requireReady(s: AiSettings) {
    if (!s.enabled) throw new HttpError(400, 'Der KI-Assistent ist ausgeschaltet. Schalte ihn in den KI-Einstellungen ein.');
    if (!s.model) throw new HttpError(400, 'Es ist kein KI-Modell eingetragen.');
    if (s.provider === 'anthropic' && !s.apiKey) throw new HttpError(400, 'Es ist kein API-Schlüssel eingetragen.');
}

/** Kurzer Verbindungstest mit den angegebenen Einstellungen. */
export async function testAi(s: AiSettings) {
    if (!s.model) throw new HttpError(400, 'Es ist kein KI-Modell eingetragen.');
    const out = await callProvider(s, 'Antworte nur mit dem Wort OK.', 'Verbindungstest', 20);
    return { ok: true, reply: out.trim().slice(0, 60) };
}

/** Auftrag an die KI: liefert einen geprüften Vorschlag (nichts wird angelegt). */
export async function planWithAi(s: AiSettings, prompt: string, ctx: { faction: string | null; categories: string[] }): Promise<AiPlan> {
    requireReady(s);
    const raw = extractJson(await callProvider(s, systemPrompt(ctx), prompt, 8000));
    const list: unknown[] = Array.isArray(raw?.actions) ? raw.actions.slice(0, 10) : [];
    const actions: AiAction[] = [];
    let rejected = 0;
    for (const a of list) {
        const r = aiActionSchema.safeParse(a);
        if (r.success) actions.push(r.data);
        else rejected++;
    }
    if (!actions.length) throw new HttpError(502, 'Die KI hat keine verwertbaren Inhalte vorgeschlagen. Bitte den Auftrag genauer formulieren.');
    return { summary: String(raw?.summary ?? '').slice(0, 600), actions, rejected };
}
