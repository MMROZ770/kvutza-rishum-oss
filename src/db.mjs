// חיבור למסד הנתונים.
// בייצור: Postgres אמיתי (DATABASE_URL). בבדיקות ובהדגמה: PGlite, Postgres שרץ בתוך התהליך, בלי שרת.
import { readdir, readFile, writeFile, rename, mkdir, unlink, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const MIGRATIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');

// Under `node --test` only: the runner sets NODE_TEST_CONTEXT in the process of each test file, and nothing else does (the demo and
// production never run under it; production does not use this database at all). Then the migrations run once and every in-memory
// database is a copy of the result (migratedSnapshot below).
const TEST_RUN = Boolean(process.env.NODE_TEST_CONTEXT);

/**
 * @typedef {{ query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>,
 *             tx: <T>(fn: (q: { query: Db['query'] }) => Promise<T>) => Promise<T>,
 *             close: () => Promise<void> }} Db
 */

/**
 * An in-memory database with every migration.
 * In a test run it is a copy of the migrated database (well under a second instead of about three): the same database, with the
 * values the migrations take from the clock written again (SNAPSHOT_REFRESH). Tests only: fresh runs the migrations here and now
 * (test/db-snapshot.test.mjs compares the two), and from opens a copy of an earlier db.snapshot() (test/seeded-db.mjs), with the
 * same values written again.
 * @param {{ fresh?: boolean, from?: Blob }} [options]
 * @returns {Promise<Db>}
 */
export async function openMemoryDb({ fresh = false, from = null } = {}) {
  const { PGlite } = await import('@electric-sql/pglite');
  if (from && !TEST_RUN) throw new Error('openMemoryDb({ from }) is for tests only');
  if (from || (TEST_RUN && !fresh)) {
    const db = memoryDb(new PGlite({ loadDataDir: from ?? await migratedSnapshot(PGlite) }));
    // every copy has the clock's values of the moment it opens. In one transaction, without triggers: writing them again is not a
    // change (the settings' trigger would log one)
    await db.exec(['SET search_path TO rishum', 'BEGIN', 'SET LOCAL session_replication_role = replica', ...SNAPSHOT_REFRESH.map(r => r.sql), 'COMMIT'].join(';\n'));
    return db;
  }
  const db = memoryDb(new PGlite());
  await migrate(db);
  return db;
}

function memoryDb(pg) {
  return {
    memory: true,                 // מסד בתוך התהליך (בדיקות והדגמה)
    query: (sql, params = []) => pg.query(sql, params),
    exec: sql => pg.exec(sql),
    tx: fn => pg.transaction(t => fn({ query: (sql, params = []) => t.query(sql, params) })),
    close: () => pg.close(),
    // tests only: the database as it is now, for openMemoryDb({ from })
    ...(TEST_RUN ? { snapshot: () => dumpData(pg) } : {}),
  };
}

/** The data folder as a tar (a Blob). A checkpoint first: without it a copy's sequences jump ahead by up to 32 (logged ahead). */
async function dumpData(pg) {
  await pg.exec('CHECKPOINT');
  return pg.dumpDataDir('none');
}

/**
 * The values the migrations take from the clock, written again in every copy of the snapshot, so a copy is the database the migrations
 * would make now. test/db-snapshot.test.mjs fails on a migration that takes another value from the clock or from chance, until it is here.
 */
export const SNAPSHOT_REFRESH = [
  // 011: the SMS inbox counts as read up to the deploy
  { migration: '011_round6.sql', sql: `UPDATE settings SET value = to_jsonb(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) WHERE key = 'sms_read_baseline'` },
  // 052: the mesh's conflict rules apply to marks signed from the deploy
  { migration: '052_mesh.sql', sql: "UPDATE settings SET value = to_jsonb(now()) WHERE key = 'conflict_rules_from'" },
  // rows the migrations add, with a time from a DEFAULT: the cache's change log (written by triggers) and the list of migrations
  { sql: 'UPDATE change_log SET at = clock_timestamp()' },
  { sql: 'UPDATE schema_migrations SET applied_at = now()' },
];

// The migrated database is built once and kept in a file in the temp folder, shared by the processes of the test files (several run at
// once, and each opens many databases). The file's name is a fingerprint of the migrations, of migrate() and dumpData() and of PGlite's
// version, so a change to any of them builds a new one.
const SNAPSHOT_FORMAT = 1;
let migrated = null;

function migratedSnapshot(PGlite) {
  migrated ??= loadOrBuild(PGlite).catch(error => { migrated = null; throw error; });
  return migrated;
}

async function loadOrBuild(PGlite) {
  const files = (await readdir(MIGRATIONS)).filter(f => f.endsWith('.sql')).sort();
  const hash = createHash('sha256').update(`${SNAPSHOT_FORMAT}\n${await pgliteVersion()}\n${migrate}\n${dumpData}\n`);
  for (const f of files) hash.update(`${f}\n`).update(await readFile(path.join(MIGRATIONS, f))).update('\n');
  const dir = path.join(os.tmpdir(), 'rishum-test-db');
  const name = `migrated-${hash.digest('hex').slice(0, 24)}.tar.gz`;
  const file = path.join(dir, name);
  try {
    // a file is complete or missing: it is written under another name and renamed. gunzip checks the whole of it anyway.
    return new Blob([await promisify(gunzip)(await readFile(file))]);
  } catch { /* not built yet */ }
  const pg = new PGlite();
  let blob;
  try {
    await migrate(memoryDb(pg));
    blob = await dumpData(pg);
  } finally {
    await pg.close();
  }
  try {
    await mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `${name}.${process.pid}.${randomUUID()}.tmp`);
    await writeFile(tmp, await promisify(gzip)(new Uint8Array(await blob.arrayBuffer()), { level: 1 }));
    await rename(tmp, file).catch(() => unlink(tmp));                    // another process may have just put the same one there
    for (const old of await readdir(dir)) {                               // older fingerprints (and leftovers), after a day
      if (old === name || !old.startsWith('migrated-')) continue;
      const at = (await stat(path.join(dir, old)).catch(() => null))?.mtimeMs;
      if (at && Date.now() - at > 86_400_000) await unlink(path.join(dir, old)).catch(() => {});
    }
  } catch { /* no temp folder to write to: this process keeps its own copy */ }
  return blob;
}

async function pgliteVersion() {
  let dir = path.dirname(fileURLToPath(import.meta.resolve('@electric-sql/pglite')));
  for (;;) {
    try {
      const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
      if (pkg.name === '@electric-sql/pglite') return pkg.version;
    } catch { /* not this folder */ }
    const up = path.dirname(dir);
    if (up === dir) return 'unknown';
    dir = up;
  }
}

/** @returns {Promise<Db>} */
export async function openPostgres(url) {
  const { default: pgmod } = await import('pg');
  const pool = new pgmod.Pool({
    connectionString: url,
    ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
    max: 6,                       // המסד משותף עם האזור האישי, ומוגבל ל־20 חיבורים בסך הכל
    idleTimeoutMillis: 30_000,
    options: '-c search_path=rishum',
  });
  // חיבור שנותק כשהוא ממתין במאגר (למשל כשהמסד עובר לשרת גיבוי לכמה שניות) מדווח כאן ונזרק מהמאגר.
  // בלי ההאזנה הזו Node מפיל את כל השרת על "שגיאה שלא טופלה", וזה מה שהפיל את המערכת ל־23 דקות ב־19.11.
  pool.on('error', error => console.error('db idle connection dropped:', error.message));
  const db = {
    query: (sql, params = []) => pool.query(sql, params),
    exec: sql => pool.query(sql),
    tx: async fn => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn({ query: (sql, params = []) => client.query(sql, params) });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
  try {
    await migrate(db);
  } catch (error) {
    await pool.end().catch(() => {});
    throw error;
  }
  return db;
}

/** מריץ את קובצי ה־migration לפי הסדר, כל אחד פעם אחת בלבד. */
export async function migrate(db) {
  await db.exec(`CREATE SCHEMA IF NOT EXISTS rishum;
    CREATE TABLE IF NOT EXISTS rishum.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());`);
  const done = new Set((await db.query('SELECT name FROM rishum.schema_migrations')).rows.map(r => r.name));
  const files = (await readdir(MIGRATIONS)).filter(f => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(path.join(MIGRATIONS, file), 'utf8');
    await db.exec(`BEGIN; ${sql}; SET search_path TO rishum; INSERT INTO rishum.schema_migrations(name) VALUES ('${file.replace(/'/g, "''")}'); COMMIT;`);
  }
  await db.exec('SET search_path TO rishum');
}
