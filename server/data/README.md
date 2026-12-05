# Datenquellen

- `postals.json`: Postleitzahlen der GTA-V-Karte (Code und Koordinaten). Übernommen aus FiveNet (`public/data/postals.json`), Apache-2.0.
- `web/public/map/gta.webp`: Kartenbild aus der GTA-V-Minimap (Grand Theft Auto V, Rockstar Games). Ausdehnung in Spielkoordinaten:
  x −4230,8 … 4958,2, y −5140,2 … 8455,8 (≈4,47 m pro Pixel). Kalibriert an den PLZ-Punkten: 99 % liegen auf Land (Gegenprobe mit zurückgehaltener Hälfte: 99,3 %; die alte Ausdehnung kam nur auf 79 %).
- `vantage-city-laws.json`: Gesetze und Verordnungen von Vantage City (StGB, BGB, BtMG, GSE, WaffG, VollstrG, RAO, StVO, LuftVO; 927 Vorschriften), aus dem Rechtsinformationssystem Vantage City (`data/laws.js`). Wird beim ersten Öffnen des Gesetzbuchs in `vp_law_books`/`vp_laws` übernommen und ist danach in VantPad bearbeitbar.
