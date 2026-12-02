# Datenquellen

- `postals.json`: Postleitzahlen der GTA-V-Karte (Code und Koordinaten). Übernommen aus FiveNet (`public/data/postals.json`), Apache-2.0.
- `web/public/map/gta.webp`: Kartenbild aus der GTA-V-Minimap (Grand Theft Auto V, Rockstar Games). Ausdehnung in Spielkoordinaten:
  x −3568,3 … 4995,7, y −4627,7 … 8218,3 (4,18 m pro Pixel). Kalibriert an Landebahnen; geprüft: 94 % der PLZ-Punkte liegen auf Land.
- `vantage-city-laws.json`: Gesetze und Verordnungen von Vantage City (StGB, BGB, BtMG, GSE, WaffG, VollstrG, RAO, StVO, LuftVO; 927 Vorschriften), aus dem Rechtsinformationssystem Vantage City (`data/laws.js`). Wird beim ersten Öffnen des Gesetzbuchs in `vp_law_books`/`vp_laws` übernommen und ist danach in VantPad bearbeitbar.
