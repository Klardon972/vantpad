import type { FastifyInstance } from 'fastify';
import { authenticate } from '../core/auth.js';
import { OPEN } from '../core/dispatch.js';
import { getEmdState } from '../core/integrations.js';
import { nearestPostal } from '../core/postals.js';
import type { AppContext } from '../context.js';
import type { Row } from '../db/pool.js';

/** Eine Anfrage für die komplette Startseite, damit kein Widget einzeln lädt. */
export function dashboardRoutes(app: FastifyInstance, ctx: AppContext) {
    app.get('/api/dashboard', async (req) => {
        const { access } = await authenticate(ctx, req);
        const pool = ctx.requirePool();
        const faction = access.faction;
        const online = [...ctx.fivem.players.values()];
        const me = access.identifier ? ctx.fivem.players.get(access.identifier) : undefined;

        let factionInfo = null;
        let history: Row[] = [];
        if (faction) {
            const [m] = await pool.query<Row[]>('SELECT COUNT(*) AS n FROM vp_members WHERE faction_id = ? AND left_at IS NULL', [faction.id]);
            const [ranks] = await pool.query<Row[]>('SELECT grade, label FROM vp_ranks WHERE faction_id = ? ORDER BY grade DESC', [faction.id]);
            const inFaction = online.filter((p) => p.job === faction.job);
            // Funkrufname aus Emergency Dispatch, falls jemand ein Fahrzeug besetzt hat
            const emdCallsign = new Map((getEmdState(ctx)?.units ?? []).map((u) => [u.source, u.callsign]));
            // Wer ist gerade da: Namen aus dem Framework, sortiert nach Dienst und Rang
            const roster = [];
            for (const p of inFaction) {
                const c = ctx.adapter ? await ctx.adapter.getCitizen(p.identifier) : null;
                roster.push({
                    identifier: p.identifier,
                    name: c ? `${c.firstname} ${c.lastname}` : p.name,
                    grade: p.grade,
                    rank: ranks.find((r) => Number(r.grade) === p.grade)?.label ?? `Stufe ${p.grade}`,
                    onDuty: p.onDuty,
                    inVehicle: p.inVehicle,
                    postal: p.hidden ? null : (nearestPostal(p.x, p.y)?.code ?? null),
                    callsign: emdCallsign.get(p.source) ?? null,
                });
            }
            roster.sort((a, b) => Number(b.onDuty) - Number(a.onDuty) || b.grade - a.grade);
            factionInfo = {
                id: faction.id,
                label: faction.label,
                color: faction.color,
                members: Number(m[0].n),
                online: inFaction.length,
                onDuty: inFaction.filter((p) => p.onDuty).length,
                maxGrade: Number(ranks[0]?.grade ?? 0),
                roster: access.perms.has('staff.view') ? roster : [],
                motd: String((faction.settings as any)?.motd ?? '') || null,
                motdBy: ((faction.settings as any)?.motdBy as string) ?? null,
                motdAt: ((faction.settings as any)?.motdAt as string) ?? null,
                radio: String((faction.settings as any)?.radio ?? '') || null,
            };
            if (access.perms.has('staff.view')) {
                [history] = await pool.query<Row[]>("SELECT * FROM vp_member_history WHERE faction_id = ? AND kind IN ('hired','left','promoted','demoted') ORDER BY at DESC, id DESC LIMIT 8", [faction.id]);
            }
        }

        const [proposals] = await pool.query<Row[]>("SELECT id, title, faction_id, kind FROM vp_proposals WHERE status = 'pending' ORDER BY created_at DESC LIMIT 20");
        const visibleProposals = proposals.filter((p) => access.superadmin || (faction && p.faction_id === faction.id && p.kind !== 'faction.new' && access.perms.has('faction.ranks')));

        const [auto] = access.superadmin
            ? await pool.query<Row[]>("SELECT id, at, action, data, faction_id FROM vp_audit WHERE actor_type IN ('automation','fivem') ORDER BY id DESC LIMIT 6")
            : [[] as Row[]];

        // Offene Einsätze der eigenen Fraktion (nur mit Leitstellen-Recht)
        let dispatches: { id: number; message: string; status: string; postal: string | null; createdAt: unknown; units: number }[] = [];
        if (faction && (access.superadmin || access.perms.has('dispatch.view')) && faction.modules.includes('dispatch')) {
            const [d] = await pool.query<Row[]>(
                `SELECT d.id, d.message, d.status, d.postal, d.created_at, (SELECT COUNT(*) FROM vp_dispatch_units u WHERE u.dispatch_id = d.id) AS units
                 FROM vp_dispatches d WHERE d.status IN (${OPEN.map(() => '?').join(',')})
                 AND EXISTS (SELECT 1 FROM vp_dispatch_targets t WHERE t.dispatch_id = d.id AND t.faction_id = ?) ORDER BY d.created_at DESC LIMIT 6`,
                [...OPEN, faction.id],
            );
            dispatches = d.map((r) => ({ id: Number(r.id), message: String(r.message), status: String(r.status), postal: r.postal ?? null, createdAt: r.created_at, units: Number(r.units) }));
        }

        // Eigene Dienstzeit dieser Woche (Montag bis jetzt)
        let myWeek: number | null = null;
        if (faction && access.identifier) {
            const [w] = await pool.query<Row[]>(
                `SELECT COALESCE(SUM(TIMESTAMPDIFF(SECOND, GREATEST(started_at, DATE_SUB(CURRENT_DATE, INTERVAL WEEKDAY(CURRENT_DATE) DAY)), COALESCE(ended_at, CURRENT_TIMESTAMP))), 0) AS s
                 FROM vp_timeclock WHERE faction_id = ? AND identifier = ? AND COALESCE(ended_at, CURRENT_TIMESTAMP) > DATE_SUB(CURRENT_DATE, INTERVAL WEEKDAY(CURRENT_DATE) DAY)`,
                [faction.id, access.identifier],
            );
            myWeek = Number(w[0]?.s ?? 0);
        }

        const adapter = ctx.adapter;
        const names = new Map<string, string>();
        for (const h of history) {
            if (names.has(h.identifier) || !adapter) continue;
            const c = await adapter.getCitizen(h.identifier);
            names.set(h.identifier, c ? `${c.firstname} ${c.lastname}` : h.identifier);
        }

        return {
            me: {
                citizen: access.citizen,
                rank: access.rank,
                online: !!me,
                onDuty: me?.onDuty ?? false,
                weekSeconds: myWeek,
            },
            dispatches,
            faction: factionInfo,
            staffChanges: history.map((h) => ({
                at: h.at,
                kind: h.kind,
                name: names.get(h.identifier) ?? h.identifier,
                oldGrade: h.old_grade,
                newGrade: h.new_grade,
            })),
            proposals: visibleProposals.map((p) => ({ id: Number(p.id), title: p.title })),
            automation: auto.map((a) => ({ id: Number(a.id), at: a.at, action: a.action, data: typeof a.data === 'string' ? JSON.parse(a.data) : a.data })),
            server: {
                connected: ctx.fivem.lastSeen != null && Date.now() - ctx.fivem.lastSeen < 60_000,
                players: online.length,
                name: ctx.fivem.serverName,
            },
        };
    });
}
