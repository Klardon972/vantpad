import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DbConfig } from './db/pool.js';
import type { FrameworkId } from './framework/types.js';

/**
 * Lokale Konfiguration (vantpad.config.json). Enthält nur, was vor der Datenbankverbindung nötig ist.
 * Alles andere (Fraktionen, Module, Einstellungen) liegt in der Datenbank.
 */
export interface VantConfig {
    port: number;
    publicUrl: string;
    db: DbConfig | null;
    framework: FrameworkId | null;
    /** Gemeinsames Geheimnis zwischen FiveM-Resource und VantPad-Server. */
    serverToken: string;
    setupComplete: boolean;
}

export function configPath() {
    return resolve(process.env.VANTPAD_CONFIG ?? 'vantpad.config.json');
}

/** Mitgelieferte Daten (Postleitzahlen, Gesetze). Im FiveM-Notbetrieb liegt der Ordner in der Resource. */
export function dataDir() {
    return process.env.VANTPAD_DATA ?? resolve(import.meta.dirname, '../data');
}

/** Notbetrieb: Konfiguration kommt aus dem Speicher und wird nie in eine Datei geschrieben. */
let inline: VantConfig | null = null;
export function useInlineConfig(cfg: VantConfig) {
    inline = cfg;
}

export function loadConfig(): VantConfig {
    if (inline) return inline;
    const CONFIG_PATH = configPath();
    const defaults: VantConfig = {
        port: Number(process.env.PORT ?? 8420),
        publicUrl: process.env.VANTPAD_URL ?? 'http://localhost:8420',
        db: null,
        framework: null,
        serverToken: randomBytes(24).toString('base64url'),
        setupComplete: false,
    };
    if (!existsSync(CONFIG_PATH)) {
        saveConfig(defaults);
        return defaults;
    }
    const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
    // Umgebungsvariablen (z. B. aus der systemd-Unit) haben Vorrang vor der gespeicherten Datei
    return {
        ...defaults,
        ...raw,
        ...(process.env.VANTPAD_URL ? { publicUrl: process.env.VANTPAD_URL } : {}),
        ...(process.env.PORT ? { port: Number(process.env.PORT) } : {}),
    };
}

export function saveConfig(cfg: VantConfig) {
    if (inline) return;
    writeFileSync(configPath(), JSON.stringify(cfg, null, 2));
}
