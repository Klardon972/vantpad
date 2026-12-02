// Startet den VantPad-Server für lokale Tests mit eigener Konfiguration in .tools/demo
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const demo = join(root, '.tools', 'demo');
const tsx = join(root, 'server', 'node_modules', 'tsx', 'dist', 'cli.mjs');

const child = spawn(process.execPath, [tsx, join(root, 'server', 'src', 'index.ts')], {
    cwd: demo,
    env: { ...process.env, VANTPAD_CONFIG: join(demo, 'config.json'), VANTPAD_WEB: join(root, 'web', 'dist') },
    stdio: 'inherit',
});
child.on('exit', (c) => process.exit(c ?? 0));
