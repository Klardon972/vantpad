import type { Pool, Row } from '../db/pool.js';
import type { DetectionResult } from './types.js';

export async function tableColumns(pool: Pool): Promise<Map<string, Set<string>>> {
    const [rows] = await pool.query<Row[]>(
        'SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()',
    );
    const map = new Map<string, Set<string>>();
    for (const r of rows) {
        const t = String(r.t).toLowerCase();
        if (!map.has(t)) map.set(t, new Set());
        map.get(t)!.add(String(r.c).toLowerCase());
    }
    return map;
}

/**
 * Erkennt das Framework am Datenbankschema. Die FiveM-Resource meldet zusätzlich, welche
 * Framework-Ressource läuft (es_extended / qb-core / qbx_core); das hat Vorrang, wenn vorhanden.
 */
export async function detectFramework(pool: Pool, reportedByFivem?: string | null): Promise<DetectionResult> {
    const cols = await tableColumns(pool);
    const has = (t: string, ...c: string[]) => cols.has(t) && c.every((x) => cols.get(t)!.has(x));

    const esxEvidence: string[] = [];
    if (has('users', 'identifier', 'job', 'job_grade')) esxEvidence.push('Tabelle users mit identifier, job, job_grade');
    if (has('job_grades', 'job_name', 'grade')) esxEvidence.push('Tabelle job_grades');
    if (has('owned_vehicles', 'owner', 'plate')) esxEvidence.push('Tabelle owned_vehicles');
    if (has('users', 'firstname', 'lastname')) esxEvidence.push('Charakternamen in users (esx_identity)');

    const qbEvidence: string[] = [];
    if (has('players', 'citizenid', 'charinfo', 'job')) qbEvidence.push('Tabelle players mit citizenid, charinfo, job');
    if (has('player_vehicles', 'citizenid', 'plate')) qbEvidence.push('Tabelle player_vehicles');

    if (reportedByFivem === 'esx' || reportedByFivem === 'qbcore') {
        const ev = reportedByFivem === 'esx' ? esxEvidence : qbEvidence;
        return { framework: reportedByFivem, confidence: 'high', evidence: ['Vom Spielserver gemeldet', ...ev] };
    }

    if (esxEvidence.length >= 2 && esxEvidence.length >= qbEvidence.length) {
        return { framework: 'esx', confidence: esxEvidence.length >= 3 ? 'high' : 'medium', evidence: esxEvidence };
    }
    if (qbEvidence.length >= 1) {
        return { framework: 'qbcore', confidence: qbEvidence.length >= 2 ? 'high' : 'medium', evidence: qbEvidence };
    }
    return {
        framework: 'standalone',
        confidence: 'low',
        evidence: ['Weder ESX- noch QBCore-Tabellen gefunden. VantPad nutzt eigene Tabellen.'],
    };
}
