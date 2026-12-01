/**
 * Forgotten cloud password of an ADMINISTRATOR: run by the owner, in a terminal, on this PC.
 *
 *   npm run cloud:password
 *
 * Needs the secret key (.env.migration.local). The new password is typed in the terminal (hidden), sent only to
 * your Supabase project, never written to a file or displayed.
 */
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { createClient } from '@supabase/supabase-js';
import { askPassword } from './ask-password.mjs';
import { servePasswordPage } from './password-page.mjs';

const stop = (text) => {
  console.error(text);
  process.exit(1);
};
const url = (process.env.VITE_SUPABASE_URL || '').trim().replace(/\/(rest\/v1)?\/?$/, '');
const secret = (process.env.SUPABASE_SECRET_KEY || '').trim();
if (!url || !secret.startsWith('sb_secret_')) stop('Needs .env.local and .env.migration.local (secret key).');
// "--page": the password is typed in a page of your browser instead of the terminal
const page = process.argv.includes('--page');
if (!page && !process.stdin.isTTY) stop('Run this command yourself in a terminal window.');

const ask = (question) =>
  new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });

const db = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
const must = ({ data, error }) => {
  if (error) throw new Error(error.message);
  return data;
};

try {
  const members = must(await db.from('memberships').select('user_id').eq('role', 'admin').eq('active', true));
  const admins = [];
  for (const m of members) admins.push(must(await db.auth.admin.getUserById(m.user_id)).user);
  if (!admins.length) stop('No active administrator found.');
  if (page) {
    if (admins.length > 1) stop('Several administrators: use the terminal version (npm run cloud:password).');
    const [admin] = admins;
    const served = await servePasswordPage({ account: admin.email, change: async (password) => void must(await db.auth.admin.updateUserById(admin.id, { password })) });
    console.log(`\nA page opens in your browser. If it does not, copy this address into it:\n${served.url}\n\nKeep this window open until the page says the password is changed (10 minutes at most).`);
    spawn('cmd', ['/c', 'start', '', served.url], { stdio: 'ignore', detached: true }).unref();
    console.log((await served.done) ? `Password changed for ${admin.email}.` : 'Nothing was changed (time out).');
    process.exit(0);
  }
  console.log('\nAdministrator account(s):');
  admins.forEach((a, i) => console.log(`  ${i + 1}. ${a.email}`));
  const choice = admins.length === 1 ? 1 : Number(await ask('Number of the account: '));
  const admin = admins[choice - 1];
  if (!admin) stop('Unknown number: nothing was changed.');
  console.log('\nType your new password (12 characters or more), then press Enter. Each character shows as *.');
  const first = await askPassword('New password : ');
  if (first.length < 12 || first.length > 72) stop(`You typed ${first.length} characters; 12 to 72 are needed. Nothing was changed.`);
  if ((await askPassword('Type it again: ')) !== first) stop('The two passwords differ: nothing was changed.');
  must(await db.auth.admin.updateUserById(admin.id, { password: first }));
  console.log(`\nPassword changed for ${admin.email}. Sign in with it now.`);
} catch (e) {
  stop(`\nNothing was changed: ${e.message}`);
}
