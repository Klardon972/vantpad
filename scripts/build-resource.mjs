// Baut den Notbetrieb in die FiveM-Resource:
//  - resource/vantpad/server/fallback.js   (VantPad-Server als eine Datei, läuft im FiveM-Server mit Node 22)
//  - resource/vantpad/server/data/          (Postleitzahlen, Gesetze, Fahrzeugmodelle)
//  - resource/vantpad/web/                  (Oberfläche für das Tablet im Notbetrieb)
// Aufruf: node scripts/build-resource.mjs   (vorher: cd web && npm run build)
import { build } from '../server/node_modules/esbuild/lib/main.js';
import { cpSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const res = join(root, 'resource', 'vantpad');

await build({
    entryPoints: [join(root, 'server', 'src', 'fallback.ts')],
    outfile: join(res, 'server', 'fallback.js'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    // FiveM lädt alle JS-Dateien einer Resource in einen gemeinsamen Gültigkeitsbereich, zusammen mit eigenen Hilfsnamen
    // (_i, _f, _r …). Als IIFE gelangt kein einziger Name nach außen, sonst: "Identifier '_i' has already been declared".
    format: 'iife',
    minify: true,
    legalComments: 'none',
    logLevel: 'warning',
    // FiveM-Server liefert kein import.meta in CommonJS; Pfade setzt fallback.ts selbst
    define: { 'import.meta.dirname': '"."' },
});

rmSync(join(res, 'server', 'data'), { recursive: true, force: true });
mkdirSync(join(res, 'server', 'data'), { recursive: true });
for (const f of ['postals.json', 'vantage-city-laws.json', 'vehicles.json']) cpSync(join(root, 'server', 'data', f), join(res, 'server', 'data', f));

const dist = join(root, 'web', 'dist');
if (!existsSync(join(dist, 'index.html'))) throw new Error('web/dist fehlt – zuerst "cd web && npm run build" ausführen.');
rmSync(join(res, 'web'), { recursive: true, force: true });
cpSync(dist, join(res, 'web'), { recursive: true });

const kb = (p) => Math.round(statSync(p).size / 1024);
console.log(`Notbetrieb gebaut: server/fallback.js ${kb(join(res, 'server', 'fallback.js'))} KB, Oberfläche nach resource/vantpad/web`);
