import type { Pool, Row } from '../db/pool.js';
import { licenseHash, type Citizen, type FrameworkAdapter, type FrameworkJob, type Vehicle } from './types.js';

function like(q: string) {
    return `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
}

function toCitizen(r: Row): Citizen {
    return {
        identifier: String(r.identifier),
        firstname: r.firstname ?? '',
        lastname: r.lastname ?? '',
        dateofbirth: r.dateofbirth ?? null,
        sex: r.sex ?? null,
        height: r.height != null ? Number(r.height) : null,
        phone: r.phone_number ?? null,
        job: r.job ?? 'unemployed',
        jobGrade: Number(r.job_grade ?? 0),
    };
}

export function createEsxAdapter(pool: Pool, cols: Map<string, Set<string>>): FrameworkAdapter {
    const userCols = cols.get('users') ?? new Set();
    const pick = (c: string) => (userCols.has(c) ? c : `NULL AS ${c}`);
    const citizenSelect = `identifier, ${pick('firstname')}, ${pick('lastname')}, ${pick('dateofbirth')}, ${pick('sex')}, ${pick('height')}, ${pick('phone_number')}, job, job_grade`;
    const hasNames = userCols.has('firstname') && userCols.has('lastname');
    const hasLicenses = cols.has('user_licenses') && cols.has('licenses');

    return {
        id: 'esx',

        async listJobs(): Promise<FrameworkJob[]> {
            const [jobs] = await pool.query<Row[]>('SELECT name, label FROM jobs ORDER BY name');
            const [grades] = cols.has('job_grades')
                ? await pool.query<Row[]>('SELECT job_name, grade, name, label FROM job_grades ORDER BY job_name, grade')
                : [[] as Row[]];
            return jobs.map((j) => ({
                name: String(j.name),
                label: String(j.label ?? j.name),
                source: 'database' as const,
                grades: grades
                    .filter((g) => g.job_name === j.name)
                    .map((g) => ({ grade: Number(g.grade), name: String(g.name), label: String(g.label ?? g.name) })),
            }));
        },

        async countCitizens() {
            const [r] = await pool.query<Row[]>('SELECT COUNT(*) AS n FROM users');
            return Number(r[0].n);
        },

        async listIdentifiers() {
            const [rows] = await pool.query<Row[]>('SELECT identifier FROM users ORDER BY identifier');
            return rows.map((r) => String(r.identifier));
        },

        async searchCitizens(q, limit) {
            const term = q.trim();
            if (!term) {
                const [rows] = await pool.query<Row[]>(`SELECT ${citizenSelect} FROM users ORDER BY ${hasNames ? 'lastname, firstname' : 'identifier'} LIMIT ?`, [limit]);
                return rows.map(toCitizen);
            }
            const parts = term.split(/\s+/).slice(0, 3);
            if (!hasNames) {
                const [rows] = await pool.query<Row[]>(`SELECT ${citizenSelect} FROM users WHERE identifier LIKE ? LIMIT ?`, [like(term), limit]);
                return rows.map(toCitizen);
            }
            // Jedes Wort muss in Vor-, Nachname, Telefonnummer oder Geburtsdatum vorkommen.
            const where = parts.map(() => `(firstname LIKE ? OR lastname LIKE ? OR ${userCols.has('phone_number') ? 'phone_number' : "''"} LIKE ? OR ${userCols.has('dateofbirth') ? 'dateofbirth' : "''"} LIKE ?)`).join(' AND ');
            const params = parts.flatMap((p) => [like(p), like(p), like(p), like(p)]);
            const [rows] = await pool.query<Row[]>(
                `SELECT ${citizenSelect} FROM users WHERE ${where} ORDER BY (lastname LIKE ?) DESC, lastname, firstname LIMIT ?`,
                [...params, `${parts[0]}%`, limit],
            );
            return rows.map(toCitizen);
        },

        async getCitizen(identifier) {
            const [rows] = await pool.query<Row[]>(`SELECT ${citizenSelect} FROM users WHERE identifier = ?`, [identifier]);
            return rows[0] ? toCitizen(rows[0]) : null;
        },

        async listMembers(job) {
            const [rows] = await pool.query<Row[]>(`SELECT ${citizenSelect} FROM users WHERE job = ? ORDER BY job_grade DESC`, [job]);
            return rows.map(toCitizen);
        },

        async searchVehicles(q, limit): Promise<Vehicle[]> {
            if (!cols.has('owned_vehicles')) return [];
            // Leerzeichen ignorieren: "ls40" findet "LS 4021"
            const compact = q.replace(/\s+/g, '');
            const [rows] = await pool.query<Row[]>(
                "SELECT plate, owner, vehicle, type FROM owned_vehicles WHERE REPLACE(plate, ' ', '') LIKE ? OR owner = ? ORDER BY plate LIKE ? DESC LIMIT ?",
                [like(compact), q.trim(), `${q.trim()}%`, limit],
            );
            return rows.map(esxVehicle);
        },

        async vehiclesOf(identifier) {
            if (!cols.has('owned_vehicles')) return [];
            const [rows] = await pool.query<Row[]>('SELECT plate, owner, vehicle, type FROM owned_vehicles WHERE owner = ?', [identifier]);
            return rows.map(esxVehicle);
        },

        async licensesOf(identifier) {
            if (!hasLicenses) return [];
            const [rows] = await pool.query<Row[]>(
                'SELECT ul.type, COALESCE(l.label, ul.type) AS label FROM user_licenses ul LEFT JOIN licenses l ON l.type = ul.type WHERE ul.owner = ?',
                [identifier],
            );
            return rows.map((r) => ({ type: String(r.type), label: String(r.label) }));
        },

        async charactersOf(license) {
            // ESX-Identifier: "<hash>", "license:<hash>" oder bei Multichar "char<n>:<hash>"
            const hash = licenseHash(license);
            const [rows] = await pool.query<Row[]>(
                `SELECT ${citizenSelect} FROM users WHERE identifier = ? OR identifier = ? OR identifier LIKE ?`,
                [hash, `license:${hash}`, `char%:${hash}`],
            );
            return rows.map(toCitizen);
        },

        async setJob(identifier, job, grade) {
            const [r] = await pool.query<any>('UPDATE users SET job = ?, job_grade = ? WHERE identifier = ?', [job, grade, identifier]);
            return r.affectedRows > 0;
        },
    };
}

function esxVehicle(r: Row): Vehicle {
    let model: string | null = null;
    try {
        const v = typeof r.vehicle === 'string' ? JSON.parse(r.vehicle) : r.vehicle;
        if (v?.model != null) model = String(v.model);
    } catch {
        /* Fahrzeugdaten unlesbar, Modell bleibt leer */
    }
    return { plate: String(r.plate).trim(), owner: r.owner ?? null, model, type: r.type ?? null };
}
