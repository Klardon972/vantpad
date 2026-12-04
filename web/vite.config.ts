import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
    // Relative Pfade: dieselbe Oberfläche läuft auf dem VantPad-Server (/) und im FiveM-Tablet (cfx-nui-vantpad/web/)
    base: './',
    plugins: [vue()],
    server: {
        port: 5173,
        proxy: { '/api': 'http://localhost:8420' },
    },
    build: { outDir: 'dist', emptyOutDir: true },
});
