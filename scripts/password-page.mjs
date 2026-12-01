/**
 * A one-time page on THIS PC to type a new password, for when typing in a terminal does not work.
 * It listens on 127.0.0.1 only, under a random address, accepts one successful change and then stops.
 */
import { randomBytes } from 'node:crypto';
import http from 'node:http';

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const html = (body) => `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Nouveau mot de passe</title>
<style>body{font:16px system-ui;background:#10163a;color:#e8ecf8;display:flex;justify-content:center;padding:40px 16px}
main{width:100%;max-width:420px}label{display:block;margin:14px 0 4px}input[type=password],input[type=text]{width:100%;box-sizing:border-box;padding:10px;font-size:16px}
button{margin-top:18px;width:100%;padding:12px;font-size:16px;background:#e5532f;color:#fff;border:0;border-radius:6px;cursor:pointer}
.err{background:#5b1720;padding:10px;border-radius:6px}.ok{background:#11452c;padding:14px;border-radius:6px}</style><main>${body}</main></html>`;
const form = (account, error = '') =>
  html(`<h2>Nouveau mot de passe</h2><p>Compte : <b>${escape(account)}</b></p>${error ? `<p class="err">${escape(error)}</p>` : ''}
<form method="post" autocomplete="off">
<label for="a">Nouveau mot de passe (12 caractères minimum)</label><input id="a" name="a" type="password" required autofocus autocomplete="new-password">
<label for="b">Le même, une deuxième fois</label><input id="b" name="b" type="password" required autocomplete="new-password">
<label><input type="checkbox" onclick="for (const i of [a, b]) i.type = this.checked ? 'text' : 'password'"> Afficher</label>
<button>Changer le mot de passe</button></form>`);

/**
 * @param account  shown on the page
 * @param change   (password) => Promise, does the change
 * @returns { url, done: Promise<boolean>, close }
 */
export function servePasswordPage({ account, change, minutes = 10 }) {
  const token = randomBytes(24).toString('base64url');
  let finish;
  const done = new Promise((resolve) => (finish = resolve));
  let host = '';
  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Frame-Options': 'DENY',
        // "same-origin", not "no-referrer": with the latter, browsers send "Origin: null" with the form
        'Referrer-Policy': 'same-origin',
        Connection: 'close',
      });
      res.end(body);
    };
    // what was sent is always read to the end (and only the beginning kept): answering earlier cuts the connection
    let body = '';
    for await (const chunk of req) if (body.length <= 4000) body += chunk;
    // only this exact page, opened from this PC (a web site cannot guess the address)
    if (req.headers.host !== host || req.url !== `/${token}`) return send(404, html('<p>Introuvable.</p>'));
    if (req.method === 'GET') return send(200, form(account));
    if (req.method !== 'POST' || (req.headers.origin && req.headers.origin !== `http://${host}`)) return send(405, html('<p>Refusé.</p>'));
    if (body.length > 4000) return send(413, form(account, 'Texte trop long.'));
    const p = new URLSearchParams(body);
    const a = p.get('a') ?? '';
    if (a.length < 12 || a.length > 72) return send(200, form(account, `${a.length} caractères : il en faut entre 12 et 72.`));
    if (a !== p.get('b')) return send(200, form(account, 'Les deux mots de passe sont différents.'));
    try {
      await change(a);
    } catch (e) {
      return send(200, form(account, `Rien n’a été changé : ${e.message}`));
    }
    send(200, html('<p class="ok"><b>Mot de passe changé.</b><br>Enregistrez-le dans votre gestionnaire de mots de passe, puis connectez-vous. Vous pouvez fermer cet onglet.</p>'));
    close(true);
  });
  const timer = setTimeout(() => close(false), minutes * 60000);
  const close = (ok) => {
    clearTimeout(timer);
    server.close();
    finish(ok);
  };
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      host = `127.0.0.1:${server.address().port}`;
      resolve({ url: `http://${host}/${token}`, done, close: () => close(false) });
    });
  });
}
