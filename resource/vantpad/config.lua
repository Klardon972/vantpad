-- VantPad-Konfiguration
--
-- Pflicht sind nur zwei Zeilen in der server.cfg (zeigt der Einrichtungsassistent an):
--   set vantpad_url "https://vantpad.dein-server.de"
--   set vantpad_token "…"
--
-- Alles andere erkennt die Resource selbst (Framework, Jobs, Ränge, Datenbank).
-- Die Werte hier sind nur Feineinstellungen.

Config = {}

-- Taste für das Tablet (Spieler können sie in den GTA-Einstellungen ändern)
Config.TabletKey = 'F5'
Config.TabletCommand = 'vantpad'

-- Framework erzwingen: 'auto', 'esx', 'qbcore' oder 'standalone'
Config.Framework = 'auto'

-- Positionen alle X ms an VantPad senden (nur Spieler in Fraktionen mit Livemap)
Config.SyncInterval = 3000

-- Nur diese Jobs auf der Livemap zeigen. Leer = alle Fraktionen, die in VantPad die Livemap aktiviert haben.
Config.TrackedJobs = {}

-- Spieler ohne dieses Item werden auf der Karte als "verdeckt" gemeldet (z. B. 'radio'). nil = aus.
Config.TrackingItem = nil

-- Panikknopf (Einsatz "Verstärkung benötigt" an der eigenen Position). nil = aus.
Config.PanicCommand = 'panik'
Config.PanicKey = nil -- z. B. 'F10'; Spieler können die Taste in den GTA-Einstellungen ändern

-- Notruf für Spieler: /notruf police Text. nil = aus.
Config.EmergencyCommand = 'notruf'
Config.EmergencyJobs = { 'police', 'ambulance' }

-- Standalone: Wenn kein Framework läuft, kommen Jobs aus dieser Liste.
-- Ränge: { grade = 0, name = 'recruit', label = 'Anwärter' }
Config.StandaloneJobs = {
    -- police = { label = 'Polizei', grades = { { grade = 0, name = 'recruit', label = 'Anwärter' }, { grade = 1, name = 'officer', label = 'Beamter' } } },
}

-- Debug-Ausgaben in der Konsole
Config.Debug = false
