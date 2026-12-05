import { randomBytes } from 'node:crypto';
import type { AppContext } from './context.js';
import { runCalendarReminders } from './core/calendar.js';
import { runCitizenWorkflows } from './core/citizenfile.js';
import { runDocumentWorkflows } from './core/documents.js';
import { syncWithFramework } from './core/factions.js';
import { lawSyncDue, runLawSync } from './core/lawsync.js';
import { ensureLaws } from './routes/laws.js';
import type { Row } from './db/pool.js';

/**
 * Hintergrundabläufe (Abgleich, Erinnerungen, Leitstelle, Dienstzeit-Wächter).
 *
 * Es können zwei Instanzen auf dieselbe Datenbank zugreifen: der VantPad-Server und der Notbetrieb im FiveM-Server.
 * Damit nichts doppelt läuft (z. B. Eskalationen zweimal gemeldet), führt nur die „Leitung“ die Abläufe aus.
 * Leitung = die Instanz, mit der der Spielserver gerade spricht; spricht er mit keiner, behält sie die bisherige,
 * nach 30 s ohne Lebenszeichen übernimmt die andere.
 */
export function startBackground(ctx: AppContext, label: string) {
    const id = `${label}:${randomBytes(4).toString('hex')}`;
    let leader = false;
    let first = true;
    const timers: NodeJS.Timeout[] = [];

    async function claim() {
        const pool = ctx.pool;
        if (!pool || !ctx.config.setupComplete) return;
        // Spielserver hat sich in den letzten 15 s bei mir gemeldet → ich übernehme sofort
        const force = !!ctx.fivem.lastSeen && Date.now() - ctx.fivem.lastSeen < 15_000;
        await pool.query("INSERT IGNORE INTO vp_runtime (name, holder, heartbeat) VALUES ('leader', ?, UTC_TIMESTAMP())", [id]);
        await pool.query(
            "UPDATE vp_runtime SET holder = ?, heartbeat = UTC_TIMESTAMP() WHERE name = 'leader' AND (holder = ? OR heartbeat < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 SECOND) OR ?)",
            [id, id, force],
        );
        const [r] = await pool.query<Row[]>("SELECT holder FROM vp_runtime WHERE name = 'leader'");
        const now = r[0]?.holder === id;
        if (now && !leader) {
            console.log(`[VantPad] Übernimmt die Hintergrundabläufe (${label}).`);
            // Beim Start: offene Dienstzeiten aus der Zeit vor dem Neustart abschließen (nicht, wenn gerade Daten vom Spielserver kommen)
            if (first && !force) await ctx.timeclock.watchdog(0).catch(() => {});
        }
        first = false;
        leader = now;
    }

    const every = (ms: number, fn: () => Promise<unknown>, what: string) =>
        timers.push(
            setInterval(async () => {
                if (!leader || !ctx.config.setupComplete || !ctx.pool) return;
                try {
                    await fn();
                } catch (e) {
                    console.error(`[VantPad] ${what} fehlgeschlagen:`, (e as Error).message);
                }
            }, ms),
        );

    timers.push(setInterval(() => claim().catch((e) => console.error('[VantPad] Leitung:', (e as Error).message)), 10_000));
    claim().catch(() => {});

    // Laufender Abgleich mit dem Framework (neue Jobs, Ränge, Mitarbeiter)
    every(5 * 60_000, async () => ctx.adapter && (await syncWithFramework(ctx)), 'Abgleich');
    // Erinnerungen, Auto-Schließen, abgelaufene Fahndungen und Labels, Dienstzeit-Wächter
    every(
        60_000,
        async () => {
            await runDocumentWorkflows(ctx.pool!);
            await runCitizenWorkflows(ctx.pool!);
            await ctx.timeclock.watchdog();
            await runCalendarReminders(ctx);
        },
        'Abläufe',
    );
    // Leitstelle: Anfragefristen, Eskalation, Einheiten-Abgleich
    every(5_000, () => ctx.dispatch.tick(), 'Leitstelle');
    // Gesetzbuch mit der Gesetz-Website abgleichen (Intervall in den Einstellungen, Standard alle 6 Stunden)
    every(
        10 * 60_000,
        async () => {
            if (!(await lawSyncDue(ctx.pool!))) return;
            await ensureLaws(ctx.pool!);
            const r = await runLawSync(ctx.pool!);
            if (!r.ok) console.warn('[VantPad] Gesetz-Abgleich:', r.error);
            else if (r.added || r.updated || r.removed) console.log(`[VantPad] Gesetz-Abgleich: ${r.added} neu, ${r.updated} geändert, ${r.removed} entfernt.`);
        },
        'Gesetz-Abgleich',
    );
    // Abgelaufene Marker aufräumen
    every(60_000, () => ctx.pool!.query('UPDATE vp_map_markers SET deleted_at = UTC_TIMESTAMP() WHERE deleted_at IS NULL AND expires_at <= UTC_TIMESTAMP()'), 'Marker');

    return {
        isLeader: () => leader,
        stop: () => timers.forEach(clearInterval),
    };
}
