import type { AppContext } from '../context.js';
import type { Pool, Row } from '../db/pool.js';

/**
 * Automatische Stempeluhr. Quelle ist der Spielerstand der FiveM-Resource (alle paar Sekunden):
 * - Spieler im Dienst in einer Fraktion mit Modul „Dienstzeiten“ → offener Eintrag
 * - Dienstende, Jobwechsel oder Verlassen → Eintrag wird geschlossen
 * - Meldet sich der Spielserver nicht mehr, schließt der Wächter alle offenen Einträge zum letzten bekannten Zeitpunkt
 * Einträge unter MIN_SECONDS werden verworfen (z. B. kurzes An-/Abmelden).
 */
const MIN_SECONDS = 60;
const TOUCH_EVERY_MS = 60_000;

interface Open {
    id: number;
    factionId: number;
}

export class Timeclock {
    private open = new Map<string, Open>();
    private loaded = false;
    private lastTouch = 0;
    private lastSync = 0;
    private factions: { at: number; byJob: Map<string, number> } = { at: 0, byJob: new Map() };

    constructor(private ctx: AppContext) {}

    private async load(pool: Pool) {
        if (this.loaded) return;
        const [rows] = await pool.query<Row[]>('SELECT id, faction_id, identifier FROM vp_timeclock WHERE ended_at IS NULL');
        for (const r of rows) this.open.set(String(r.identifier), { id: Number(r.id), factionId: Number(r.faction_id) });
        this.loaded = true;
    }

    /** Fraktionen mit aktiver Zeiterfassung (kurz zwischengespeichert). */
    private async trackedFactions(pool: Pool) {
        if (Date.now() - this.factions.at < 30_000) return this.factions.byJob;
        const [rows] = await pool.query<Row[]>('SELECT id, job, modules FROM vp_factions WHERE enabled = 1');
        const byJob = new Map<string, number>();
        for (const r of rows) {
            const mods: string[] = typeof r.modules === 'string' ? JSON.parse(r.modules) : r.modules;
            if (mods.includes('timeclock')) byJob.set(String(r.job), Number(r.id));
        }
        this.factions = { at: Date.now(), byJob };
        return byJob;
    }

    invalidateFactions() {
        this.factions.at = 0;
    }

    /** Gleicht offene Einträge mit dem aktuellen Spielerstand ab. */
    async sync(): Promise<{ started: number; ended: number }> {
        const pool = this.ctx.pool;
        if (!pool || !this.ctx.config.setupComplete) return { started: 0, ended: 0 };
        // Nach einer Pause (z. B. Spielserver war mit dem Notbetrieb verbunden) offene Einträge neu aus der Datenbank lesen,
        // damit dort weitergeführte Dienste fortgesetzt statt doppelt angelegt werden
        if (Date.now() - this.lastSync > 20_000) {
            this.loaded = false;
            this.open.clear();
        }
        this.lastSync = Date.now();
        await this.load(pool);
        const tracked = await this.trackedFactions(pool);

        const want = new Map<string, number>();
        for (const p of this.ctx.fivem.players.values()) {
            const fid = tracked.get(p.job);
            if (fid && p.onDuty) want.set(p.identifier, fid);
        }

        let started = 0;
        let ended = 0;
        for (const [ident, o] of [...this.open]) {
            const fid = want.get(ident);
            if (fid === o.factionId) continue;
            const p = this.ctx.fivem.players.get(ident);
            await this.close(pool, ident, !p ? 'left' : fid ? 'job_changed' : p.onDuty ? 'job_changed' : 'off_duty');
            ended++;
        }
        for (const [ident, fid] of want) {
            if (this.open.has(ident)) continue;
            const [res] = await pool.query<any>('INSERT INTO vp_timeclock (faction_id, identifier) VALUES (?, ?)', [fid, ident]);
            this.open.set(ident, { id: Number(res.insertId), factionId: fid });
            started++;
        }
        if (this.open.size && Date.now() - this.lastTouch > TOUCH_EVERY_MS) {
            await pool.query('UPDATE vp_timeclock SET last_seen = UTC_TIMESTAMP() WHERE id IN (?)', [[...this.open.values()].map((o) => o.id)]);
            this.lastTouch = Date.now();
        }
        return { started, ended };
    }

    private async close(pool: Pool, ident: string, reason: string, at?: 'last_seen') {
        const o = this.open.get(ident);
        if (!o) return;
        this.open.delete(ident);
        const end = at === 'last_seen' ? 'last_seen' : 'UTC_TIMESTAMP()';
        await pool.query(`UPDATE vp_timeclock SET ended_at = ${end}, end_reason = ? WHERE id = ? AND ended_at IS NULL`, [reason, o.id]);
        await pool.query('DELETE FROM vp_timeclock WHERE id = ? AND TIMESTAMPDIFF(SECOND, started_at, ended_at) < ?', [o.id, MIN_SECONDS]);
    }

    /**
     * Wächter: Kommt vom Spielserver länger nichts, werden alle offenen Einträge zum letzten bekannten Zeitpunkt geschlossen.
     * Läuft auch beim Start, um Einträge aus der Zeit vor einem Neustart abzuschließen.
     */
    async watchdog(staleMs = 3 * 60_000): Promise<number> {
        const pool = this.ctx.pool;
        if (!pool) return 0;
        await this.load(pool);
        const last = this.ctx.fivem.lastSeen;
        if (last && Date.now() - last < staleMs) return 0;
        const idents = [...this.open.keys()];
        for (const ident of idents) await this.close(pool, ident, 'server_offline', 'last_seen');
        // Einträge, die keine Instanz mehr kennt (z. B. nach Absturz), ebenfalls schließen
        await pool.query("UPDATE vp_timeclock SET ended_at = last_seen, end_reason = 'server_offline' WHERE ended_at IS NULL AND last_seen < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE)");
        return idents.length;
    }

    /** Beginn des laufenden Dienstes einer Person (für Anzeige). */
    async currentStart(identifier: string): Promise<string | null> {
        const o = this.open.get(identifier);
        if (!o || !this.ctx.pool) return null;
        const [r] = await this.ctx.pool.query<Row[]>('SELECT started_at FROM vp_timeclock WHERE id = ?', [o.id]);
        return r[0]?.started_at ?? null;
    }
}
