import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// npm run dev / build: the normal app; /api is the Node server (proxied to :4000 in development).
// npm run build:preview: one self-contained HTML page that runs without a server (see scripts/build-preview.mjs).
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  resolve: {
    alias: {
      '@server': fileURLToPath(new URL('../server/src', import.meta.url)),
      // The in-page API only goes into the preview build, so the server build needs nothing outside web/.
      '@local': fileURLToPath(new URL(mode === 'preview' ? './src/local/localApi.js' : './src/local/none.js', import.meta.url)),
    },
  },
  server: { port: 5173, proxy: { '/api': 'http://localhost:4000' } },
  build: mode === 'preview'
    ? { outDir: 'dist-preview', assetsInlineLimit: 1e8, cssCodeSplit: false, modulePreload: false,
        rollupOptions: { output: { inlineDynamicImports: true } } }
    : {},
}));
