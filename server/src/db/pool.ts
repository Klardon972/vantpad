import mysql from 'mysql2/promise';

export interface DbConfig {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
}

export type Pool = mysql.Pool;
export type Row = mysql.RowDataPacket;

export function createPool(cfg: DbConfig): Pool {
    const pool = mysql.createPool({
        host: cfg.host,
        port: cfg.port,
        user: cfg.user,
        password: cfg.password,
        database: cfg.database,
        connectionLimit: 10,
        charset: 'utf8mb4',
        supportBigNumbers: true,
        timezone: 'Z',
    });
    // Sitzung auf UTC stellen, sonst verschieben sich TIMESTAMP-Werte um die Zeitzone des DB-Servers.
    // Zeichensatz ausdrücklich setzen: Manche MariaDB-Server (skip-character-set-client-handshake, latin1 als
    // Vorgabe) übergehen den Wunsch aus dem Verbindungsaufbau – dann werden Umlaute zu „?“.
    (pool as any).pool.on('connection', (conn: any) => {
        conn.query('SET NAMES utf8mb4');
        conn.query("SET time_zone = '+00:00'");
    });
    return pool;
}

/** Testet eine Verbindung und liefert eine verständliche Fehlermeldung statt eines Stacktraces. */
export async function testConnection(cfg: DbConfig): Promise<{ ok: true; version: string } | { ok: false; error: string }> {
    let conn: mysql.Connection | undefined;
    try {
        conn = await mysql.createConnection({ ...cfg, connectTimeout: 5000 });
        const [rows] = await conn.query<Row[]>('SELECT VERSION() AS v');
        return { ok: true, version: String(rows[0]?.v ?? '') };
    } catch (e) {
        return { ok: false, error: explainDbError(e) };
    } finally {
        await conn?.end().catch(() => {});
    }
}

export function explainDbError(e: unknown): string {
    const err = e as { code?: string; message?: string };
    switch (err.code) {
        case 'ECONNREFUSED':
            return 'Der Datenbankserver ist nicht erreichbar. Läuft MySQL/MariaDB, und stimmen Host und Port?';
        case 'ENOTFOUND':
            return 'Der Hostname der Datenbank wurde nicht gefunden.';
        case 'ETIMEDOUT':
            return 'Zeitüberschreitung beim Verbinden. Prüfe Host, Port und Firewall.';
        case 'ER_ACCESS_DENIED_ERROR':
            return 'Zugriff verweigert: Benutzername oder Passwort sind falsch.';
        case 'ER_BAD_DB_ERROR':
            return 'Die angegebene Datenbank existiert nicht.';
        case 'ER_DBACCESS_DENIED_ERROR':
            return 'Der Benutzer hat keine Rechte auf diese Datenbank.';
        case 'ER_TABLEACCESS_DENIED_ERROR':
            return 'Dem Datenbankbenutzer fehlen Rechte (z. B. CREATE oder ALTER).';
        default:
            // MariaDB unter Windows bietet bei falschem Passwort GSSAPI als Ausweich-Anmeldung an
            if (/auth_gssapi_client|authentication using unknown plugin/i.test(err.message ?? '')) {
                return 'Zugriff verweigert: Benutzername oder Passwort sind falsch (oder der Benutzer nutzt eine Windows-Anmeldung statt eines Passworts).';
            }
            return err.message ?? String(e);
    }
}

/** Parst die üblichen oxmysql/mysql-async-Verbindungsstrings aus der server.cfg. */
export function parseConnectionString(raw: string): Partial<DbConfig> | undefined {
    const s = raw.trim().replace(/^["']|["']$/g, '');
    if (!s) return undefined;
    if (/^mysql:\/\//i.test(s)) {
        try {
            const u = new URL(s);
            return {
                host: u.hostname || 'localhost',
                port: u.port ? Number(u.port) : 3306,
                user: decodeURIComponent(u.username || 'root'),
                password: decodeURIComponent(u.password || ''),
                database: decodeURIComponent(u.pathname.replace(/^\//, '')),
            };
        } catch {
            return undefined;
        }
    }
    const out: Partial<DbConfig> = {};
    for (const part of s.split(';')) {
        const idx = part.indexOf('=');
        if (idx < 0) continue;
        const k = part.slice(0, idx).trim().toLowerCase();
        const v = part.slice(idx + 1).trim();
        if (k === 'host' || k === 'server' || k === 'data source') out.host = v;
        else if (k === 'port') out.port = Number(v);
        else if (k === 'user' || k === 'user id' || k === 'userid' || k === 'username' || k === 'uid') out.user = v;
        else if (k === 'password' || k === 'pwd') out.password = v;
        else if (k === 'database' || k === 'initial catalog') out.database = v;
    }
    return Object.keys(out).length ? out : undefined;
}
