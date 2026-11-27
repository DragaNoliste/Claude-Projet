/** Settings of the server (environment variables PORT, HOST, DB). */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Project folder (the parent of server/). */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PORT = Number(process.env.PORT || 5173);
// '::' = IPv6 + IPv4 at once (localhost may resolve to ::1 or 127.0.0.1), visible on the local network.
export const HOST = process.env.HOST || '::';
export const DB_FILE = path.resolve(ROOT, process.env.DB || 'data/annotator.db');
export const DIST = path.join(ROOT, 'dist');
