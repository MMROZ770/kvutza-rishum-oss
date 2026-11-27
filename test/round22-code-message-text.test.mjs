// Decision 24.11 ("a message with a code or a link"): no "if you did not ask for it, you may ignore it" sentence.
// The rest of the wording stays, including how long the code or the link is valid.
// The login code and the admission-form code are worded in src/code-messages.mjs (src/main.mjs sends them by SMS and e-mail).
// The resume link is checked end to end in round12-adm-public.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { admissionCodeText, loginCodeText } from '../src/code-messages.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the login code: the exact wording, with its validity and nothing after it', () => {
  assert.equal(loginCodeText('123456'), 'קוד הכניסה למערכת הרישום: 123456\nהקוד תקף ל־30 דקות.');
});

test('the admission-form code: the exact wording, with its validity and nothing after it', () => {
  assert.equal(admissionCodeText('654321'), 'קוד האימות לטופס של ישיבת תומכי תמימים 770: 654321\nהקוד תקף ל־10 דקות.');
});

test('no file in src, public or site says "if you did not ask"', () => {
  const found = [];
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      if (statSync(file).isDirectory()) walk(file);
      else if (/\.(mjs|js|html)$/.test(name) && readFileSync(file, 'utf8').includes('אם לא ביקשת')) found.push(path.relative(ROOT, file));
    }
  };
  for (const dir of ['src', 'public', 'site']) walk(path.join(ROOT, dir));
  assert.deepEqual(found, []);
});
