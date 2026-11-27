// CI: the test files split into shards by duration (scripts/ci-shards.mjs, .github/workflows/ci.yml). Every file runs exactly once,
// the shards come out even, the real PostgreSQL test is always in shard 1 (the only one with the database), and the flags are those
// of "npm test".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { plan, order, kindOf, durations, estimate, listFiles, testFlags, POSTGRES_TEST } from '../scripts/ci-shards.mjs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');

test('the flags come from "npm test" in package.json, and a script in another form is refused', () => {
  assert.deepEqual(testFlags(pkg), { concurrency: 4, timeout: 300_000, pattern: 'test/**/*.test.mjs' });
  assert.throws(() => testFlags({ scripts: { test: 'node --test "test/**/*.test.mjs"' } }), /not in the expected form/);
  assert.throws(() => testFlags({ scripts: {} }), /not in the expected form/);
});

test('the real test files: every file in exactly one shard, for 1 to 6 shards; the PostgreSQL test in shard 1; the shards even', () => {
  const files = listFiles(testFlags(pkg).pattern);
  assert.ok(files.length > 100 && files.includes(POSTGRES_TEST) && files.includes('test/ci-shards.test.mjs'), `${files.length} files`);
  const secs = durations(files);
  const seconds = f => secs.get(f);
  const kinds = new Map(files.map(f => [f, kindOf(f, readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'))]));
  const kind = f => kinds.get(f);
  assert.ok(kind('test/round22-mail-incoming.test.mjs').timing && !kind('test/round22-mail-incoming.test.mjs').browser);
  assert.deepEqual(kind('test/round22-status.e2e.test.mjs'), { browser: true, timing: false });
  for (let total = 1; total <= 6; total++) {
    const shards = plan(files, seconds, total, kind);
    assert.equal(shards.length, total);
    const all = shards.flatMap(s => s.files);
    assert.equal(all.length, files.length, `${total} shards: no file twice`);
    assert.deepEqual([...all].sort(), files, `${total} shards: every file`);
    assert.ok(shards[0].files.includes(POSTGRES_TEST), `${total} shards: the PostgreSQL test in shard 1`);
    // even: the longest shard is longer than the shortest by less than one file (each file went to the shortest shard so far)
    const sums = shards.map(s => s.seconds);
    const longest = Math.max(...files.map(seconds));
    assert.ok(Math.max(...sums) - Math.min(...sums) <= longest, `${total} shards: ${sums.map(Math.round)}`);
    for (const s of shards) {
      assert.ok(Math.abs(s.seconds - s.files.reduce((a, f) => a + seconds(f), 0)) < 1e-6);
      assert.deepEqual(s.files, [...s.files].sort((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1)), 'the longest file first');
      // the order a shard starts its files in has each of them once
      assert.deepEqual([...order(s.files, seconds, kind, 4).files].sort(), [...s.files].sort());
    }
    // the browser tests spread: no shard has more browser-test seconds than another by more than its longest browser test
    const browser = shards.map(s => s.files.filter(f => kind(f).browser).reduce((a, f) => a + seconds(f), 0));
    assert.ok(Math.max(...browser) - Math.min(...browser) <= Math.max(...files.filter(f => kind(f).browser).map(seconds)), `${total}: ${browser.map(Math.round)}`);
    // and the tests that measure time: one more in a shard than in another at most
    const timing = shards.map(s => s.files.filter(f => kind(f).timing).length);
    assert.ok(Math.max(...timing) - Math.min(...timing) <= 1, `${total}: ${timing}`);
  }
  // the same split every time (the shards run on different machines, each computes it for itself)
  assert.deepEqual(plan([...files].reverse(), seconds, 4, kind), plan(files, seconds, 4, kind));
});

test('the order a shard starts its files in: the longest first, never two browser tests or two timing tests side by side when another file can go', () => {
  const secs = { 'test/b1.e2e.test.mjs': 100, 'test/b2.e2e.test.mjs': 90, 'test/n1.test.mjs': 80, 'test/n2.test.mjs': 60, 'test/t1.test.mjs': 45, 'test/t2.test.mjs': 40, 'test/n3.test.mjs': 10 };
  const kind = f => ({ browser: f.includes('.e2e.'), timing: /\/t\d/.test(f) });
  const o = order(Object.keys(secs), f => secs[f], kind, 2);
  // b1 (a browser test starts when none runs) and n1 (b2 would be beside b1); n2 at 80; b2 at 100, once b1 is done; t1 at 140;
  // t2 at 185, once t1 is done (n3 is shorter); n3 at 190
  assert.deepEqual(o.files, ['test/b1.e2e.test.mjs', 'test/n1.test.mjs', 'test/n2.test.mjs', 'test/b2.e2e.test.mjs', 'test/t1.test.mjs', 'test/t2.test.mjs', 'test/n3.test.mjs']);
  assert.deepEqual([o.seconds, o.clashes], [225, 0]);
  const overlap = (a, b) => a.start < b.end && b.start < a.end;
  for (const a of o.schedule) for (const b of o.schedule) {
    if (a === b || !overlap(a, b)) continue;
    assert.ok(!(kind(a.file).browser && kind(b.file).browser) && !(kind(a.file).timing && kind(b.file).timing), `${a.file} beside ${b.file}`);
  }
  // when every file left clashes, the one with the fewest goes (nothing waits: node:test fills every free place)
  const only = order(['test/x.e2e.test.mjs', 'test/y.e2e.test.mjs'], () => 10, kind, 2);
  assert.deepEqual([only.files.length, only.clashes, only.seconds], [2, 1, 10]);
});

test('the split on a small example: longest first, each to the shortest shard; PostgreSQL in shard 1 whatever its duration', () => {
  const secs = { 'test/a.test.mjs': 50, 'test/b.test.mjs': 40, 'test/c.test.mjs': 30, 'test/d.test.mjs': 20, 'test/e.test.mjs': 10, [POSTGRES_TEST]: 5 };
  const shards = plan(Object.keys(secs), f => secs[f], 2);
  // PostgreSQL to shard 1 (5); a to shard 2 (0 < 5); b, c to shard 1 (5 < 50, 45 < 50); d, e to shard 2 (50 < 75, 70 < 75)
  assert.deepEqual(shards.map(s => s.files), [
    ['test/b.test.mjs', 'test/c.test.mjs', POSTGRES_TEST],
    ['test/a.test.mjs', 'test/d.test.mjs', 'test/e.test.mjs'],
  ]);
  assert.deepEqual(shards.map(s => s.seconds), [75, 80]);
  assert.throws(() => plan(Object.keys(secs), f => secs[f], 0), /shards/);
});

test('a file without a measured duration: its tests x 10 seconds, a browser test x 2', () => {
  const src = "import test from 'node:test';\ntest('a', () => {});\ntest.skip('b', () => {});\n  test(`c ${1}`, async t => { await t.test('inner', () => {}); });\n";
  assert.equal(estimate('test/x.test.mjs', src), 30);
  assert.equal(estimate('test/x.e2e.test.mjs', src), 60);
  assert.equal(estimate('test/empty.test.mjs', ''), 10);
  const known = JSON.parse(readFileSync(new URL('durations.json', import.meta.url), 'utf8')).seconds;
  const files = listFiles(testFlags(pkg).pattern);
  const missing = files.find(f => !(f in known));
  if (missing) assert.equal(durations([missing]).get(missing), estimate(missing, readFileSync(new URL(`../${missing}`, import.meta.url), 'utf8')));
  for (const [f, s] of Object.entries(known)) assert.ok(typeof s === 'number' && s >= 0, `${f}: ${s}`);
});

test('ci.yml: 4 shards everywhere, run by the script; PostgreSQL and its address only in shard 1; the docs-only leg kept', () => {
  assert.match(ci, /format\('Tests shard \{0\}\/4', matrix\.shard\)/);
  assert.match(ci, /'\[0\]' \|\| '\[1, 2, 3, 4\]'/);
  assert.match(ci, /run: node scripts\/ci-shards\.mjs \$\{\{ matrix\.shard \}\}\/4\r?\n/);
  assert.match(ci, /image: \$\{\{ matrix\.shard == 1 && 'postgres:17' \|\| '' \}\}/);
  assert.match(ci, /RISHUM_TEST_DATABASE_URL: \$\{\{ matrix\.shard == 1 && 'postgresql:\/\/[^']+' \|\| '' \}\}/);
  assert.match(ci, /Tests not needed \(docs only\)/);
  assert.match(ci, /name: Rishum tests/);
  assert.match(ci, /playwright install --with-deps chromium/);
  assert.match(ci, /key: playwright-\$\{\{ runner\.os \}\}-\$\{\{ steps\.image\.outputs\.os \}\}-\$\{\{ hashFiles\('package-lock\.json'\) \}\}/);
  assert.match(ci, /echo "os=\$\{ImageOS:-unknown\}" >> "\$GITHUB_OUTPUT"/);
  assert.doesNotMatch(ci, /node --test /, 'the flags are read from package.json, not written here again');
});
