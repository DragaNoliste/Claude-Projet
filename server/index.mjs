/**
 * Controle Production — local server (entry point)
 *
 *  - serves the built app (dist/) on http://localhost:5173 and on the local network
 *  - stores ALL data in an SQLite file: data/annotator.db (projects, reports, spaces, accounts,
 *    settings and every image). Uses Node's built-in SQLite (node:sqlite), no dependency.
 *
 *   node server/index.mjs                          # PORT=5173 HOST=:: DB=data/annotator.db by default
 *   PORT=5180 DB=data/test.db node server/index.mjs
 *
 * Files:  config.mjs (settings) · database.mjs (tables, queries) · http.mjs (helpers)
 *         auth.mjs (logins, accounts) · api.mjs (data routes) · static.mjs (the web app)
 *
 * Nothing leaves the local network: there is no remote service.
 */
import http from 'node:http';
import { DB_FILE, HOST, PORT } from './config.mjs';
import { db, q } from './database.mjs';
import { send } from './http.mjs';
import { api } from './api.mjs';
import { serveStatic } from './static.mjs';
import { scheduleBackups } from './backup.mjs';
import { securityHeaders } from './net.mjs';

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    securityHeaders(req, res);
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else serveStatic(req, res, url);
  } catch (e) {
    console.error(new Date().toISOString(), req.method, url.pathname, e);
    if (!res.headersSent) send(res, 500, { error: String(e.message || e) });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`[ERREUR] Le port ${PORT} est déjà utilisé (l'application tourne peut-être déjà).`);
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const c = q.counts.get();
  console.log(`Controle Production — http://localhost:${PORT}  (réseau : http://<IP-du-PC>:${PORT})`);
  console.log(`Base SQLite : ${DB_FILE}  —  ${c.projects} projet(s), ${c.reports} rapport(s), ${c.blobs} image(s), ${(c.bytes / 1048576).toFixed(1)} Mo`);
  scheduleBackups();
  if (!q.accCount.get().n) console.log(`Premier démarrage : ouvrez http://localhost:${PORT} sur ce PC pour créer le compte administrateur.`);
});

const close = () => {
  server.close();
  try {
    db.close();
  } catch {}
  process.exit(0);
};
process.on('SIGINT', close);
process.on('SIGTERM', close);
