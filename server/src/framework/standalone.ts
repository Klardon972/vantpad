import type { Pool, Row } from '../db/pool.js';
import type { Citizen, FrameworkAdapter, FrameworkJob } from './types.js';

function like(q: string) {
    return `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
}

function toCitizen(r: Row): Citizen {
    return {
        identifier: String(r.identifier),
        firstname: r.firstname,
        lastname: r.lastname,
        dateofbirth: r.dateofbirth ?? null,
        sex: r.sex ?? null,
        height: r.height ?? null,
        phone: r.phone ?? null,
        job: r.job,
        jobGrade: Number(r.job_grade),
    };
}

/** Standalone: alle Daten liegen in VantPad-eigenen Tabellen und werden von der FiveM-Resource befüllt. */
export function createStandaloneAdapter(pool: Pool, fivemJobs: () => FrameworkJob[] | null): FrameworkAdapter {
    return {
        id: 'standalone',
        async listJobs() {
            const pushed = fivemJobs();
            if (pushed && pushed.length) return pushed;
            const [rows] = await pool.query<Row[]>('SELECT name, label, grades FROM vp_framework_jobs ORDER BY name');
            return rows.map((r) => ({
                name: String(r.name),
                label: String(r.label),
                grades: typeof r.grades === 'string' ? JSON.parse(r.grades) : r.grades,
                source: 'fivem' as const,
            }));
        },
        async countCitizens() {
            const [r] = await pool.query<Row[]>('SELECT COUNT(*) AS n FROM vp_citizens');
            return Number(r[0].n);
        },
        async listIdentifiers() {
            const [rows] = await pool.query<Row[]>('SELECT identifier FROM vp_citizens ORDER BY identifier');
            return rows.map((r) => String(r.identifier));
        },
        async searchCitizens(q, limit) {
            const parts = q.trim().split(/\s+/).filter(Boolean).slice(0, 3);
            const where = parts.length ? parts.map(() => '(firstname LIKE ? OR lastname LIKE ? OR phone LIKE ?)').join(' AND ') : '1';
            const [rows] = await pool.query<Row[]>(`SELECT * FROM vp_citizens WHERE ${where} ORDER BY lastname, firstname LIMIT ?`, [
                ...parts.flatMap((p) => [like(p), like(p), like(p)]),
                limit,
            ]);
            return rows.map(toCitizen);
        },
        async getCitizen(identifier) {
            const [rows] = await pool.query<Row[]>('SELECT * FROM vp_citizens WHERE identifier = ?', [identifier]);
            return rows[0] ? toCitizen(rows[0]) : null;
        },
        async listMembers(job) {
            const [rows] = await pool.query<Row[]>('SELECT * FROM vp_citizens WHERE job = ? ORDER BY job_grade DESC', [job]);
            return rows.map(toCitizen);
        },
        async searchVehicles(q, limit) {
            const [rows] = await pool.query<Row[]>("SELECT * FROM vp_vehicles WHERE REPLACE(plate, ' ', '') LIKE ? OR owner = ? LIMIT ?", [like(q.replace(/\s+/g, '')), q.trim(), limit]);
            return rows.map((r) => ({ plate: r.plate, owner: r.owner, model: r.model, type: r.type }));
        },
        async vehiclesOf(identifier) {
            const [rows] = await pool.query<Row[]>('SELECT * FROM vp_vehicles WHERE owner = ?', [identifier]);
            return rows.map((r) => ({ plate: r.plate, owner: r.owner, model: r.model, type: r.type }));
        },
        async licensesOf() {
            return [];
        },
        async charactersOf(license) {
            const hash = license.replace(/^license2?:/, '');
            const [rows] = await pool.query<Row[]>('SELECT * FROM vp_citizens WHERE identifier = ? OR identifier LIKE ?', [license, `%${hash}`]);
            return rows.map(toCitizen);
        },
        async setJob(identifier, job, grade) {
            const [r] = await pool.query<any>('UPDATE vp_citizens SET job = ?, job_grade = ? WHERE identifier = ?', [job, grade, identifier]);
            return r.affectedRows > 0;
        },
    };
}
