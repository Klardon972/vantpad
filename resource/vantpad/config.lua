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
Config.TabletCommand = 'tablet'
-- Konto: zeigt den Benutzernamen bzw. einen Registrierungstoken, dort auch „Passwort vergessen“
Config.AccountCommand = 'vantpad'
-- Spielfigur hält beim Öffnen ein Tablet in der Hand (Animation + Prop)
Config.TabletProp = true
-- Oberfläche nach dem Spawn still vorladen (erstes Öffnen ohne Ladezeit). false = erst beim Öffnen laden.
Config.Preload = true
Config.PreloadDelay = 20000 -- ms nach dem Verbinden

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

-- Superuser-Modus: Welche Gruppen ihn nutzen duerfen, stellst du in VantPad unter Fraktionen > Superuser ein
-- (Standard: pl, tl, projektleitung, teamleitung, superadmin). Die Resource meldet dazu die Framework-Gruppe
-- (ESX: xPlayer.getGroup(), QBCore: Rechte) und diese ACE-Gruppen (add_principal identifier.license:xxx group.pl):
Config.SuperuserAce = { 'pl', 'tl', 'projektleitung', 'teamleitung', 'superadmin', 'admin' }

-- Notbetrieb: Ist der VantPad-Server nicht erreichbar, laeuft VantPad im FiveM-Server weiter (nur im Spiel nutzbar).
-- Nutzt dieselbe Datenbank (mysql_connection_string). Schaltet automatisch zurueck, sobald der Server wieder antwortet.
Config.Fallback = true
-- Nach so vielen fehlgeschlagenen Verbindungsversuchen (alle 10 s) umschalten
Config.FallbackAfter = 3

-- ------------------------------------------------------------------ Anbindungen an andere Scripts
-- Handy (lb-phone): Klick auf eine Telefonnummer im Tablet öffnet das Handy und ruft an. false = aus.
Config.Phone = 'lb-phone'

-- Emergency Dispatch (LoveRP): Name der Resource. Besetzte Fahrzeuge (Funkrufname, Status, Funkkanal, Einsatz)
-- erscheinen auf der Livemap und bei den Einheiten. false = aus.
Config.EmergencyDispatch = 'emergencydispatch'
-- Notrufe aus /notruf zusätzlich als Notruf in Emergency Dispatch anlegen (nur diese Jobs; leer = alle)
Config.EmergencyDispatchForward = false
Config.EmergencyDispatchJobs = { 'ambulance', 'fire' }

-- Sperrzonen-Script (kl_ld-sperrzonen): Zonen auf der Livemap zeigen. false = aus.
Config.Sperrzonen = true

-- Radar/Geschwindigkeitsmesser: Diese Jobs bekommen die Fahndungsliste nach Kennzeichen.
-- Abfrage im Client: exports.vantpad:wantedPlate(kennzeichen) -> nil oder { reason, kind = 'vehicle'|'person', name }
-- Zusätzlich löst die Resource das Client-Ereignis 'vantpad:radarHit' aus, wenn ein anderes Script
-- TriggerEvent('vantpad:radarCheck', kennzeichen) aufruft und das Kennzeichen gesucht wird.
Config.RadarJobs = { 'police', 'bundeswehr' }
Config.RadarRefresh = 30000 -- ms

-- Debug-Ausgaben in der Konsole
Config.Debug = false
