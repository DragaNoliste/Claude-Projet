import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
// @ts-ignore plain JavaScript module
import { askPassword } from '../scripts/ask-password.mjs';

const terminal = () => {
  const input = Object.assign(new PassThrough(), { setRawMode: (_: boolean) => {} });
  const output = new PassThrough();
  let shown = '';
  output.on('data', (d) => (shown += d));
  return { input, output, shown: () => shown };
};

test('typing shows stars, backspace corrects, pasted text works, the password is never printed', async () => {
  const t = terminal();
  const answer = askPassword('? ', t.input, t.output);
  for (const key of ['a', 'b', 'x', '\x7f', '\x1b[D', '\x1b[200~pasted-é\x1b[201~', '\r']) t.input.write(key);
  assert.equal(await answer, 'abpasted-é');
  assert.ok(!t.shown().includes('pasted'));
  assert.equal(t.shown().split('*').length - 1, 11);
});

test('Ctrl+C cancels', async () => {
  const t = terminal();
  const answer = askPassword('? ', t.input, t.output);
  t.input.write('\x03');
  await assert.rejects(answer, /cancelled/);
});
