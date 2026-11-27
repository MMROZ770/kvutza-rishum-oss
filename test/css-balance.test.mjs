// כל קובצי ה־CSS: כל סוגר מסולסל נסגר. מיזוג של ענפים השאיר פעם בלוק @media פתוח, והדפדפן התעלם מכל מה שאחריו.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

test('every CSS file has balanced braces (no block left open after a merge)', () => {
  const files = readdirSync(PUBLIC).filter(f => f.endsWith('.css'));
  assert.ok(files.length > 0);
  for (const f of files) {
    const text = readFileSync(path.join(PUBLIC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    let depth = 0;
    for (const ch of text) {
      if (ch === '{') depth += 1;
      else if (ch === '}') { depth -= 1; assert.ok(depth >= 0, `${f}: closing brace without an opening one`); }
    }
    assert.equal(depth, 0, `${f}: ${depth} block(s) left open`);
  }
});
