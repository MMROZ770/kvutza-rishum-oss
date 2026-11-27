// The demo data for the test helpers (helpers.mjs, adm-helpers.mjs, bot-setup.mjs, and the browser tests' own servers): seeded once
// per process, New York day and number of students, and every call gets a copy of its own (a copy opens in well under a second; the
// seed took a few). The copy has the same data, with the clock's values of the moment it opens, as a database seeded then would
// (test/db-snapshot.test.mjs), and what each test adds after the seed still runs in each test.
// The day is part of the key: the seed's rows take their times from the database's clock (DEFAULT now()), so a run that crosses
// midnight in New York seeds again rather than test today with rows written yesterday. A test with a clock of its own (setupBot's now)
// passes that clock's day.
// Copies exist under `node --test` only (src/db.mjs); a file run on its own with plain `node` seeds every time, as before.
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';

/** the New York date of a moment (YYYY-MM-DD) */
export const nyDate = (at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(at);
export const nyToday = () => nyDate();

const templates = new Map();      // `${day} ${students}` -> Promise of the snapshot
let seeded = 0;

/**
 * A new in-memory database with the demo data (seedDemo), of its own.
 * @param {{ students?: number, day?: string }} [options]   day: the New York date the seed is for (only the tests of this helper pass it)
 */
export async function openSeededDb({ students = 72, day = nyToday() } = {}) {
  for (const key of templates.keys()) if (!key.startsWith(`${day} `)) templates.delete(key);
  const key = `${day} ${students}`;
  if (templates.has(key)) return openMemoryDb({ from: await templates.get(key) });
  const db = await openMemoryDb();
  let template = null;
  if (db.snapshot) {
    template = Promise.withResolvers();
    template.promise.catch(() => {});          // a failed seed fails its own test; the calls waiting for it fail with it
    templates.set(key, template.promise);
  }
  try {
    await seedDemo(db, { students });
    seeded += 1;
    template?.resolve(await db.snapshot());
  } catch (error) {
    if (template) { templates.delete(key); template.reject(error); }
    await db.close().catch(() => {});
    throw error;
  }
  return db;
}

/** for test/db-snapshot.test.mjs: how many times this process seeded, and the templates it keeps */
export const seededStats = () => ({ seeded, templates: [...templates.keys()] });
