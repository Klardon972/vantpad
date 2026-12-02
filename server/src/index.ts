import { buildApp } from './app.js';
import { configPath } from './config.js';
import { AppContext } from './context.js';
import { runCalendarReminders } from './core/calendar.js';
import { runCitizenWorkflows } from './core/citizenfile.js';
import { runDocumentWorkflows } from './core/documents.js';
import { syncWithFramework } from './core/factions.js';
import { runMigrations } from './db/migrations.js';
import { ensureSetupToken } from './routes/setup.js';

const ctx = new AppContext();

async function main() {
    if (ctx.config.db) {
        try {
            await ctx.connect();
            // Bei jedem Start fehlende Migrationen nachziehen (Updates ohne manuelle Schritte)
            const r = await runMigrations(ctx.requirePool(), (m) => console.log(`[VantPad] ${m}`));
            if (r.applied.length) console.log(`[VantPad] ${r.applied.length} Migration(en) angewendet.`);
        } catch (e) {
            console.error('[VantPad] Datenbank nicht erreichbar:', (e as Error).message);
        }
    }

    // Offene Dienstzeiten aus der Zeit vor dem Neustart abschließen
    if (ctx.pool && ctx.config.setupComplete) await ctx.timeclock.watchdog(0).catch(() => {});

    const app = await buildApp(ctx, { logger: process.env.VANTPAD_DEBUG === '1' });
    // Hinter einem Reverse-Proxy VANTPAD_HOST=127.0.0.1 setzen, dann ist der Port von außen nicht erreichbar
    await app.listen({ port: ctx.config.port, host: process.env.VANTPAD_HOST ?? '0.0.0.0' });

    console.log(`\n  VantPad läuft auf ${ctx.config.publicUrl}`);
    console.log(`  Konfiguration: ${configPath()}`);
    if (!ctx.config.setupComplete) {
        console.log(`\n  Einrichtung: ${ctx.config.publicUrl}/setup`);
        console.log(`  Einrichtungsschlüssel: ${ensureSetupToken()}\n`);
    }

    // Laufender Abgleich mit dem Framework (neue Jobs, Ränge, Mitarbeiter)
    setInterval(
        async () => {
            if (!ctx.config.setupComplete || !ctx.adapter) return;
            try {
                await syncWithFramework(ctx);
            } catch (e) {
                console.error('[VantPad] Abgleich fehlgeschlagen:', (e as Error).message);
            }
        },
        5 * 60 * 1000,
    );

    // Abläufe: Erinnerungen, Auto-Schließen, abgelaufene Fahndungen und Labels
    setInterval(async () => {
        if (!ctx.config.setupComplete || !ctx.pool) return;
        try {
            await runDocumentWorkflows(ctx.pool);
            await runCitizenWorkflows(ctx.pool);
            await ctx.timeclock.watchdog();
            await runCalendarReminders(ctx);
        } catch (e) {
            console.error('[VantPad] Dokument-Abläufe fehlgeschlagen:', (e as Error).message);
        }
    }, 60 * 1000);

    // Leitstelle: Anfragefristen, Eskalation, Einheiten-Abgleich (kurzer Takt)
    setInterval(() => {
        ctx.dispatch.tick().catch((e) => console.error('[VantPad] Leitstelle:', (e as Error).message));
    }, 5 * 1000);

    // Abgelaufene Marker aufräumen
    setInterval(() => {
        ctx.pool?.query('UPDATE vp_map_markers SET deleted_at = UTC_TIMESTAMP() WHERE deleted_at IS NULL AND expires_at <= UTC_TIMESTAMP()').catch(() => {});
    }, 60 * 1000);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
