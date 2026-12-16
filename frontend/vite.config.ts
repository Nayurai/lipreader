import { defineConfig } from 'vite';

// Im Dev-Betrieb leitet Vite /api und /ws an das Backend weiter (Standard: localhost:8000).
// changeOrigin bleibt aus, damit der Host-Header zur Origin passt (Same-Origin-Prüfung im Backend).
const backend = process.env.LIPREADER_BACKEND ?? 'http://localhost:8000';

export default defineConfig({
  server: {
    port: 5173,
    proxy: {
      '/api': { target: backend },
      '/ws': { target: backend.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
});
