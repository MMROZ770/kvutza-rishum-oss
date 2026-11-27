// The test database from a snapshot (src/db.mjs, under `node --test` only): the migrations run once, and every test opens a copy.
// A copy must be exactly the database the migrations make from nothing, now: the same schema, rows and sequences, and the values the
// migrations take from the clock written again (SNAPSHOT_REFRESH). A future migration that writes another value from the clock or from
// chance fails here until a copy handles it. The demo data the test helpers seed once (test/seeded-db.mjs) is copied the same way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { openMemoryDb, SNAPSHOT_REFRESH } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';
import { openSeededDb, seededStats, nyToday } from './seeded-db.mjs';

const MIGRATIONS = new URL('../db/migrations/', import.meta.url);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const USER = "NOT IN ('pg_catalog', 'information_schema', 'pg_toast')";

/** the schema as the catalogs describe it, and the session's settings */
async function schemaOf(db) {
  const q = async sql => (await db.query(sql)).rows;
  return {
    schemas: await q(`SELECT nspname FROM pg_namespace WHERE nspname ${USER} AND nspname NOT LIKE 'pg_temp%' AND nspname NOT LIKE 'pg_toast_temp%' ORDER BY 1`),
    columns: await q(`SELECT table_schema, table_name, column_name, ordinal_position, data_type, udt_name, is_nullable, column_default
      FROM information_schema.columns WHERE table_schema ${USER} ORDER BY 1, 2, 4`),
    constraints: await q(`SELECT n.nspname, c.conrelid::regclass::text AS rel, c.conname, pg_get_constraintdef(c.oid) AS def
      FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname ${USER} ORDER BY 1, 2, 3`),
    indexes: await q(`SELECT schemaname, tablename, indexname, indexdef FROM pg_indexes WHERE schemaname ${USER} ORDER BY 1, 2, 3`),
    views: await q(`SELECT schemaname, viewname, definition FROM pg_views WHERE schemaname ${USER} ORDER BY 1, 2`),
    functions: await q(`SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) AS args,
      CASE WHEN p.prokind IN ('f', 'p') THEN pg_get_functiondef(p.oid) END AS def
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname ${USER} ORDER BY 1, 2, 3`),
    triggers: await q('SELECT tgrelid::regclass::text AS rel, tgname, tgenabled, pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1, 2'),
    extensions: await q('SELECT extname, extversion FROM pg_extension ORDER BY 1'),
    databaseSettings: await q('SELECT setrole, setconfig FROM pg_db_role_setting ORDER BY 1, 2'),
    searchPath: await q('SHOW search_path'),
    timeZone: await q('SHOW TimeZone'),
  };
}

/** every table's rows, in the order of its primary key (or of all its columns) */
async function rowsOf(db) {
  const tables = (await db.query(`SELECT c.oid, n.nspname AS s, c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND n.nspname ${USER} ORDER BY 2, 3`)).rows;
  const out = {};
  for (const { oid, s, t } of tables) {
    const pk = (await db.query(`SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
      WHERE i.indrelid = $1 AND i.indisprimary ORDER BY array_position(i.indkey::int2[], a.attnum)`, [oid])).rows.map(r => r.attname);
    const order = pk.length ? pk
      : (await db.query('SELECT attname FROM pg_attribute WHERE attrelid = $1 AND attnum > 0 AND NOT attisdropped ORDER BY attnum', [oid])).rows.map(r => r.attname);
    out[`${s}.${t}`] = (await db.query(`SELECT * FROM "${s}"."${t}" ORDER BY ${order.map(c => `"${c}"`).join(', ')}`)).rows;
  }
  return out;
}

/** the next value of every sequence (it takes one: the last check on a database) */
async function nextValues(db) {
  const seqs = (await db.query(`SELECT schemaname AS s, sequencename AS n FROM pg_sequences WHERE schemaname ${USER} ORDER BY 1, 2`)).rows;
  const out = {};
  for (const { s, n } of seqs) out[`${s}.${n}`] = (await db.query(`SELECT nextval('"${s}"."${n}"')::text AS v`)).rows[0].v;
  return out;
}

/** a time in a cell: a timestamp column, or a timestamp written as text (a setting's value) */
const timeOf = v => (v instanceof Date ? v.getTime() : typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(v) ? Date.parse(v) : null);
/** now, in whole seconds (the SMS baseline keeps whole seconds), after a pause: what was written before it shows an earlier time */
const pauseThenNow = async () => { await sleep(1100); return Math.floor(Date.now() / 1000) * 1000; };

/** the cells a copy writes again (SNAPSHOT_REFRESH in src/db.mjs): only these may differ from the other database */
const REWRITTEN = (table, row, col) => (table === 'rishum.settings' && col === 'value' && ['sms_read_baseline', 'conflict_rules_from'].includes(row.key))
  || (table === 'rishum.change_log' && col === 'at') || (table === 'rishum.schema_migrations' && col === 'applied_at');

/**
 * The copy has the rows of the other database. Only the cells a copy writes again may differ, and only as a time the copy wrote
 * when it opened (from `since` on); any other difference came from the snapshot. The cells it writes again are its own times, also
 * where they happened to be equal.
 */
async function assertSameRows(copy, other, since) {
  const [a, b] = [await rowsOf(copy), await rowsOf(other)];
  assert.deepEqual(Object.keys(a), Object.keys(b));
  for (const table of Object.keys(b)) {
    assert.equal(a[table].length, b[table].length, `${table}: the same rows`);
    b[table].forEach((row, i) => {
      assert.deepEqual(Object.keys(a[table][i]), Object.keys(row), `${table}: the same columns`);
      for (const [col, value] of Object.entries(row)) {
        const got = a[table][i][col];
        if (JSON.stringify(got) === JSON.stringify(value)) continue;
        assert.ok(REWRITTEN(table, row, col) && timeOf(value) !== null && timeOf(got) !== null && timeOf(got) >= since,
          `${table}.${col} (row ${i + 1}): the copy has ${JSON.stringify(got)}, the other database has ${JSON.stringify(value)}`);
      }
    });
  }
  const settings = Object.fromEntries(a['rishum.settings'].map(r => [r.key, r.value]));
  for (const key of ['sms_read_baseline', 'conflict_rules_from']) assert.ok(Date.parse(settings[key]) >= since, `${key}: ${settings[key]}`);
  for (const r of a['rishum.change_log']) assert.ok(r.at.getTime() >= since, `change_log ${r.seq}: ${r.at.toISOString()}`);
  for (const r of a['rishum.schema_migrations']) assert.ok(r.applied_at.getTime() >= since, `schema_migrations ${r.name}`);
}

test('a copy of the migrated database is the database the migrations make from nothing: schema, rows, sequences; the clock\'s values are written again', { timeout: 120_000 }, async () => {
  const files = (await readdir(MIGRATIONS)).filter(f => f.endsWith('.sql')).sort();
  // the snapshot exists (this process has it), and is older than what follows: a value the copy does not write again shows its time
  await (await openMemoryDb()).close();
  const since = await pauseThenNow();
  const copy = await openMemoryDb();
  const fresh = await openMemoryDb({ fresh: true });       // the migrations, run here and now
  try {
    for (const db of [copy, fresh]) assert.equal((await db.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n, files.length);
    assert.deepEqual(await schemaOf(copy), await schemaOf(fresh));
    await assertSameRows(copy, fresh, since);
    // writing them again ran no trigger: the change log is the one the migrations left
    assert.deepEqual(await nextValues(copy), await nextValues(fresh));
  } finally {
    await copy.close();
    await fresh.close();
  }
});

/** SQL without comments, without the text inside strings, and without the bodies of functions (they run when called, not now) */
function codeOf(sql) {
  let out = '';
  let i = 0;
  let statement = '';                                           // the current statement so far, to tell a function's body from a DO block
  while (i < sql.length) {
    const rest = sql.slice(i);
    let m;
    if (rest.startsWith('--')) { const end = sql.indexOf('\n', i); i = end < 0 ? sql.length : end; continue; }
    if (rest.startsWith('/*')) { const end = sql.indexOf('*/', i + 2); i = end < 0 ? sql.length : end + 2; continue; }
    if (rest[0] === "'") {
      let j = i + 1;
      while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1;
      const text = sql.slice(i + 1, j).toLowerCase();
      // 'now', 'today' and the like are a time when they are read: kept, so the scan sees them
      out += ['now', 'today', 'tomorrow', 'yesterday'].includes(text.trim()) ? ` '${text.trim()}' ` : " '' ";
      i = j + 1;
      continue;
    }
    if ((m = /^\$([A-Za-z_]\w*)?\$/.exec(rest))) {
      const end = sql.indexOf(m[0], i + m[0].length);
      const body = sql.slice(i + m[0].length, end < 0 ? sql.length : end);
      i = end < 0 ? sql.length : end + m[0].length;
      if (!/^\s*CREATE\s+(OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE)\b/i.test(statement)) out += ` ${codeOf(body)} `;   // DO: runs now
      continue;
    }
    if (rest[0] === ';') statement = ''; else statement += rest[0];
    out += rest[0];
    i += 1;
  }
  return out;
}

/** the code without DEFAULT expressions (a DEFAULT is read when a row is added; rows the migrations add are checked above) */
function withoutDefaults(code) {
  let out = '';
  for (let i = 0; i < code.length;) {
    const m = /^\bDEFAULT\b/i.exec(code.slice(i));
    if (!m || (i > 0 && /\w/.test(code[i - 1]))) { out += code[i]; i += 1; continue; }
    let j = i + m[0].length, depth = 0;
    for (; j < code.length; j++) {
      if (code[j] === '(') depth += 1;
      else if (code[j] === ')') { if (depth === 0) break; depth -= 1; }
      else if ((code[j] === ',' || code[j] === ';') && depth === 0) break;
    }
    out += ' ';
    i = j;
  }
  return out;
}

const VOLATILE = /\b(now|clock_timestamp|statement_timestamp|transaction_timestamp|timeofday|random|random_normal|setseed|gen_random_uuid|gen_random_bytes|uuidv4|uuidv7|uuid_generate_v\w+)\s*\(|\b(current_timestamp|current_time|current_date|localtimestamp|localtime)\b|'(now|today|tomorrow|yesterday)'/gi;

test('the migrations: nothing outside a DEFAULT or a function takes a value from the clock or from chance, except what a copy writes again', async () => {
  const files = (await readdir(MIGRATIONS)).filter(f => f.endsWith('.sql')).sort();
  const found = new Map();
  for (const f of files) {
    const code = withoutDefaults(codeOf(await readFile(new URL(f, MIGRATIONS), 'utf8')));
    const hits = [...code.matchAll(VOLATILE)].map(m => m[0]);
    if (hits.length) found.set(f, hits);
  }
  const handled = SNAPSHOT_REFRESH.filter(r => r.migration).map(r => r.migration);
  const unhandled = [...found].filter(([f]) => !handled.includes(f)).map(([f, hits]) => `${f}: ${hits.join(', ')}`);
  assert.deepEqual(unhandled, [], 'a migration writes a value from the clock or from chance: a copy of the snapshot would keep the value of when '
    + 'it was taken. Write it again in every copy (SNAPSHOT_REFRESH in src/db.mjs), or, if it is read only later (a view), say so here.');
  assert.deepEqual([...found.keys()], handled, 'every migration SNAPSHOT_REFRESH names still takes a value from the clock');

  // the scan itself: it sees a time written now, and lets a DEFAULT, a function's body and a comment be
  const scan = sql => [...withoutDefaults(codeOf(sql)).matchAll(VOLATILE)].map(m => m[0].toLowerCase());
  assert.deepEqual(scan("INSERT INTO settings VALUES ('a', to_jsonb(now()));"), ['now(']);
  assert.deepEqual(scan('UPDATE t SET at = clock_timestamp(), id = gen_random_uuid();'), ['clock_timestamp(', 'gen_random_uuid(']);
  assert.deepEqual(scan("DO $$ BEGIN UPDATE t SET at = CURRENT_TIMESTAMP; END $$;"), ['current_timestamp']);
  assert.deepEqual(scan("INSERT INTO t (at) VALUES ('now');"), ["'now'"]);
  assert.deepEqual(scan(`CREATE TABLE t (id uuid DEFAULT gen_random_uuid(), at timestamptz NOT NULL DEFAULT (now() AT TIME ZONE 'utc'), n int);
    ALTER TABLE t ALTER COLUMN at SET DEFAULT clock_timestamp();
    CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN NEW.at := now(); RETURN NEW; END $fn$;
    -- now() in a comment
    INSERT INTO t (n) VALUES (1); SELECT 'random()';`), []);
});

test('the demo data seeded once: a copy is the database it was taken from (rows, sequences), with the clock\'s values of when it opened', { timeout: 120_000 }, async () => {
  const source = await openMemoryDb();
  let copy = null;
  try {
    await seedDemo(source, { students: 6 });
    const snapshot = await source.snapshot();
    const since = await pauseThenNow();
    copy = await openMemoryDb({ from: snapshot });
    await assertSameRows(copy, source, since);
    assert.deepEqual(await schemaOf(copy), await schemaOf(source));
    assert.deepEqual(await nextValues(copy), await nextValues(source));      // not ahead (the checkpoint before the copy)
  } finally {
    await source.close();
    await copy?.close();
  }
});

test('the helpers\' demo data: seeded once per New York day and number of students, each call a database of its own', { timeout: 120_000 }, async () => {
  const today = nyToday();
  const start = seededStats().seeded;
  const first = await openSeededDb({ students: 7 });
  const since = await pauseThenNow();
  const second = await openSeededDb({ students: 7 });
  const other = await openSeededDb({ students: 5 });
  const dbs = [first, second, other];
  try {
    assert.equal(seededStats().seeded, start + 2, 'the second call with 7 students is a copy');
    assert.deepEqual(seededStats().templates.filter(k => k.startsWith(today)).sort(), [`${today} 5`, `${today} 7`]);
    const count = async db => (await db.query('SELECT count(*)::int AS n FROM students')).rows[0].n;
    assert.deepEqual([await count(first), await count(second), await count(other)], [7, 7, 5]);
    await assertSameRows(second, first, since);         // the same demo data, with the clock's values of when it opened
    // each its own: a change in one is not in the other
    await first.query("UPDATE students SET first_name = 'שונה'");
    assert.equal((await second.query("SELECT count(*)::int AS n FROM students WHERE first_name = 'שונה'")).rows[0].n, 0);
    // another day in New York: seeded again, and the templates of the day before are dropped
    dbs.push(await openSeededDb({ students: 7, day: '2000-01-02' }));
    assert.equal(seededStats().seeded, start + 3);
    assert.deepEqual(seededStats().templates, ['2000-01-02 7']);
  } finally {
    for (const db of dbs) await db.close();
  }
});
