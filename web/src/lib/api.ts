const TOKEN_KEY = 'vantpad.token';

/**
 * Notbetrieb: Die Oberfläche läuft im FiveM-Tablet (Adresse https://cfx-nui-<resource>/web/…) und spricht nicht per HTTP
 * mit dem VantPad-Server, sondern über die Resource mit dem Notbetrieb im FiveM-Server.
 */
export const NUI = typeof location !== 'undefined' && location.hostname.startsWith('cfx-nui-');
const RESOURCE = NUI ? location.hostname.slice('cfx-nui-'.length) : '';

async function nuiRequest(method: string, url: string, body: string | undefined, authHeader: string | undefined) {
    const r = await fetch(`https://${RESOURCE}/fbapi`, { method: 'POST', body: JSON.stringify({ method, url, body: body ?? null, auth: authHeader ?? null }) });
    const d = (await r.json()) as { status: number; text: string };
    return new Response(d.text || null, { status: d.status || 502, headers: { 'content-type': 'application/json' } });
}

export class ApiError extends Error {
    constructor(
        public status: number,
        message: string,
        /** Vollständige Antwort (z. B. need/username bei der Tablet-Anmeldung) */
        public data: any = null,
    ) {
        super(message);
    }
}

export const auth = {
    get token() {
        return localStorage.getItem(TOKEN_KEY);
    },
    set(token: string | null) {
        if (token) localStorage.setItem(TOKEN_KEY, token);
        else localStorage.removeItem(TOKEN_KEY);
        // Live-Verbindung (lib/live.ts) neu aufbauen bzw. beenden
        if (typeof window !== 'undefined') window.dispatchEvent(new Event(token ? 'vantpad:login' : 'vantpad:logout'));
    },
};

export async function api<T = any>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const h: Record<string, string> = { ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (auth.token) h.authorization = `Bearer ${auth.token}`;
    let res: Response;
    try {
        const payload = body !== undefined ? JSON.stringify(body) : undefined;
        res = NUI ? await nuiRequest(method, url, payload, h.authorization) : await fetch(url, { method, headers: h, body: payload });
    } catch {
        throw new ApiError(0, 'VantPad-Server nicht erreichbar.');
    }
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    if (!res.ok) {
        // Anmeldeschnittstellen melden 401 bei falschem Passwort – das ist kein Abmelden
        if (res.status === 401 && !url.startsWith('/api/setup') && !/^\/api\/auth\/(login|ingame|register|reset-password)\b/.test(url)) {
            auth.set(null);
            window.dispatchEvent(new Event('vantpad:logout'));
        }
        throw new ApiError(res.status, data?.error ?? `Fehler ${res.status}`, data);
    }
    return data as T;
}

export const get = <T = any>(url: string) => api<T>('GET', url);
export const post = <T = any>(url: string, body?: unknown) => api<T>('POST', url, body ?? {});
export const put = <T = any>(url: string, body: unknown) => api<T>('PUT', url, body);
export const patch = <T = any>(url: string, body: unknown) => api<T>('PATCH', url, body);
export const del = <T = any>(url: string) => api<T>('DELETE', url);
