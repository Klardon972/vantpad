import type { AppContext } from '../context.js';
import type { Pool, Row } from '../db/pool.js';
import type { FrameworkJob } from '../framework/types.js';
import { audit, type ActorType } from './audit.js';
import { numberAllCitizens } from './numbers.js';
import { PERMISSION_IDS, PERMISSIONS, suggestLevel, suggestPermissions, type ModuleId } from './permissions.js';
import { getTemplate, isFactionCandidate, matchTemplate } from './templates.js';

export interface FactionSuggestion {
    job: string;
    label: string;
    template: string;
    color: string;
    modules: ModuleId[];
    members: number;
    ranks: { grade: number; name: string; label: string; level: number; perms: string[] }[];
    alreadyImported: boolean;
    recommended: boolean;
}

/** Baut aus den Framework-Jobs fertige Fraktionsvorschläge (Vorlage, Module, Rechte pro Rang). */
export async function buildSuggestions(ctx: AppContext): Promise<FactionSuggestion[]> {
    const pool = ctx.requirePool();
    const adapter = ctx.requireAdapter();
    const jobs = await adapter.listJobs();
    const [existing] = await pool.query<Row[]>('SELECT job FROM vp_factions');
    const imported = new Set(existing.map((r) => String(r.job)));

    const out: FactionSuggestion[] = [];
    for (const job of jobs) {
        if (!isFactionCandidate(job.name)) continue;
        const tpl = matchTemplate(job.name, job.label);
        const members = (await adapter.listMembers(job.name)).length;
        out.push({
            job: job.name,
            label: job.label,
            template: tpl.id,
            color: tpl.color,
            modules: tpl.modules,
            members,
            ranks: rankSuggestions(job, tpl.modules),
            alreadyImported: imported.has(job.name),
            // Vorlage erkannt oder Job hat mehrere Ränge -> wahrscheinlich eine echte Fraktion
            recommended: tpl.id !== 'custom' || job.grades.length >= 3,
        });
    }
    return out.sort((a, b) => Number(b.recommended) - Number(a.recommended) || b.members - a.members);
}

function rankSuggestions(job: FrameworkJob, modules: ModuleId[]) {
    const grades = [...job.grades].sort((a, b) => a.grade - b.grade);
    return grades.map((g, i) => {
        const level = suggestLevel(i, grades.length, `${g.name} ${g.label}`);
        return { grade: g.grade, name: g.name, label: g.label, level, perms: suggestPermissions(modules, level) };
    });
}

export interface FactionImport {
    job: string;
    label: string;
    template: string;
    modules: ModuleId[];
    color?: string;
    ranks: { grade: number; name: string; label: string; perms: string[] }[];
}

/** Legt eine Fraktion mit Rängen und Rechten an (oder aktualisiert sie, ohne Bestehendes zu löschen). */
export async function importFaction(pool: Pool, f: FactionImport, actor: string | null, actorType: ActorType): Promise<number> {
    const tpl = getTemplate(f.template);
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [ex] = await conn.query<Row[]>('SELECT id FROM vp_factions WHERE job = ?', [f.job]);
        let factionId: number;
        if (ex[0]) {
            factionId = Number(ex[0].id);
            await conn.query('UPDATE vp_factions SET label = ?, template = ?, modules = ?, color = ? WHERE id = ?', [
                f.label,
                tpl.id,
                JSON.stringify(f.modules),
                f.color ?? tpl.color,
                factionId,
            ]);
        } else {
            const [res] = await conn.query<any>('INSERT INTO vp_factions (job, label, template, color, modules, settings) VALUES (?, ?, ?, ?, ?, ?)', [
                f.job,
                f.label,
                tpl.id,
                f.color ?? tpl.color,
                JSON.stringify(f.modules),
                JSON.stringify({}),
            ]);
            factionId = Number(res.insertId);
        }

        for (const [i, r] of f.ranks.entries()) {
            await conn.query(
                `INSERT INTO vp_ranks (faction_id, grade, name, label, sort) VALUES (?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE name = VALUES(name), label = VALUES(label), missing_in_framework = 0`,
                [factionId, r.grade, r.name, r.label, i],
            );
            const [rk] = await conn.query<Row[]>('SELECT id FROM vp_ranks WHERE faction_id = ? AND grade = ?', [factionId, r.grade]);
            const rankId = Number(rk[0].id);
            await conn.query('DELETE FROM vp_rank_permissions WHERE rank_id = ?', [rankId]);
            const perms = r.perms.filter((p) => PERMISSION_IDS.has(p));
            if (perms.length) {
                await conn.query('INSERT INTO vp_rank_permissions (rank_id, perm) VALUES ?', [perms.map((p) => [rankId, p])]);
            }
        }
        await conn.commit();
        await audit(pool, {
            actor,
            actorType,
            action: ex[0] ? 'faction.updated' : 'faction.imported',
            targetType: 'faction',
            targetId: factionId,
            factionId,
            data: { job: f.job, template: tpl.id, modules: f.modules, ranks: f.ranks.length },
        });
        return factionId;
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
}

export interface SyncReport {
    newJobs: string[];
    newRanks: { job: string; grade: number; label: string }[];
    renamedRanks: { job: string; grade: number; from: string; to: string }[];
    removedRanks: { job: string; grade: number; label: string }[];
    hired: number;
    left: number;
    gradeChanges: number;
}

/**
 * Laufender Abgleich mit dem Framework (alle paar Minuten und bei Meldungen der FiveM-Resource).
 * - Unkritisch, wird direkt angewendet und protokolliert: Rang umbenannt, Mitarbeiterliste aktualisiert.
 * - Kritisch, wird nur vorgeschlagen: neuer Job als Fraktion, neuer Rang (mit Rechte-Vorschlag), entfernter Rang.
 */
/** Gibt allen Rängen einer Fraktion die vorgeschlagenen Rechte für neu eingeschaltete Module (bestehende Rechte bleiben). */
export async function grantModulePermissions(pool: Pool, factionId: number, modules: ModuleId[]) {
    if (!modules.length) return;
    const [ranks] = await pool.query<Row[]>('SELECT id, name, label FROM vp_ranks WHERE faction_id = ? ORDER BY grade', [factionId]);
    const only = new Set(PERMISSIONS.filter((p) => (modules as string[]).includes(p.module)).map((p) => p.id));
    for (const [i, r] of ranks.entries()) {
        const perms = suggestPermissions(modules, suggestLevel(i, ranks.length, `${r.name} ${r.label}`)).filter(
            (p) => only.has(p),
        );
        if (perms.length) await pool.query('INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) VALUES ?', [perms.map((p) => [Number(r.id), p])]);
    }
}

/**
 * Fraktionen, die mit einer älteren, unpassenden Vorlage angelegt wurden (z. B. Bundeswehr als „Regierung“),
 * auf die passende Vorlage heben: fehlende Module einschalten und Rechte dafür vergeben. Läuft nur einmal je Fraktion.
 */
export async function upgradeTemplates(pool: Pool): Promise<string[]> {
    const done: string[] = [];
    const [rows] = await pool.query<Row[]>("SELECT id, job, label, modules, template FROM vp_factions WHERE template IN ('government','custom')");
    for (const r of rows) {
        const tpl = matchTemplate(String(r.job), String(r.label));
        if (tpl.id !== 'military') continue;
        const mods: string[] = typeof r.modules === 'string' ? JSON.parse(r.modules) : (r.modules ?? []);
        const added = tpl.modules.filter((m) => !mods.includes(m));
        await pool.query('UPDATE vp_factions SET template = ?, modules = ? WHERE id = ?', [
            tpl.id,
            JSON.stringify([...mods, ...added]),
            r.id,
        ]);
        await grantModulePermissions(pool, Number(r.id), added);
        await audit(pool, { actor: null, actorType: 'system', action: 'faction.template_upgraded', targetType: 'faction', targetId: Number(r.id), factionId: Number(r.id), data: { template: tpl.id, added } });
        done.push(String(r.label));
    }
    return done;
}

export async function syncWithFramework(ctx: AppContext): Promise<SyncReport> {
    const pool = ctx.requirePool();
    const adapter = ctx.requireAdapter();
    const report: SyncReport = { newJobs: [], newRanks: [], renamedRanks: [], removedRanks: [], hired: 0, left: 0, gradeChanges: 0 };
    const jobs = await adapter.listJobs();
    const jobByName = new Map(jobs.map((j) => [j.name, j]));
    await upgradeTemplates(pool);

    const [factionRows] = await pool.query<Row[]>('SELECT id, job, label, modules FROM vp_factions');
    const known = new Set(factionRows.map((r) => String(r.job)));

    // Neue Jobs -> Vorschlag
    for (const job of jobs) {
        if (known.has(job.name) || !isFactionCandidate(job.name)) continue;
        const tpl = matchTemplate(job.name, job.label);
        if (tpl.id === 'custom' && job.grades.length < 3) continue; // vermutlich kein Fraktionsjob (z. B. Taxi mit einem Rang)
        const created = await propose(pool, {
            kind: 'faction.new',
            key: `faction.new:${job.name}`,
            factionId: null,
            title: `Neuer Job „${job.label}“ (${job.name}) erkannt – als Fraktion anlegen?`,
            payload: { job: job.name, label: job.label, template: tpl.id, modules: tpl.modules, ranks: rankSuggestions(job, tpl.modules) },
        });
        if (created) report.newJobs.push(job.name);
    }

    for (const f of factionRows) {
        const factionId = Number(f.id);
        const job = jobByName.get(String(f.job));
        if (!job) continue;
        const modules: ModuleId[] = typeof f.modules === 'string' ? JSON.parse(f.modules) : f.modules;
        const [rankRows] = await pool.query<Row[]>('SELECT id, grade, name, label, source, missing_in_framework FROM vp_ranks WHERE faction_id = ?', [factionId]);
        const rankByGrade = new Map(rankRows.map((r) => [Number(r.grade), r]));
        const sorted = [...job.grades].sort((a, b) => a.grade - b.grade);

        for (const [i, g] of sorted.entries()) {
            const existing = rankByGrade.get(g.grade);
            if (!existing) {
                const level = suggestLevel(i, sorted.length, `${g.name} ${g.label}`);
                const created = await propose(pool, {
                    kind: 'rank.new',
                    key: `rank.new:${f.job}:${g.grade}`,
                    factionId,
                    title: `${f.label}: neuer Rang „${g.label}“ (Stufe ${g.grade}) erkannt`,
                    payload: { factionId, grade: g.grade, name: g.name, label: g.label, perms: suggestPermissions(modules, level) },
                });
                if (created) report.newRanks.push({ job: job.name, grade: g.grade, label: g.label });
            } else if (existing.source === 'framework' && (existing.label !== g.label || existing.name !== g.name)) {
                await pool.query('UPDATE vp_ranks SET name = ?, label = ?, missing_in_framework = 0 WHERE id = ?', [g.name, g.label, existing.id]);
                await audit(pool, {
                    actorType: 'automation',
                    action: 'rank.renamed',
                    targetType: 'rank',
                    targetId: Number(existing.id),
                    factionId,
                    data: { from: existing.label, to: g.label },
                });
                report.renamedRanks.push({ job: job.name, grade: g.grade, from: existing.label, to: g.label });
            }
        }
        // Rang existiert im Framework nicht mehr: nur markieren, nie automatisch löschen
        // (bei QBCore ohne Resource-Meldung kennen wir nur die vergebenen Ränge, dann nichts markieren)
        if (job.source !== 'players') {
            const present = new Set(sorted.map((g) => g.grade));
            for (const r of rankRows) {
                if (r.source !== 'framework' || present.has(Number(r.grade)) || r.missing_in_framework) continue;
                await pool.query('UPDATE vp_ranks SET missing_in_framework = 1 WHERE id = ?', [r.id]);
                await propose(pool, {
                    kind: 'rank.removed',
                    key: `rank.removed:${f.job}:${r.grade}`,
                    factionId,
                    title: `${f.label}: Rang „${r.label}“ gibt es im Framework nicht mehr – entfernen?`,
                    payload: { factionId, rankId: Number(r.id), grade: Number(r.grade), label: r.label },
                });
                report.removedRanks.push({ job: job.name, grade: Number(r.grade), label: String(r.label) });
            }
        }

        const r = await syncMembers(pool, factionId, await adapter.listMembers(job.name));
        report.hired += r.hired;
        report.left += r.left;
        report.gradeChanges += r.gradeChanges;
    }
    // Bürgernummern (Stb-<n>) für alle neuen Personen vergeben; Fehler hier dürfen den Abgleich nicht stoppen
    try {
        await numberAllCitizens(ctx);
    } catch {
        /* Nummern werden sonst beim Anzeigen vergeben */
    }
    return report;
}

/** Kennzeichnung in der Personalhistorie für Mitarbeiter, die bei der Einrichtung schon da waren. */
export const INITIAL_IMPORT = 'Bestand bei Einrichtung';

/** Gleicht die Mitarbeiterliste ab und schreibt Einstellung, Austritt, Beförderung in die Personalhistorie. */
async function syncMembers(pool: Pool, factionId: number, current: { identifier: string; jobGrade: number }[]) {
    const [rows] = await pool.query<Row[]>('SELECT identifier, grade, left_at FROM vp_members WHERE faction_id = ?', [factionId]);
    const known = new Map(rows.map((r) => [String(r.identifier), r]));
    const now = new Set(current.map((c) => c.identifier));
    let hired = 0,
        left = 0,
        gradeChanges = 0;
    // Erster Abgleich einer Fraktion: vorhandene Mitarbeiter als Bestand übernehmen, nicht als Neueinstellung zählen
    const initial = rows.length === 0;

    for (const c of current) {
        const k = known.get(c.identifier);
        if (!k || k.left_at) {
            await pool.query(
                'INSERT INTO vp_members (faction_id, identifier, grade) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE grade = VALUES(grade), left_at = NULL, joined_at = CURRENT_TIMESTAMP',
                [factionId, c.identifier, c.jobGrade],
            );
            await pool.query("INSERT INTO vp_member_history (faction_id, identifier, kind, new_grade, text) VALUES (?, ?, 'hired', ?, ?)", [
                factionId,
                c.identifier,
                c.jobGrade,
                initial ? INITIAL_IMPORT : null,
            ]);
            hired++;
        } else if (Number(k.grade) !== c.jobGrade) {
            await pool.query('UPDATE vp_members SET grade = ? WHERE faction_id = ? AND identifier = ?', [c.jobGrade, factionId, c.identifier]);
            const kind = c.jobGrade > Number(k.grade) ? 'promoted' : 'demoted';
            await pool.query('INSERT INTO vp_member_history (faction_id, identifier, kind, old_grade, new_grade) VALUES (?, ?, ?, ?, ?)', [
                factionId,
                c.identifier,
                kind,
                k.grade,
                c.jobGrade,
            ]);
            gradeChanges++;
        }
    }
    for (const [id, k] of known) {
        if (now.has(id) || k.left_at) continue;
        await pool.query('UPDATE vp_members SET left_at = CURRENT_TIMESTAMP WHERE faction_id = ? AND identifier = ?', [factionId, id]);
        await pool.query("INSERT INTO vp_member_history (faction_id, identifier, kind, old_grade) VALUES (?, ?, 'left', ?)", [factionId, id, k.grade]);
        left++;
    }
    if (hired || left || gradeChanges) {
        await audit(pool, { actorType: 'automation', action: 'members.synced', targetType: 'faction', targetId: factionId, factionId, data: { hired, left, gradeChanges } });
    }
    return { hired, left, gradeChanges };
}

async function propose(pool: Pool, p: { kind: string; key: string; factionId: number | null; title: string; payload: unknown }): Promise<boolean> {
    // Abgelehnte Vorschläge nicht erneut stellen
    const [rej] = await pool.query<Row[]>("SELECT id FROM vp_proposals WHERE dedupe_key = ? AND status = 'rejected' LIMIT 1", [p.key]);
    if (rej[0]) return false;
    const [res] = await pool.query<any>(
        'INSERT IGNORE INTO vp_proposals (kind, dedupe_key, open_key, faction_id, title, payload) VALUES (?, ?, ?, ?, ?, ?)',
        [p.kind, p.key, p.key, p.factionId, p.title, JSON.stringify(p.payload)],
    );
    return res.affectedRows > 0;
}

/** Wendet einen Vorschlag an oder lehnt ihn ab. */
export async function decideProposal(pool: Pool, id: number, accept: boolean, actor: string) {
    const [rows] = await pool.query<Row[]>("SELECT * FROM vp_proposals WHERE id = ? AND status = 'pending'", [id]);
    const p = rows[0];
    if (!p) return false;
    const payload = typeof p.payload === 'string' ? JSON.parse(p.payload) : p.payload;
    if (accept) {
        if (p.kind === 'faction.new') {
            await importFaction(pool, payload, actor, 'user');
        } else if (p.kind === 'rank.new') {
            await pool.query('INSERT IGNORE INTO vp_ranks (faction_id, grade, name, label, sort) VALUES (?, ?, ?, ?, ?)', [
                payload.factionId,
                payload.grade,
                payload.name,
                payload.label,
                payload.grade,
            ]);
            const [rk] = await pool.query<Row[]>('SELECT id FROM vp_ranks WHERE faction_id = ? AND grade = ?', [payload.factionId, payload.grade]);
            const perms: string[] = payload.perms.filter((x: string) => PERMISSION_IDS.has(x));
            if (rk[0] && perms.length) await pool.query('INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) VALUES ?', [perms.map((x) => [rk[0].id, x])]);
        } else if (p.kind === 'rank.removed') {
            await pool.query('DELETE FROM vp_ranks WHERE id = ? AND missing_in_framework = 1', [payload.rankId]);
        }
    }
    await pool.query('UPDATE vp_proposals SET status = ?, open_key = NULL, decided_by = ?, decided_at = CURRENT_TIMESTAMP WHERE id = ?', [
        accept ? 'applied' : 'rejected',
        actor,
        id,
    ]);
    await audit(pool, {
        actor,
        actorType: 'user',
        action: accept ? 'proposal.applied' : 'proposal.rejected',
        targetType: 'proposal',
        targetId: id,
        factionId: p.faction_id ?? null,
        data: { kind: p.kind, title: p.title },
    });
    return true;
}
