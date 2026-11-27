// CI: a change of documentation only skips the test shards (scripts/ci-changed.mjs, .github/workflows/ci.yml).
// Every doubt must run all the tests: those cases are the point of this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { decide, diffRange, isDoc, previousPassed } from '../scripts/ci-changed.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'ci-changed.mjs');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const ZERO = '0'.repeat(40);
const push = { event: 'push', before: A, after: B };
const pr = { event: 'pull_request', prBase: A, prHead: B };
const listing = files => () => files;
const passed = async () => ({ ok: true, reason: 'passed' });

test('documentation only: the shards may be skipped', async () => {
  const files = ['README.md', 'HANDOFF-web.md', 'docs/decisions.md', 'docs/plans/x.md', '.claude/agents/worker.md', 'android/README.md'];
  assert.equal((await decide(pr, listing(files))).docsOnly, true);
  assert.equal((await decide(push, listing(files), passed)).docsOnly, true);
});

test('documentation and code together: all the tests run', async () => {
  assert.equal((await decide(push, listing(['docs/decisions.md', 'src/server.mjs']), passed)).docsOnly, false);
  assert.equal((await decide(pr, listing(['HANDOFF.md', '.github/workflows/ci.yml']))).docsOnly, false);
  assert.equal((await decide(pr, listing(['README.md', 'package.json']))).docsOnly, false);
});

test('docs/pdf-design/ (will hold the samples the PDF tests compare against) is not documentation', async () => {
  assert.equal(isDoc('docs/pdf-design/attendance.png'), false);
  assert.equal(isDoc('docs/pdf-design/attendance.pdf'), false);
  assert.equal(isDoc('docs/pdf-design/notes.md'), false);
  assert.equal((await decide(pr, listing(['docs/decisions.md', 'docs/pdf-design/attendance.png']))).docsOnly, false);
});

test('a .md file the server serves or the code and tests read is not documentation', () => {
  for (const f of ['public/help.md', 'site/terms.md', 'src/notes.md', 'test/fixtures/a.md', 'db/migrations/notes.md', 'dist/apk/notes.md']) {
    assert.equal(isDoc(f), false, f);
  }
  assert.equal(isDoc('docs/ux-spec.md'), true);
  assert.equal(isDoc('README.MD'), false, 'only the exact .md extension counts');
});

test('an empty list of changed files runs all the tests', async () => {
  assert.equal((await decide(pr, listing([]))).docsOnly, false);
  assert.equal((await decide(push, listing([]), passed)).docsOnly, false);
});

test('a push with an all-zero "before" (the first push of a branch) runs all the tests, without asking git', async () => {
  let asked = false;
  const r = await decide({ event: 'push', before: ZERO, after: B }, () => { asked = true; return ['README.md']; }, passed);
  assert.equal(r.docsOnly, false);
  assert.equal(asked, false);
});

test('any other doubt runs all the tests', async () => {
  assert.equal((await decide({ event: 'workflow_dispatch', before: A, after: B }, listing(['README.md']), passed)).docsOnly, false);
  assert.equal((await decide({ event: 'push', before: '', after: B }, listing(['README.md']), passed)).docsOnly, false);
  assert.equal((await decide({ event: 'push', before: 'not-a-sha', after: B }, listing(['README.md']), passed)).docsOnly, false);
  assert.equal((await decide({ event: 'pull_request', prBase: A }, listing(['README.md']))).docsOnly, false);
  assert.equal((await decide(push, () => { throw new Error('bad object'); }, passed)).docsOnly, false);
  assert.equal((await decide(push, () => undefined, passed)).docsOnly, false);
});

test('a pull request compares all of it from the merge base (base...head); a push compares before..after', () => {
  assert.equal(diffRange(pr), `${A}...${B}`);
  assert.equal(diffRange(push), `${A}..${B}`);
});

// A push compares with the previous push, which may never have been tested (24.11: #17, #18 and #20 were
// cancelled by the next push, and #13, docs only, came after them). So a docs-only push needs the ci.yml run
// for the previous push to main to have passed. A pull_request run on the same commit does not count.
const answer = (status, body) => async () => ({ ok: status === 200, status, json: async () => body });
const run = (status, conclusion, more = {}) => ({ event: 'push', head_branch: 'main', head_sha: A, status, conclusion, ...more });
const runs = (...list) => answer(200, { total_count: list.length, workflow_runs: list });
const prev = (fetchImpl, opts = {}) => sha => previousPassed({ repo: 'o/r', sha, token: 't', ...opts }, fetchImpl);

test('a docs-only push skips the shards only when the run for the previous push to main passed', async () => {
  const docsPush = fetchImpl => decide(push, listing(['docs/decisions.md']), prev(fetchImpl));
  assert.equal((await docsPush(runs(run('completed', 'success')))).docsOnly, true, 'the previous commit passed');
  assert.equal((await docsPush(runs(run('completed', 'cancelled')))).docsOnly, false, 'the previous run was cancelled');
  assert.equal((await docsPush(runs(run('completed', 'failure')))).docsOnly, false, 'the previous run failed');
  assert.equal((await docsPush(runs(run('in_progress', null)))).docsOnly, false, 'the previous run is still running');
  assert.equal((await docsPush(runs(run('queued', null)))).docsOnly, false, 'the previous run has not started');
  assert.equal((await docsPush(runs())).docsOnly, false, 'no run for a push of the previous commit');
  assert.equal((await docsPush(runs(run('completed', 'success', { event: 'pull_request', head_branch: 'feature' })))).docsOnly, false,
    'only a green pull_request run (it may have passed as docs only without checking the commit before it)');
  assert.equal((await docsPush(runs(run('completed', 'success'), run('completed', 'success', { event: 'pull_request' })))).docsOnly, false,
    'the API ignored the event filter: a pull_request run among them is a doubt');
  assert.equal((await docsPush(runs(run('completed', 'success', { head_branch: 'other' })))).docsOnly, false, 'a push to another branch');
  assert.equal((await docsPush(runs(run('completed', 'success', { head_sha: B })))).docsOnly, false, 'a run of another commit');
  assert.equal((await docsPush(runs(run('completed', 'success'), run('completed', 'failure')))).docsOnly, false, 'two runs, one failed');
  assert.equal((await docsPush(runs(run('completed', 'success'), run('completed', 'success')))).docsOnly, true, 'two runs, both passed');
  assert.equal((await docsPush(answer(200, { total_count: 101, workflow_runs: [run('completed', 'success')] }))).docsOnly, false, 'more than one page');
  assert.equal((await docsPush(answer(403, { message: 'Resource not accessible' }))).docsOnly, false, 'an API error');
  assert.equal((await docsPush(answer(200, null))).docsOnly, false, 'an unexpected answer');
  assert.equal((await docsPush(async () => { throw new Error('network down'); })).docsOnly, false, 'no network');
  assert.equal((await decide(push, listing(['docs/decisions.md']))).docsOnly, false, 'nobody checked the previous commit');
  assert.equal((await decide(push, listing(['docs/decisions.md']), prev(runs(run('completed', 'success')), { token: '' }))).docsOnly, false, 'no token');
});

test('the previous commit is asked about once (ci.yml, push to main, that commit); a pull request never asks', async () => {
  const calls = [];
  const spy = async (url, init) => { calls.push({ url, auth: init.headers.authorization }); return runs(run('completed', 'success'))(); };
  await decide(push, listing(['README.md']), prev(spy));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://api.github.com/repos/o/r/actions/workflows/ci.yml/runs?head_sha=${A}&event=push&branch=main&per_page=100`);
  assert.equal(calls[0].auth, 'Bearer t');
  await decide(push, listing(['src/server.mjs']), prev(spy));
  assert.equal(calls.length, 1, 'a code change runs everything without asking');
  await decide(pr, listing(['README.md']), prev(spy));
  assert.equal(calls.length, 1, 'a pull request compares base...head and does not ask');
});

// The script itself, against a real git history and a stand-in for the GitHub API.
test('the script on a real git history writes docs_only to $GITHUB_OUTPUT', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ci-changed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  mkdirSync(path.join(repo, 'src'), { recursive: true });
  mkdirSync(path.join(repo, 'docs'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const commit = (file, text) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
    git('add', '-A');
    git('commit', '-q', '-m', file);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  writeFileSync(path.join(repo, 'README.md'), 'readme\n');
  const base = commit('src/a.mjs', 'export const a = 1;\n');
  const docs = commit('docs/x.md', 'a doc\n');                 // the pull request: docs only
  git('checkout', '-q', base);
  const moved = commit('src/a.mjs', 'export const a = 2;\n');  // the base branch moved on with code
  const docsAfter = commit('docs/y.md', 'another doc\n');      // a docs-only push after it

  // The run for the push of `base` to main passed; the one for `moved` was cancelled.
  const conclusions = { [base]: 'success', [moved]: 'cancelled' };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const sha = url.searchParams.get('head_sha');
    const ok = req.headers.authorization === 'Bearer test-token' && url.pathname === '/repos/o/r/actions/workflows/ci.yml/runs'
      && url.searchParams.get('event') === 'push' && url.searchParams.get('branch') === 'main' && sha in conclusions;
    res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ok
      ? { total_count: 1, workflow_runs: [{ event: 'push', head_branch: 'main', head_sha: sha, status: 'completed', conclusion: conclusions[sha] }] }
      : { message: 'Not Found' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const apiUrl = `http://127.0.0.1:${server.address().port}`;

  const runScript = async vars => {
    const out = path.join(dir, `out-${Math.random().toString(36).slice(2)}`);
    writeFileSync(out, '');
    await promisify(execFile)(process.execPath, [SCRIPT], {
      cwd: repo, encoding: 'utf8',
      env: {
        ...process.env, GITHUB_OUTPUT: out, GITHUB_API_URL: apiUrl, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 'test-token',
        GITHUB_EVENT_NAME: '', PR_BASE: '', PR_HEAD: '', PUSH_BEFORE: '', GITHUB_SHA: '', ...vars,
      },
    });
    return readFileSync(out, 'utf8').trim();
  };
  assert.equal(await runScript({ GITHUB_EVENT_NAME: 'pull_request', PR_BASE: moved, PR_HEAD: docs }), 'docs_only=true');
  assert.equal(await runScript({ GITHUB_EVENT_NAME: 'push', PUSH_BEFORE: base, GITHUB_SHA: docs }), 'docs_only=true', 'the previous commit passed');
  assert.equal(await runScript({ GITHUB_EVENT_NAME: 'push', PUSH_BEFORE: base, GITHUB_SHA: docs, GITHUB_TOKEN: '' }), 'docs_only=false', 'no token');
  assert.equal(await runScript({ GITHUB_EVENT_NAME: 'push', PUSH_BEFORE: moved, GITHUB_SHA: docsAfter }), 'docs_only=false', 'docs only, but the previous run was cancelled');
  assert.equal(await runScript({ GITHUB_EVENT_NAME: 'push', PUSH_BEFORE: base, GITHUB_SHA: moved }), 'docs_only=false');
  assert.equal(await runScript({ GITHUB_EVENT_NAME: 'push', PUSH_BEFORE: ZERO, GITHUB_SHA: docs }), 'docs_only=false');
  assert.equal(await runScript({ GITHUB_EVENT_NAME: 'push', PUSH_BEFORE: 'c'.repeat(40), GITHUB_SHA: docs }), 'docs_only=false', 'an unknown commit');
  assert.equal(await runScript({ GITHUB_EVENT_NAME: 'workflow_dispatch' }), 'docs_only=false');
});
