import { createHash } from 'node:crypto';
import type { Pool, Row } from './pool.js';

/**
 * Migrationen. Regeln:
 * - Nur eigene Tabellen mit Präfix `vp_` anlegen oder ändern. Framework-Tabellen (users, players, ...) werden nie verändert.
 * - Jede Migration ist idempotent (IF NOT EXISTS), damit eine abgebrochene Einrichtung gefahrlos wiederholt werden kann.
 * - Bereits angewendete Migrationen werden nie geändert, sondern durch neue ergänzt (Prüfsumme wird kontrolliert).
 */
export interface Migration {
    id: number;
    name: string;
    up: string[];
}

export const migrations: Migration[] = [
    {
        id: 1,
        name: 'grundlage',
        up: [
            `CREATE TABLE IF NOT EXISTS vp_settings (
                k VARCHAR(64) NOT NULL PRIMARY KEY,
                v JSON NOT NULL,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_factions (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                job VARCHAR(50) NOT NULL,
                label VARCHAR(100) NOT NULL,
                short_label VARCHAR(20) NULL,
                color VARCHAR(16) NOT NULL DEFAULT '#5b8cff',
                template VARCHAR(32) NOT NULL DEFAULT 'custom',
                modules JSON NOT NULL,
                settings JSON NOT NULL,
                enabled TINYINT(1) NOT NULL DEFAULT 1,
                source ENUM('framework','manual') NOT NULL DEFAULT 'framework',
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uq_job (job)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_ranks (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NOT NULL,
                grade INT NOT NULL,
                name VARCHAR(50) NOT NULL,
                label VARCHAR(100) NOT NULL,
                sort INT NOT NULL DEFAULT 0,
                source ENUM('framework','manual') NOT NULL DEFAULT 'framework',
                missing_in_framework TINYINT(1) NOT NULL DEFAULT 0,
                UNIQUE KEY uq_rank (faction_id, grade),
                CONSTRAINT fk_rank_faction FOREIGN KEY (faction_id) REFERENCES vp_factions(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_rank_permissions (
                rank_id INT UNSIGNED NOT NULL,
                perm VARCHAR(64) NOT NULL,
                PRIMARY KEY (rank_id, perm),
                CONSTRAINT fk_rp_rank FOREIGN KEY (rank_id) REFERENCES vp_ranks(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_user_permissions (
                identifier VARCHAR(64) NOT NULL,
                perm VARCHAR(64) NOT NULL,
                mode ENUM('grant','deny') NOT NULL,
                reason VARCHAR(255) NULL,
                created_by VARCHAR(64) NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (identifier, perm)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_accounts (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                license VARCHAR(64) NULL,
                username VARCHAR(32) NULL,
                password_hash VARCHAR(255) NULL,
                superadmin TINYINT(1) NOT NULL DEFAULT 0,
                last_char VARCHAR(64) NULL,
                prefs JSON NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                last_login TIMESTAMP NULL,
                UNIQUE KEY uq_license (license),
                UNIQUE KEY uq_username (username)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_sessions (
                token_hash CHAR(64) NOT NULL PRIMARY KEY,
                account_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NULL,
                ingame TINYINT(1) NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                expires_at TIMESTAMP NOT NULL,
                KEY idx_account (account_id),
                CONSTRAINT fk_session_account FOREIGN KEY (account_id) REFERENCES vp_accounts(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_login_tokens (
                token_hash CHAR(64) NOT NULL PRIMARY KEY,
                license VARCHAR(64) NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                expires_at TIMESTAMP NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_audit (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
                actor VARCHAR(64) NULL,
                actor_type ENUM('user','system','automation','fivem') NOT NULL,
                action VARCHAR(64) NOT NULL,
                target_type VARCHAR(32) NULL,
                target_id VARCHAR(64) NULL,
                faction_id INT UNSIGNED NULL,
                data JSON NULL,
                KEY idx_at (at),
                KEY idx_faction (faction_id, at),
                KEY idx_target (target_type, target_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_proposals (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                kind VARCHAR(32) NOT NULL,
                dedupe_key VARCHAR(128) NOT NULL,
                faction_id INT UNSIGNED NULL,
                title VARCHAR(255) NOT NULL,
                payload JSON NOT NULL,
                status ENUM('pending','applied','rejected') NOT NULL DEFAULT 'pending',
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                decided_by VARCHAR(64) NULL,
                decided_at TIMESTAMP NULL,
                open_key VARCHAR(128) NULL,
                KEY idx_status (status),
                UNIQUE KEY uq_open (open_key)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_members (
                faction_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                grade INT NOT NULL,
                joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                left_at TIMESTAMP NULL,
                PRIMARY KEY (faction_id, identifier),
                CONSTRAINT fk_member_faction FOREIGN KEY (faction_id) REFERENCES vp_factions(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_member_history (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                kind ENUM('hired','left','promoted','demoted','note','absence') NOT NULL,
                old_grade INT NULL,
                new_grade INT NULL,
                text TEXT NULL,
                actor VARCHAR(64) NULL,
                actor_type ENUM('user','system','automation','fivem') NOT NULL DEFAULT 'automation',
                at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_member (faction_id, identifier, at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            // Nur im Standalone-Modus genutzt: Bürger und Fahrzeuge kommen dann von der FiveM-Resource.
            `CREATE TABLE IF NOT EXISTS vp_citizens (
                identifier VARCHAR(64) NOT NULL PRIMARY KEY,
                firstname VARCHAR(50) NOT NULL DEFAULT '',
                lastname VARCHAR(50) NOT NULL DEFAULT '',
                dateofbirth VARCHAR(10) NULL,
                sex CHAR(1) NULL,
                height INT NULL,
                phone VARCHAR(20) NULL,
                job VARCHAR(50) NOT NULL DEFAULT 'unemployed',
                job_grade INT NOT NULL DEFAULT 0,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                KEY idx_name (lastname, firstname),
                KEY idx_job (job)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_vehicles (
                plate VARCHAR(16) NOT NULL PRIMARY KEY,
                owner VARCHAR(64) NULL,
                model VARCHAR(64) NULL,
                type VARCHAR(20) NULL,
                KEY idx_owner (owner)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_framework_jobs (
                name VARCHAR(50) NOT NULL PRIMARY KEY,
                label VARCHAR(100) NOT NULL,
                grades JSON NOT NULL,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 2,
        name: 'dokumente',
        up: [
            `CREATE TABLE IF NOT EXISTS vp_doc_categories (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NULL,
                name VARCHAR(64) NOT NULL,
                description VARCHAR(255) NULL,
                color VARCHAR(16) NOT NULL DEFAULT '#8b5cf6',
                sort INT NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_faction (faction_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_doc_templates (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NULL,
                category_id INT UNSIGNED NULL,
                title VARCHAR(120) NOT NULL,
                description VARCHAR(255) NULL,
                color VARCHAR(16) NOT NULL DEFAULT '#8b5cf6',
                content_title VARCHAR(255) NOT NULL DEFAULT '',
                content MEDIUMTEXT NOT NULL,
                state VARCHAR(48) NOT NULL DEFAULT '',
                requirements JSON NOT NULL,
                default_access JSON NOT NULL,
                min_grade INT NOT NULL DEFAULT 0,
                auto_close_days INT NULL,
                sort INT NOT NULL DEFAULT 0,
                created_by VARCHAR(64) NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                KEY idx_faction (faction_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_documents (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NULL,
                category_id INT UNSIGNED NULL,
                template_id INT UNSIGNED NULL,
                title VARCHAR(255) NOT NULL,
                content MEDIUMTEXT NOT NULL,
                state VARCHAR(48) NOT NULL DEFAULT '',
                closed TINYINT(1) NOT NULL DEFAULT 0,
                draft TINYINT(1) NOT NULL DEFAULT 0,
                public TINYINT(1) NOT NULL DEFAULT 0,
                creator VARCHAR(64) NOT NULL,
                creator_name VARCHAR(120) NOT NULL DEFAULT '',
                creator_job VARCHAR(50) NULL,
                word_count INT NOT NULL DEFAULT 0,
                auto_close_days INT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                closed_at TIMESTAMP NULL,
                deleted_at TIMESTAMP NULL,
                KEY idx_faction (faction_id, deleted_at),
                KEY idx_creator (creator),
                KEY idx_updated (updated_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_doc_access (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                document_id INT UNSIGNED NOT NULL,
                kind ENUM('faction','citizen') NOT NULL,
                target VARCHAR(64) NOT NULL,
                min_grade INT NOT NULL DEFAULT 0,
                level TINYINT NOT NULL,
                UNIQUE KEY uq_entry (document_id, kind, target),
                KEY idx_target (kind, target),
                CONSTRAINT fk_docacc_doc FOREIGN KEY (document_id) REFERENCES vp_documents(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_doc_relations (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                document_id INT UNSIGNED NOT NULL,
                kind ENUM('citizen','vehicle') NOT NULL,
                target VARCHAR(64) NOT NULL,
                relation ENUM('mentioned','targets','caused') NOT NULL,
                added_by VARCHAR(64) NULL,
                added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uq_rel (document_id, kind, target, relation),
                KEY idx_target (kind, target),
                CONSTRAINT fk_docrel_doc FOREIGN KEY (document_id) REFERENCES vp_documents(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_doc_references (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                source_id INT UNSIGNED NOT NULL,
                target_id INT UNSIGNED NOT NULL,
                kind ENUM('linked','solves','closes','deprecates') NOT NULL,
                added_by VARCHAR(64) NULL,
                added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uq_ref (source_id, target_id, kind),
                KEY idx_target (target_id),
                CONSTRAINT fk_docref_src FOREIGN KEY (source_id) REFERENCES vp_documents(id) ON DELETE CASCADE,
                CONSTRAINT fk_docref_tgt FOREIGN KEY (target_id) REFERENCES vp_documents(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_doc_comments (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                document_id INT UNSIGNED NOT NULL,
                author VARCHAR(64) NOT NULL,
                author_name VARCHAR(120) NOT NULL DEFAULT '',
                content TEXT NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                edited_at TIMESTAMP NULL,
                deleted_at TIMESTAMP NULL,
                KEY idx_doc (document_id, created_at),
                CONSTRAINT fk_doccom_doc FOREIGN KEY (document_id) REFERENCES vp_documents(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_doc_activity (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                document_id INT UNSIGNED NOT NULL,
                type VARCHAR(40) NOT NULL,
                actor VARCHAR(64) NULL,
                actor_name VARCHAR(120) NULL,
                data JSON NULL,
                at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_doc (document_id, at),
                CONSTRAINT fk_docact_doc FOREIGN KEY (document_id) REFERENCES vp_documents(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_doc_pins (
                document_id INT UNSIGNED NOT NULL,
                scope ENUM('personal','faction') NOT NULL,
                owner VARCHAR(64) NOT NULL,
                pinned_by VARCHAR(64) NULL,
                at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (document_id, scope, owner),
                KEY idx_owner (scope, owner),
                CONSTRAINT fk_docpin_doc FOREIGN KEY (document_id) REFERENCES vp_documents(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_doc_requests (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                document_id INT UNSIGNED NOT NULL,
                kind ENUM('access','closure','opening','update','deletion','owner') NOT NULL,
                requester VARCHAR(64) NOT NULL,
                requester_name VARCHAR(120) NOT NULL DEFAULT '',
                message VARCHAR(500) NULL,
                status ENUM('open','accepted','declined','cancelled') NOT NULL DEFAULT 'open',
                decided_by VARCHAR(120) NULL,
                decided_reason VARCHAR(500) NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                decided_at TIMESTAMP NULL,
                KEY idx_doc (document_id, status),
                CONSTRAINT fk_docreq_doc FOREIGN KEY (document_id) REFERENCES vp_documents(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_doc_reminders (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                document_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                remind_at TIMESTAMP NOT NULL,
                message VARCHAR(255) NULL,
                done TINYINT(1) NOT NULL DEFAULT 0,
                KEY idx_due (done, remind_at),
                CONSTRAINT fk_docrem_doc FOREIGN KEY (document_id) REFERENCES vp_documents(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_notifications (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                identifier VARCHAR(64) NOT NULL,
                kind VARCHAR(40) NOT NULL,
                title VARCHAR(160) NOT NULL,
                body VARCHAR(500) NULL,
                link VARCHAR(255) NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                read_at TIMESTAMP NULL,
                KEY idx_user (identifier, read_at, created_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 3,
        name: 'buergerakte',
        up: [
            `CREATE TABLE IF NOT EXISTS vp_citizen_props (
                identifier VARCHAR(64) NOT NULL PRIMARY KEY,
                wanted TINYINT(1) NOT NULL DEFAULT 0,
                wanted_reason VARCHAR(255) NULL,
                wanted_by VARCHAR(120) NULL,
                wanted_at TIMESTAMP NULL,
                wanted_until TIMESTAMP NULL,
                traffic_points INT NOT NULL DEFAULT 0,
                blood_type VARCHAR(4) NULL,
                mugshot VARCHAR(500) NULL,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                KEY idx_wanted (wanted)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_citizen_labels (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NULL,
                name VARCHAR(48) NOT NULL,
                color VARCHAR(16) NOT NULL DEFAULT '#f43f5e',
                default_days INT NULL,
                sort INT NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_faction (faction_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_citizen_label_assign (
                identifier VARCHAR(64) NOT NULL,
                label_id INT UNSIGNED NOT NULL,
                expires_at TIMESTAMP NULL,
                added_by VARCHAR(120) NULL,
                added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (identifier, label_id),
                KEY idx_label (label_id),
                CONSTRAINT fk_cla_label FOREIGN KEY (label_id) REFERENCES vp_citizen_labels(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_citizen_notes (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                kind ENUM('citizen','vehicle') NOT NULL DEFAULT 'citizen',
                target VARCHAR(64) NOT NULL,
                faction_id INT UNSIGNED NULL,
                visibility ENUM('faction','all') NOT NULL DEFAULT 'faction',
                author VARCHAR(64) NOT NULL,
                author_name VARCHAR(120) NOT NULL DEFAULT '',
                content TEXT NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                deleted_at TIMESTAMP NULL,
                KEY idx_target (kind, target, created_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_citizen_activity (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                kind ENUM('citizen','vehicle') NOT NULL DEFAULT 'citizen',
                target VARCHAR(64) NOT NULL,
                type VARCHAR(32) NOT NULL,
                actor VARCHAR(64) NULL,
                actor_name VARCHAR(120) NULL,
                faction_id INT UNSIGNED NULL,
                reason VARCHAR(255) NULL,
                data JSON NULL,
                at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_target (kind, target, at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_vehicle_props (
                plate VARCHAR(16) NOT NULL PRIMARY KEY,
                wanted TINYINT(1) NOT NULL DEFAULT 0,
                wanted_reason VARCHAR(255) NULL,
                wanted_by VARCHAR(120) NULL,
                wanted_at TIMESTAMP NULL,
                wanted_until TIMESTAMP NULL,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                KEY idx_wanted (wanted)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 4,
        name: 'dienstzeiten',
        up: [
            `CREATE TABLE IF NOT EXISTS vp_timeclock (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                ended_at TIMESTAMP NULL,
                last_seen TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                source ENUM('auto','manual') NOT NULL DEFAULT 'auto',
                end_reason VARCHAR(32) NULL,
                note VARCHAR(255) NULL,
                created_by VARCHAR(120) NULL,
                KEY idx_open (ended_at),
                KEY idx_person (faction_id, identifier, started_at),
                KEY idx_faction (faction_id, started_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 5,
        name: 'leitstelle',
        up: [
            `CREATE TABLE IF NOT EXISTS vp_dispatch_settings (
                faction_id INT UNSIGNED NOT NULL PRIMARY KEY,
                mode ENUM('manual','central','auto') NOT NULL DEFAULT 'manual',
                fallback_mode ENUM('manual','auto') NOT NULL DEFAULT 'manual',
                public TINYINT(1) NOT NULL DEFAULT 0,
                accept_seconds INT NOT NULL DEFAULT 30,
                max_wait_seconds INT NOT NULL DEFAULT 300,
                require_unit TINYINT(1) NOT NULL DEFAULT 0,
                require_unit_seconds INT NOT NULL DEFAULT 300,
                dedup_radius INT NOT NULL DEFAULT 0,
                dedup_minutes INT NOT NULL DEFAULT 5,
                presets JSON NULL,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_units (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NOT NULL,
                name VARCHAR(60) NOT NULL,
                initials VARCHAR(8) NOT NULL,
                color VARCHAR(16) NOT NULL DEFAULT '#5b8cff',
                description VARCHAR(255) NULL,
                sort INT NOT NULL DEFAULT 0,
                home_postal VARCHAR(10) NULL,
                no_auto TINYINT(1) NOT NULL DEFAULT 0,
                status ENUM('unavailable','available','on_break','busy') NOT NULL DEFAULT 'unavailable',
                status_reason VARCHAR(255) NULL,
                status_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                last_assigned_at TIMESTAMP NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uq_unit (faction_id, name),
                CONSTRAINT fk_unit_faction FOREIGN KEY (faction_id) REFERENCES vp_factions(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_unit_members (
                identifier VARCHAR(64) NOT NULL PRIMARY KEY,
                unit_id INT UNSIGNED NOT NULL,
                name VARCHAR(120) NOT NULL,
                joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_unit (unit_id),
                CONSTRAINT fk_um_unit FOREIGN KEY (unit_id) REFERENCES vp_units(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_dispatchers (
                faction_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                name VARCHAR(120) NOT NULL,
                since TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                last_seen TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (faction_id, identifier)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_dispatches (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                message VARCHAR(255) NOT NULL,
                description TEXT NULL,
                x DOUBLE NULL,
                y DOUBLE NULL,
                postal VARCHAR(10) NULL,
                anon TINYINT(1) NOT NULL DEFAULT 0,
                creator VARCHAR(64) NULL,
                creator_name VARCHAR(120) NULL,
                creator_faction INT UNSIGNED NULL,
                source ENUM('web','game','panic','api') NOT NULL DEFAULT 'web',
                status ENUM('new','unassigned','assigned','en_route','on_scene','need_assistance','completed','cancelled') NOT NULL DEFAULT 'new',
                status_reason VARCHAR(255) NULL,
                duplicate_of BIGINT UNSIGNED NULL,
                duplicates INT NOT NULL DEFAULT 0,
                escalated TINYINT(1) NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                closed_at TIMESTAMP NULL,
                KEY idx_status (status, created_at),
                KEY idx_created (created_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_dispatch_targets (
                dispatch_id BIGINT UNSIGNED NOT NULL,
                faction_id INT UNSIGNED NOT NULL,
                PRIMARY KEY (dispatch_id, faction_id),
                KEY idx_faction (faction_id),
                CONSTRAINT fk_dt_dispatch FOREIGN KEY (dispatch_id) REFERENCES vp_dispatches(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_dispatch_units (
                dispatch_id BIGINT UNSIGNED NOT NULL,
                unit_id INT UNSIGNED NOT NULL,
                state ENUM('pending','accepted') NOT NULL,
                assigned_by VARCHAR(120) NULL,
                assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                expires_at TIMESTAMP NULL,
                PRIMARY KEY (dispatch_id, unit_id),
                KEY idx_unit (unit_id),
                CONSTRAINT fk_du_dispatch FOREIGN KEY (dispatch_id) REFERENCES vp_dispatches(id) ON DELETE CASCADE,
                CONSTRAINT fk_du_unit FOREIGN KEY (unit_id) REFERENCES vp_units(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_dispatch_declines (
                dispatch_id BIGINT UNSIGNED NOT NULL,
                unit_id INT UNSIGNED NOT NULL,
                at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (dispatch_id, unit_id),
                CONSTRAINT fk_dd_dispatch FOREIGN KEY (dispatch_id) REFERENCES vp_dispatches(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_dispatch_activity (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NULL,
                dispatch_id BIGINT UNSIGNED NULL,
                unit_id INT UNSIGNED NULL,
                type VARCHAR(32) NOT NULL,
                status VARCHAR(32) NULL,
                reason VARCHAR(255) NULL,
                actor VARCHAR(64) NULL,
                actor_name VARCHAR(120) NULL,
                at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_dispatch (dispatch_id, at),
                KEY idx_faction (faction_id, at),
                KEY idx_unit (unit_id, at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_map_markers (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NULL,
                type ENUM('dot','circle','icon') NOT NULL DEFAULT 'dot',
                x DOUBLE NOT NULL,
                y DOUBLE NOT NULL,
                radius INT NULL,
                name VARCHAR(80) NOT NULL,
                description VARCHAR(500) NULL,
                color VARCHAR(16) NOT NULL DEFAULT '#f43f5e',
                icon VARCHAR(32) NULL,
                public TINYINT(1) NOT NULL DEFAULT 0,
                expires_at TIMESTAMP NULL,
                creator VARCHAR(64) NULL,
                creator_name VARCHAR(120) NULL,
                source ENUM('web','game') NOT NULL DEFAULT 'web',
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                deleted_at TIMESTAMP NULL,
                KEY idx_faction (faction_id),
                KEY idx_expires (expires_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 6,
        name: 'kalender_nachrichten',
        up: [
            `CREATE TABLE IF NOT EXISTS vp_calendars (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NULL,
                owner VARCHAR(64) NULL,
                kind ENUM('normal','birthdays') NOT NULL DEFAULT 'normal',
                name VARCHAR(80) NOT NULL,
                description VARCHAR(500) NULL,
                color VARCHAR(16) NOT NULL DEFAULT '#8b5cf6',
                public TINYINT(1) NOT NULL DEFAULT 0,
                closed TINYINT(1) NOT NULL DEFAULT 0,
                is_default TINYINT(1) NOT NULL DEFAULT 0,
                created_by VARCHAR(120) NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                deleted_at TIMESTAMP NULL,
                KEY idx_faction (faction_id),
                KEY idx_owner (owner)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_calendar_access (
                calendar_id INT UNSIGNED NOT NULL,
                kind ENUM('faction','citizen') NOT NULL,
                target VARCHAR(64) NOT NULL,
                min_grade INT NOT NULL DEFAULT 0,
                level TINYINT NOT NULL,
                PRIMARY KEY (calendar_id, kind, target),
                CONSTRAINT fk_ca_cal FOREIGN KEY (calendar_id) REFERENCES vp_calendars(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_calendar_subs (
                calendar_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                muted TINYINT(1) NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (calendar_id, identifier),
                CONSTRAINT fk_cs_cal FOREIGN KEY (calendar_id) REFERENCES vp_calendars(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_calendar_entries (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                calendar_id INT UNSIGNED NOT NULL,
                title VARCHAR(160) NOT NULL,
                content TEXT NULL,
                location VARCHAR(120) NULL,
                start_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                end_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                all_day TINYINT(1) NOT NULL DEFAULT 0,
                rsvp_open TINYINT(1) NOT NULL DEFAULT 1,
                closed TINYINT(1) NOT NULL DEFAULT 0,
                repeat_every ENUM('day','week','month','year') NULL,
                repeat_count INT NULL,
                repeat_until TIMESTAMP NULL,
                reminder_minutes INT NULL,
                creator VARCHAR(64) NULL,
                creator_name VARCHAR(120) NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                deleted_at TIMESTAMP NULL,
                KEY idx_cal (calendar_id, start_at),
                CONSTRAINT fk_ce_cal FOREIGN KEY (calendar_id) REFERENCES vp_calendars(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_calendar_rsvp (
                entry_id BIGINT UNSIGNED NOT NULL,
                occurrence VARCHAR(32) NOT NULL DEFAULT '',
                identifier VARCHAR(64) NOT NULL,
                name VARCHAR(120) NOT NULL,
                response ENUM('invited','yes','maybe','no') NOT NULL,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                PRIMARY KEY (entry_id, occurrence, identifier),
                KEY idx_person (identifier),
                CONSTRAINT fk_cr_entry FOREIGN KEY (entry_id) REFERENCES vp_calendar_entries(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_calendar_reminders_sent (
                entry_id BIGINT UNSIGNED NOT NULL,
                occurrence VARCHAR(32) NOT NULL,
                sent_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (entry_id, occurrence),
                CONSTRAINT fk_crs_entry FOREIGN KEY (entry_id) REFERENCES vp_calendar_entries(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_mailboxes (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                address VARCHAR(80) NOT NULL,
                label VARCHAR(120) NOT NULL,
                kind ENUM('person','faction') NOT NULL,
                identifier VARCHAR(64) NULL,
                faction_id INT UNSIGNED NULL,
                signature TEXT NULL,
                disabled TINYINT(1) NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uq_address (address),
                UNIQUE KEY uq_person (identifier),
                UNIQUE KEY uq_faction (faction_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_mailbox_access (
                mailbox_id INT UNSIGNED NOT NULL,
                kind ENUM('faction','citizen') NOT NULL,
                target VARCHAR(64) NOT NULL,
                min_grade INT NOT NULL DEFAULT 0,
                level TINYINT NOT NULL,
                PRIMARY KEY (mailbox_id, kind, target),
                CONSTRAINT fk_ma_box FOREIGN KEY (mailbox_id) REFERENCES vp_mailboxes(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_mail_threads (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                subject VARCHAR(200) NOT NULL,
                creator_mailbox INT UNSIGNED NOT NULL,
                broadcast TINYINT(1) NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                last_message_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_last (last_message_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_mail_participants (
                thread_id BIGINT UNSIGNED NOT NULL,
                mailbox_id INT UNSIGNED NOT NULL,
                unread TINYINT(1) NOT NULL DEFAULT 1,
                important TINYINT(1) NOT NULL DEFAULT 0,
                archived TINYINT(1) NOT NULL DEFAULT 0,
                muted TINYINT(1) NOT NULL DEFAULT 0,
                left_at TIMESTAMP NULL,
                left_msg BIGINT UNSIGNED NULL,
                added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (thread_id, mailbox_id),
                KEY idx_box (mailbox_id, archived),
                CONSTRAINT fk_mp_thread FOREIGN KEY (thread_id) REFERENCES vp_mail_threads(id) ON DELETE CASCADE,
                CONSTRAINT fk_mp_box FOREIGN KEY (mailbox_id) REFERENCES vp_mailboxes(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_mail_messages (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                thread_id BIGINT UNSIGNED NOT NULL,
                mailbox_id INT UNSIGNED NOT NULL,
                author VARCHAR(64) NULL,
                author_name VARCHAR(120) NULL,
                content TEXT NOT NULL,
                attachments JSON NULL,
                system TINYINT(1) NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                deleted_at TIMESTAMP NULL,
                KEY idx_thread (thread_id, id),
                FULLTEXT KEY ft_content (content),
                CONSTRAINT fk_mm_thread FOREIGN KEY (thread_id) REFERENCES vp_mail_threads(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_mail_templates (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                mailbox_id INT UNSIGNED NOT NULL,
                title VARCHAR(100) NOT NULL,
                content TEXT NOT NULL,
                KEY idx_box (mailbox_id),
                CONSTRAINT fk_mt_box FOREIGN KEY (mailbox_id) REFERENCES vp_mailboxes(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_mail_blocks (
                mailbox_id INT UNSIGNED NOT NULL,
                blocked_id INT UNSIGNED NOT NULL,
                PRIMARY KEY (mailbox_id, blocked_id),
                CONSTRAINT fk_mb_box FOREIGN KEY (mailbox_id) REFERENCES vp_mailboxes(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 7,
        name: 'gesetzbuch',
        up: [
            `CREATE TABLE IF NOT EXISTS vp_law_books (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                slug VARCHAR(40) NOT NULL,
                short VARCHAR(20) NOT NULL,
                title VARCHAR(160) NOT NULL,
                subtitle VARCHAR(255) NULL,
                description TEXT NULL,
                category ENUM('gesetz','verordnung') NOT NULL DEFAULT 'gesetz',
                authority VARCHAR(160) NULL,
                version VARCHAR(60) NULL,
                source VARCHAR(40) NULL,
                sort_order INT NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                deleted_at TIMESTAMP NULL,
                UNIQUE KEY uq_slug (slug)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_laws (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                book_id INT UNSIGNED NOT NULL,
                part VARCHAR(160) NULL,
                chapter VARCHAR(160) NULL,
                num VARCHAR(30) NOT NULL,
                title VARCHAR(255) NOT NULL,
                tags JSON NULL,
                text MEDIUMTEXT NOT NULL,
                penalty TEXT NULL,
                consequences TEXT NULL,
                note TEXT NULL,
                refs JSON NULL,
                sort_order INT NOT NULL DEFAULT 0,
                updated_by VARCHAR(120) NULL,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                deleted_at TIMESTAMP NULL,
                KEY idx_book (book_id, sort_order),
                FULLTEXT KEY ft_law (num, title, text, penalty),
                CONSTRAINT fk_law_book FOREIGN KEY (book_id) REFERENCES vp_law_books(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_penalty_calcs (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                citizen VARCHAR(64) NULL,
                citizen_name VARCHAR(120) NULL,
                document_id INT UNSIGNED NULL,
                faction_id INT UNSIGNED NULL,
                lines_json JSON NOT NULL,
                reduction INT NOT NULL DEFAULT 0,
                jail INT NOT NULL DEFAULT 0,
                fine INT NOT NULL DEFAULT 0,
                points INT NOT NULL DEFAULT 0,
                creator VARCHAR(64) NOT NULL,
                creator_name VARCHAR(120) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_citizen (citizen, created_at),
                KEY idx_faction (faction_id, created_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 8,
        name: 'personal',
        up: [
            `CREATE TABLE IF NOT EXISTS vp_member_props (
                faction_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                absence_from DATE NULL,
                absence_to DATE NULL,
                absence_reason VARCHAR(255) NULL,
                note TEXT NULL,
                name_prefix VARCHAR(30) NULL,
                name_suffix VARCHAR(30) NULL,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                PRIMARY KEY (faction_id, identifier),
                CONSTRAINT fk_mprops_faction FOREIGN KEY (faction_id) REFERENCES vp_factions(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_colleague_labels (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NOT NULL,
                name VARCHAR(50) NOT NULL,
                color VARCHAR(9) NOT NULL DEFAULT '#64748b',
                sort INT NOT NULL DEFAULT 0,
                UNIQUE KEY uq_label (faction_id, name),
                CONSTRAINT fk_clabel_faction FOREIGN KEY (faction_id) REFERENCES vp_factions(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_member_labels (
                label_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                PRIMARY KEY (label_id, identifier),
                KEY idx_identifier (identifier),
                CONSTRAINT fk_mlabel_label FOREIGN KEY (label_id) REFERENCES vp_colleague_labels(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `ALTER TABLE vp_member_history MODIFY kind ENUM('hired','left','promoted','demoted','note','absence','labels','name') NOT NULL`,
            `ALTER TABLE vp_member_history ADD COLUMN IF NOT EXISTS reason VARCHAR(255) NULL, ADD COLUMN IF NOT EXISTS actor_name VARCHAR(120) NULL`,
            `CREATE TABLE IF NOT EXISTS vp_conduct (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                type ENUM('neutral','positive','negative','warning','suspension','note') NOT NULL,
                message TEXT NOT NULL,
                expires_at DATE NULL,
                draft TINYINT(1) NOT NULL DEFAULT 0,
                creator VARCHAR(64) NOT NULL,
                creator_name VARCHAR(120) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                deleted_at TIMESTAMP NULL,
                deleted_by VARCHAR(64) NULL,
                KEY idx_member (faction_id, identifier, created_at),
                CONSTRAINT fk_conduct_faction FOREIGN KEY (faction_id) REFERENCES vp_factions(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            // Bestehende Installationen: automatische Einstellungen aus dem ersten Abgleich als Bestand kennzeichnen (zählen nicht in der Statistik)
            `UPDATE vp_member_history h JOIN (SELECT faction_id, MIN(at) AS first FROM vp_member_history GROUP BY faction_id) f
                ON f.faction_id = h.faction_id AND h.at < DATE_ADD(f.first, INTERVAL 1 MINUTE)
             SET h.text = 'Bestand bei Einrichtung' WHERE h.kind = 'hired' AND h.actor_type = 'automation' AND h.text IS NULL`,
            // Neue Rechte an bestehende Ränge vergeben: wer Personalnotizen hatte, bekommt Labels, Register und MOTD
            `INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) SELECT rank_id, 'staff.labels' FROM vp_rank_permissions WHERE perm = 'staff.notes'`,
            `INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) SELECT rank_id, 'staff.conduct' FROM vp_rank_permissions WHERE perm = 'staff.notes'`,
            `INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) SELECT rank_id, 'staff.motd' FROM vp_rank_permissions WHERE perm = 'staff.notes'`,
        ],
    },
    {
        id: 9,
        name: 'notbetrieb',
        up: [
            // Wer führt die Hintergrundabläufe aus (VantPad-Server oder Notbetrieb im FiveM-Server)
            `CREATE TABLE IF NOT EXISTS vp_runtime (
                name VARCHAR(32) NOT NULL PRIMARY KEY,
                holder VARCHAR(64) NOT NULL,
                heartbeat TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 10,
        name: 'superuser',
        up: [
            // Superuser-Modus je Sitzung (an/aus), optional als andere Fraktion/Rang handeln
            `ALTER TABLE vp_sessions ADD COLUMN IF NOT EXISTS superuser TINYINT(1) NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS su_faction INT UNSIGNED NULL, ADD COLUMN IF NOT EXISTS su_grade INT NULL`,
            // Gruppen aus dem Spiel (ESX-Gruppe, QBCore-Rechte, ACE), zuletzt gesehen
            `ALTER TABLE vp_accounts ADD COLUMN IF NOT EXISTS game_groups JSON NULL`,
            `UPDATE vp_sessions s JOIN vp_accounts a ON a.id = s.account_id SET s.superuser = 1 WHERE a.superadmin = 1`,
            `INSERT IGNORE INTO vp_settings (k, v) VALUES ('superuser_groups', '["pl","tl","projektleitung","teamleitung","superadmin"]')`,
        ],
    },
    {
        id: 11,
        name: 'nummern',
        up: [
            // Lesbare Bürgernummer „Stb-<num>“ je Framework-Kennung (Framework-Tabellen bleiben unverändert)
            `CREATE TABLE IF NOT EXISTS vp_citizen_numbers (
                num INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                identifier VARCHAR(64) NOT NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uq_identifier (identifier)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 12,
        name: 'wiki',
        up: [
            // Wiki je Fraktion: Seitenbaum (parent_id), Markdown-Inhalt, Zugriff ab Rang, öffentlich für alle Fraktionen
            `CREATE TABLE IF NOT EXISTS vp_wiki_pages (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NOT NULL,
                parent_id INT UNSIGNED NULL,
                title VARCHAR(160) NOT NULL,
                description VARCHAR(255) NULL,
                content MEDIUMTEXT NOT NULL,
                public TINYINT(1) NOT NULL DEFAULT 0,
                min_grade INT NULL,
                startpage TINYINT(1) NOT NULL DEFAULT 0,
                draft TINYINT(1) NOT NULL DEFAULT 0,
                sort INT NOT NULL DEFAULT 0,
                creator VARCHAR(64) NOT NULL,
                creator_name VARCHAR(120) NOT NULL,
                updated_by_name VARCHAR(120) NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                deleted_at DATETIME NULL,
                KEY idx_faction (faction_id, deleted_at),
                KEY idx_parent (parent_id),
                CONSTRAINT fk_wiki_faction FOREIGN KEY (faction_id) REFERENCES vp_factions(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_wiki_versions (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                page_id INT UNSIGNED NOT NULL,
                title VARCHAR(160) NOT NULL,
                description VARCHAR(255) NULL,
                content MEDIUMTEXT NOT NULL,
                author VARCHAR(64) NOT NULL,
                author_name VARCHAR(120) NOT NULL,
                note VARCHAR(255) NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_page (page_id, id),
                CONSTRAINT fk_wikiv_page FOREIGN KEY (page_id) REFERENCES vp_wiki_pages(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            // Lesen für alle mit Personalzugriff, Verwalten für die Leitung (Ränge mit Rechteverwaltung)
            `INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) SELECT rank_id, 'wiki.view' FROM vp_rank_permissions WHERE perm = 'staff.view'`,
            `INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) SELECT rank_id, 'wiki.manage' FROM vp_rank_permissions WHERE perm = 'faction.ranks'`,
        ],
    },
    {
        id: 13,
        name: 'qualifikationen',
        up: [
            // Qualifikationen je Fraktion mit Voraussetzungen, Antrag, optionaler Prüfung, Ablauf und Verlauf
            `CREATE TABLE IF NOT EXISTS vp_qualifications (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NOT NULL,
                abbreviation VARCHAR(16) NOT NULL,
                title VARCHAR(120) NOT NULL,
                description VARCHAR(500) NULL,
                content MEDIUMTEXT NULL,
                exam_mode ENUM('none','request','direct') NOT NULL DEFAULT 'none',
                pass_percent TINYINT UNSIGNED NOT NULL DEFAULT 70,
                time_limit_min SMALLINT UNSIGNED NULL,
                valid_days SMALLINT UNSIGNED NULL,
                closed TINYINT(1) NOT NULL DEFAULT 0,
                created_by_name VARCHAR(120) NOT NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                deleted_at DATETIME NULL,
                KEY idx_faction (faction_id, deleted_at),
                CONSTRAINT fk_qual_faction FOREIGN KEY (faction_id) REFERENCES vp_factions(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_qualification_requirements (
                qualification_id INT UNSIGNED NOT NULL,
                required_id INT UNSIGNED NOT NULL,
                PRIMARY KEY (qualification_id, required_id),
                CONSTRAINT fk_qreq_q FOREIGN KEY (qualification_id) REFERENCES vp_qualifications(id) ON DELETE CASCADE,
                CONSTRAINT fk_qreq_r FOREIGN KEY (required_id) REFERENCES vp_qualifications(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_qualification_questions (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                qualification_id INT UNSIGNED NOT NULL,
                sort INT NOT NULL DEFAULT 0,
                type ENUM('single','multi','yesno','text') NOT NULL,
                text TEXT NOT NULL,
                options JSON NULL,
                answer JSON NULL,
                points SMALLINT UNSIGNED NOT NULL DEFAULT 1,
                KEY idx_q (qualification_id, sort),
                CONSTRAINT fk_qq_q FOREIGN KEY (qualification_id) REFERENCES vp_qualifications(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_qualification_requests (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                qualification_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                name VARCHAR(120) NOT NULL,
                comment VARCHAR(500) NULL,
                status ENUM('pending','accepted','denied','completed','cancelled') NOT NULL DEFAULT 'pending',
                decided_by_name VARCHAR(120) NULL,
                decision_comment VARCHAR(500) NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                decided_at DATETIME NULL,
                KEY idx_q (qualification_id, status),
                KEY idx_ident (identifier),
                CONSTRAINT fk_qrq_q FOREIGN KEY (qualification_id) REFERENCES vp_qualifications(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_qualification_attempts (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                qualification_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                name VARCHAR(120) NOT NULL,
                status ENUM('running','grading','passed','failed') NOT NULL DEFAULT 'running',
                answers JSON NULL,
                grading JSON NULL,
                auto_points DECIMAL(7,2) NOT NULL DEFAULT 0,
                manual_points DECIMAL(7,2) NULL,
                max_points DECIMAL(7,2) NOT NULL DEFAULT 0,
                graded_by_name VARCHAR(120) NULL,
                started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                submitted_at DATETIME NULL,
                graded_at DATETIME NULL,
                KEY idx_q (qualification_id, status),
                KEY idx_ident (identifier),
                CONSTRAINT fk_qat_q FOREIGN KEY (qualification_id) REFERENCES vp_qualifications(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_qualification_results (
                qualification_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                name VARCHAR(120) NOT NULL,
                status ENUM('granted','revoked') NOT NULL,
                score DECIMAL(5,1) NULL,
                reason VARCHAR(500) NULL,
                granted_by_name VARCHAR(120) NOT NULL,
                granted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                expires_at DATETIME NULL,
                PRIMARY KEY (qualification_id, identifier),
                KEY idx_ident (identifier),
                CONSTRAINT fk_qres_q FOREIGN KEY (qualification_id) REFERENCES vp_qualifications(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_qualification_activity (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                qualification_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NULL,
                name VARCHAR(120) NULL,
                action VARCHAR(32) NOT NULL,
                actor_name VARCHAR(120) NOT NULL,
                reason VARCHAR(500) NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_q (qualification_id, id),
                KEY idx_ident (identifier),
                CONSTRAINT fk_qact_q FOREIGN KEY (qualification_id) REFERENCES vp_qualifications(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) SELECT rank_id, 'qualifications.view' FROM vp_rank_permissions WHERE perm = 'staff.view'`,
            `INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) SELECT rank_id, 'qualifications.grant' FROM vp_rank_permissions WHERE perm = 'faction.ranks'`,
            `INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) SELECT rank_id, 'qualifications.manage' FROM vp_rank_permissions WHERE perm = 'faction.ranks'`,
        ],
    },
    {
        id: 14,
        name: 'patienten_auftraege',
        up: [
            // Patientenakte: dauerhafte Angaben je Person, Behandlungen, vertrauliche Vermerke je Fraktion
            `CREATE TABLE IF NOT EXISTS vp_patients (
                identifier VARCHAR(64) NOT NULL PRIMARY KEY,
                allergies TEXT NULL,
                conditions TEXT NULL,
                medication TEXT NULL,
                emergency_contact VARCHAR(255) NULL,
                updated_by VARCHAR(120) NULL,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_treatments (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                treated_at DATETIME NOT NULL,
                location VARCHAR(120) NULL,
                postal VARCHAR(10) NULL,
                reason VARCHAR(255) NOT NULL,
                findings TEXT NULL,
                measures TEXT NULL,
                medication TEXT NULL,
                severity ENUM('minor','moderate','severe','critical') NOT NULL DEFAULT 'minor',
                transport ENUM('none','hospital','refused') NOT NULL DEFAULT 'none',
                staff_key VARCHAR(64) NOT NULL,
                staff_name VARCHAR(120) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                deleted_at TIMESTAMP NULL,
                KEY idx_patient (identifier, treated_at),
                KEY idx_faction (faction_id, treated_at),
                CONSTRAINT fk_treat_faction FOREIGN KEY (faction_id) REFERENCES vp_factions(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_patient_notes (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NOT NULL,
                identifier VARCHAR(64) NOT NULL,
                content TEXT NOT NULL,
                author_key VARCHAR(64) NOT NULL,
                author_name VARCHAR(120) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                deleted_at TIMESTAMP NULL,
                KEY idx_patient (faction_id, identifier, created_at),
                CONSTRAINT fk_pnote_faction FOREIGN KEY (faction_id) REFERENCES vp_factions(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            // Aufträge je Fraktion (Werkstatt, Händler, Dienstleister)
            `CREATE TABLE IF NOT EXISTS vp_orders (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                faction_id INT UNSIGNED NOT NULL,
                title VARCHAR(150) NOT NULL,
                description TEXT NULL,
                customer_identifier VARCHAR(64) NULL,
                customer_name VARCHAR(120) NULL,
                plate VARCHAR(16) NULL,
                status ENUM('open','in_progress','done','paid','cancelled') NOT NULL DEFAULT 'open',
                assignee VARCHAR(64) NULL,
                assignee_name VARCHAR(120) NULL,
                due_date DATE NULL,
                total DECIMAL(12,2) NOT NULL DEFAULT 0,
                creator VARCHAR(64) NOT NULL,
                creator_name VARCHAR(120) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                paid_at TIMESTAMP NULL,
                deleted_at TIMESTAMP NULL,
                KEY idx_faction (faction_id, status, updated_at),
                KEY idx_customer (customer_identifier),
                CONSTRAINT fk_order_faction FOREIGN KEY (faction_id) REFERENCES vp_factions(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_order_items (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                order_id INT UNSIGNED NOT NULL,
                label VARCHAR(150) NOT NULL,
                qty DECIMAL(10,2) NOT NULL DEFAULT 1,
                price DECIMAL(12,2) NOT NULL DEFAULT 0,
                sort INT NOT NULL DEFAULT 0,
                KEY idx_order (order_id),
                CONSTRAINT fk_oitem_order FOREIGN KEY (order_id) REFERENCES vp_orders(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS vp_order_activity (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                order_id INT UNSIGNED NOT NULL,
                kind ENUM('created','status','assigned','edited','comment') NOT NULL,
                text TEXT NULL,
                actor VARCHAR(64) NOT NULL,
                actor_name VARCHAR(120) NOT NULL,
                at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_order (order_id, at),
                CONSTRAINT fk_oact_order FOREIGN KEY (order_id) REFERENCES vp_orders(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            // Neue Rechte an bestehende Ränge – nur in Fraktionen mit aktivem Modul
            `INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) SELECT rp.rank_id, x.perm FROM vp_rank_permissions rp
                JOIN vp_ranks r ON r.id = rp.rank_id JOIN vp_factions f ON f.id = r.faction_id
                JOIN (SELECT 'patients.view' AS perm UNION ALL SELECT 'patients.edit') x
                WHERE rp.perm = 'staff.view' AND JSON_CONTAINS(f.modules, '"patients"')`,
            `INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) SELECT rp.rank_id, 'patients.confidential' FROM vp_rank_permissions rp
                JOIN vp_ranks r ON r.id = rp.rank_id JOIN vp_factions f ON f.id = r.faction_id
                WHERE rp.perm = 'faction.ranks' AND JSON_CONTAINS(f.modules, '"patients"')`,
            `INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) SELECT rp.rank_id, x.perm FROM vp_rank_permissions rp
                JOIN vp_ranks r ON r.id = rp.rank_id JOIN vp_factions f ON f.id = r.faction_id
                JOIN (SELECT 'orders.view' AS perm UNION ALL SELECT 'orders.edit') x
                WHERE rp.perm = 'staff.view' AND JSON_CONTAINS(f.modules, '"orders"')`,
            `INSERT IGNORE INTO vp_rank_permissions (rank_id, perm) SELECT rp.rank_id, 'orders.manage' FROM vp_rank_permissions rp
                JOIN vp_ranks r ON r.id = rp.rank_id JOIN vp_factions f ON f.id = r.faction_id
                WHERE rp.perm = 'faction.ranks' AND JSON_CONTAINS(f.modules, '"orders"')`,
        ],
    },
    {
        id: 15,
        name: 'fahrzeugmodelle',
        up: [
            // Zusatzfahrzeuge (Add-ons): Hash -> Modellname/Bezeichnung, im Spiel vom Client ermittelt
            `CREATE TABLE IF NOT EXISTS vp_vehicle_models (
                hash INT UNSIGNED NOT NULL PRIMARY KEY,
                name VARCHAR(64) NULL,
                label VARCHAR(100) NULL,
                manufacturer VARCHAR(100) NULL,
                class_id TINYINT NULL,
                asked_at TIMESTAMP NULL,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 16,
        name: 'notbetrieb_abgleich',
        up: [
            // Kennung dieser Datenbank: Nutzen VantPad-Server und Notbetrieb verschiedene Datenbanken, wird nachgetragen
            `INSERT IGNORE INTO vp_settings (k, v) VALUES ('db_instance', JSON_QUOTE(UUID()))`,
            // Änderungen im Notbetrieb (Tablet-Anfragen), zum Übertragen an den VantPad-Server
            `CREATE TABLE IF NOT EXISTS vp_offline_journal (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                method VARCHAR(8) NULL,
                url VARCHAR(500) NULL,
                body MEDIUMTEXT NULL,
                created_id VARCHAR(64) NULL,
                license VARCHAR(64) NULL,
                identifier VARCHAR(64) NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                status ENUM('pending','shared','sent','failed') NOT NULL DEFAULT 'pending',
                result VARCHAR(500) NULL,
                done_at TIMESTAMP NULL,
                KEY idx_status (status, id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            // Auf dem VantPad-Server: bereits übernommene Einträge (doppeltes Senden ändert nichts)
            `CREATE TABLE IF NOT EXISTS vp_offline_import (
                origin VARCHAR(64) NOT NULL,
                entry_id INT UNSIGNED NOT NULL,
                status VARCHAR(16) NOT NULL,
                result VARCHAR(500) NULL,
                map_from VARCHAR(200) NULL,
                map_to VARCHAR(200) NULL,
                imported_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (origin, entry_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 17,
        name: 'anbindungen',
        up: [
            // Automatischer Abgleich mit der Gesetz-Website: Herkunft jeder Vorschrift und zuletzt übernommener Stand
            `ALTER TABLE vp_laws ADD COLUMN IF NOT EXISTS source_key VARCHAR(80) NULL, ADD COLUMN IF NOT EXISTS source_hash CHAR(64) NULL, ADD KEY IF NOT EXISTS idx_source (source_key)`,
            `ALTER TABLE vp_law_books ADD COLUMN IF NOT EXISTS source_hash CHAR(64) NULL`,
            // Marker aus anderen Scripts (z. B. Sperrzonen) über ihre eigene Kennung aktualisieren und entfernen
            `ALTER TABLE vp_map_markers ADD COLUMN IF NOT EXISTS ext_key VARCHAR(80) NULL, ADD KEY IF NOT EXISTS idx_ext (ext_key)`,
            `INSERT IGNORE INTO vp_settings (k, v) VALUES ('law_sync', JSON_OBJECT('enabled', TRUE, 'url', 'https://bundesgericht-vantage.pages.dev/data/laws.js', 'intervalHours', 6))`,
        ],
    },
    {
        id: 18,
        name: 'dienstnummern',
        up: [
            // Dienstnummer je Mitarbeiter, in der Fraktion eindeutig (wird beim Einstellen festgelegt)
            `ALTER TABLE vp_members ADD COLUMN IF NOT EXISTS service_no VARCHAR(20) NULL, ADD UNIQUE KEY IF NOT EXISTS uq_service_no (faction_id, service_no)`,
            // Orte auf der Livemap: Art (Ort, Treffpunkt, Gefahr …) für Symbol und Filter
            `ALTER TABLE vp_map_markers ADD COLUMN IF NOT EXISTS category VARCHAR(20) NULL`,
        ],
    },
    {
        id: 19,
        name: 'konten',
        up: [
            // Registrierungs- und Passwort-Tokens aus dem Spiel (/vantpad), nur als Hash, einmal verwendbar
            `CREATE TABLE IF NOT EXISTS vp_account_tokens (
                token_hash CHAR(64) NOT NULL PRIMARY KEY,
                account_id INT UNSIGNED NOT NULL,
                kind ENUM('register','reset') NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                expires_at TIMESTAMP NOT NULL,
                KEY idx_account (account_id, kind),
                CONSTRAINT fk_acctoken_account FOREIGN KEY (account_id) REFERENCES vp_accounts(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 20,
        name: 'bilder',
        up: [
            // Bilder in Dokumenten, Vorlagen und Wiki. Schlüssel = Hash des Inhalts (gleiches Bild nur einmal gespeichert)
            `CREATE TABLE IF NOT EXISTS vp_uploads (
                upload_key CHAR(32) NOT NULL PRIMARY KEY,
                mime VARCHAR(40) NOT NULL,
                size INT UNSIGNED NOT NULL,
                data MEDIUMBLOB NOT NULL,
                account_id INT UNSIGNED NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_account (account_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: 21,
        name: 'emd_einheiten',
        up: [
            // Von Emergency Dispatch gemeldete Fahrzeuge (je Job und Funkrufname) mit eigener Darstellung in VantPad
            `CREATE TABLE IF NOT EXISTS vp_emd_units (
                job VARCHAR(50) NOT NULL,
                callsign VARCHAR(80) NOT NULL,
                vehicle_type VARCHAR(40) NULL,
                department VARCHAR(80) NULL,
                icon VARCHAR(20) NULL,
                color CHAR(7) NULL,
                label VARCHAR(80) NULL,
                hidden TINYINT(1) NOT NULL DEFAULT 0,
                last_seen TIMESTAMP NULL,
                PRIMARY KEY (job, callsign)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            // Fahrzeugtypen (Export vehtypes bzw. aus den Fahrzeugen) mit Standard-Symbol und -Farbe
            `CREATE TABLE IF NOT EXISTS vp_emd_types (
                job VARCHAR(50) NOT NULL,
                vehicle_type VARCHAR(40) NOT NULL,
                icon VARCHAR(20) NULL,
                color CHAR(7) NULL,
                PRIMARY KEY (job, vehicle_type)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
];

function checksum(m: Migration): string {
    return createHash('sha256').update(m.up.join('\n')).digest('hex');
}

export interface MigrationReport {
    applied: string[];
    skipped: string[];
    existingTables: string[];
}

export async function runMigrations(pool: Pool, log: (msg: string) => void = () => {}): Promise<MigrationReport> {
    await pool.query(`CREATE TABLE IF NOT EXISTS vp_migrations (
        id INT UNSIGNED NOT NULL PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        checksum CHAR(64) NOT NULL,
        applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    const [tables] = await pool.query<Row[]>(
        "SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'vp\\_%'",
    );
    const existingTables = tables.map((r) => String(r.t));

    const [done] = await pool.query<Row[]>('SELECT id, name, checksum FROM vp_migrations');
    const doneById = new Map(done.map((r) => [Number(r.id), String(r.checksum)]));

    const report: MigrationReport = { applied: [], skipped: [], existingTables };
    for (const m of migrations) {
        const sum = checksum(m);
        const prev = doneById.get(m.id);
        if (prev) {
            if (prev !== sum) {
                throw new Error(`Migration ${m.id} (${m.name}) wurde nach dem Anwenden verändert. Bitte eine neue Migration anlegen.`);
            }
            report.skipped.push(m.name);
            continue;
        }
        log(`Migration ${m.id}: ${m.name}`);
        for (const stmt of m.up) {
            await pool.query(stmt);
        }
        await pool.query('INSERT INTO vp_migrations (id, name, checksum) VALUES (?, ?, ?)', [m.id, m.name, sum]);
        report.applied.push(m.name);
    }
    return report;
}
