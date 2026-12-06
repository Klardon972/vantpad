# VantPad – FiveM-Resource

Ordner `vantpad` nach `resources/` kopieren und in der `server.cfg` eintragen:

```
set vantpad_url "https://vp.vantrp.de"
set vantpad_token "<Server-Token aus der VantPad-Einrichtung>"
ensure vantpad
```

## Befehle im Spiel

- **F5** oder `/tablet`: Tablet öffnen (Taste in den GTA-Einstellungen änderbar, Befehl `Config.TabletCommand`)
- `/vantpad`: Konto. Ohne Konto erscheint ein Registrierungstoken (30 Minuten gültig, einmal verwendbar), mit Konto der
  Benutzername zum Kopieren und „Passwort vergessen“ für einen Token zum Zurücksetzen (Befehl `Config.AccountCommand`)
- Im Browser: „Registrieren“ (Token, Benutzername, Passwort) bzw. „Passwort vergessen“ (Token, neues Passwort zweimal).
  Das Konto gilt für alle Charaktere; mit mehreren Charakteren wählt man nach der Anmeldung aus, Rechte richten sich nach dessen Job und Rang.

## Notbetrieb

Ist der VantPad-Server nicht erreichbar (3 Versuche im Abstand von 10 s), startet die Resource VantPad selbst im
FiveM-Server (`server/fallback.js`, Node 22). Sie nutzt dieselbe Datenbank wie der VantPad-Server
(`mysql_connection_string` aus der `server.cfg`, wie bei oxmysql). Das Tablet funktioniert dann weiter, aber **nur im
Spiel** – die Webseite ist in dieser Zeit nicht erreichbar. Oben im Tablet steht ein Hinweis „Notbetrieb“.

Alle 30 s prüft die Resource, ob der VantPad-Server wieder antwortet, und schaltet dann automatisch zurück.
Offene Tablets melden sich bei jedem Wechsel neu an. Daten gehen nicht verloren, weil beide dieselbe Datenbank nutzen.

Voraussetzungen:
- VantPad wurde mindestens einmal über den Einrichtungsassistenten eingerichtet.
- Der FiveM-Server erreicht die Datenbank (gleiche wie für oxmysql).

Abschalten: in `config.lua` `Config.Fallback = false`. Status in der Serverkonsole: `vantpad_status`.

## Für Entwickler

`server/fallback.js`, `server/data/` und `web/` werden gebaut, nicht von Hand bearbeitet:

```
cd web && npm run build && cd .. && node scripts/build-resource.mjs
```
