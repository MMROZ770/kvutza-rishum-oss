// CI: did only documentation change? If so, the test shards have nothing to test (.github/workflows/ci.yml).
// Writes "docs_only=true" or "docs_only=false" to $GITHUB_OUTPUT (or to stdout outside GitHub Actions).
// Any doubt means false, so all the tests run: an event other than pull_request or push, a missing or
// all-zero SHA (the first push of a branch), a git failure, or an empty list of changed files. On a push,
// also when the CI run for the previous push to main did not pass (see previousPassed).
// No npm dependencies: it runs before "npm ci".
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Never documentation, even a .md file: the server serves public/ and site/, tests and code read their own
// folders, and docs/pdf-design/ will hold the samples that the PDF tests compare against.
// A folder under docs/ that code or tests read must be added here.
const NOT_DOCS = ['docs/pdf-design/', 'src/', 'test/', 'public/', 'site/', 'db/', 'dist/'];

/** The workflow file. A docs-only push may skip the shards only when its run for the previous push to main passed. */
export const WORKFLOW = 'ci.yml';

/** True when changing this file (a path relative to the repository root, with forward slashes) cannot affect the tests. */
export function isDoc(file) {
  if (NOT_DOCS.some(prefix => file.startsWith(prefix))) return false;
  return file.endsWith('.md') || file.startsWith('docs/');
}

const SHA = /^[0-9a-f]{40}$/;
const real = sha => SHA.test(sha ?? '') && !/^0+$/.test(sha);

/**
 * The git diff range for this event, or null when it cannot be known for sure.
 * A pull request compares all of it (base...head, from the merge base); a push compares before..after.
 */
export function diffRange({ event, prBase, prHead, before, after }) {
  if (event === 'pull_request') return real(prBase) && real(prHead) ? `${prBase}...${prHead}` : null;
  if (event === 'push') return real(before) && real(after) ? `${before}..${after}` : null;
  return null;
}

/**
 * A push compares with the previous push, which may never have been tested: its run was cancelled by the next
 * push (cancel-in-progress), failed, or is still running. So a docs-only push skips the shards only when the
 * ci.yml runs for a push to main on the previous commit all completed with success. Only those count: a green
 * pull_request run on the same commit may itself have passed as docs only without checking the commit before
 * it (that commit was never on main), while a push run that passed as docs only needed the same check before
 * it. No run, an unfinished, cancelled or failed one, an API error: all the tests run.
 */
export async function previousPassed({ apiUrl = 'https://api.github.com', repo, sha, token }, fetchImpl = globalThis.fetch) {
  if (!repo || !real(sha) || !token) return { ok: false, reason: 'cannot ask GitHub about the previous commit (no repository, commit or token)' };
  const short = sha.slice(0, 7);
  try {
    const url = `${apiUrl}/repos/${repo}/actions/workflows/${WORKFLOW}/runs?head_sha=${sha}&event=push&branch=main&per_page=100`;
    const res = await fetchImpl(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'rishum-ci' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { ok: false, reason: `GitHub answered ${res.status} about the ${WORKFLOW} runs on ${short}` };
    const body = await res.json();
    const runs = Array.isArray(body?.workflow_runs) ? body.workflow_runs : [];
    if (runs.length === 0) return { ok: false, reason: `no ${WORKFLOW} run for a push to main on ${short}` };
    if (body.total_count !== runs.length) return { ok: false, reason: `more ${WORKFLOW} runs on ${short} than one page` };
    // The filters again, in case the API ignores one of them.
    const pass = r => r?.event === 'push' && r?.head_branch === 'main' && r?.head_sha === sha && r?.status === 'completed' && r?.conclusion === 'success';
    if (!runs.every(pass)) return { ok: false, reason: `the ${WORKFLOW} runs on ${short}: ${runs.map(r => `${r?.event}/${r?.head_branch}: ${r?.conclusion ?? r?.status ?? '?'}`).join(', ')}` };
    return { ok: true, reason: `${WORKFLOW} passed for the push of ${short} to main` };
  } catch (err) {
    return { ok: false, reason: `could not ask GitHub about ${short}: ${err?.message ?? err}` };
  }
}

/**
 * The decision, given the event, a function that lists the files changed in a range, and (for a push) an async
 * function that says whether the previous commit passed. Never throws.
 */
export async function decide(input, listFiles, checkPrevious) {
  const range = diffRange(input);
  if (!range) return { docsOnly: false, reason: `no reliable range for event "${input.event ?? ''}"`, files: [] };
  let files;
  try {
    files = listFiles(range);
  } catch (err) {
    return { docsOnly: false, reason: `could not list the changed files: ${err?.message ?? err}`, range, files: [] };
  }
  if (!Array.isArray(files) || files.length === 0) return { docsOnly: false, reason: 'no changed files found', range, files: [] };
  const other = files.filter(f => !isDoc(f));
  if (other.length) return { docsOnly: false, reason: `${other.length} of ${files.length} changed files are not documentation`, range, files };
  const docs = `all ${files.length} changed files are documentation`;
  if (input.event === 'push') {
    let prev;
    try {
      prev = checkPrevious ? await checkPrevious(input.before) : { ok: false, reason: 'the previous commit was not checked' };
    } catch (err) {
      prev = { ok: false, reason: `could not check the previous commit: ${err?.message ?? err}` };
    }
    if (prev?.ok !== true) return { docsOnly: false, reason: `${docs}, but ${prev?.reason ?? 'the previous commit is unknown'}`, range, files };
    return { docsOnly: true, reason: `${docs}, and ${prev.reason}`, range, files };
  }
  return { docsOnly: true, reason: docs, range, files };
}

/** Changed paths in a range. --no-renames lists a rename as its old and its new path, so moving code into docs/ still counts. */
export function gitChangedFiles(range, cwd = process.cwd()) {
  const out = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', range, '--'], {
    cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return out.split('\0').filter(Boolean);
}

async function main() {
  const env = process.env;
  const input = { event: env.GITHUB_EVENT_NAME, prBase: env.PR_BASE, prHead: env.PR_HEAD, before: env.PUSH_BEFORE, after: env.GITHUB_SHA };
  const checkPrevious = sha => previousPassed({ apiUrl: env.GITHUB_API_URL || undefined, repo: env.GITHUB_REPOSITORY, sha, token: env.GITHUB_TOKEN });
  let result;
  try {
    result = await decide(input, range => gitChangedFiles(range), checkPrevious);
  } catch (err) {
    result = { docsOnly: false, reason: `unexpected error: ${err?.message ?? err}`, files: [] };
  }
  console.log(`Event: ${input.event ?? '(none)'}; range: ${result.range ?? '(none)'}`);
  for (const f of result.files.slice(0, 200)) console.log(`  ${isDoc(f) ? 'doc ' : 'code'}  ${f}`);
  if (result.files.length > 200) console.log(`  ... and ${result.files.length - 200} more`);
  console.log(result.docsOnly ? `Docs only (${result.reason}): the test shards will not run.` : `Running all the tests (${result.reason}).`);
  const line = `docs_only=${result.docsOnly}\n`;
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, line);
  else process.stdout.write(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
