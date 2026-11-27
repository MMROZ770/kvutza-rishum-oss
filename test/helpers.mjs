// עזרים משותפים לבדיקות הדפדפן.
import { once } from 'node:events';
import { after } from 'node:test';
import { chromium } from 'playwright';
import { openSeededDb } from './seeded-db.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';

export const waitFor = async (fn, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timeout');
    await new Promise(r => setTimeout(r, 200));
  }
};

/**
 * The demo server, on a database of its own (a copy of the demo data: test/seeded-db.mjs).
 * t: the test. The server is closed after it (t.after), also when it fails or times out; close() before that is fine too.
 */
export async function startServer({ students = 36, t = null } = {}) {
  const db = await openSeededDb({ students });
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher: internalCipher('cd'.repeat(32)), transports }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  let closing = null;
  const close = () => (closing ??= (async () => { server.close(); await db.close(); })());
  t?.after(close);
  return { db, transports, base: `http://127.0.0.1:${server.address().port}`, close };
}

/**
 * One chromium for a whole test file, instead of one for each test: started by the first test that asks for it, and closed after the
 * file's last test, also when a test failed. Call it once at the top of the file. In a test, browser(t) is that test's part of it:
 * newContext() and newPage() as on a browser (each test still gets fresh contexts: cookies, storage, service workers), and close(),
 * which closes only what this test opened. That is also closed by itself when the test ends (t.after), so a test that fails or times
 * out leaves nothing open for the next one. A browser that failed to start or crashed is not kept: the next test starts another.
 * Not for a test of the browser itself stopping and starting (offline.e2e).
 */
export function browserPerFile() {
  let launched = null;
  after(async () => { await (await launched?.catch(() => null))?.close(); });
  const shared = () => {
    if (!launched) {
      const attempt = chromium.launch().then(browser => {
        browser.on('disconnected', () => { if (launched === attempt) launched = null; });
        return browser;
      });
      attempt.catch(() => { if (launched === attempt) launched = null; });
      launched = attempt;
    }
    return launched;
  };
  return t => {
    const contexts = new Set();
    const close = async () => {
      const open = [...contexts];
      contexts.clear();
      await Promise.all(open.map(c => c.close().catch(() => {})));
    };
    t.after(close);
    return {
      newContext: async options => { const c = await (await shared()).newContext(options); contexts.add(c); return c; },
      newPage: async options => { const page = await (await shared()).newPage(options); contexts.add(page.context()); return page; },
      close,
    };
  };
}

export async function login(page, base, who = 'admin') {
  await page.goto(base);
  // round 16: the sign-in page leads with "טלפון או מייל" and a one-time code; the demo keeps a password form under it
  await page.getByLabel('שם משתמש, מייל או טלפון', { exact: true }).fill(DEMO_USERS[who].email);
  await page.getByLabel('סיסמה', { exact: true }).fill(DEMO_USERS[who].password);
  await page.getByRole('button', { name: 'כניסה בסיסמה', exact: true }).click();
  await page.locator('.topbar').waitFor();          // המסך שאחרי הכניסה (גם לדף הכניסה יש #main)
}

/** כניסה, מעבר למסך הרישום ורישום המכשיר */
export async function enroll(page, base, who = 'admin') {
  await login(page, base, who);
  await page.goto(base + '/register');
  await page.getByRole('button', { name: 'רישום המכשיר' }).click();
  await page.locator('.scard').first().waitFor();
}

export const marked = page => page.locator('.scard.present, .scard.late, .scard.absent');
export { chromium };
