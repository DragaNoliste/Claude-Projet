/**
 * Forgotten password — run on the server PC:
 *   npm run reset-password -- <identifiant> <nouveau-mot-de-passe>
 * Without arguments, lists the accounts.
 */
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = new DatabaseSync(path.resolve(ROOT, process.env.DB || 'data/annotator.db'));
const [username, password] = process.argv.slice(2);

if (!username) {
  for (const a of db.prepare('SELECT username, name, role, active FROM accounts ORDER BY role, name').all())
    console.log(`${a.username.padEnd(20)} ${a.name.padEnd(24)} ${a.role}${a.active ? '' : ' (désactivé)'}`);
  console.log('\nUsage : npm run reset-password -- <identifiant> <nouveau-mot-de-passe>');
  process.exit(0);
}
if (!password || password.length < 8) {
  console.error('Mot de passe : 8 caractères minimum.');
  process.exit(1);
}
const acc = db.prepare('SELECT id FROM accounts WHERE username = ? COLLATE NOCASE').get(username);
if (!acc) {
  console.error(`Compte « ${username} » introuvable.`);
  process.exit(1);
}
const salt = crypto.randomBytes(16).toString('hex');
const hash = crypto.scryptSync(password, salt, 64).toString('hex');
db.prepare('UPDATE accounts SET salt = ?, hash = ?, active = 1 WHERE id = ?').run(salt, hash, acc.id);
db.prepare('DELETE FROM sessions WHERE account_id = ?').run(acc.id);
console.log(`Mot de passe de « ${username} » changé. Le compte est actif.`);
