// A migration that already ran in production never changes: production records it as done and will not run it again.
// (Round 8: SQL appended to 013 after it was deployed never reached production.) New schema changes go in a new file,
// and every file is listed in db/migrations/released.json with its fingerprint.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

test('released migrations are unchanged, and every migration is listed', () => {
  const dir = new URL('../db/migrations/', import.meta.url);
  const released = JSON.parse(readFileSync(new URL('released.json', dir), 'utf8'));
  const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  for (const f of files) {
    const hash = createHash('sha256').update(readFileSync(new URL(f, dir), 'utf8').replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);
    assert.ok(released[f], `${f} is not listed in db/migrations/released.json (add it after the first deploy)`);
    assert.equal(hash, released[f], `${f} changed after it was released. Put the change in a new migration file.`);
  }
});
