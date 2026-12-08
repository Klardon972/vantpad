/**
 * Test-Hilfe: Ingame-Anmeldung wie im Spiel. Das Tablet lässt nur mit Konto hinein, deshalb wird das Konto
 * beim ersten Mal über /vantpad (Registrierungstoken) angelegt; danach Anmeldung mit Einmal-Link + Passwort.
 */
type Call = (method: string, url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;

export const TEST_PASSWORD = 'tablet-pw-123';

export async function ingameToken(call: Call, sv: Record<string, string>, license: string, identifier: string, groups?: string[]): Promise<string> {
    const acc = await call('POST', '/api/fivem/account', { license, ...(groups ? { groups } : {}) }, sv);
    if (!acc.body.registered) {
        const username = ('t' + license.replace(/[^A-Za-z0-9]/g, '')).slice(0, 24);
        const r = await call('POST', '/api/auth/register', { token: acc.body.token, username, password: TEST_PASSWORD });
        if (r.status !== 200) throw new Error(`Registrierung fehlgeschlagen: ${r.status} ${JSON.stringify(r.body)}`);
    }
    const lt = await call('POST', '/api/fivem/login-token', { license, identifier, ...(groups ? { groups } : {}) }, sv);
    const ig = await call('POST', '/api/auth/ingame', { token: lt.body.token, password: TEST_PASSWORD });
    if (ig.status !== 200) throw new Error(`Ingame-Anmeldung fehlgeschlagen: ${ig.status} ${JSON.stringify(ig.body)}`);
    return ig.body.token as string;
}
