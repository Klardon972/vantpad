import { defineConfig } from 'vitest/config';

// E2E-Tests richten jeweils eine eigene Datenbank ein; parallel laufen sie gegen dieselbe MariaDB.
// Großzügige Zeitlimits, damit eine langsame Testmaschine keine Fehlalarme erzeugt.
export default defineConfig({
    test: {
        testTimeout: 30_000,
        hookTimeout: 60_000,
    },
});
