import { buildApp } from './app.js';
import { configPath } from './config.js';
import { AppContext } from './context.js';
import { runMigrations } from './db/migrations.js';
import { ensureSetupToken } from './routes/setup.js';
import { startBackground } from './runtime.js';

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

    const app = await buildApp(ctx, { logger: process.env.VANTPAD_DEBUG === '1' });
    // Hinter einem Reverse-Proxy VANTPAD_HOST=127.0.0.1 setzen, dann ist der Port von außen nicht erreichbar
    await app.listen({ port: ctx.config.port, host: process.env.VANTPAD_HOST ?? '0.0.0.0' });

    console.log(`\n  VantPad läuft auf ${ctx.config.publicUrl}`);
    console.log(`  Konfiguration: ${configPath()}`);
    if (!ctx.config.setupComplete) {
        console.log(`\n  Einrichtung: ${ctx.config.publicUrl}/setup`);
        console.log(`  Einrichtungsschlüssel: ${ensureSetupToken()}\n`);
    }

    startBackground(ctx, 'server');
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
