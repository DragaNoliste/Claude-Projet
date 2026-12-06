/**
 * Live updates (Server-Sent Events, built into HTTP: no extra library).
 *
 *   GET /api/events   stays open; the server writes one line per change:
 *     { type: 'kv' | 'project' | 'link', key, action, by, byId, at, client, updated }
 *
 * Every open page receives the changes it is allowed to see and refreshes what depends on them
 * (report of the day, Réservoirs, Avancement…). `client` = the tab that made the change (it ignores its own).
 */
const clients = new Set();

/** A "user" account with a space only receives the changes of that space (and the shared reference data). */
const visible = (c, e) => {
  if (c.site) return /^(partprogress|partweights|partsite|partreceipt|journeycat|journeypart|journeyev):/.test(e.key); // site staff: only the parts follow-up
  if (!c.space) return true;
  const m = /^(report|reportSettings|lastProjectId):([^:]+)/.exec(e.key);
  if (m) return m[2] === c.space;
  if (e.type === 'project') return e.space === c.space;
  return true;
};

export function subscribe(req, res, me) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(`retry: 3000\n\n`);
  const c = { res, space: me.role === 'user' && me.profile ? me.profile : null, site: me.role === 'site' };
  clients.add(c);
  const ping = setInterval(() => res.write(`: ping\n\n`), 25000);
  req.on('close', () => {
    clearInterval(ping);
    clients.delete(c);
  });
}

export function publish(e) {
  const line = `data: ${JSON.stringify(e)}\n\n`;
  for (const c of clients) if (visible(c, e)) c.res.write(line);
}

export const liveClients = () => clients.size;
