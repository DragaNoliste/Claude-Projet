import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Development (`npm run dev`): http://localhost:5174 with instant reload while you edit the code.
 * The data requests (/api) go to the real server on port 5173 (PM2), so you work on the real data:
 * sign in with your usual account.
 * Production: `npm run build` → dist/, served by server/index.mjs on port 5173.
 *
 * Cloud version (under construction): `npm run dev:cloud` → http://localhost:5175, `npm run build:cloud` →
 * dist-cloud/. It talks to Supabase (.env.local) and never to the local server or its data.
 */
export default defineConfig(({ mode }) => {
  const cloud = mode === 'cloud';
  const proxy: Record<string, string> = cloud ? {} : { '/api': 'http://localhost:5173' };
  return {
    plugins: [react(), tailwindcss()],
    // Relative base so the production build (dist/) can be opened from any folder.
    base: './',
    build: { outDir: cloud ? 'dist-cloud' : 'dist' },
    server: { port: cloud ? 5175 : 5174, strictPort: true, open: false, proxy },
    preview: { port: cloud ? 5175 : 5174, strictPort: true, proxy },
  };
});
