import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorKey, requirePerm, type Access } from '../core/access.js';
import { authenticate } from '../core/auth.js';
import { accessSql } from '../core/documents.js';
import { citizenNumber, ensureCitizenNumbers, identifierByNumber, parseCitizenNo } from '../core/numbers.js';
import { HttpError, type AppContext } from '../context.js';
import type { Row } from '../db/pool.js';
import type { Citizen } from '../framework/types.js';
import { loadCitizenProps, visibleLabels } from './citizenfile.js';
import { withModels } from '../core/vehicles.js';

/** Alter aus "TT.MM.JJJJ", "JJJJ-MM-TT" oder "MM/TT/JJJJ" (ESX). null, wenn nicht lesbar. */
export function ageOf(dob: string | null, now = new Date()): number | null {
    if (!dob) return null;
    let y: number, m: number, d: number;
    let r: RegExpExecArray | null;
    if ((r = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(dob))) [y, m, d] = [+r[1], +r[2], +r[3]];
    else if ((r = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(dob))) [d, m, y] = [+r[1], +r[2], +r[3]];
    else if ((r = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(dob))) [m, d, y] = [+r[1], +r[2], +r[3]];
    else return null;
    if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900) return null;
    let age = now.getFullYear() - y;
    if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age--;
    return age >= 0 && age < 150 ? age : null;
}

/**
 * Lesender Zugriff auf Bürger- und Fahrzeugregister (aus dem Framework).
 * Vermerke, Bearbeitung und Historie folgen mit dem Bürgerregister-Modul.
 */
export function registryRoutes(app: FastifyInstance, ctx: AppContext) {
    app.get('/api/citizens', async (req) => {
        const { access } = await authenticate(ctx, req);
        requirePerm(access, 'citizens.view');
        const { q, limit } = z.object({ q: z.string().max(80).default(''), limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(req.query);
        const adapter = ctx.requireAdapter();
        const pool = ctx.requirePool();
        // Bürgernummer: „Stb-12“, „stb12“ oder nur „12“ springt direkt zur Person
        const num = parseCitizenNo(q) ?? (/^\s*\d{1,9}\s*$/.test(q) ? Number(q) : null);
        let list: Citizen[] = [];
        if (num != null) {
            const ident = await identifierByNumber(pool, num);
            const c = ident ? await adapter.getCitizen(ident) : null;
            if (c) list.push(c);
        }
        if (parseCitizenNo(q) == null) {
            for (const c of await adapter.searchCitizens(q, limit)) if (!list.some((x) => x.identifier === c.identifier)) list.push(c);
            list = list.slice(0, limit);
        }
        if (!list.length) return list;
        const ids = list.map((c) => c.identifier);
        // Fahndungsstatus und Punkte direkt in der Trefferliste anzeigen
        const [[props], nums] = await Promise.all([
            pool.query<Row[]>('SELECT identifier, wanted, traffic_points FROM vp_citizen_props WHERE identifier IN (?)', [ids]),
            ensureCitizenNumbers(pool, ids),
        ]);
        const byId = new Map(props.map((p) => [String(p.identifier), p]));
        return list.map((c) => ({
            ...c,
            num: nums.get(c.identifier) ?? null,
            wanted: !!byId.get(c.identifier)?.wanted,
            trafficPoints: Number(byId.get(c.identifier)?.traffic_points ?? 0),
            online: ctx.fivem.players.has(c.identifier),
        }));
    });

    /** Bürgernummer → Kennung (für die Schnellsuche). */
    app.get('/api/citizens/by-number/:num', async (req) => {
        const { access } = await authenticate(ctx, req);
        requirePerm(access, 'citizens.view');
        const num = parseCitizenNo(String((req.params as any).num)) ?? Number((req.params as any).num);
        if (!Number.isInteger(num) || num < 1) throw new HttpError(400, 'Ungültige Bürgernummer.');
        const ident = await identifierByNumber(ctx.requirePool(), num);
        if (!ident) throw new HttpError(404, 'Keine Person mit dieser Nummer.');
        return { identifier: ident, num };
    });

    app.get('/api/citizens/:id', async (req) => {
        const { access } = await authenticate(ctx, req);
        requirePerm(access, 'citizens.view');
        const id = String((req.params as any).id);
        const adapter = ctx.requireAdapter();
        const citizen = await adapter.getCitizen(id);
        if (!citizen) throw new HttpError(404, 'Person nicht gefunden.');
        const [vehicles, licenses] = await Promise.all([
            access.perms.has('vehicles.view') ? adapter.vehiclesOf(id) : Promise.resolve([]),
            adapter.licensesOf(id),
        ]);
        const pool = ctx.requirePool();
        // Fahrzeugfahndung direkt an den Fahrzeugen der Person
        if (vehicles.length) {
            const [w] = await pool.query<Row[]>('SELECT plate, wanted_reason FROM vp_vehicle_props WHERE wanted = 1 AND plate IN (?)', [vehicles.map((v) => v.plate)]);
            const wanted = new Map(w.map((r) => [String(r.plate), r.wanted_reason ?? '']));
            for (const v of vehicles as (typeof vehicles[number] & { wanted?: boolean; wantedReason?: string | null })[]) {
                v.wanted = wanted.has(v.plate);
                v.wantedReason = wanted.get(v.plate) ?? null;
            }
        }
        const [props, labels, num, summary, job] = await Promise.all([
            loadCitizenProps(ctx, id),
            visibleLabels(ctx, access, id),
            citizenNumber(pool, id),
            citizenSummary(access, id),
            jobInfo(citizen.job, citizen.jobGrade),
        ]);
        return {
            citizen,
            num,
            age: ageOf(citizen.dateofbirth),
            job,
            summary: { ...summary, vehicles: vehicles.length },
            vehicles: await withModels(pool, vehicles),
            licenses,
            online: ctx.fivem.players.has(id),
            props,
            labels,
            can: {
                wanted: access.perms.has('citizens.wanted'),
                edit: access.perms.has('citizens.edit'),
                notes: access.perms.has('citizens.notes'),
                labels: access.perms.has('citizens.labels'),
                manageLabels: access.superadmin || access.perms.has('citizens.labels_manage'),
                documents: access.perms.has('documents.view'),
                createDocument: access.perms.has('documents.create'),
                vehicles: access.perms.has('vehicles.view'),
                penalties: access.superadmin || access.perms.has('laws.view'),
            },
        };
    });

    /** Zahlen für die Übersicht und die Reiter (nur, was der Nutzer auch sehen darf). */
    async function citizenSummary(access: Access, id: string) {
        const pool = ctx.requirePool();
        const fid = access.faction?.id ?? -1;
        const acc = accessSql(access);
        const [[docs], [notes], [pen]] = await Promise.all([
            access.perms.has('documents.view')
                ? pool.query<Row[]>(
                      `SELECT COUNT(DISTINCT d.id) AS n, MAX(d.created_at) AS last FROM vp_doc_relations r JOIN vp_documents d ON d.id = r.document_id
                       WHERE r.kind = 'citizen' AND r.target = ? AND d.deleted_at IS NULL AND ${acc.sql}`,
                      [id, ...acc.params],
                  )
                : Promise.resolve([[{ n: 0, last: null }] as Row[]]),
            pool.query<Row[]>(
                `SELECT COUNT(*) AS n FROM vp_citizen_notes n WHERE n.kind = 'citizen' AND n.target = ? AND n.deleted_at IS NULL AND (? OR n.visibility = 'all' OR n.faction_id = ? OR n.author = ?)`,
                [id, access.superadmin, fid, actorKey(access)],
            ),
            // Strafen nur mit Gesetzbuch-Recht (wie /api/citizens/:id/penalties)
            access.superadmin || access.perms.has('laws.view')
                ? pool.query<Row[]>(
                      `SELECT COUNT(*) AS n, COALESCE(SUM(fine),0) AS fine, COALESCE(SUM(jail),0) AS jail, COALESCE(SUM(points),0) AS points, MAX(created_at) AS last
                       FROM vp_penalty_calcs WHERE citizen = ? AND (? OR faction_id IS NULL OR faction_id = ?)`,
                      [id, access.superadmin, fid],
                  )
                : Promise.resolve([[{ n: 0, fine: 0, jail: 0, points: 0, last: null }] as Row[]]),
        ]);
        return {
            documents: Number(docs[0]?.n ?? 0),
            lastDocumentAt: docs[0]?.last ?? null,
            notes: Number(notes[0]?.n ?? 0),
            penalties: Number(pen[0]?.n ?? 0),
            finesTotal: Number(pen[0]?.fine ?? 0),
            jailTotal: Number(pen[0]?.jail ?? 0),
            pointsTotal: Number(pen[0]?.points ?? 0),
            lastPenaltyAt: pen[0]?.last ?? null,
        };
    }

    /** Fraktion/Rang zum Job, falls der Job eine Fraktion in VantPad ist. */
    async function jobInfo(job: string, grade: number) {
        const [r] = await ctx
            .requirePool()
            .query<Row[]>(
                'SELECT f.id, f.label, f.color, rk.label AS rank_label FROM vp_factions f LEFT JOIN vp_ranks rk ON rk.faction_id = f.id AND rk.grade = ? WHERE f.job = ? LIMIT 1',
                [grade, job],
            );
        if (!r[0]) return null;
        return { factionId: Number(r[0].id), label: String(r[0].label), color: r[0].color ?? null, rank: r[0].rank_label ?? null };
    }

    app.get('/api/vehicles', async (req) => {
        const { access } = await authenticate(ctx, req);
        requirePerm(access, 'vehicles.view');
        const { q } = z.object({ q: z.string().min(1).max(20) }).parse(req.query);
        const adapter = ctx.requireAdapter();
        const list = await adapter.searchVehicles(q, 25);
        const owners = new Map<string, string>();
        for (const v of list) {
            if (!v.owner || owners.has(v.owner)) continue;
            const c = await adapter.getCitizen(v.owner);
            owners.set(v.owner, c ? `${c.firstname} ${c.lastname}`.trim() : v.owner);
        }
        const wanted = new Set<string>();
        if (list.length) {
            const [w] = await ctx.requirePool().query<Row[]>('SELECT plate FROM vp_vehicle_props WHERE wanted = 1 AND plate IN (?)', [list.map((v) => v.plate)]);
            for (const r of w) wanted.add(String(r.plate));
        }
        return (await withModels(ctx.requirePool(), list)).map((v) => ({ ...v, ownerName: v.owner ? owners.get(v.owner) : null, wanted: wanted.has(v.plate) }));
    });
}
