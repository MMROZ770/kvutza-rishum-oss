// CI: the test files split into shards by how long each takes, not by their order (.github/workflows/ci.yml).
// - The durations: test/durations.json (seconds per file, from a CI run). A file not listed there gets an estimate: its tests x 10
//   seconds, twice that for a browser test (.e2e.). The split (plan below): longest first, each file to the shard with the least
//   so far (LPT), the browser tests and the tests that measure time (they import test/linear.mjs) spread evenly first. The real
//   PostgreSQL test always goes to shard 1, the only shard with the database.
// - A shard runs with the flags of "npm test" in package.json (the concurrency, the timeout per test, the files' pattern), read
//   from there, so the two cannot drift apart.
// - The order its files start in (order below): the longest first, but two browser tests never side by side, nor two tests that
//   measure time, where another file can take the place. On a CI machine with two cores, the four longest files starting together
//   (two of them with a browser) made a timing test and a browser test fail (2026-11-24, the first run split by duration).
// - At the end it prints how long each file took, in the form of test/durations.json, to refresh it from a run.
// usage: node scripts/ci-shards.mjs <shard>/<total>      e.g. node scripts/ci-shards.mjs 2/4
import { readFileSync, globSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const POSTGRES_TEST = 'test/postgres.test.mjs';
const TEST_SECONDS = 10;            // the estimate for a file without a duration, per test (x 2 for a browser test)

/** the flags of "npm test": node --test --test-concurrency=N --test-timeout=MS "<pattern>" */
export function testFlags(pkg) {
  const script = String(pkg?.scripts?.test ?? '');
  const concurrency = Number(/--test-concurrency=(\d+)/.exec(script)?.[1]);
  const timeout = Number(/--test-timeout=(\d+)/.exec(script)?.[1]);
  const pattern = /"([^"]+\.mjs)"/.exec(script)?.[1];
  if (!/^node --test /.test(script) || !concurrency || !timeout || !pattern) throw new Error(`package.json: "npm test" is not in the expected form: ${script}`);
  return { concurrency, timeout, pattern };
}

/** the test files of the pattern, relative to the repository, with forward slashes, sorted */
export const listFiles = (pattern, cwd = ROOT) => globSync(pattern, { cwd }).map(f => f.split(path.sep).join('/')).sort();

/** a file without a measured duration: its top-level tests x 10 seconds, x 2 for a browser test */
export function estimate(file, source) {
  const tests = (source.match(/^\s*(?:test|it)(?:\.(?:skip|only|todo))?\(/gm) ?? []).length;
  return Math.max(1, tests) * TEST_SECONDS * (isBrowser(file) ? 2 : 1);
}

const longestFirst = seconds => (a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1);
const isBrowser = file => /\.e2e\.test\.mjs$/.test(file);

/**
 * The split: every file in exactly one shard. The PostgreSQL test in shard 1. Then, from the longest: the browser tests (.e2e.),
 * each to the shard with the least seconds of browser tests so far, so each shard can run its own one at a time (order below);
 * the other tests that measure time, each to the shard with the fewest of those so far; the rest, each to the shard with the least
 * seconds so far. A tie: the shard with the least seconds, then the lower one; equal durations: by name, so the split is the same
 * everywhere. kind: as kindOf (without it, only the file's name tells a browser test).
 * @param {string[]} files  @param {(file: string) => number} seconds  @param {number} total
 * @param {(file: string) => { browser: boolean, timing: boolean }} [kind]
 * @returns {{ files: string[], seconds: number }[]}   each shard's files from the longest to the shortest
 */
export function plan(files, seconds, total, kind = f => ({ browser: isBrowser(f), timing: false })) {
  if (!Number.isInteger(total) || total < 1) throw new Error(`shards: ${total}`);
  const shards = Array.from({ length: total }, () => ({ files: [], seconds: 0, browser: 0, timing: 0 }));
  const put = (shard, file) => {
    shard.files.push(file);
    shard.seconds += seconds(file);
    if (kind(file).browser) shard.browser += seconds(file);
    if (kind(file).timing) shard.timing += 1;
  };
  const least = key => shards.reduce((min, s) => (s[key] < min[key] || (s[key] === min[key] && s.seconds < min.seconds) ? s : min));
  const rest = files.filter(f => f !== POSTGRES_TEST).sort(longestFirst(seconds));
  if (files.includes(POSTGRES_TEST)) put(shards[0], POSTGRES_TEST);
  for (const file of rest.filter(f => kind(f).browser)) put(least('browser'), file);
  for (const file of rest.filter(f => !kind(f).browser && kind(f).timing)) put(least('timing'), file);
  for (const file of rest.filter(f => !kind(f).browser && !kind(f).timing)) put(least('seconds'), file);
  return shards.map(s => ({ files: s.files.sort(longestFirst(seconds)), seconds: s.seconds }));
}

/** what a file is, for the order: a browser test (.e2e.), and a test that measures time (it imports test/linear.mjs) */
export const kindOf = (file, source) => ({ browser: isBrowser(file), timing: /['"]\.\/linear\.mjs['"]/.test(source) });
const clash = (a, b) => (a.browser && b.browser) || (a.timing && b.timing);

/**
 * The order a shard's files start in, as node:test starts them: the first `concurrency` at once, then the next each time one
 * ends. Simulated with the durations: each free place takes, of the files left, the longest of those that clash with none running
 * (two browser tests, or two tests that measure time), or, if every one clashes, the one with the fewest clashes. When no browser
 * test runs, the next one starts (a shard's browser tests take most of its time, one after another, or they would pile up at its
 * end side by side).
 * @param {string[]} files  @param {(file: string) => number} seconds  @param {(file: string) => { browser: boolean, timing: boolean }} kind
 * @returns {{ files: string[], seconds: number, clashes: number, schedule: { file: string, start: number, end: number }[] }}
 *   seconds: the simulated time of the shard; clashes: the pairs side by side that should not be; schedule: the simulation
 */
export function order(files, seconds, kind, concurrency) {
  const left = [...files].sort(longestFirst(seconds));
  const running = [];                       // { file, start, end }
  const schedule = [];
  let now = 0, clashes = 0;
  while (left.length) {
    if (running.length >= concurrency) {
      running.sort((a, b) => a.end - b.end);
      now = running.shift().end;
    }
    const count = f => running.filter(r => clash(kind(f), kind(r.file))).length;
    const browserNext = !running.some(r => kind(r.file).browser) && left.some(f => kind(f).browser);
    const rank = f => count(f) * 2 + (browserNext && !kind(f).browser ? 1 : 0);
    let best = 0;
    for (let i = 1; i < left.length; i++) if (rank(left[i]) < rank(left[best])) best = i;
    const [file] = left.splice(best, 1);
    clashes += count(file);
    const item = { file, start: now, end: now + seconds(file) };
    running.push(item);
    schedule.push(item);
  }
  return { files: schedule.map(s => s.file), seconds: Math.max(0, ...schedule.map(s => s.end)), clashes, schedule };
}

/** seconds per file: test/durations.json, or the estimate */
export function durations(files, cwd = ROOT) {
  const known = JSON.parse(readFileSync(path.join(cwd, 'test', 'durations.json'), 'utf8')).seconds;
  const out = new Map();
  for (const f of files) out.set(f, typeof known[f] === 'number' ? known[f] : estimate(f, readFileSync(path.join(cwd, f), 'utf8')));
  return out;
}

async function main() {
  const m = /^(\d+)\/(\d+)$/.exec(process.argv[2] ?? '');
  if (!m || Number(m[1]) < 1 || Number(m[1]) > Number(m[2])) throw new Error('usage: node scripts/ci-shards.mjs <shard>/<total>, e.g. 2/4');
  const [shard, total] = [Number(m[1]), Number(m[2])];
  const flags = testFlags(JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')));
  const files = listFiles(flags.pattern);
  const secs = durations(files);
  const kinds = new Map(files.map(f => [f, kindOf(f, readFileSync(path.join(ROOT, f), 'utf8'))]));
  const shards = plan(files, f => secs.get(f), total, f => kinds.get(f));
  const mine = shards[shard - 1];
  const start = order(mine.files, f => secs.get(f), f => kinds.get(f), flags.concurrency);
  console.log(`Shard ${shard}/${total}: ${mine.files.length} of ${files.length} files, about ${Math.round(mine.seconds)} seconds of tests `
    + `(the shards: ${shards.map(s => Math.round(s.seconds)).join(', ')}), ${flags.concurrency} at a time, ${flags.timeout} ms a test; `
    + `about ${Math.round(start.seconds)} seconds by the order, ${start.clashes} side by side that should not be.`);
  // In CI, the shard with the PostgreSQL test must have the database: without it, the test fails instead of skipping itself
  if (process.env.GITHUB_ACTIONS === 'true' && mine.files.includes(POSTGRES_TEST)) process.env.RISHUM_TEST_DATABASE_REQUIRED = '1';

  // The migrated database the tests copy (src/db.mjs) is built once here, before the files start: otherwise the first files build it
  // at the same time, each for itself. The variable is the one the test runner sets in a test file's process. A failure is no reason
  // to stop: each file then builds it, as without this step.
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e',
      `const { openMemoryDb } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src', 'db.mjs')).href)}); await (await openMemoryDb()).close();`],
    { stdio: 'inherit', env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' } });
  } catch (error) {
    console.log(`(the test database was not built ahead: ${error.message})`);
  }

  const { run } = await import('node:test');
  const { spec } = await import('node:test/reporters');
  const took = new Map();
  let success = true;
  const stream = run({ files: start.files.map(f => path.join(ROOT, f)), concurrency: flags.concurrency, timeout: flags.timeout, cwd: ROOT });
  stream.on('test:summary', s => {
    if (s.file) took.set(path.relative(ROOT, s.file).split(path.sep).join('/'), Math.round(s.duration_ms / 100) / 10);
    else success = s.success;
  });
  const reported = new Promise(resolve => stream.compose(spec).on('end', resolve).pipe(process.stdout));
  await reported;
  console.log('::group::How long each file took (seconds), for test/durations.json');
  for (const [f, s] of [...took].sort((a, b) => b[1] - a[1])) console.log(`${String(s).padStart(7)}  ${f}`);
  console.log(JSON.stringify(Object.fromEntries([...took].sort((a, b) => (a[0] < b[0] ? -1 : 1)))));
  console.log('::endgroup::');
  if (!success || took.size !== mine.files.length) {
    if (took.size !== mine.files.length) console.log(`::error::${mine.files.length - took.size} of the shard's files reported no result`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
