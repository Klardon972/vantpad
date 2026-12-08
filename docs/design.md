# VantPad Designsystem „Nachtdienst“ (Version 2)

## Brief
Verwaltungstablet für VantageRP (deutscher GTA-RP-Server). Nutzer: Polizei, Rettungsdienst, Justiz, Werkstatt, die im Dienst schnell Daten brauchen. Hauptaufgabe: in Sekunden nachschlagen, eintragen, disponieren. Die Marke ist VantageRP: breite, schwere Wortmarke in Silber, „RP“ in violettem Glitzer, dunkles Signet.

Version 1 wurde abgelehnt: neutral-graues Standard-Dark-UI, gleichförmige Kacheln, Großbuchstaben-Labels, keine Markenidentität, zu wenig Information pro Fläche.

## Farbe
| Name | Hex | Rolle |
|---|---|---|
| Nacht | `#0c0a12` | Grund, violett getönt aus dem Signet |
| Asphalt | `#14111d` | Flächen erster Ebene |
| Schiefer | `#1d1928` | Erhöhte Flächen, Eingaben |
| Silber | `#ece9f4` | Text, Wortmarke |
| Vantage-Violett | `#8b5cf6` | Marke, Auswahl, Fokus (aus dem „RP“) |
| Glut | `#f5a524` | Einsätze, Warnungen, „im Dienst“-Akzent der Leitstelle |

Statusfarben (Dienst, Fahndung, Fehler) sind funktional, nie Deko. Fraktionsfarbe nur als Kennung (Wappenstreifen, Rangabzeichen).

## Schrift
- **Unbounded** (breit, geometrisch) nur für Wortmarke, Seitentitel und große Kennzahlen. Nimmt die breite VANTAGE-Wortmarke auf.
- **Instrument Sans** für alles andere, Tabellenziffern aktiv.
- Keine Monospace-Labels, keine Versal-Labels. Kennungen (Kennzeichen, Aktenzeichen) bekommen eigene Darstellungen statt Mono-Schrift.

## Layout
```
┌──────────┬──────────────────────────────────────────────┐
│ Signet   │ Kopfleiste: Seitentitel (Unbounded) · Suche  │
│ VANTAGE  │ · Dienststatus · Uhr                         │
│ RP       ├──────────────────────────────────────────────┤
│──────────│ Inhalt: linksbündig, Zeilenlisten statt      │
│ Ausweis  │ Kacheln, Spalten nur wo Inhalte nebeneinander │
│ (Rang-   │ verglichen werden                            │
│ abzeichen│                                              │
│ Fraktion)│                                              │
│──────────│                                              │
│ Navigation                                              │
└──────────┴──────────────────────────────────────────────┘
```
Linksbündig. Dichte Zeilen, klare Gruppen über Abstand und eine Haarlinie, nicht über Rahmen um alles.

## Das eine Besondere
Der **Dienstausweis** oben in der Seitenleiste: Signet, Wortmarke, darunter die Karte des angemeldeten Charakters mit Fraktionsstreifen, Rangabzeichen (Balken = Rangstufe relativ zur Fraktion) und Dienststatus. Alles andere bleibt ruhig.

## Informationsträger statt Deko
- Rangabzeichen: Anzahl gefüllter Balken = Stufe in der Fraktion.
- Kennzeichen: echte Schildoptik (San-Andreas-Stil), weil Beamte Kennzeichen visuell abgleichen.
- Status: Punkt plus Text, nie nur Farbe.

## Bewegung
Nur auf Handlung: Palette öffnen, Zeile aufklappen, Speichern bestätigt. Einzige Ladeanimation: der Ausweis beim Anmelden.

## Version 3 (Dezember 2026): ruhiger, weniger „KI-Optik“
- Kein Lichtkegel und kein Korn im Hintergrund, keine Verläufe auf Knöpfen, Ausweis, Navigation und Kopfleiste.
- Unbounded nur noch für die Wortmarke. Seitentitel, Kennzahlen und Uhr in Instrument Sans.
- Chips mit Umriss statt grauer Pillen; Auswahlfläche (`--surface-3`) leicht violett getönt statt grau.
- Übersicht als Dienststellen-Seite: Kennzahlenleiste, Tagesmeldung, offene Einsätze und Dienstliste als Tabellen, rechts Bestätigungen und Personalbewegungen.
- Hochkant-Tablet im Spiel: Seitenverhältnis 3:4 (bei 1920×1080 etwa 700×935).
- Logo (06.12.): Originalgrafik von Konstantin (`web/public/brand/logo.png`, silbernes VANTAGE + violettes Glitzer-RP), `logo-dark.png` mit dunklem VANTAGE fürs helle Design. Das alte Signet ist entfernt. Favicon = RP aus dem Logo.
