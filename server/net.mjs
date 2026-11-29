/**
 * Where a request really comes from, when the app is published on the internet through a tunnel or a reverse
 * proxy running on the SAME PC (Cloudflare Tunnel, Caddy…). Those connect from the loopback address and add
 * headers with the visitor's address and protocol. The headers are only believed from the loopback address:
 * somebody on the local network cannot fake them.
 */
const loopback = (a) => /^(::1|127\.|::ffff:127\.)/.test(a || '');
const FORWARDED = ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-real-ip', 'forwarded'];

/** The request came through a tunnel / proxy. */
export const viaProxy = (req) => FORWARDED.some((h) => req.headers[h] !== undefined);

/** Address of the visitor (used to slow down password guessing). */
export function clientIp(req) {
  const socket = req.socket.remoteAddress || '?';
  if (!loopback(socket)) return socket;
  // the LAST entry of X-Forwarded-For is the one added by our own proxy
  const xff = String(req.headers['x-forwarded-for'] || '')
    .split(',')
    .pop()
    .trim();
  return String(req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || xff || socket);
}

/** The visitor uses HTTPS (through the tunnel / proxy). */
export function isHttps(req) {
  if (!loopback(req.socket.remoteAddress)) return false;
  const proto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim();
  return proto === 'https' || /"scheme":\s*"https"/.test(String(req.headers['cf-visitor'] || ''));
}

/** Someone sitting at the server PC: direct connection to http://localhost, never through a tunnel / proxy. */
export function atServerPc(req) {
  const host = String(req.headers.host || '').replace(/:\d+$/, '');
  return loopback(req.socket.remoteAddress) && !viaProxy(req) && ['localhost', '127.0.0.1', '[::1]'].includes(host);
}

/** Headers added to every answer. */
export function securityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY'); // the app cannot be shown inside another site
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
}
