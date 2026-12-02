---
typ: spezifikation
datum: 2026-12-02
tags: [vantpad, fivenet, funktionsumfang, referenz]
---

# FiveNet – Funktionsspezifikation (Referenz für VantPad)

Zweck: Vollständige Liste aller Funktionen von FiveNet, damit VantPad mindestens denselben Umfang erreicht. Gliederung nach Modul, je Funktion: Datenfelder, Berechtigung/Attribute (Namen exakt aus den protos), UI-Ablauf.

## Quellen

- Offizielle Doku (fivenet.app, Quelle der Seiten: Repo `fivenet-app/fivenet-app.github.io`, `content/de` + `content/en`): User-Guides (Bürger, Fahrzeuge, Dokumente, Vorlagen, Jobs, Kalender, Livemap, Einsatzzentrale, Mailer, Einstellungen, i18n), Getting-Started (Features, Post-Install, Config-Referenz, FiveM-Plugin), Design-Dokumente (Dispatch Center, Qualifications, Employee Management, Data Separation, Player Tracker), Development (User Activity).
- Lokaler Code `Documents/VantPad-ref/fivenet`: `proto/services/*/*.proto` (RPCs + Rechte), `proto/resources/**` (Datenfelder/Enums), `app/pages`, `app/components` (UI), `i18n/locales/de.json` (deutsche Bezeichnungen), Cron-Registrierungen in `services/`/`pkg/`.
- Plugin-README `Downloads/fivenet/README.md` (v1.3.0) für Events/Exports.

Hinweis: Die deutschen User-Guides sind sehr knapp (je 400–1.100 Zeichen, nur Stichpunkte). Die englischen sind inhaltlich identisch. Die Details hier stammen deshalb größtenteils aus dem Quellcode. Stellen, an denen Doku und Code abweichen oder etwas unklar ist, sind mit **(unklar)** markiert.

## Legende Berechtigungen

- `Service.Methode`: Jede RPC hat ein eigenes Recht, außer es ist anders angegeben. „→ X“ heißt: Die RPC wird über das Recht X geprüft.
- `Any`: Jeder eingeloggte Benutzer mit Charakter darf die RPC aufrufen. Der Zugriff auf einzelne Objekte wird über deren Zugriffsliste geregelt.
- Attribute (Typen aus `AttributeType`): `STRING_LIST` (feste Werte), `JOB_LIST`, `JOB_GRADE_LIST` (Job→Mindestrang, optional fein je Rang), `PROPERTY_LIST` (erlaubte Eigenschaftsschlüssel).
- Typisches Access-Attribut `Access` = `Own | Lower_Rank | Same_Rank | Any`, bezogen auf Ersteller-Job/Rang. Laut Kommentar in `livemap.proto`: Own = Ersteller, Lower_Rank = höhere Ränge dürfen, Same_Rank = gleicher oder höherer Rang, Any = jeder im Job des Erstellers.
- Objekt-Zugriffslisten (`resources.access.Access`): je Objekt Einträge für `jobs` (job + minimum_grade + access), `users` (user_id + access), teilweise `qualifications` (qualification_id + access). Optional `required`/`required_access`.

## Inhalt

1. Basis: Konten, Login, Charakterwahl, Übersicht, Zwischenablage, Schnellwerkzeuge
2. Bürger
3. Fahrzeuge
4. Dokumente (Vorlagen, Kategorien, Genehmigungen, Stempel, Anfragen, Referenzen/Verknüpfungen, Kommentare, Zugriff, Pins, Erinnerungen, Statistik, Kollaboration)
5. Jobs/Personal (Übersicht/MOTD, Kollegen, Aktivität, Labels, Abwesenheit/Eigenverwaltung, Stempeluhr, Führungsregister, Gruppen, Statistik, Job-Assets)
6. Leitstelle/Einsatzzentrale (Einstellungen, Disponenten, Einsätze, Einheiten, Status, Heatmap, Seitenleiste)
7. Livemap (Spieler, Marker, Layer)
8. Kalender
9. Mailer
10. Qualifikationen und Prüfungen
11. Wiki
12. Gesetzbücher und Strafenrechner
13. Benachrichtigungen
14. Benutzereinstellungen
15. Einstellungen/Admin (Job-Eigenschaften, Rollen, Rechte, Attribute, Begrenzer, Eigenschaftsdefinitionen, Audit, Cron, Discord, Konten, App-Konfiguration, Dateispeicher, Systemstatus)
16. Sprachen (i18n)
17. FiveM-Plugin, Sync-API, Events
18. Anhang: auffällige Lücken

---

## 1. Basis: Konten, Login, Charakterwahl, Übersicht

**AuthService** (`auth.proto`, ohne Rechteprüfung außer bei den genannten Methoden)
- **Login** (`username`, Passwort): Benutzername/Passwort-Anmeldung. Zusätzlich Social Login über OAuth2-Provider (Config `oauth2.providers`: name, label, icon, type `discord`/`generic`, Endpoints, Feld-Mapping id/username/avatar).
- **CreateAccount** (`reg_token`): Registrierung mit einem 6-stelligen Registrierungstoken. Den Token erhält man im Spiel (Sync-RPC `RegisterAccount`) oder beim ersten Admin über einen manuellen DB-Eintrag in `fivenet_accounts` (enabled, license, reg_token, groups).
- **ForgotPassword** (`reg_token`), **ChangePassword** (`current_password`, `new_password`), **ChangeUsername**.
- **GetCharacters / ChooseCharacter** (`char_id`, `restore_superuser`, `superuser_job`): Nach dem Login Charakterauswahl (`/auth/character-selector`). App-Config `auth.last_char_lock` = „Spieler können nur auf den zuletzt verwendeten Charakter zugreifen“.
- **SelectSessionJob / RefreshSessionJob**: Zweitjob des Charakters (vom Server synchronisiert) als aktiven Job dieser Browser-Sitzung wählen. Ohne Rechteprüfung, nur eigene Jobs.
- **SetSuperuserMode** (`superuser`, `job`): Superuser-Modus umschalten. Wer darf, bestimmen `auth.jobAdminGroups/Users` und `configAdminGroups/Users`. Beim Umschalten kann ein Job gewählt werden.
- **ImpersonateJob** (`job_grade`) → Recht `SettingsService.UpdateRolePerms`: Einen anderen Rang des eigenen Jobs simulieren, um Rollen zu testen.
- **GetAccountInfo / RefreshAccountSession / DeleteSocialLogin** (`provider`): Kontoinfo-Seite (`/auth/account-info`, Tabs Info, OAuth2-Verbindungen, Debug).
- Datenfelder `Account`: id, enabled, username, license, groups[], last_char, oauth2_accounts (provider, external_id, username, avatar). `UserInfo`: account_id, user_id, job, job_grade, groups, can_be_superuser, superuser, can_be_config_admin, original_job.

**Übersicht / Startseite**
- `/overview`: Schnellzugriffsliste (`QuickAccessList`), konfigurierbar in den Benutzereinstellungen („OverviewQuickAccessSettings“).
- Öffentliche Statistikseite `/stats` (**StatsService.GetPublicStats**, ohne Login). Ein-/ausschaltbar über App-Config `website.stats_page`.
- Banner-Nachricht (App-Config `system.banner_message`: title, icon, color, expires_at), z. B. für Wartungen.
- Seiten Impressum/Datenschutz (Links in App-Config `website.links`), Lizenzen/About, Diagnose (`/diagnostics`), Debug.
- Hilfe-Tour (`HelpGuideTour`) und Hinweisboxen (`HintsBox`/`SingleHint`). Den genauen Inhalt der Tour habe ich nicht geprüft **(unklar)**.

**Zwischenablage (Clipboard)**
- Bürger, Fahrzeuge und Dokumente lassen sich per „Zur Zwischenablage hinzufügen“ sammeln, maximal `CLIPBOARD_MAX_ITEMS = 12` Einträge.
- Die Zwischenablage liefert die Daten für Dokumentvorlagen (`.Users`, `.Vehicles`, `.Documents`) und wird im Modal „Deine Zwischenablagen Inhalte“ verwaltet (leeren, einzeln entfernen).

**Schnellwerkzeuge (Quick Buttons)**
- **Strafenrechner** (`penaltycalculator`): Gesetze auswählen, Anzahl, Reduktion. Er summiert Bußgeld, Haftzeit und StVO-Punkte (`PenaltyCalculatorTotal`). Ob er verfügbar ist, steuert die Job-Eigenschaft `quick_buttons.penalty_calculator`. Globale Konfiguration in App-Config `quick_buttons.penalty_calculator` (max_count, detention_time_unit singular/plural, max_leeway, warn_settings: enabled, fine, detention_time, stvo_points, warn_message). Das Ergebnis kann in Dokumente übernommen werden (`DocumentData.penalty_calculator`).
- **Taschenrechner** (`MathCalculator`) und **Notizblock** (`Notepad`) als Schubladen (Drawer).

**Autovervollständigung (CompletorService)**
- **CompleteCitizens** (`search`, `current_job`, `on_duty`, `user_ids`) → `Any`.
- **CompleteJobs** (`search`, `exact_match`, `current_job`) → `Any`.
- **CompleteDocumentCategories** → `CategoriesService.ListCategories`.
- **ListLawBooks** → `Any`.
- Wird in allen Auswahlfeldern genutzt (Personen-, Job-, Kategorieauswahl).

**Tastenkürzel (aus Code)**
- Global: `b` öffnet die Benachrichtigungen.
- Bürgerprofil: `c-w` (Fahndung), `c-j` (Job setzen).
- Dokumentansicht: `d-t`.
- Leitstellen-Seitenleiste: `m-d` (Einsätze annehmen), `m-h` (Wegpunkt zur Heim-PLZ), `c-u`/`s-u` (Einheitenstatus), `c-d`/`s-d` (Einsatzstatus).
- Disponent: `c-q` (an-/abmelden).
- Kalender: `e`, `d`, `o`, `s`.
- Mailer: Pfeiltasten.
- Benachrichtigungen: `shift_r`.

**Bedienschwächen in FiveNet**
- Der erste Admin-Account muss manuell per SQL in `fivenet_accounts` angelegt werden (Doku „Complete Initial Setup“).
- Registrierung nur per 6-stelligem Token aus dem Spiel. Danach muss man zusätzlich in den Superuser-Modus wechseln, um `/settings/settings` zu erreichen.
- Doku-Hinweis: „Einige Screenshots entsprechen möglicherweise nicht exakt der aktuellen FiveNet-Oberfläche.“

---

## 2. Bürger

Doku: Suche nach Name, Geburtsdatum, Telefonnummer, Verkehrssünderpunkten und offenen Bußgeldern. Das Profil zeigt persönliche Infos, Adresse, Telefon, Lizenzen (Führerschein/Waffenschein), Fahrzeugbesitz, offene Bußgelder und die Blutgruppe (für Sanitäter). Verwaltbar sind Fahndungsstatus, Punkte, Fahndungsfoto, Labels (z. B. `Gefährlich`, `Gewalttätig`) und benutzerdefinierte Eigenschaften. Verknüpfte Dokumente (Fallakten) lassen sich öffnen.

Hinweis: Eine „Adresse“ nennt nur die Doku. In `User`/`UserProps` gibt es kein Adressfeld **(unklar, eventuell als benutzerdefinierte Eigenschaft gedacht)**.

**Datenmodell**
- `User`: user_id, identifier, job/job_label, job_grade/job_grade_label, jobs[] (`UserJob`: job, grade, is_primary), firstname, lastname, dateofbirth, sex, height, phone_number, phone_numbers[] (`PhoneNumber`: number, is_primary), visum, playtime, props, licenses[] (type, label), profile_picture, properties.
- `UserProps`: wanted, wanted_at, wanted_till, job_name/job_grade_number (manuell gesetzter Job), traffic_infraction_points (+ updated_at), open_fines, blood_type, mugshot (Datei), labels, email, properties.
- **Systemeigenschaften** (Scope `PROPERTY_SCOPE_USER`, Gruppen personal/contact/status/labels/licenses):
  - Basisdaten: `user.dateofbirth`, `user.sex`, `user.height`, `user.phone_number`, `user.visum`, `user.licenses`.
  - `user.wanted`: Bool mit Ablauf, `PROPERTY_EXPIRY_ACTION_CLEAR_VALUE`, Badge im Profil.
  - `user.job`: Badge im Profil.
  - Status: `user.traffic_infraction_points`, `user.open_fines` (Geld).
  - Sonstiges: `user.blood_type`, `user.mugshot`, `user.files`, `user.labels`, `user.email`.
  - Zusätzlich frei definierbare Eigenschaften (siehe 15.6).

**Funktionen**
- **Bürgerliste/Suche** – `CitizensService.ListCitizens`, Attribut `Properties` (PROPERTY_LIST: welche Eigenschaften sichtbar/filterbar sind).
  - Filter: search (Name, max. 64 Zeichen), wanted, phone_number, traffic_infraction_points, dateofbirth, open_fines, min_height/max_height (cm), bis zu 8 `property_filters` (key, Operation EQUALS/NOT_EQUALS/GREATER_THAN/…/CONTAINS, value). Sortierung und Paginierung.
  - UI: `/citizens` mit Tabelle (Name, Job, Geschlecht, Geburtsdatum, Größe, Telefon, Punkte, Bußgeld …). Ein Klick auf eine Zeile öffnet das Profil, ein Button legt den Bürger in die Zwischenablage.
- **Profil anzeigen** – `GetUser` (`user_id`, `info_only`), Attribut `Jobs` (JOB_GRADE_LIST: für welche Jobs/Ränge Profile sichtbar sind).
  - UI: `/citizens/[id]` mit Tabs Profil, Fahrzeuge, Dokumente, Dateien, Aktivität. Kopfzeile mit Badges (Fahndung, Job).
  - Aktionsleiste: Profil-Link kopieren, neues Dokument erstellen, zur Kollegen-Info, Fahndung setzen/zurückziehen, Job setzen, Fahndungsfoto setzen, Punkte setzen.
- **Eigenschaften setzen** – `SetUserProps` (`props`, `reason` Pflicht, `property_mutations`), Attribut `Properties` (PROPERTY_LIST: welche Eigenschaftsschlüssel geändert werden dürfen).
  - `PropertyMutation`: set_value, clear_value, integer_math (ADD/SUBTRACT, z. B. Punkte hinzufügen), state (expires_at/clear_expiry), reason/clear_reason.
  - UI-Drawer: `SetWantedDrawer`, `SetTrafficPointsDrawer`, `SetJobDrawer`, `SetMugshotDrawer`, `SetLabels`. Jede Änderung verlangt eine Begründung.
  - App-Config `game.max_wanted_duration_user(_enabled)` legt eine maximale Fahndungsdauer fest. Cron `citizens.user_props.max_wanted_duration` setzt die Fahndung danach automatisch zurück.
- **Fahndungsfoto hochladen/löschen** – `UploadMugshot` / `DeleteMugshot` → `SetUserProps`.
- **Avatar (eigenes Profilbild) hochladen/löschen** – `UploadAvatar` / `DeleteAvatar` → `Any`.
- **Bürgerakten-Dateien** – `ListCitizenFiles` → `ListCitizens`; `UploadCitizenFile` → `SetUserProps`; `DeleteCitizenFile` (eigenes Recht, laut Kommentar zusätzlich `SetUserProps` mit Eigenschaft `user.files` nötig). UI: Tab „Dateien“.
- **Aktivitätsverlauf** – `ListUserActivity` (Filter: types, from/to, property_keys), Attribut `Fields` (STRING_LIST: `SourceUser` = Auslöser sichtbar, `Own` = eigenen Verlauf sehen).
  - Typen `UserActivityType`: NAME, LICENSES, WANTED, TRAFFIC_INFRACTION_POINTS, MUGSHOT, LABELS, JOB, DOCUMENT (Dokument-Verknüpfung), JAIL (Sekunden, admin, location), FINE (amount, removed), FILE, PROPERTY (key, old/new, Ablauf, Ursache MANUAL/EXPIRED).
- **Verknüpfte Dokumente** – `DocumentsService.ListUserDocuments` (Filter relations MENTIONED/TARGETS/CAUSED, closed, include_created). UI: Tab „Dokumente“.
- **Fahrzeuge des Bürgers** – Tab „Fahrzeuge“ (nutzt `VehiclesService.ListVehicles` mit `user_ids`).

**Bürger-Labels (LabelsService, `labels.proto`)**
- **ListLabels / GetLabel** → `CitizensService.GetUser`. Filter: search, min_access, own_job_only.
- **CreateOrUpdateLabel**, **DeleteLabel**, **ReorderLabels** (→ CreateOrUpdateLabel).
- Felder `Label`: id, job (optional = global), sort_order, name (max. 48), color, icon, settings (requires_expiration, min_duration, max_duration), access (Zugriffsstufen BLOCKED/VIEW/GIVE/REMOVE), expires_at.
- Labels können ablaufen. Cron `citizens.user_props.expire_labels` entfernt abgelaufene Labels.
- UI: `/citizens/labels` mit Liste, Drawer zum Anlegen/Bearbeiten und Drawer „Konfigurieren“ für Ablauf und Mindest-/Höchstdauer.

**Bedienschwächen in FiveNet**
- Jede Eigenschaftsänderung läuft über einen eigenen Drawer und verlangt eine Begründung, also mehrere Klicks pro Änderung (Code: `info/props/*Drawer.vue`). Eine Sammelbearbeitung gibt es nicht.
- „Adresse“ steht in der Doku, im Datenmodell aber nicht.

---

## 3. Fahrzeuge

Doku: Suche nach Kennzeichen, Modell („falls verfügbar“) und Besitzer.

**Datenmodell**
- `Vehicle`: plate, model, type, owner_id/owner_identifier/owner, job/job_label (Dienstfahrzeug), props, properties.
- `VehicleProps`: wanted, wanted_reason, wanted_at, wanted_till, properties.
- Systemeigenschaften `vehicle.wanted` und `vehicle.files`, plus benutzerdefinierte Eigenschaften (Scope `PROPERTY_SCOPE_VEHICLE`).

**Funktionen**
- **Fahrzeugliste/Suche** – `VehiclesService.ListVehicles`, Attribut `Properties` (PROPERTY_LIST). Filter: license_plate, model, user_ids (Besitzer), job, wanted, property_filters. UI: `/vehicles`, Tabelle. Ein Klick öffnet `VehicleInfoSlideover`, ein Button legt das Fahrzeug in die Zwischenablage.
- **Fahrzeugeigenschaften/Fahndung setzen** – `SetVehicleProps` (props, `reason` Pflicht, property_mutations), Attribut `Properties`. UI: `SetWantedDrawer`. Maximale Fahndungsdauer über App-Config `game.max_wanted_duration_vehicle`, automatisches Zurücksetzen per Cron `vehicles.props.max_wanted_duration`. Abgelaufene Eigenschaften entfernt Cron `vehicles.props.expire_custom_properties`.
- **Aktivität** – `ListVehicleActivity` (types WANTED/FILE/PROPERTY, from/to, property_keys), Attribut `Fields` (`Creator`, `Own`).
- **Fahrzeugdateien** – `ListVehicleFiles` → `ListVehicles`; `UploadVehicleFile` → `SetVehicleProps`; `DeleteVehicleFile` (eigenes Recht + `SetVehicleProps` mit `vehicle.files`, `reason` Pflicht).

**Bedienschwächen in FiveNet**
- Laut Doku nur eine „schnelle Fahrzeugsuche“. Fahndung und Dateien finden sich nur im Slideover und werden in der Doku nicht beschrieben.

---

## 4. Dokumente

Doku: Suchen und Filtern (Name, Kategorie, Status), Aktivität/Änderungshistorie, Erstellen/Bearbeiten/Löschen, Kommentare, Vorlagen mit Anforderungen (Bürger, Fahrzeuge, Dokumente), Kategorien, Verknüpfung mit Bürgern, Referenzen auf andere Dokumente. Laut Feature-Seite außerdem „Zugriffsverwaltung nach Jobrängen und Bürgern mit mehreren Zugriffsebenen“.

### 4.1 Datenmodell
- `Document`: id, created/updated/deleted_at, category, title, word_count, first_heading, content_type (HTML / TIPTAP_JSON), content, data (penalty_calculator), creator/creator_job, meta, template_id, pin, workflow_state, workflow_user, files[].
- `DocumentMeta`: closed, draft, public, state (frei wählbarer Statustext), approved, ap_* (Zähler für Genehmigungen), comment_count.
- Zugriffsstufen `documents.AccessLevel`: BLOCKED (Blockiert), VIEW (Ansehen), COMMENT (Kommentieren), STATUS (Status), ACCESS (Zugriffsmanagement), EDIT (Editieren).
- Aktivitätstypen `DocActivityType`:
  - Erstellen/Status: CREATED, STATUS_OPEN/CLOSED, UPDATED (mit Diff von Titel, Inhalt, Status und Dateien).
  - Struktur: RELATIONS_UPDATED, REFERENCES_UPDATED, ACCESS_UPDATED (Diff), OWNER_CHANGED, DELETED, DRAFT_TOGGLED.
  - Kommentare: COMMENT_ADDED/UPDATED/DELETED/RESTORED.
  - Anfragen: REQUESTED_ACCESS/CLOSURE/OPENING/UPDATE/OWNER_CHANGE/DELETION/APPROVAL.
  - Genehmigungen: APPROVAL_ASSIGNED/APPROVED/REJECTED/REVOKED/REMOVED.

### 4.2 Dokumente (DocumentsService)
- **Liste/Suche** – `ListDocuments`. Filter: search, category_ids, creator_ids, from/to, closed (alle/offen/geschlossen), document_ids, only_drafts (alle/nur veröffentlicht/nur Entwürfe). UI: `/documents` mit angehefteter Liste (`PinnedList`) und Dokumentenliste (Darstellung ein- oder zweispaltig je nach Benutzereinstellung).
- **Ansehen** – `GetDocument` → `ListDocuments`. UI: `/documents/[id]` mit Kopf (Kategorie, Status, Ersteller, Daten) und Tabs Verknüpfungen, Referenzen, Zugriff, Kommentare, Aktivität.
  - Aktionen: Bearbeiten, Anheften (persönlich/Job), Anfragen, Genehmigen, Erinnerung (1 Tag, 1 Woche, 1 Monat, individuell), Besitz übernehmen, Schließen/Öffnen, Löschen/Wiederherstellen, In Zwischenablage.
- **Erstellen** – `CreateDocument` → `UpdateDocument`. Parameter: content_type, template_id, template_selection (user_ids, document_ids, plates). UI: über `TemplateDrawer` in zwei Schritten: Vorlage wählen, dann geforderte Einträge aus der Zwischenablage wählen. Danach öffnet sich der Editor.
- **Bearbeiten** – `UpdateDocument`, Attribut `Access` (`Own, Lower_Rank, Same_Rank, Any`). Felder: category_id, title, content, data, meta (closed, draft, public, state), access, files. UI: `/documents/[id]/edit` mit Rich-Text-Editor (Tiptap, „fabriceditor“), Kategorie, Status, Entwurf/Öffentlich, Zugriffstabelle, Dateien.
- **Löschen/Wiederherstellen** – `DeleteDocument`, Attribut `Access`.
- **Schließen/Öffnen** – `ToggleDocument` (closed), Attribut `Access`.
- **Besitzer ändern / Besitz übernehmen** – `ChangeDocumentOwner` (new_user_id), Attribut `Access`.
- **Datei-Upload** – `UploadFile` → `UpdateDocument`.
- **Aktivität** – `ListDocumentActivity` (Filter activity_types). Die UI zeigt Diffs (`DocUpdatedDiff`, `AccessUpdated`).
- **Bürger-Dokumente** – `ListUserDocuments` (siehe Bürger).

### 4.3 Verknüpfungen (Bürger) und Referenzen (Dokumente)
- **GetDocumentRelations** / **RemoveDocumentRelation** → `ListDocuments`; **AddDocumentRelation** (eigenes Recht). Felder: source_user, target_user, relation `DocRelation` = MENTIONED (erwähnt), TARGETS (betrifft), CAUSED (verursacht). Jede Änderung erscheint auch in der Bürgeraktivität (Typ DOCUMENT). UI: `RelationManager`.
- **GetDocumentReferences** / **RemoveDocumentReference** → `ListDocuments`; **AddDocumentReference** (eigenes Recht). Felder: source/target document, reference `DocReference` = LINKED (verknüpft), SOLVES (löst), CLOSES (schließt), DEPRECATES (ersetzt). UI: `ReferenceManager`.

### 4.4 Zugriff
- **GetDocumentAccess** → `ListDocuments`; **SetDocumentAccess** → `UpdateDocument`.
- Zugriff lässt sich je Job mit Mindestrang und je Bürger mit einer der Stufen BLOCKED…EDIT vergeben (siehe 4.1). Vorlagen können Standardzugriffe vorgeben (`content_access`).

### 4.5 Anfragen (Requests)
- **ListDocumentReqs**, **CreateDocumentReq** (request_type), Attribut `Types` (`Access, Closure, Update, Deletion, OwnerChange`), **UpdateDocumentReq** (→ CreateDocumentReq; accepted, reason), **DeleteDocumentReq**.
- Wer kein Recht hat, kann so Zugriff, Schließung, Änderung, Löschung oder Besitzwechsel beantragen. Laut Activity-Enum gibt es zusätzlich „Öffnung“. Der Besitzer bzw. Berechtigte entscheidet.
- Benachrichtigungstypen: DOCUMENT_REQUEST_CREATED, DOCUMENT_REQUEST_DECIDED, DOCUMENT_REQUEST_CANCELLED.
- UI: `RequestDrawer`, `RequestAccessModal`. Fehlt der Zugriff ganz, erscheint „Zugriff anfragen“.

### 4.6 Kommentare (CommentsService)
- **GetComments / PostComment / EditComment** → `DocumentsService.ListDocuments` (zusätzlich ist die Dokument-Zugriffsstufe COMMENT nötig, laut Enum).
- **DeleteComment**, Attribut `Access` (`Own, Lower_Rank, Same_Rank, Any`).
- Felder: content (Rich Text), creator, creator_job, Zeitstempel. UI: Tab „Kommentare“.

### 4.7 Kategorien (CategoriesService)
- **ListCategories**, Attribut `Jobs` (JOB_LIST: Kategorien welcher Jobs sichtbar sind).
- **CreateOrUpdateCategory**, **DeleteCategory**.
- Felder: name, description, job, color, icon. UI: `/documents/categories` mit Liste und Modal.

### 4.8 Vorlagen (TemplatesService)
- **ListTemplates**, **GetTemplate** (→ ListTemplates; `render`, `selection`, `allow_missing`: Vorschau mit Daten), **CreateTemplate**, **UpdateTemplate** (→ CreateTemplate), **DeleteTemplate**, **MoveTemplate** (Reihenfolge: before_id/after_id).
- Felder `Template`: category, title, description, color, icon, content_title, content (HTML + Go-Template), state, schema, creator_job, job_access (welche Jobs/Ränge die Vorlage nutzen dürfen), content_access (Zugriff für erzeugte Dokumente), workflow, approval.
- `TemplateSchema.requirements`: documents/users/vehicles je `ObjectSpecs` (required, min, max).
- `Workflow`: reminder (reminders[]: duration, message; max_reminder_count), auto_close (duration, message). Ausgeführt von den Crons `documents.workflow_run` und `documents.workflow_users_run`.
- `TemplateApproval`: enabled, policy (rule_kind, on_edit_behavior, required_count, signature_required, self_approve_allowed), tasks[] (user_id oder job + minimum_grade, label, signature_required, slots, due_in_days, comment). Wird beim Erstellen ins Dokument übernommen.
- Template-Sprache laut Doku:
  - Go `html/template` plus `sprout`-Funktionen (ohne filesystem/network/regex).
  - Variablen: `.ActiveChar`, `.Users`, `.Vehicles`, `.Documents` (aus der Zwischenablage), `$citizen` = erster Bürger, Helfer `property`/`propertyValue`, `now | date "02.01.2006"`.
  - Checkbox- und Tasklisten-HTML (`data-type="checkboxStandalone"`, `taskList`).
- UI:
  - `/documents/templates` mit Liste und Drag-Sortierung.
  - `/documents/templates/create` und `[id]/edit`: Editor mit Variablen- und Blockeinfügen (`TemplateVarInsert`, `TemplateBlockInsert`), Schema-Editor, Workflow-Editor, Editor für Genehmigungsaufgaben.
  - Vorschau-Modal.
- **Formulare** (`FormsService.GetForm/ListForms`, Seiten `/documents/templates/forms/*`): In der UI noch Platzhalter („TODO Forms List here“, Recht `TODOService/TODOMethod`). **Nicht fertig.**

### 4.9 Genehmigungen (ApprovalService)
- **ListApprovalTasksInbox** → `ListDocuments`: Posteingang mit eigenen Aufgaben. Filter: statuses, only_drafts, not_already_acted. UI: `/documents/approvals`.
- **ListApprovalPolicies** → `ListDocuments`; **UpsertApprovalPolicy** (eigenes Recht). Richtlinie je Dokument: rule_kind REQUIRE_ALL / QUORUM_ANY (+ required_count), on_edit_behavior KEEP_PROGRESS / RESET, signature_required, self_approve_allowed, Zähler (assigned/approved/declined/pending), started_at/completed_at.
- **ListApprovalTasks** → `ListDocuments`; **UpsertApprovalTasks**, **DeleteApprovalTasks** (eigene Rechte). Aufgabe: assignee_kind USER oder JOB_GRADE (job + minimum_grade), label, signature_required, slot_no/Slots, due_at, comment, status PENDING/APPROVED/DECLINED/EXPIRED/CANCELLED/COMPLETED. Abgelaufene Aufgaben erledigt Cron `documents.approval.tasks.expire`.
- **ListApprovals** → `ListDocuments`; **DecideApproval** → `ListDocuments` (new_status, comment, `payload_svg` = Unterschrift, `stamp_id` = Stempel); **RevokeApproval** (eigenes Recht, mit Kommentar); **ReopenApprovalTask** → RevokeApproval; **RecomputeApprovalPolicyCounters** → RevokeApproval.
- Die Unterschrift kann in den Benutzereinstellungen hinterlegt werden („approval_signature“). Benachrichtigung DOCUMENT_APPROVAL_ASSIGNED.
- UI: `ApprovalDrawer` mit `PolicyEditor`, `TaskForm`, `TaskList` und `TaskDecideDrawer` (Genehmigen/Ablehnen mit Unterschrift oder Stempel). Badge am Dokument zeigt den Status.

### 4.10 Stempel (StampsService)
- **ListUsableStamps** (optional document_id), **GetStamp** (→ ListUsableStamps), **UpsertStamp**, **DeleteStamp**.
- Felder: job, name, svg_template, access (Stufen BLOCKED/USE/MANAGE).
- UI: `/documents/stamps` mit Liste, Anlegen und Bearbeiten. Stempel werden beim Genehmigen statt oder neben der Unterschrift verwendet.

### 4.11 Anheften und Erinnerungen
- **ListDocumentPins** (personal) → `ListDocuments`.
- **ToggleDocumentPin** (state, personal), Attribut `Types` (`JobWide`: jobweit anheften erlaubt).
- **SetDocumentReminder** (reminder_time, message, max_reminder_count): persönliche Erinnerung (`WorkflowUserState`). UI: Menü „Erinnerung“.

### 4.12 Statistik (documents StatsService)
- **GetStats** (start, end, period DAILY/WEEKLY/MONTHLY, category, jobs).
  - Attribut `Categories` (`PenaltyCalculator`), Attribut `Jobs` (JOB_LIST).
  - Kategorien `StatsCategory`: DOCUMENTS_BY_CATEGORY, TOP_LAWS, PENALTIES_OVER_TIME (EMPLOYEE_COUNT_OVER_TIME gehört zu Jobs).
- Rollups per Cron `documents.stats.rollup.*`.
- UI: `/documents/stats` mit Diagrammen und Tabelle, Zeitraumwahl.

### 4.13 Echtzeit-Kollaboration
- **CollabService.JoinRoom** (Stream) → `DocumentsService` (Yjs-Updates, Awareness, Rollen READER/WRITER). Mehrere Personen bearbeiten gleichzeitig.

**Bedienschwächen in FiveNet**
- Vorlagen verlangen HTML plus Go-Templating mit Getter-Syntax (`.GetFirstname`). Die Doku listet als häufige Fehler ungültiges HTML, falsche Groß-/Kleinschreibung (`.activeChar`) und fehlende Existenzprüfungen. Für Nicht-Techniker ist das eine hohe Hürde.
- Um eine Vorlage mit Bürger/Fahrzeug zu füllen, muss man die Objekte vorher einzeln in die Zwischenablage legen (max. 12) und dann in einem Zwei-Schritt-Drawer auswählen.
- Zugriff, Genehmigungen, Anfragen, Erinnerungen und Pins liegen auf mehrere Drawer/Tabs verteilt.
- Formulare sind noch nicht umgesetzt.

---

## 5. Jobs / Personal

Doku: Übersicht mit MOTD und Funkfrequenz („Schnellverbindung im In-Game-Tablet“), Kollegen mit Profilen, Kollegenaktivität (Eintritt/Austritt, Beförderungen, Degradierungen …), Zeiterfassung (per Plugin erweiterbar für Jobs ohne An-/Abmeldung), Verhaltensregister. Feature-Seite: Kollegenliste mit Geburtsdaten und Telefonnummern, Zeiterfassung mit Statistiken. Design-Dokument „Employee Management“: Dienstzeiterfassung, Self-Service (Abwesenheit/„Abmeldungen“, Profilbild), Qualifikationen.

### 5.1 Übersicht / MOTD
- **JobsService.GetMOTD** → `Any`; **SetMOTD** (`motd`, eigenes Recht). UI: `/jobs/overview` mit MOTD-Karte (`JobMotd`), Funkfrequenz-Karte (Job-Eigenschaft `radio_frequency`, im Tablet per Klick beitreten, Plugin-Funktion `SetRadioFrequency`) und Eigenverwaltung.

### 5.2 Kollegen (ColleaguesService)
- **ListColleagues**. Filter: search, users (`UserSelector`: user_ids + Gruppen inkl. Leiter), user_only, absent, label_ids, name_prefix, name_suffix. UI: `/jobs/colleagues` mit Karten oder Tabelle (Name, Rang, Telefon, Geburtsdatum, Labels, Abwesenheit).
- **GetSelf** → ListColleagues.
- **GetColleague** (`info_only`), Attribut `Access` (`Own, Lower_Rank, Same_Rank, Any`), Attribut `Types` (`Note, Labels`: welche Zusatzfelder sichtbar sind). UI: `/jobs/colleagues/[id]` mit Tabs Info, Aktivität, Stempeluhr, Qualifikationen, Führungsregister.
- **SetColleagueProps** (props, `reason` Pflicht), Attribut `Access` (`Own…Any`), Attribut `Types` (`AbsenceDate, Note, Labels, Name`).
  - `ColleagueProps`: absence_begin/end, note, labels, name_prefix, name_suffix (Namenszusatz), groups.
  - UI: `ColleagueSetNote`, `ColleagueSetLabels`, `ColleagueSetName`, Abwesenheits-Modal.
- **ListColleagueActivity** (users, activity_types, from/to), Attribut `Types` (`HIRED, FIRED, PROMOTED, DEMOTED, ABSENCE_DATE, NOTE, LABELS, NAME`). UI: `/jobs/activity` und Tab im Profil.
- Datenfeld `Colleague`: user_id, job, job_grade(+label), firstname, lastname, dateofbirth, phone_number, profile_picture, props, email.

### 5.3 Kollegen-Labels
- **GetColleagueLabels** → GetColleague; **CreateOrUpdateLabel**; **DeleteLabel** / **ReorderLabels** → CreateOrUpdateLabel; **GetColleagueLabelsStats** (label_ids) → GetColleague.
- Felder: name, color, job. UI: `/jobs/colleagues/labels` mit Liste, Drawer und Statistik-Modal (Anzahl je Label).

### 5.4 Abwesenheit / Eigenverwaltung
- Self-Service „Urlaub eintragen“ (`SelfServiceAbsenceDateModal`) und „Profilbild aktualisieren“ (`SelfServiceAvatarModal`). Technisch über `SetColleagueProps` mit `AbsenceDate` bzw. `UploadAvatar`.
- Job-Einstellungen `JobSettings.absence_past_days` / `absence_future_days` legen fest, wie weit zurück bzw. voraus eingetragen werden darf.
- Discord-Befehl `absent` (Optionen start-date, days, reason) und Discord-Abwesenheitsrolle (siehe 15.9).

### 5.5 Stempeluhr / Zeiterfassung (TimeclockService)
- **ListTimeclock**, Attribut `Access` (`All`: alle Kollegen sehen). Parameter: user_mode SELF/ALL, mode DAILY/WEEKLY/RANGE/TIMELINE, date (Bereich), per_day, users.
- **GetTimeclockStats** → ListTimeclock: Summe, Durchschnitt und Maximum, Wochenstatistik (`TimeclockWeeklyStats`: year, calendar_week, sum, avg, max).
- **ListInactiveEmployees** (days 1–31, Standard 14; users): Liste inaktiver Mitarbeiter. UI: `/jobs/timeclock/inactive`.
- Datenfeld `TimeclockEntry`: user_id, job, date, start_time, end_time, spent_time.
- Erfassung: Das Plugin meldet An-/Abmeldung (Sync `AddJobTimeclock`: job, user_id, start) für `Config.TimeclockJobs`, ausgelöst durch `esx:setJob`/`esx:playerDropped`. Beim Server-Shutdown beendet `EndActiveJobTimeclocks` alle offenen Einträge. Bereinigung per Cron `jobs.timeclock_cleanup`.
- UI: `/jobs/timeclock` mit Übersicht, Statistikblock und -diagramm, Zeitleiste sowie Tab im Kollegenprofil.

### 5.6 Führungsregister / Verhaltensregister (ConductService)
- **ListConductEntries**, Attribut `Access` (`Own, All`). Filter: types, show_expired, show_drafts, users, ids, show_deleted.
- **GetConductEntry** → List; **CreateConductEntry**, **UpdateConductEntry**, **DeleteConductEntry**, **UploadFile** (eigene Rechte); zusätzlich Recht **RestoreConductEntry** (auf Service-Ebene deklariert).
- Felder: type (NEUTRAL, POSITIVE, NEGATIVE, WARNING = Verwarnung, SUSPENSION = Suspendierung, NOTE = Notiz), draft, message (Rich Text), files, expires_at, target_user, creator.
- UI: `/jobs/conduct` mit Liste, Editor-Modal und Ansichts-Slideover sowie Tab im Kollegenprofil.

### 5.7 Gruppen (GroupsService)
- **ListGroups** (ohne Rechte-Option im proto) und **GetGroup** → ListGroups. Filter: states, search, include_counts/inactive/archived, kind.
- **CreateGroup**, **UpdateGroup**, **ArchiveGroup**, **RestoreGroup** (→ ArchiveGroup), **UploadGroupLogo**, **DeleteGroupLogo**.
- Mitglieder:
  - Ansicht: **ListGroupMembers** (aufgelöst inkl. Quelle/Begründung), **ListGroupManualMembers**, **ListGroupMemberExclusions**, **ListGroupLeaders** (alle → ListGroups).
  - Ändern: **AddGroupMember**, **RemoveGroupMember**, **ExcludeGroupMember** (reason_type MANUAL/TEMPORARY/NOT_ELIGIBLE/OTHER), **RemoveGroupMemberExclusion**, **AddGroupLeader**, **RemoveGroupLeader** (eigene Rechte; optional `skip_notification`).
- Regeln: **CreateGroupRule**, **UpdateGroupRule**, **DeleteGroupRule**, **ListGroupRules**. Regeltypen GRADE (MINIMUM/EXACT/RANGE) und QUALIFICATION (ALL/ANY, require_completed).
- **ListGroupActivity**: Typen CREATED, UPDATED, ARCHIVED, RESTORED, MEMBER_ADDED/REMOVED/EXCLUDED/EXCLUSION_REMOVED, LEADER_ADDED/REMOVED, RULE_ADDED/UPDATED/REMOVED, LOGO_UPDATED.
- Felder `Group`: name, description, short_name, logo, color, type MANUAL/SMART/MIXED, state ACTIVE/INACTIVE/ARCHIVED, membership_mode FLEXIBLE/STRICT, sort_rank, Zähler, access (Stufen VIEW/EDIT/MANAGE).
- Gruppen dienen als Personenauswahl (`UserSelector`) in Kollegenliste, Stempeluhr und Führungsregister. Sie werden mit Discord synchronisiert (`GroupSyncSettings`).
- Benachrichtigungen JOBS_GROUP_LEADERSHIP_ADDED/REMOVED und JOBS_GROUP_MEMBER_ADDED/REMOVED. Zähler werden per Cron `jobs.groups.recount_cached_counts` neu berechnet.
- UI: `/jobs/groups` mit Liste, Editor-Modal und Detail-Slideover (Panels Mitglieder, manuelle Mitglieder, Ausschlüsse, Leiter, Regeln, Aktivität).

### 5.8 Job-Statistik
- **jobs StatsService.GetStats** (start, end, period, category, z. B. EMPLOYEE_COUNT_OVER_TIME; Cron `jobs.stats.employee_count.recent`). UI: `/jobs/colleagues/stats` mit Diagramm.

### 5.9 Job-Assets (JobsAssetsService, `settings/job_assets.proto`)
- **ListJobAssets**, **UploadJobAsset** (Recht `CreateJobAsset`), **ReplaceJobAsset** / **UpdateJobAsset** (display_name; Recht `UpdateJobAsset`), **DeleteJobAsset**.
- Dateiablage je Job (z. B. Logos, Bilder). UI: `/settings/job-assets`.

**Bedienschwächen in FiveNet**
- Die Zeiterfassung funktioniert laut Doku nur über das Gameserver-Plugin (An-/Abmeldung im Spiel). Manuelles Stempeln im Web sieht die Doku nicht vor **(im Code nicht gefunden)**.
- Notiz, Labels, Name und Abwesenheit eines Kollegen werden je über ein eigenes Modal gesetzt, jeweils mit Pflicht-Begründung.

---

## 6. Leitstelle / Einsatzzentrale (Centrum)

Doku: automatische oder manuelle Einsatzzuweisung, Aktivitätsfeed in Echtzeit, Einheitenverwaltung. Feature-Seite: GKSPhone-Einsätze werden in FiveNet-Einsätze umgewandelt, Live-Streaming an alle Clients, Mitarbeiter nehmen Einsätze an oder lehnen ab, Auto-Zuweisung, Disponenten können manuell zuweisen. Design-Dokument „Dispatch Center“ (Status: implementiert) liefert die Details unten.

### 6.1 Einstellungen (CentrumService)
- **GetSettings** → `Stream`; **UpdateSettings**, Attribut `Access` (`Shared, Public`: ob der Job Zugriff teilen bzw. öffentlich schalten darf).
- Felder `Settings`:
  - Grundlagen: enabled, type (DISPATCH / DELIVERY), public („Job ist für jeden auswählbar, der Einsätze erstellen darf, z. B. Polizei, Taxi, Bus“).
  - Modus: mode und fallback_mode (MANUAL = Manuell, CENTRAL_COMMAND = Zentrale Stelle, AUTO_ROUND_ROBIN = Automatisch, SIMPLIFIED = Vereinfachter Modus).
  - predefined_status: vordefinierte Status-Gründe für Einheiten und Einsätze.
  - timings: dispatch_max_wait (Sekunden bis Eskalation), require_unit (Kollegen müssen in einer Einheit sein), require_unit_reminder_seconds.
  - configuration: deduplication_enabled, deduplication_radius (m), deduplication_duration. Doppelte Einsätze im Radius werden markiert und abgebrochen.
  - Zugriff: access und offered_access (jobübergreifender Zugriff mit Stufen BLOCKED/VIEW/PARTICIPATE/DISPATCH; „angebotene Zugriffe“ anderer Jobs per Schalter annehmen).
- Modi laut Design: MANUAL (Disponenten **und** Einheiten weisen zu), CENTRAL_COMMAND (nur Disponenten), AUTO_ROUND_ROBIN (automatisch an verfügbare, sonst beschäftigte Einheiten). SIMPLIFIED ist in der Doku nicht beschrieben **(unklar)**.
- Leitstellen-Status: INACTIVE (niemand angemeldet), ACTIVE (Disponenten angemeldet), AUTO (Bot führt). Ohne Disponenten gilt der Fallback-Modus.
- UI: `/dispatch/settings` (`Settings.vue`) und Einheitenliste.

### 6.2 Disponenten
- **TakeControl** (signon true/false): als Disponent an- oder abmelden. UI: `DispatcherInfo`, Kürzel `c-q`.
- **UpdateDispatchers** (to_remove): Disponenten abmelden (Leitung).
- **Stream**: Echtzeitstrom aller Änderungen (Einsätze, Einheiten, Disponenten, Einstellungen).
- UI: `DispatcherDrawer` (Liste der aktiven Disponenten je Job).

### 6.3 Einsätze (DispatchesService)
- **CreateDispatch**: über Leitstelle, Livemap-Kontextmenü („Einsatz erstellen“), Plugin oder Telefon (GKSPhone-Konverter).
  - Felder `Dispatch`: jobs[] (Zieljobs), message, description, attributes (MULTIPLE, DUPLICATE, TOO_OLD, AUTOMATIC), x, y, postal, anon, creator, units[] (Zuweisungen mit expires_at), references (REFERENCED, DUPLICATED_BY, DUPLICATE_OF), status.
- **UpdateDispatch**, **DeleteDispatch** (eigene Rechte).
- **ListDispatchTargetJobs** → CreateDispatch: Jobs, an die man Einsätze schicken darf (öffentliche bzw. freigegebene).
- **AssignDispatch** (to_add/to_remove Einheiten, forced) → `CentrumService.TakeControl`. Laut Design „forced“ oder „requested“: Bei „requested“ erhält die Einheit ein Popup mit 20 s Timeout zum Annehmen/Ablehnen. Lehnt die letzte ab, geht der Einsatz auf UNASSIGNED.
- **TakeDispatch** (dispatch_ids, resp TIMEOUT/ACCEPTED/DECLINED, reason): Einsatz selbst übernehmen oder Zuweisung annehmen. UI: `TakeDispatchSlideover`.
- **UpdateDispatchStatus** (status, reason, code) → TakeDispatch.
  - Status: NEW, UNASSIGNED, UPDATED, UNIT_ASSIGNED, UNIT_UNASSIGNED, UNIT_ACCEPTED, UNIT_DECLINED, EN_ROUTE (Auf dem Weg), ON_SCENE (Vor Ort), NEED_ASSISTANCE (Verstärkung benötigt), COMPLETED, CANCELLED, ARCHIVED, DELETED.
  - Für COMPLETED und NEED_ASSISTANCE verlangt die Livemap laut Design einen Grund.
- **GetDispatch / ListDispatches / ListDispatchActivity** → `CentrumService.Stream`. Filter: status, not_status, ids, postal, creator_ids. UI: `/dispatch/dispatches` (Archiv/Liste), `DispatchDetailsSlideover`, Feed.
- Automatik:
  - Verlässt der letzte Nutzer eine Einheit oder meldet sich die Einheit UNAVAILABLE, gehen offene Einsätze auf UNASSIGNED.
  - Panikknopf → Broadcast-Einsatz an alle Einheiten des Jobs.
  - Plugin: `CloseUserDispatches` schließt Einsätze eines Nutzers.
- Laut Design werden alle nicht abgeschlossenen bzw. nicht archivierten Einsätze an die Clients gesendet (Limitierung).

### 6.4 Einheiten (UnitsService)
- **CreateOrUpdateUnit**, **DeleteUnit**, **ReorderUnits** (→ CreateOrUpdateUnit).
  - Felder `Unit`: name, initials, color, icon, description, sort_order, home_postal, attributes (STATIC, NO_DISPATCH_AUTO_ASSIGN), access (Stufen BLOCKED/JOIN), users[], status.
- **JoinUnit** (unit_id oder leer = verlassen) → `CentrumService.Stream`: Mitglieder treten selbst einer Einheit des eigenen Jobs bei. UI: `JoinUnitSlideover`.
- **AssignUnit** (to_add/to_remove user_ids) → `CentrumService.TakeControl`: Disponent teilt Personen ein. UI: `UnitAssignUsersModal`.
- **UpdateUnitStatus** (status, reason, code) → `DispatchesService.TakeDispatch`.
  - Status: UNAVAILABLE, AVAILABLE, ON_BREAK (bekommt weiterhin Broadcasts), BUSY. Informelle Status: USER_ADDED, USER_REMOVED, UNKNOWN.
  - Eigene Einheit: durch Mitglieder; alle Einheiten: durch Disponenten.
- **ListUnits** (Filter status), **ListUnitActivity** → Stream. UI: `/dispatch/units`, `UnitDetailsSlideover`, `UnitFeed`.

### 6.5 Heatmap
- **GetDispatchHeatmap** → `TakeControl`. Liefert Einträge (x, y, w), die Cron `centrum.dispatch.heatmap` berechnet. UI: `HeatmapLayer` + `HeatmapLegend` auf der Karte.

### 6.6 Livemap-Seitenleiste für Einheiten
- `CentrumSidebar`: eigene Einheit, Schnellbuttons für Einheiten- und Einsatzstatus, eigene Einsätze (`OwnDispatchEntry`), Einsätze annehmen, Wegpunkt zur Heim-PLZ. Tastenkürzel siehe Abschnitt 1. Platzierung und Layout sind in den Benutzereinstellungen konfigurierbar.
- Leitstellen-Layout konfigurierbar (`DispatchCenterLayoutPopover`, Benutzereinstellung „DispatchLayoutSettings“).

### 6.7 Konverter / Bot
- Config `dispatchCenter.type` (Standard `gksphone`) und `convertJobs`: Telefon-Einsätze werden in FiveNet-Einsätze umgewandelt.
- Ein Leitstellen-Bot (`services/centrum/bot`) übernimmt automatische Modi. Details nicht dokumentiert **(unklar)**.

**Bedienschwächen in FiveNet**
- Die Doku besteht nur aus drei Stichpunkten. Die Funktionsweise steht nur im englischen Design-Dokument.
- Angefragte Zuweisungen laufen nach 20 s ab. Lehnen alle ab, fällt der Einsatz auf „nicht zugewiesen“ zurück, ohne Eskalation außer `dispatch_max_wait`.
- Alle offenen Einsätze werden an jeden Client geladen (laut Design ausdrücklich als Limitierung genannt).
- Die Leitstelle ist streng an den eigenen Job gebunden („nur für ihren eigenen Job, kein Joblisten-Attribut“). Jobübergreifendes Arbeiten geht nur über Zugriffsfreigaben.

---

## 7. Livemap

Doku: Live-Positionen der Kollegen (Sichtbarkeit nach Fraktionsrechten), Marker vom Typ Punkt, Kreis und Symbol (Material Design Icons). Feature-Seite: Kollegen und andere Fraktionen live sehen, Einsätze der eigenen Fraktion anzeigen.

**LivemapService**
- **Stream**, Attribut `Markers` (JOB_LIST: Marker welcher Jobs sichtbar sind), Attribut `Players` (JOB_GRADE_LIST: Spieler welcher Jobs/Ränge sichtbar sind). Liefert Spieler und Marker in Echtzeit.
- **CreateOrUpdateMarker**, Attribut `Access` (`Own…Any`).
  - Felder `MarkerMarker`: x, y, name, description, postal, color, job, public (jobübergreifend sichtbar), expires_at, type, data, creator.
  - Typen: DOT, CIRCLE (radius, opacity, stroke, stroke_width, blink), ICON (icon), RECTANGLE (end_x/end_y, opacity), POLYGON (points, opacity), POLYLINE (points). Die Doku nennt nur Punkt, Kreis und Symbol.
- **DeleteMarker** (löscht oder stellt wieder her), Attribut `Access`. Öffentliche Marker haben strengere Regeln (Job-Admin; Ersteller nur bei Own; sonst Access=Any im besitzenden Job).
- Spieler-Marker `UserMarker`: user_id, x, y, postal, color (Job-Markerfarbe aus Job-Eigenschaft `livemap_marker_color`), unit, Daten (name_override, is_in_vehicle, vehicle_plate).
- Positionen liefert das Plugin (`SendUserLocations`, Intervall `Config.Tracking.Interval` = 3000 ms, Jobs `Config.Tracking.Jobs`). Ohne Item `Config.Tracking.Item` (Standard `radio`) oder außer Dienst wird ein Spieler als „hidden“ markiert. Aktualisierung im Backend über App-Config `user_tracker.refresh_time`/`db_refresh_time`.
- Temporäre Marker vom Gameserver (Sync `AddMarker`, Standardablauf 24 h, z. B. Sperrzonen als Kreis laut Design).

**Layer und Bedienelemente (Code)**
- Kachel-Layer: `postal` (Postleitzahlen) und `satellite` (Satellitenansicht). Optional Cayo-Perico-Overlay (App-Config `livemap.enable_cayo_perico`).
- Daten-Layer: Spieler je Job (`UsersJobLayer`), Marker je Job (`MarkersJobLayer`), öffentliche Marker (`markers_public`), Einsätze (`dispatches_own` / alle), Heatmap. Ein-/ausschaltbar über `LayerControls`.
- PLZ-Suche (`PostalSearch`), Marker-Suche/-Liste (`MarkerSearchDrawer`), Marker verfolgen (`FollowMarker`), Zoom, Vollbild, Cluster-Auswahl bei überlappenden Markern.
- Kontextmenü (Rechtsklick): „Einsatz erstellen“, „Marker erstellen“, „Auf GPS markieren“ (Wegpunkt im Spiel).
- Benutzereinstellungen: ausgewählten Marker zentrieren, Marker ziehen (Drag) erlauben, Markergröße, alle Einsätze anzeigen, Raster anzeigen, Einheitennamen, -status und -farbe anzeigen.
- Plugin-Befehl `Config.PostalCommand` (`plz`) markiert eine PLZ auf der Spielkarte.

**Bedienschwächen in FiveNet**
- Was man sieht, hängt komplett von Rollenattributen ab (`Players`, `Markers`). Für Anwender ist das laut Doku nur als „hängt von den Berechtigungen ab“ beschrieben.
- Die Doku nennt nur drei Markertypen, der Code kennt sechs.

---

## 8. Kalender

Doku: Kalender erstellen und bearbeiten (öffentlich und privat, für Personen und Fraktionen), Termine planen und verwalten, Termine teilen, Zu-/Absagen (RSVP).

**CalendarService**
- **ListCalendars** (only_public, min_access_level, after, calendar_ids), **GetCalendar**, **UpdateCalendar**, **DeleteCalendar**, **ListSubscriptions**, **SubscribeToCalendar** (sub, delete): alle → `Any`.
- **CreateCalendar**, Attribut `Fields` (`Job, Public`: Job-Kalender bzw. öffentliche Kalender erstellen erlaubt).
- Felder `Calendar`: job, system_kind (JOB_BIRTHDAYS = automatischer Geburtstagskalender), name, description, public, closed, color, icon, creator, subscription (confirmed, muted), access (Stufen BLOCKED/VIEW/SHARE/EDIT/MANAGE), discord_settings (enabled, channel_id, reminder_steps[]: at_minute, message, embed title/description/color).
- UI: `/calendar` mit Ansichten Monat, Woche, Tag und Agenda (`/calendar/[view]/[date]`), „Kalender finden“-Drawer (abonnieren), Kalender-Slideover, Erstellen-/Bearbeiten-Modal.

**EntriesService**
- **ListCalendarEntries** (year, month, calendar_ids, show_hidden), **GetUpcomingEntries** (seconds), **GetCalendarEntry**, **CreateOrUpdateCalendarEntry** (entry, user_ids = Einladungen), **DeleteCalendarEntry**, **ShareCalendarEntry** (user_ids), **ListCalendarEntryRSVP**, **RSVPCalendarEntry** (response, subscribe, remove, occurrence_key): alle → `Any`.
- Felder `CalendarEntry`: calendar_id, start_time, end_time, all_day, title, content, closed, rsvp_open, icon, creator, recurring (every DAY/WEEK/MONTH/YEAR, count, until), occurrence (MANUAL/RECURRING/BIRTHDAY), recurrence_version.
- RSVP-Antworten: HIDDEN, INVITED, NO, MAYBE, YES. Bei Serien gilt die Antwort je Termin (`occurrence_key`, Modal `EntryRsvpScopeModal`).
- Discord-Erinnerungen über `pkg/discord/calendarreminders` (Config `discord.calendarReminders`). Benachrichtigungskategorie CALENDAR. Bereinigung per Cron `calendar.rsvp.cleanup`.
- UI: `EntryViewModal` (Kürzel o/e/s), `EntryCreateOrUpdateModal`, `EntryShareForm`, `EntryRSVPList`.

**Bedienschwächen in FiveNet**
- Die Doku beschreibt den Kalender nur in drei Stichpunkten. Wiederholungen, Geburtstagskalender und Discord-Erinnerungen werden dort gar nicht erwähnt.

---

## 9. Mailer

Doku: Nachrichten an Kollegen und Bürger schreiben und senden, weitere Teilnehmende zu bestehenden Threads hinzufügen.

**MailerService (Postfächer)**
- **ListEmails** (all), **GetEmail** (→ ListEmails), **CreateOrUpdateEmail**, Attribut `Fields` (`Job`: Job-Postfach anlegen), **DeleteEmail**, **GetEmailProposals** (input, job, user_id; Adressvorschläge) → ListEmails.
- Felder `Email`: email (Adresse), label, job oder user_id (persönliches oder Job-Postfach), deactivated, email_changed, access (Stufen BLOCKED/READ/WRITE/MANAGE), settings.
- UI: `/mail/manage` (Postfächer verwalten), `EmailCreateForm`.

**ThreadService**
- **ListThreads** (email_ids, unread, archived), **GetThread**, **CreateThread** (thread, message, recipients), **GetThreadState** / **SetThreadState** (unread, important, favorite, muted, archived, last_read), **SearchThreads**, **ListThreadMessages** (after), **PostMessage** (message, recipients = Teilnehmer hinzufügen): alle → `ListEmails`.
- **DeleteThread**, **DeleteMessage** → `JobAdmin` (nur Job-Admin).
- Felder `Message`: title, content (Rich Text), data.attachments (Dokument-Anhänge: id, title), sender.
- UI: `/mail/[[thread]]` mit Postfachliste, Threadliste, Thread-Ansicht, Suche, Erstellen-Modal und Anhänge-Modal (Dokumente anhängen).

**SettingsService (Mailer)**
- **ListTemplates / GetTemplate / CreateOrUpdateTemplate / DeleteTemplate** (Textvorlagen je Postfach: title, content) → ListEmails.
- **GetEmailSettings / SetEmailSettings** → ListEmails: signature (Signatur), blocked_emails (blockierte Absender).
- UI: `TemplateModal`, `TemplateSelector`, `TemplateEditForm`.

**Bedienschwächen in FiveNet**
- Threads und Nachrichten löschen darf nur der Job-Admin (`JobAdmin`), normale Benutzer können nur archivieren.
- Laut Doku nur „schnelle Kommunikation“. Postfächer müssen erst angelegt werden (`/mail/manage`) **(Erstablauf in der Doku nicht beschrieben)**.

---

## 10. Qualifikationen und Prüfungen

Feature-Seite: grundlegende Qualifikationsmodule mit Anfragesystem für Bürger. Design-Dokument „Qualifications“: zugriffsgeschützt, öffentlicher Name und Beschreibung, Voraussetzungen (Jobrang, andere Qualifikation), Anfragen, Ergebnisse, Tests mit Konfiguration und Fragen, Antworten werden von einem „Trainer“ bewertet. Drei Prüfungsmodi.

**QualificationsService**
- **ListQualifications** (search, job), **GetQualification** (with_exam) → List.
- **CreateQualification** → UpdateQualification; **UpdateQualification**, Attribut `Access` (`Own…Any`), Attribut `Fields` (`Public`); **DeleteQualification**, Attribut `Access`.
- Felder `Qualification`: job, weight, closed, draft, public, abbreviation (Kürzel), title, description, content, access (Stufen BLOCKED/VIEW/REQUEST/TAKE = Prüfung absolvieren/GRADE = Benoten/EDIT), requirements[] (Voraussetzung = andere Qualifikation), discord_sync_enabled + discord_settings (role_name, role_format), exam_mode, exam_settings, exam, label_sync_enabled + label_sync_format (Qualifikation als Kollegen-Label), files.
- **ListQualificationActivity**: Typen CREATED, UPDATED, DELETED, RESTORED, ACCESS_UPDATED, REQUEST_*, EXAM_STARTED/CANCELLED/SUBMITTED/EXPIRED, RESULT_*.
- **Anfragen**: **ListQualificationRequests** (status, user_ids, search), **CreateOrUpdateQualificationRequest** (user_comment, status PENDING/DENIED/ACCEPTED/EXAM_STARTED/EXAM_GRADING/COMPLETED, approver_comment), **DeleteQualificationReq**.
- **Ergebnisse**: **ListQualificationsResults**, **CreateOrUpdateQualificationResult** (status PENDING/FAILED/SUCCESSFUL, score, summary, grading je Frage), **DeleteQualificationResult**.
- **UploadFile** → UpdateQualification.
- Hinweis: Anfragen, Ergebnisse und Aktivität laufen alle über das Recht `ListQualifications`. Feinere Steuerung erfolgt über die Zugriffsstufe der Qualifikation.

**ExamService** (alle → `ListQualifications`)
- **GetExamInfo**, **TakeExam** (cancel), **SubmitExam** (responses, partial = Zwischenspeichern), **GetUserExam** (Prüfung eines Nutzers zum Bewerten).
- Prüfungsmodi: DISABLED, REQUEST_NEEDED (erst Anfrage, dann Freigabe, dann Prüfung), ENABLED (direkt).
- Einstellungen: time (Zeitlimit), auto_grade + auto_grade_mode (STRICT / PARTIAL_CREDIT), minimum_points.
- Fragetypen: Trenner, Bild (+ alt), Ja/Nein, Freitext (min/max Länge), Single Choice, Multiple Choice (limit). Je Frage points und answer_key.
- `ExamUser`: started_at, ends_at, ended_at, snapshot (Fragen und Einstellungen eingefroren), attempt_id.
- UI:
  - `/qualifications` (eigene/verfügbare) und `/qualifications/all`.
  - `/qualifications/[id]`: Ansicht mit Voraussetzungen, Anfragen- und Ergebnislisten, Tutor-Ansicht.
  - `/qualifications/[id]/edit`: Editor mit Prüfungseditor.
  - `/qualifications/[id]/exam`: Prüfungsansicht mit Fragen-Navigator, Markieren-Button, Zusammenfassung, Ergebnis.
  - Tutor-Bereich: `RequestTutorModal`, `ResultTutorModal`, `ResultTutorForm`.
- Discord-Rollen für Qualifikationen (Config `discord.qualifications.enabled`, Job-Einstellung `qualifications_role_format`).

**Bedienschwächen in FiveNet**
- Die deutsche Doku hat keine eigene Seite zu Qualifikationen (nur ein Satz auf der Feature-Seite). Die Abläufe stehen nur im englischen Design-Dokument.
- Voraussetzung „Jobrang“ steht im Design, im Datenmodell `QualificationRequirement` gibt es nur `target_qualification_id` **(unklar, ob Rangvoraussetzungen über die Zugriffsliste laufen)**.

---

## 11. Wiki

Nicht in der Doku beschrieben. Alle Angaben stammen aus dem Code.

**WikiService**
- **ListPages** (job, root_only, search), **GetPage** (→ ListPages), **CreatePage** (parent_id, content_type; → UpdatePage), **UpdatePage**, Attribut `Fields` (`Public`), **DeletePage**, **MovePage** (before_id/after_id = Reihenfolge/Baum), **ListPageActivity**, **UploadFile** (→ UpdatePage).
- Felder `Page`: job, parent_id (Seitenbaum), meta (slug, title, description, tags[], toc, public, draft, startpage, creator), content, access (Stufen BLOCKED/VIEW/ACCESS/EDIT), files. `PageRootInfo.logo` für die Wiki-Startseite je Job.
- Aktivität: CREATED, UPDATED (Diff von Titel, Beschreibung, Inhalt und Dateien), ACCESS_UPDATED, OWNER_CHANGED, DELETED, DRAFT_TOGGLED.
- **CollabService.JoinRoom** → WikiService: gemeinsames Bearbeiten in Echtzeit.
- UI: `/wiki` (Job-Wikis), `/wiki/[job]/[id]/[...slug]` mit Ansicht, Seitenbaum-Slideover, Suche und Drag-Sortierung (`WikiPageDragList`) sowie `/edit` mit Editor.

**Bedienschwächen in FiveNet**
- Keine Benutzerdoku vorhanden.

---

## 12. Gesetzbücher und Strafenrechner

Doku (Einstellungen): „Gesetze: Gesetzeseinträge pro Fraktion konfigurieren“ (Superuser).

**LawsService (`settings/laws.proto`)**
- **ListLawBooks** → CreateOrUpdateLawBook; **CreateOrUpdateLawBook**; **DeleteLawBook**; **ReorderLawBooks** → CreateOrUpdateLawBook; **CreateOrUpdateLaw** → CreateOrUpdateLawBook; **DeleteLaw** → DeleteLawBook; **ReorderLaws** → CreateOrUpdateLawBook.
- Lesezugriff für alle über `CompletorService.ListLawBooks` (`Any`).
- Felder `LawBook`: name, description, sort_order, laws[]. `Law`: name, description, hint, fine (Bußgeld), detention_time (Haftzeit), stvo_points (Punkte), sort_order.
- UI: `/settings/laws` mit Gesetzbuch-Einträgen, Gesetzeszeilen und Sortierung.
- Verwendung: Strafenrechner (Abschnitt 1), Dokumentdaten (`PenaltyCalculatorData`: reduction, selected[] law_id + count, total), Statistik TOP_LAWS / PENALTIES_OVER_TIME. Cache per Cron `mstlystcdata.laws`.

**Bedienschwächen in FiveNet**
- Die Doku nennt Gesetze „pro Fraktion“. Im Datenmodell `LawBook` gibt es kein Job-Feld **(unklar, eher global)**.

---

## 13. Benachrichtigungen

**NotificationsService** (alle → `Any`)
- **GetNotifications** (include_read, categories, kinds, include_archived, starred_only, archived_only), **MarkNotifications** (unread, ids, all), **UpdateNotificationState** (unread, starred, archived), **GetNotificationPreferences**, **UpdateNotificationPreference** (je category/kind: inbox_enabled, toast_enabled, sound_enabled; reset), **Stream**.
- Felder `Notification`: title/content (i18n-Schlüssel + Parameter), type (ERROR/WARNING/INFO/SUCCESS), category (GENERAL, DOCUMENT, CALENDAR, JOBS, QUALIFICATIONS, MAILER, DISPATCH, SYSTEM), kind (siehe Dokumente/Gruppen), data (link, caused_by, calendar), starred, read_at, archived_at.
- Der Stream liefert außerdem User-, Job- und Systemereignisse sowie Live-Updates offener Objekte (`ClientView`/`ObjectEvent`: Bürger, Dokument, Wiki-Seite, Kollege, Führungsregistereintrag, Qualifikation → aktualisiert/gelöscht).
- UI: Glocke mit Popover und Slideover (Kürzel `b`), `/notifications` (Liste, als gelesen markieren `shift_r`), „Bitte nicht stören“-Schalter (`DNBToggle`), Benutzereinstellungen `/user-settings/notifications` (Zustellung je Kategorie, Töne).

---

## 14. Benutzereinstellungen

UI `/user-settings` (kein eigener Service, Speicherung im Browser **(vermutlich lokal, unklar)**):
- Darstellung: Farbmodus, Akzent- und Hintergrundfarbe, **Streamer-Modus** („Bilder unscharf machen und andere Informationen ausblenden“).
- Barrierefreiheit: Event-Effekte (z. B. Schneeflocken) deaktivieren.
- Start: Startseite festlegen.
- Übersicht: Schnellzugriffe konfigurieren.
- Dokumente: Listenstil ein-/zweispaltig, Titel in der Dokumentansicht eingeklappt, Genehmigungs-Unterschrift hinterlegen.
- Livemap/Leitstelle (`/user-settings/livemap-dispatch`): Optionen siehe Abschnitt 7, Platzierung der Leitstellen-Seitenleiste, Leitstellen-Layout.
- Benachrichtigungen: Zustellung (Inbox/Toast/Ton) je Kategorie/Art, Töne.
- Sprache wählen (Deutsch/Englisch).

---

## 15. Einstellungen / Administration

Doku: Job-Eigenschaften (Logo, Funkfrequenz, Discord-Bot-Synchronisierung), instanzweite Optionen. Für Superuser: **Begrenzer**, **Gesetze**, **Dateispeicher**, **App-Konfiguration**. Fraktionen verwalten ihre Rollen selbst, soweit erlaubt. Der Begrenzer definiert die maximal zuweisbaren Rechte und Attribute je Fraktion. Discord-Sync von Rängen, Abwesenheit und Server-Gruppen (z. B. `Projektleitung`).

Admin-Stufen (Config `auth`): **Job-Admin** (`jobAdminGroups/Users`) und **Config-Admin** (`configAdminGroups/Users`). RPCs mit `→ JobAdmin` bzw. `→ ConfigAdmin` sind nur für diese Superuser.

### 15.1 Job-Eigenschaften
- **SettingsService.GetJobProps**, **SetJobProps**, **UploadJobLogo** / **DeleteJobLogo** → SetJobProps.
- Felder `JobProps`: livemap_marker_color, quick_buttons (penalty_calculator), radio_frequency, discord_guild_id, discord_last_sync, discord_sync_settings, discord_sync_changes (Protokoll), motd, logo_file, settings (absence_past_days, absence_future_days).
- UI: `/settings/props` (`JobProps.vue`) mit Abschnitten Job-Eigenschaften, Schnellbuttons, Abwesenheit und Discord (Guild-ID, Bot einladen, letzter Sync, Dry-Run, Benutzerinfo-Sync, Status-Log-Kanal, Gruppensync).

### 15.2 Rollen und Rechte
- **GetRoles** (lowest_rank), **GetRole** / **GetPermissions** / **GetEffectivePermissions** → GetRoles, **CreateRole** (job, grade), **DeleteRole**, **UpdateRolePerms** (perms: to_update/to_remove; attrs: to_update/to_remove).
- Modell: eine Rolle je Job + Rang (`Role`: job, grade, permissions[], attributes[]). Effektive Rechte ergeben sich kumulativ (Slideover „EffectivePerms“). `Permission`: namespace, service, name, guard_name, val, order, icon, is_default.
- Attribute `RoleAttribute`: key, type, valid_values, value, max_values (Obergrenze aus dem Begrenzer).
- Standardrechte für alle: App-Config `perms.default` (category, name).
- UI: `/settings/roles` mit Rollenliste je Rang, Rollenansicht (Rechte nach Service gruppiert mit Icons, Attribut-Editoren für String-Liste, Job-Liste und Job-Rang-Liste), Rang „Impersonieren“ zum Testen.

### 15.3 Begrenzer (Limiter) und Fraktionsverwaltung (SystemService)
- **GetAllPermissions** (job), **GetJobLimits**, **UpdateJobLimits** (perms, attrs), **DeleteFaction**: alle → `JobAdmin`.
- **RenameJob** (source_job → target_job), **GetStatus**, **TriggerUserSync** (user_ids/identifiers): → `ConfigAdmin`.
- UI: `/settings/limiter` und `/settings/limiter/[job]` (je Job erlaubte Rechte und maximale Attributwerte), `/settings/jobs` (Jobliste, Umbenennen-Modal).

### 15.4 Audit-Log
- **ViewAuditLog** (user_ids, from/to, services, methods, search, actions VIEWED/CREATED/UPDATED/DELETED/RESTORED, results SUCCEEDED/FAILED/ERRORED, jobs).
- Felder `AuditEntry`: user, user_job, target_user, service, method, action, result, meta, data, account_id. Aufbewahrung über Config `audit.retentionDays` (Standard 90).
- UI: `/settings/audit` mit filterbarer Tabelle.

### 15.5 Cronjobs
- **CronService.ListCronjobs**, **RunCronjob** (name) → `ConfigAdmin`.
- Felder `Cronjob`: name, schedule, state (WAITING/PENDING/RUNNING), next_schedule_time, last_attempt_time, timeout, last_completed_event (success, elapsed, error_message, node_name).
- UI: `/settings/cron` mit Liste und „Jetzt ausführen“.
- Registrierte Jobs (Code):
  - Bürger: `citizens.user_props.expire_custom_properties`, `.expire_labels`, `.max_wanted_duration`.
  - Fahrzeuge: `vehicles.props.expire_custom_properties`, `.max_wanted_duration`.
  - Dokumente: `documents.workflow_run`, `documents.workflow_users_run`, `documents.approval.tasks.expire`, `documents.stats.rollup.*` (4).
  - Leitstelle: `centrum.dispatch.heatmap`.
  - Jobs: `jobs.timeclock_cleanup`, `jobs.groups.recount_cached_counts`, `jobs.stats.employee_count.recent`.
  - Kalender: `calendar.rsvp.cleanup`.
  - Housekeeping: `access.subjects.cleanup`, `filestore.housekeeper`, `housekeeper.hard_delete`, `housekeeper.soft_delete_job`.
  - Caches: `mstlystcdata.doccategories/jobs/laws`.
  - Eigenschaften: `settings.properties.constraint_scan`.

### 15.6 Eigenschaftsdefinitionen (PropertyService)
- **ListPropertyScopes**, **ListPropertyDefinitions** (scope) (eigene Rechte); **ReorderPropertyGroups** / **ReorderPropertyDefinitions** → `UpdatePropertyDefinition`; Create/Update/Delete/Restore für Gruppen und Definitionen, **SetSystemPropertyEnabled**, **SetSystemPropertyPlacement** → `ConfigAdmin`.
- Scopes: USER, VEHICLE, COLLEAGUE.
- `PropertyDefinition`:
  - Grunddaten: key, value_type (STRING/INTEGER/NUMBER/BOOL/TIMESTAMP/DATE), source (SYSTEM/CUSTOM), enabled, label, description, searchable.
  - Darstellung: value_format (PLAIN/MONEY/PERCENTAGE/DATETIME/DATE/DURATION/DISTANCE), behavior (GENERIC/MANAGED), renderer (13 Typen), unit, decimal_places, currency, renderer_config (prefix/suffix/truncate), display_mode (DEFAULT/HIDDEN/PROFILE_BADGE), empty_value_display (HIDE/NA).
  - Anordnung: group_key, sort_order, pinned.
  - Regeln: state_policy (Ablauf → Wert löschen), value_constraints (Länge, Min/Max, erlaubte Werte als SUGGEST/STRICT, Datumsgrenzen), reason_mode (REQUIRED/OPTIONAL/NONE).
- UI: `/settings/properties` mit Definitionsliste und Editor-Drawern für Definition und Gruppe. Die Rechte darauf werden per `PROPERTY_LIST`-Attribut vergeben (Bürger/Fahrzeuge).

### 15.7 Konten (AccountsService) – alle → `ConfigAdmin`
- **ListAccounts** (license, only_disabled, username, external_id, group), **CreateAccount** (license, username, last_char, char), **UpdateAccount** (enabled, last_char), **DisconnectSocialLogin**, **DeleteAccount**.
- UI: `/settings/accounts` mit Liste, Bearbeiten-Modal und Social-Login-Verwaltung.

### 15.8 App-Konfiguration (ConfigService) – → `ConfigAdmin`
- **GetAppConfig**, **UpdateAppConfig**. UI: `/settings/settings` mit Tabs.
- `AppConfig`:
  - Grundlagen: default_locale.
  - auth: signup_enabled, last_char_lock, Job-/Config-Admin-Gruppen und -Benutzer.
  - perms.default; website (privacy_policy, imprint, stats_page).
  - job_info: unemployed_job (Name, Rang), public_jobs, hidden_jobs.
  - user_tracker: refresh_time, db_refresh_time.
  - discord: enabled, sync_interval, invite_url, ignored_jobs, bot_presence (GAME/LISTENING/STREAMING/WATCH, status, url), bot_id, bot_permissions.
  - system.banner_message; display (intl_locale, currency_name).
  - quick_buttons.penalty_calculator; livemap.enable_cayo_perico.
  - game: max_wanted_duration für Bürger und Fahrzeuge.
- Einrichtungsassistent `/settings/setup` (`setup_complete`). Post-Install-Doku: wichtigste Tabs sind „Jobs & Tracker“ (Arbeitslosen-Job und -Rang) und „Website“ (Impressum/Datenschutz).
- Datenmodus `DataMode` UNAVAILABLE/READONLY/READWRITE **(Bedeutung nicht dokumentiert, unklar)**.

### 15.9 Discord-Integration
- Bot mit Modulen `userinfo` (Job/Rang als Rollen, Nicknames, Arbeitslosenrolle oder Kick), `groupsync` (Server-Gruppen → Rollen), `qualifications` (Qualifikations-Rollen).
- Slash-Befehle: `fivenet`, `help`, `absent` (Abwesenheit eintragen: start-date, days, reason), `sync`, `status`, `debug-user` (Ein-/Ausschalten über Config `discord.commands`).
- Job-Einstellungen `DiscordSyncSettings`:
  - dry_run.
  - user_info_sync: employee_role_enabled/format (Standard `%s Employees`), grade_role_format (`[%grade%] %grade_label%`), unemployed_enabled/mode GIVE_ROLE/KICK, unemployed_role_name, sync_nicknames, group_mapping (Name + Rangspanne).
  - status_log (channel_id).
  - jobs_absence (absence_role).
  - group_sync_settings.ignored_role_ids; qualifications_role_format.
- Hilfs-RPCs: **ListDiscordChannels**, **ListUserGuilds** → SetJobProps.
- Kalender-Erinnerungen in Discord-Kanäle (siehe 8).

### 15.10 Dateispeicher (FilestoreService) – alle → `ConfigAdmin`
- **Upload**, **ListFiles** (path), **DeleteFile**, **DeleteFileByPath**. UI: `/settings/filestore`. Housekeeping per Cron `filestore.housekeeper`. Config `storage`, Image-Proxy.

### 15.11 Systemstatus
- **SystemService.GetStatus**: Datenbank (Version, Migration, Charset/Collation, Tabellen ok), NATS, Versionsprüfung (neue Version + URL), DBSync-Status (letzter Sync, Stream verbunden, Tabellenstatus mit Checkpoint/Fehler).
- UI: `SystemStatus` + `SystemStatusDBSyncDrawer`, `TriggerUserSyncDrawer` (Benutzer manuell neu synchronisieren).

**Bedienschwächen in FiveNet**
- Rechte sind zweistufig: Der Superuser setzt den Begrenzer je Fraktion, danach vergibt die Fraktion Rollen je Rang. Die Doku sagt selbst, dass das in der Regel vom Server- oder Fraktionsmanagement gemacht wird. Für jede Fraktion müssen Rechte und Attribute einzeln gepflegt werden.
- Die Einstellungen sind auf viele Seiten verteilt (`/settings/props`, `roles`, `limiter`, `jobs`, `laws`, `properties`, `accounts`, `audit`, `cron`, `filestore`, `job-assets`, `settings`, `setup`).
- Discord-Rollensync erfordert Guild-ID und Bot-Einladung je Fraktion.

---

## 16. Sprachen (i18n)

Doku: Unterstützt werden Deutsch und Englisch. Übersetzungen laufen über POEditor. Für eine neue Sprache erstellt man ein Issue mit Name, Code und Icon, danach wird übersetzt und synchronisiert. Technisch: Nuxt i18n, Dateien `i18n/locales/de.json` und `en.json`. Standardsprache in der App-Config, Zahlen- und Währungsformat über `display.intl_locale`/`currency_name`. Benachrichtigungen werden als i18n-Schlüssel gespeichert und clientseitig übersetzt. Discord-Befehle sind lokalisiert (`commands_i18n.go`).

---

## 17. FiveM-Plugin, Sync-API und Events

Doku/README: Plugin `fivenet` (Lua + TypeScript), ESX und QBCore über `Config.Framework`. Es stellt das Tablet im Spiel bereit, trackt Positionen und Ereignisse. Voraussetzung: FiveM-Server ≥ 10488, gepatchter Yarn-Builder (`--ignore-engines`), FiveNet ≥ v2025.5.3.

**Konfiguration**
- Client: `Config.WebURL`, `Config.Hotkey.Enable/Key` (F5), `Config.PostalCommand` (`plz`).
- Server:
  - Verbindung: `Config.API.Host/Token/Insecure` (Token nicht übernommen), `Config.Framework`.
  - Tracking: `Config.TrackCharIDs`, `Config.Tracking.Enable/Jobs/Item/Interval`, `Config.TimeclockJobs`.
  - Ereignisse: `Config.Events.BillingJobs`, `Config.Discord.ConnectOnJoin/OAuth2Provider`.
  - Einsätze: `Config.Dispatches.CivilProtectionJobs/PanicButtonTitle/DisableClientDispatches`.
  - Benutzerdaten: `Config.UserProps.SetBloodType/BloodTypes`.
- Convar `fnet_clear_on_start` löscht beim Serverstart alle Positionen.
- Integrationsfunktionen: `Functions.SetRadioFrequency` (z. B. pma-voice) und `Functions.CheckIfPlayerHidden` (Dienst plus Item).

**Events (README „Event List“)**

| Event | Typ | Wirkung |
|---|---|---|
| `esx:playerLoaded` | ESX | Charakter geladen → Benutzer-Props (z. B. Blutgruppe) |
| `esx:playerDropped` | ESX | Tracking entfernen, Stempeluhr beenden |
| `esx:setJob` | ESX | Stempeluhr (Dienst an/aus) |
| `esx_multichar:onCharTransfer` | Custom | Charakter-Transfer (→ `TransferAccount`) |
| `esx_billing:sentBill` / `removedBill` / `paidBill` | Custom | Bürgeraktivität FINE, offene Bußgelder |
| `esx_license:addLicense` / `removeLicense` | Custom | Bürgeraktivität LICENSES |
| `esx_prison:jailPlayer` / `unjailedByPlayer` / `escapePoliceNotify` | Custom | Bürgeraktivität JAIL (inkl. Flucht → Polizei-Benachrichtigung) |
| `esx_policeJob:panicButton` | Custom | Panikknopf → Broadcast-Einsatz |
| `esx_society:hired` / `fired` / `gradeChanged` | Custom | Kollegenaktivität HIRED/FIRED/PROMOTED/DEMOTED |

**Exports**
- Client: `createDispatch`.
- Server, Helfer: `getPlayerUniqueIdentifier`, `getUserIDFromIdentifier`, `getUserDBID`.
- Server, Funktionen: `addUserActivity`, `setUserProps`, `updateOpenFines`, `setUserWantedState`, `setUserBloodType`, `addJobColleagueActivity`, `setColleagueProps`, `createDispatch`, `createDispatchFromIdentifier`.

**SyncService (gRPC, Token-geschützt, für Plugin und DBSync)**
- Status/Konten: GetStatus, RegisterAccount (Registrierungstoken ausgeben/zurücksetzen), TransferAccount, AddUserOAuth2Conn, AddAccountUpdate, SetLastCharID.
- Benutzer/Jobs: AddUserUpdate, AddUserActivity, SetUserProperties, GetUserProps, AddColleagueActivity, AddColleagueProps, AddJobTimeclock, EndActiveJobTimeclocks.
- Fahrzeuge: GetVehicleProps, SetVehicleProperties.
- Leitstelle/Karte: AddDispatch, CloseUserDispatches, AddMarker, DeleteMarker, SendUserLocations.
- Massendaten: SendJobs, SendLicenses, SendAccounts, SendUsers, SendVehicles, DeleteUsers, DeleteVehicles.
- Stream (Server ↔ DBSync mit Cursor).
- Veraltet: AddActivity, SendData, DeleteData.
- **DBSync**: liest Gameserver-Tabellen und überträgt Jobs, Ränge, Benutzer, Fahrzeuge, Lizenzen und Konten (Doku `configuration/dbsync`, ca. 20 KB, hier nicht im Detail ausgewertet).

**Bedienschwächen in FiveNet**
- Viele Events gibt es in Standard-ESX nicht („Not all events collected by FiveNet are available in the standard ESX plugin code“). Server-Betreiber müssen ihre Ressourcen selbst patchen.
- Der Yarn-Builder muss manuell gepatcht werden.
- Der Setup-Ablauf ist mehrstufig: SQL-Eintrag, Token-Registrierung, Superuser-Modus, Einstellungen-Tabs, Plugin-Konfiguration, Event-Patches.

---

## 18. Anhang: auffällige Lücken / Unklarheiten

- Die deutsche Benutzerdoku ist sehr dünn (insgesamt rund 25 KB inklusive Vorlagen-Seite). Qualifikationen, Wiki, Gesetzbücher, Benachrichtigungen, Gruppen, Genehmigungen, Stempel und Heatmap haben keine eigenen Seiten.
- **Formulare** (Dokumente) sind im Code nur Platzhalter.
- **Adresse** im Bürgerprofil (Doku) fehlt im Datenmodell.
- **Gesetzbücher „pro Fraktion“** (Doku) haben im Datenmodell kein Job-Feld.
- **Leitstellen-Modus SIMPLIFIED** und `CentrumType` DELIVERY sind nicht dokumentiert.
- **DataMode** (App-Config) ist nicht dokumentiert.
- Wo die Benutzereinstellungen gespeichert werden, ist nicht verifiziert.
- `GroupsService.ListGroups` hat im proto keine Rechte-Option. Wie die Sichtbarkeit von Gruppen geprüft wird, habe ich nicht verifiziert.
- Statistik-Kategorie `STATS_CATEGORY_CUSTOM` ist ohne Beschreibung.
- Bedienschwächen sind in der Doku kaum benannt. Die oben genannten stammen aus Doku-Hinweisen (Setup, Vorlagen-Fehlerliste, Screenshots-Hinweis) und aus der Struktur von UI und Rechten.
