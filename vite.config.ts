import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Development (`npm run dev`): http://localhost:5174 with instant reload while you edit the code.
 * The data requests (/api) go to the real server on port 5173 (PM2), so you work on the real data:
 * sign in with your usual account.
 * Production: `npm run build` → dist/, served by server/index.mjs on port 5173.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Relative base so the production build (dist/) can be opened from any folder.
  base: './',
  server: {
    port: 5174,
    strictPort: true,
    open: false,
    proxy: { '/api': 'http://localhost:5173' },
  },
  preview: {
    port: 5174,
    strictPort: true,
    proxy: { '/api': 'http://localhost:5173' },
  },
});
