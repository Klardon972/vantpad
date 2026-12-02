import type { FastifyInstance } from 'fastify';
import { authenticate } from '../core/auth.js';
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
            },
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
