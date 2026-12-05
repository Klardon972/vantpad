import { loadConfig, saveConfig, type VantConfig } from './config.js';
import { createPool, type Pool } from './db/pool.js';
import { tableColumns } from './framework/detect.js';
import { createEsxAdapter } from './framework/esx.js';
import { createQbAdapter } from './framework/qbcore.js';
import { createStandaloneAdapter } from './framework/standalone.js';
import { withLbPhone } from './framework/phone.js';
import type { FrameworkAdapter, FrameworkId, FrameworkJob } from './framework/types.js';
import { Timeclock } from './core/timeclock.js';
import { DispatchCenter } from './core/dispatch.js';

/** Live-Zustand, den die FiveM-Resource meldet (nicht persistent). */
export interface FivemState {
    lastSeen: number | null;
    framework: FrameworkId | null;
    resourceVersion: string | null;
    serverName: string | null;
    jobs: FrameworkJob[] | null;
    /** Vorschlag für die DB-Verbindung aus der server.cfg (mysql_connection_string). */
    connectionString: string | null;
    players: Map<string, OnlinePlayer>;
    /** Befehle an Spieler (Hinweis, Wegpunkt). Werden mit der nächsten Antwort auf den Spielerstand ausgeliefert. */
    commands: FivemCommand[];
}

export type FivemCommand =
    | { identifier: string; type: 'notify'; title: string; text: string }
    | { identifier: string; type: 'waypoint'; x: number; y: number; label?: string }
    | { identifier: string; type: 'setjob'; job: string; grade: number }
    | { identifier: string; type: 'radio'; frequency: string };

export interface OnlinePlayer {
    source: number;
    license: string;
    identifier: string;
    name: string;
    job: string;
    grade: number;
    onDuty: boolean;
    x: number;
    y: number;
    z: number;
    heading: number;
    inVehicle: boolean;
    hidden: boolean;
    updatedAt: number;
}

export class AppContext {
    config: VantConfig;
    pool: Pool | null = null;
    adapter: FrameworkAdapter | null = null;
    fivem: FivemState = {
        lastSeen: null,
        framework: null,
        resourceVersion: null,
        serverName: null,
        jobs: null,
        connectionString: null,
        players: new Map(),
        commands: [],
    };

    timeclock: Timeclock;
    dispatch: DispatchCenter;
    /** 'server' = normaler VantPad-Server, 'fivem' = Notbetrieb im FiveM-Server */
    mode: 'server' | 'fivem' = 'server';

    constructor() {
        this.config = loadConfig();
        this.timeclock = new Timeclock(this);
        this.dispatch = new DispatchCenter(this);
    }

    /** Spielserver hat sich in der letzten Minute gemeldet. */
    get fivemConnected() {
        return !!this.fivem.lastSeen && Date.now() - this.fivem.lastSeen < 60_000;
    }

    /** Befehl an einen Spieler in die Warteschlange (nur wenn er online ist, max. 500 offen). */
    queueCommand(cmd: FivemCommand) {
        if (!this.fivem.players.has(cmd.identifier)) return;
        if (this.fivem.commands.length >= 500) this.fivem.commands.shift();
        this.fivem.commands.push(cmd);
    }

    saveConfig() {
        saveConfig(this.config);
    }

    /** Baut Pool und Framework-Adapter nach Konfigurationsänderungen neu auf. */
    async connect() {
        if (this.pool) await this.pool.end().catch(() => {});
        this.pool = null;
        this.adapter = null;
        if (!this.config.db) return;
        this.pool = createPool(this.config.db);
        await this.reloadAdapter();
    }

    async reloadAdapter() {
        if (!this.pool) return;
        const fw = this.config.framework;
        if (!fw) {
            this.adapter = null;
            return;
        }
        const cols = await tableColumns(this.pool);
        const pushedJobs = () => this.fivem.jobs;
        if (fw === 'esx') this.adapter = createEsxAdapter(this.pool, cols);
        else if (fw === 'qbcore') this.adapter = createQbAdapter(this.pool, cols, pushedJobs);
        else this.adapter = createStandaloneAdapter(this.pool, pushedJobs);
        // lb-phone: Telefonnummern aus phone_phones / phone_last_phone, falls vorhanden
        this.adapter = withLbPhone(this.adapter, this.pool, cols);
    }

    requirePool(): Pool {
        if (!this.pool) throw new HttpError(503, 'Datenbank ist nicht eingerichtet.');
        return this.pool;
    }

    requireAdapter(): FrameworkAdapter {
        if (!this.adapter) throw new HttpError(503, 'Framework ist nicht eingerichtet.');
        return this.adapter;
    }
}

export class HttpError extends Error {
    constructor(
        public status: number,
        message: string,
    ) {
        super(message);
    }
}
