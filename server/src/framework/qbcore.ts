import type { Pool, Row } from '../db/pool.js';
import type { Citizen, FrameworkAdapter, FrameworkJob, Vehicle } from './types.js';

function like(q: string) {
    return `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
}

function json<T = any>(v: unknown): T | null {
    if (v == null) return null;
    if (typeof v === 'object') return v as T;
    try {
        return JSON.parse(String(v)) as T;
    } catch {
        return null;
    }
}

function toCitizen(r: Row): Citizen {
    const ci = json<any>(r.charinfo) ?? {};
    const job = json<any>(r.job) ?? {};
    return {
        identifier: String(r.citizenid),
        firstname: ci.firstname ?? '',
        lastname: ci.lastname ?? '',
        dateofbirth: ci.birthdate ?? null,
        sex: ci.gender === 1 || ci.gender === '1' ? 'f' : ci.gender === 0 || ci.gender === '0' ? 'm' : null,
        height: null,
        phone: ci.phone ?? null,
        job: job.name ?? 'unemployed',
        jobGrade: Number(job.grade?.level ?? job.grade ?? 0),
    };
}

/**
 * QBCore speichert Jobs nicht in der Datenbank, sondern in qb-core/shared/jobs.lua.
 * Quellen in dieser Reihenfolge:
 *  1. Von der FiveM-Resource gemeldete Jobs (QBCore.Shared.Jobs, vollständig)
 *  2. Aus den Spielerdaten abgeleitet (players.job JSON) – nur Ränge, die tatsächlich jemand hat
 */
export function createQbAdapter(pool: Pool, cols: Map<string, Set<string>>, fivemJobs: () => FrameworkJob[] | null): FrameworkAdapter {
    const hasVehicles = cols.has('player_vehicles');
    const SELECT = 'citizenid, charinfo, job, metadata';

    return {
        id: 'qbcore',

        async listJobs() {
            const pushed = fivemJobs();
            if (pushed && pushed.length) return pushed;
            const [rows] = await pool.query<Row[]>('SELECT job FROM players');
            const jobs = new Map<string, FrameworkJob>();
            for (const r of rows) {
                const j = json<any>(r.job);
                if (!j?.name) continue;
                if (!jobs.has(j.name)) jobs.set(j.name, { name: j.name, label: j.label ?? j.name, grades: [], source: 'players' });
                const level = Number(j.grade?.level ?? 0);
                const job = jobs.get(j.name)!;
                if (!job.grades.some((g) => g.grade === level)) {
                    const name = String(j.grade?.name ?? level);
                    job.grades.push({ grade: level, name: name.toLowerCase().replace(/\s+/g, '_'), label: name });
                }
            }
            for (const j of jobs.values()) j.grades.sort((a, b) => a.grade - b.grade);
            return [...jobs.values()].sort((a, b) => a.name.localeCompare(b.name));
        },

        async countCitizens() {
            const [r] = await pool.query<Row[]>('SELECT COUNT(*) AS n FROM players');
            return Number(r[0].n);
        },

        async listIdentifiers() {
            const [rows] = await pool.query<Row[]>('SELECT citizenid FROM players ORDER BY id');
            return rows.map((r) => String(r.citizenid));
        },

        async searchCitizens(q, limit) {
            const term = q.trim();
            if (!term) {
                const [rows] = await pool.query<Row[]>(`SELECT ${SELECT} FROM players ORDER BY last_updated DESC LIMIT ?`, [limit]);
                return rows.map(toCitizen);
            }
            const parts = term.split(/\s+/).slice(0, 3);
            const where = parts
                .map(() => "(JSON_UNQUOTE(JSON_EXTRACT(charinfo,'$.firstname')) LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(charinfo,'$.lastname')) LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(charinfo,'$.phone')) LIKE ? OR citizenid LIKE ?)")
                .join(' AND ');
            const [rows] = await pool.query<Row[]>(`SELECT ${SELECT} FROM players WHERE ${where} LIMIT ?`, [
                ...parts.flatMap((p) => [like(p), like(p), like(p), like(p)]),
                limit,
            ]);
            return rows.map(toCitizen);
        },

        async getCitizen(identifier) {
            const [rows] = await pool.query<Row[]>(`SELECT ${SELECT} FROM players WHERE citizenid = ?`, [identifier]);
            return rows[0] ? toCitizen(rows[0]) : null;
        },

        async listMembers(job) {
            const [rows] = await pool.query<Row[]>(`SELECT ${SELECT} FROM players WHERE JSON_UNQUOTE(JSON_EXTRACT(job,'$.name')) = ?`, [job]);
            return rows.map(toCitizen).sort((a, b) => b.jobGrade - a.jobGrade);
        },

        async searchVehicles(q, limit): Promise<Vehicle[]> {
            if (!hasVehicles) return [];
            const [rows] = await pool.query<Row[]>("SELECT plate, citizenid, vehicle FROM player_vehicles WHERE REPLACE(plate, ' ', '') LIKE ? OR citizenid = ? LIMIT ?", [
                like(q.replace(/\s+/g, '')),
                q.trim(),
                limit,
            ]);
            return rows.map((r) => ({ plate: String(r.plate).trim(), owner: r.citizenid ?? null, model: r.vehicle ?? null, type: 'car' }));
        },

        async vehiclesOf(identifier) {
            if (!hasVehicles) return [];
            const [rows] = await pool.query<Row[]>('SELECT plate, citizenid, vehicle FROM player_vehicles WHERE citizenid = ?', [identifier]);
            return rows.map((r) => ({ plate: String(r.plate).trim(), owner: r.citizenid ?? null, model: r.vehicle ?? null, type: 'car' }));
        },

        async licensesOf(identifier) {
            const [rows] = await pool.query<Row[]>('SELECT metadata FROM players WHERE citizenid = ?', [identifier]);
            const meta = json<any>(rows[0]?.metadata) ?? {};
            const lic = meta.licences ?? meta.licenses ?? {};
            const labels: Record<string, string> = { driver: 'Führerschein', weapon: 'Waffenschein', business: 'Gewerbeschein' };
            return Object.entries(lic)
                .filter(([, v]) => v === true)
                .map(([k]) => ({ type: k, label: labels[k] ?? k }));
        },

        async charactersOf(license) {
            const hash = license.replace(/^license2?:/, '');
            const [rows] = await pool.query<Row[]>(`SELECT ${SELECT} FROM players WHERE license = ? OR license = ?`, [`license:${hash}`, hash]);
            return rows.map(toCitizen);
        },

        async setJob(identifier, job, grade, labels) {
            // QBCore lädt players.job beim nächsten Login; isboss/payment ergänzt qb-core aus shared/jobs.lua
            const [r] = await pool.query<any>(
                `UPDATE players SET job = JSON_SET(COALESCE(job, '{}'), '$.name', ?, '$.label', ?, '$.onduty', false, '$.grade', JSON_OBJECT('name', ?, 'level', ?)) WHERE citizenid = ?`,
                [job, labels.job, labels.grade, grade, identifier],
            );
            return r.affectedRows > 0;
        },
    };
}
