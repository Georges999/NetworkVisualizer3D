import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  // Relative, so the demo also works from a subfolder such as GitHub Pages.
  base: './',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: { port: 5173, strictPort: true, proxy: { '/ws': { target: 'ws://127.0.0.1:4780', ws: true } } },
});
