import { loadConfig, saveConfig, type VantConfig } from './config.js';
import { createPool, type Pool } from './db/pool.js';
import { tableColumns } from './framework/detect.js';
import { createEsxAdapter } from './framework/esx.js';
import { createQbAdapter } from './framework/qbcore.js';
import { createStandaloneAdapter } from './framework/standalone.js';
import type { FrameworkAdapter, FrameworkId, FrameworkJob } from './framework/types.js';
import { Timeclock } from './core/timeclock.js';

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
}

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
    };

    timeclock: Timeclock;

    constructor() {
        this.config = loadConfig();
        this.timeclock = new Timeclock(this);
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
