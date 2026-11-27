// הגיליון החי: בדיקות יציבות מול גיליון Google מדומה (אותן קריאות API), כולל עריכה מתוך הגיליון, שליחה מיידית והתנגשויות.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { localDate } from '../src/schedule.mjs';
import { parseEdit, cellValue, acceptsValue, TAB_DAILY, TAB_SUMMARY, LAYOUT } from '../src/live-sheet.mjs';

const { KEY_ROW, FIRST_ROW, FIRST_DATA_COL, REFRESH_ROW, REFRESH_COL, REFRESH_ON } = LAYOUT;
const colIndex = letters => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
const colName = i => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

/** Google Sheets + Drive מדומים: ערכים והערות לפי לשונית, שעת שינוי של הקובץ, אימות נתונים, כללי עיצוב */
function fakeGoogle() {
  const tabs = new Map();          // sheetId -> { title, cells: Map("r,c" -> { value, note }), cf, bands }
  let n = 0, bandId = 0;
  const calls = [];
  const validations = [];
  let clock = Date.now() - 2 * 3600_000;          // שעון הגיליון: שעתיים אחרי שעון המערכת, אלא אם מקדמים אותו
  const touch = () => { clock += 1000; };
  const display = v => {
    if (!v) return '';
    if ('numberValue' in v) return String(v.numberValue);
    if ('stringValue' in v) return v.stringValue;
    if ('formulaValue' in v) { const m = /HYPERLINK\("[^"]*","([^"]*)"\)/.exec(v.formulaValue); return m ? m[1] : v.formulaValue; }
    return '';
  };
  const byTitle = t => [...tabs.values()].find(x => x.title === t);
  const parseA1 = a1 => { const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(a1); return { c0: colIndex(m[1]), r0: Number(m[2]) - 1, c1: colIndex(m[3] ?? m[1]), r1: Number(m[4] ?? m[2]) - 1 }; };
  const api = async (method, url, body) => {
    calls.push({ method, url: url.replace(/\?.*$/, ''), query: url.split('?')[1] ?? '', body });
    if (method === 'POST' && /spreadsheets$/.test(url)) {
      const sheets = body.sheets.map(s => { const sheetId = ++n * 100; tabs.set(sheetId, { title: s.properties.title, cells: new Map(), cf: 0, bands: [] }); return { properties: { title: s.properties.title, sheetId } }; });
      return { spreadsheetId: 'fake-live-sheet-1234', spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/fake-live-sheet-1234/edit', sheets };
    }
    if (method === 'POST' && /:batchUpdate$/.test(url)) {
      let changed = false;
      for (const r of body.requests) {
        if (r.addConditionalFormatRule) tabs.get(r.addConditionalFormatRule.rule.ranges[0].sheetId).cf++;
        if (r.deleteConditionalFormatRule) { const t = tabs.get(r.deleteConditionalFormatRule.sheetId); assert.ok(r.deleteConditionalFormatRule.index < t.cf, 'deleting a rule that exists'); t.cf--; }
        if (r.addBanding) tabs.get(r.addBanding.bandedRange.range.sheetId).bands.push(++bandId);
        if (r.deleteBanding) for (const t of tabs.values()) t.bands = t.bands.filter(b => b !== r.deleteBanding.bandedRangeId);
        if (r.setDataValidation) validations.push(r.setDataValidation);
        const u = r.updateCells;
        if (!u) continue;
        changed = true;
        if (u.range && !u.rows) { const t = tabs.get(u.range.sheetId); if (t) t.cells.clear(); continue; }
        const t = tabs.get(u.start.sheetId);
        u.rows.forEach((row, i) => (row.values ?? []).forEach((v, j) => {
          const k = `${u.start.rowIndex + i},${u.start.columnIndex + j}`;
          t.cells.set(k, { value: display(v.userEnteredValue), note: u.fields.includes('note') ? v.note ?? '' : t.cells.get(k)?.note ?? '' });
        }));
      }
      if (changed) touch();
      return { replies: [] };
    }
    if (method === 'GET' && url.startsWith('https://www.googleapis.com/drive/v3/files/')) return { modifiedTime: new Date(clock).toISOString() };
    if (method === 'GET' && url.includes('fields=sheets(properties')) {
      return { sheets: [...tabs].map(([sheetId, t]) => ({ properties: { sheetId }, conditionalFormats: Array.from({ length: t.cf }, () => ({})), bandedRanges: t.bands.map(bandedRangeId => ({ bandedRangeId })) })) };
    }
    if (method === 'GET' && url.includes('ranges=')) {
      const data = [...url.matchAll(/ranges=([^&]+)/g)].map(([, raw]) => {
        const [, title, a1] = /^'(.+)'!(.+)$/.exec(decodeURIComponent(raw));
        const t = byTitle(title);
        const { r0, r1, c0, c1 } = parseA1(a1);
        let maxR = -1;
        for (const k of t.cells.keys()) maxR = Math.max(maxR, Number(k.split(',')[0]));
        const rowData = [];
        for (let r = r0; r <= Math.min(r1, maxR); r++) {
          const values = [];
          for (let c = c0; c <= c1; c++) { const cell = t.cells.get(`${r},${c}`); values.push(cell ? { formattedValue: cell.value, ...(cell.note ? { note: cell.note } : {}) } : {}); }
          rowData.push({ values });
        }
        return { startRow: r0, startColumn: c0, rowData };
      });
      return { sheets: [{ data }] };
    }
    throw new Error(`fake google: ${method} ${url}`);
  };
  const where = (studentId, key, tab, keyRow = KEY_ROW) => {
    const t = byTitle(tab);
    const keyCol = [...t.cells].find(([k, v]) => k.startsWith(`${keyRow},`) && v.value === key)?.[0].split(',')[1];
    const row = [...t.cells].find(([k, v]) => k.endsWith(',0') && Number(k.split(',')[0]) > keyRow && v.value === studentId)?.[0].split(',')[0];
    return row != null && keyCol != null ? { t, k: `${row},${keyCol}` } : null;
  };
  return {
    api, calls, validations, tabs,
    /** מה שאדם רואה במשבצת של תלמיד וסדר */
    cell(studentId, key, tab = TAB_DAILY) { const w = where(studentId, key, tab); return w ? w.t.cells.get(w.k) ?? { value: '', note: '' } : null; },
    /** משבצת לפי מיקום */
    at(tab, r, c) { return byTitle(tab).cells.get(`${r},${c}`) ?? { value: '', note: '' }; },
    /** אדם משנה משבצת בגיליון */
    edit(studentId, key, value, note = '', keyRow = KEY_ROW) { const w = where(studentId, key, TAB_DAILY, keyRow); w.t.cells.set(w.k, { value: String(value), note }); touch(); },
    set(tab, r, c, value) { byTitle(tab).cells.set(`${r},${c}`, { value: String(value), note: '' }); touch(); },
    clear(tab) { byTitle(tab).cells.clear(); },
    /** מיון שורות בגיליון (משנה את מיקום השורות, כולל עמודת המזהה המוסתרת) */
    swapRows(a, b) {
      const t = byTitle(TAB_DAILY);
      const rowOf = id => [...t.cells].find(([k, v]) => k.endsWith(',0') && v.value === id)[0].split(',')[0];
      const ra = rowOf(a), rb = rowOf(b);
      const copy = new Map(t.cells);
      for (const [k, v] of copy) { const [r, c] = k.split(','); if (r === ra) t.cells.set(`${rb},${c}`, v); if (r === rb) t.cells.set(`${ra},${c}`, v); }
      touch();
    },
    /** מקדם את שעון הגיליון (לבדיקת "השינוי האחרון קובע") */
    jump(ms) { clock = Math.max(clock, ms); },
    get cf() { return [...tabs.values()].map(t => t.cf); },
  };
}

async function setup() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  const google = fakeGoogle();
  let live = null;
  const server = createApp({ db, demo: true, cipher: internalCipher('78'.repeat(32)), transports: demoTransports(),
    liveSheetApi: { api: () => google.api, tokenOf: async () => ({ scopes: 'drive.file' }), debounceMs: 15, maxWaitMs: 40, onReady: l => { live = l; } } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  await call('POST', '/api/login/password', { email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password });
  // threshold 1: every mark makes the seder "held" for its group, so the sheet shows the marks themselves (and not "—")
  await call('POST', '/api/settings/save', { defaultThreshold: { kind: 'count', value: 1 } });
  await db.query("UPDATE registration_groups SET threshold_kind = 'inherit'");
  const today = localDate();
  // the tests edit today's sedarim; on Friday and Saturday the demo has only one seder, so today gets the weekday schedule too
  const wd = new Date(`${today}T12:00:00Z`).getUTCDay();
  if (wd >= 5) await db.query('INSERT INTO seder_schedules SELECT seder_id, $1, starts_at, ends_at FROM seder_schedules WHERE weekday = 0 ON CONFLICT DO NOTHING', [wd]);
  const grid = async () => (await call('GET', `/api/attendance?from=${today}&to=${today}`)).body;
  const mark = async (sid, sl) => (await db.query('SELECT status, late_minutes FROM attendance_marks WHERE student_id = $1 AND seder_id = $2 AND on_date = $3', [sid, sl.sederId, sl.date])).rows[0];
  const set = (sid, sl, status, lateMinutes = null) => call('POST', '/api/attendance/set', { studentId: sid, sederId: sl.sederId, date: sl.date, status, lateMinutes });
  return { db, google, call, grid, mark, set, get live() { return live; }, close: async () => { server.close(); await db.close(); } };
}
const key = sl => `${sl.date}|${sl.sederId}`;
/** תלמידים שנספרים היום (לא לפני תחילת הלימודים ולא מושהים), ושני חברים מאותה קבוצה לכל אחד */
const counted = g => g.students.filter(s => [...s.cells].every(c => c !== '.' && c !== 'S' && c !== 's'));
const mateOf = (g, s, not = []) => g.students.find(x => x.groupId === s.groupId && x.id !== s.id && !not.includes(x.id) && [...x.cells].every(c => c !== '.' && c !== 'S'));

test('live sheet: what a person types is read correctly; system values are written as in the old sheet', () => {
  assert.deepEqual(parseEdit('V'), { status: 'present' });
  assert.deepEqual(parseEdit(' x '), { status: 'absent' });
  assert.deepEqual(parseEdit('12'), { status: 'late', minutes: 12 });
  assert.deepEqual(parseEdit('A'), { approval: true });
  assert.deepEqual(parseEdit('א'), { approval: true });
  assert.deepEqual(parseEdit(''), { clear: true });
  assert.equal(parseEdit('hello'), null);
  assert.equal(parseEdit('9999'), null);
  assert.equal(cellValue('P'), 'V');
  assert.equal(cellValue('L', 7), 7);
  assert.equal(cellValue('R'), 'ר');
  assert.equal(cellValue('-'), '—');
});

test('live sheet: the validation accepts every value the sheet shows, flags only real mistakes, and has no dropdown chips', async () => {
  for (const code of ['P', 'A', 'R', '-', 'p', 'l', 'S', 's', '.', 'C', '']) assert.ok(acceptsValue(cellValue(code)), `system value of ${code || 'empty'}`);
  for (const v of [cellValue('L', 155), cellValue('L', 0), cellValue('L'), 600, '7', 'v', 'x', 'a', 'א', 'אישור', '✓', ' ', '']) assert.ok(acceptsValue(v), `"${v}" is accepted`);
  for (const v of ['hello', '12.5', 'XX', '-3', '1000', 'VX']) assert.ok(!acceptsValue(v), `"${v}" is flagged`);
  const t = await setup();
  try {
    assert.equal((await t.call('POST', '/api/live-sheet/create', {})).status, 200);
    const rules = t.google.validations.filter(v => v.rule);
    assert.ok(!rules.some(v => v.rule.condition.type === 'ONE_OF_LIST'), 'no list (the list marked every other value as invalid)');
    const custom = rules.find(v => v.rule.condition.type === 'CUSTOM_FORMULA');
    assert.ok(custom, 'a formula validation on the editable days');
    assert.deepEqual([custom.rule.strict, custom.rule.showCustomUi], [false, false]);
    assert.match(custom.rule.inputMessage, /נוכח/);
    const formula = custom.rule.condition.values[0].userEnteredValue;
    const topLeft = `${colName(custom.range.startColumnIndex)}${custom.range.startRowIndex + 1}`;
    assert.ok(formula.includes(`TO_TEXT(${topLeft})`), 'the formula refers to the top-left cell of its range');
    const re = new RegExp(/,"(.+)"\)\)$/.exec(formula)[1]);
    // every cell the system wrote in the editable range passes the same rule
    const daily = [...t.google.tabs.values()].find(x => x.title === TAB_DAILY);
    let checked = 0;
    for (const [k, v] of daily.cells) {
      const [r, c] = k.split(',').map(Number);
      if (r < custom.range.startRowIndex || r >= custom.range.endRowIndex || c < custom.range.startColumnIndex || c >= custom.range.endColumnIndex) continue;
      checked++;
      assert.ok(v.value.trim() === '' || re.test(v.value.trim()), `"${v.value}" passes the sheet's own rule`);
    }
    assert.ok(checked > 20);
    assert.ok(!re.test('hello') && re.test('155') && re.test('מושהה') && re.test('·'));
    // the refresh checkbox in the header
    const box = rules.find(v => v.rule.condition.type === 'BOOLEAN');
    assert.deepEqual([box.range.startRowIndex, box.range.startColumnIndex, box.rule.condition.values[0].userEnteredValue], [REFRESH_ROW, REFRESH_COL, REFRESH_ON]);
    assert.equal(t.google.at(TAB_DAILY, REFRESH_ROW, REFRESH_COL + 1).value, 'רענון עכשיו');
    // calmer layout: one name column that links to the card, no link columns, the same column order
    assert.deepEqual([1, 2, 3, 4, 5, 6].map(c => t.google.at(TAB_DAILY, KEY_ROW - 1, c).value), ['ישיבה', 'משפחה', 'שם פרטי', 'נוכחות כללית', 'שבוע קודם', 'חודש עברי קודם']);
    const firstName = t.google.calls.find(c => c.url.endsWith(':batchUpdate') && c.body.requests.some(r => r.updateCells?.start?.rowIndex === FIRST_ROW))
      .body.requests.find(r => r.updateCells?.start?.rowIndex === FIRST_ROW).updateCells.rows[0].values[2];
    assert.match(firstName.userEnteredValue.formulaValue, /^=HYPERLINK\(".*\/student\/.*\/attendance","/);
    assert.ok(t.google.cf.every(n => n > 0), 'colour rules are in place');
    // a second format pass (a new format version) replaces the rules instead of piling them up
    const before = t.google.cf.join();
    const st = (await t.db.query("SELECT value FROM live_sheet_state WHERE key = 'main'")).rows[0].value;
    await t.db.query("UPDATE live_sheet_state SET value = $1 WHERE key = 'main'", [JSON.stringify({ ...st, formatVersion: 1 })]);
    assert.equal((await t.call('POST', '/api/live-sheet/sync', { full: true })).status, 200);
    assert.equal(t.google.cf.join(), before);
  } finally { await t.close(); }
});

test('live sheet: created in the new layout, edits from the daily tab reach the system, bad values go back', async () => {
  const t = await setup();
  try {
    const created = await t.call('POST', '/api/live-sheet/create', { title: 'נוכחות בדיקה' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const grid = await t.grid();
    assert.ok(grid.slots.length >= 2, 'the demo has sedarim today');
    const [s1, s2, s3, s4] = counted(grid);
    const [a, b] = grid.slots;
    // the sheet shows what the system shows
    const want = s => cellValue(s.cells[0], s.minutes?.[0]);
    assert.equal(t.google.cell(s1.id, key(a)).value, String(want(s1)));
    const status = (await t.call('GET', '/api/live-sheet')).body;
    assert.equal(status.id, 'fake-live-sheet-1234');
    assert.equal(status.importMode, 'auto');
    assert.ok(status.students >= 4);

    // 1. present, absent, late with minutes
    t.google.edit(s1.id, key(a), 'X');
    t.google.edit(s2.id, key(a), 'v');
    t.google.edit(s3.id, key(a), '12');
    let r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.applied, 3);
    assert.equal((await t.mark(s1.id, a)).status, 'absent');
    assert.equal((await t.mark(s2.id, a)).status, 'present');
    assert.deepEqual(await t.mark(s3.id, a), { status: 'late', late_minutes: 12 });
    assert.equal(t.google.cell(s3.id, key(a)).value, '12');
    assert.equal(t.google.cell(s2.id, key(a)).value, 'V', 'what a person typed is shown the system way');
    const logged = (await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'sheet.edit' AND user_id = 'sheet:live'")).rows[0].n;
    assert.equal(logged, 3, 'every change from the sheet is in the audit log');

    // 2. an approval with a note on the cell becomes an approval with that note
    const mate = mateOf(grid, s4, [s1.id, s2.id, s3.id]);
    await t.set(mate.id, b, 'present');
    await t.call('POST', '/api/live-sheet/sync', {});
    t.google.edit(s4.id, key(b), 'A', 'נסע לחתונה של אחיו');
    r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.equal(r.body.applied, 1);
    const appr = (await t.db.query('SELECT a.note_parents, a.starts_on::text AS d, a.start_seder FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE x.student_id = $1', [s4.id])).rows;
    assert.equal(appr.length, 1);
    assert.deepEqual([appr[0].note_parents, appr[0].d, appr[0].start_seder], ['נסע לחתונה של אחיו', b.date, b.sederId]);
    assert.equal(t.google.cell(s4.id, key(b)).value, 'ר', 'the sheet shows the approval');

    // 3. a value nobody understands goes back to the system value
    const before = t.google.cell(s2.id, key(b)).value;
    t.google.edit(s2.id, key(b), 'hello');
    r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.equal(r.body.rejected, 1);
    assert.equal(t.google.cell(s2.id, key(b)).value, before);

    // 4. clearing an approval from the sheet is not allowed (an approval may cover more sedarim): it comes back
    t.google.edit(s4.id, key(b), '');
    r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.equal(t.google.cell(s4.id, key(b)).value, 'ר');
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE x.student_id = $1 AND a.cancelled_at IS NULL', [s4.id])).rows[0].n, 1);

    // 5. both changed: the system change is the later one (the sheet's clock is behind), so the system value stays
    await t.set(s1.id, a, 'present');
    t.google.edit(s1.id, key(a), '20');
    r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.equal(r.body.conflicts, 1);
    assert.equal((await t.mark(s1.id, a)).status, 'present');
    assert.equal(t.google.cell(s1.id, key(a)).value, 'V');

    // 6. sorting rows in the sheet does not mix students up, and the sheet is written again in full
    t.google.swapRows(s1.id, s2.id);
    const next = t.google.cell(s2.id, key(b)).value === 'V' ? 'X' : 'V';
    t.google.edit(s2.id, key(b), next);
    r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.equal(r.body.applied, 1);
    assert.equal(r.body.full, true, 'rows reordered: full rewrite');
    assert.equal((await t.mark(s2.id, b)).status, next === 'V' ? 'present' : 'absent');
    assert.equal(await t.mark(s1.id, b), undefined, 'the other row was not touched');
    assert.equal(t.google.cell(s1.id, key(a)).value, 'V');

    // 7. clearing a mark from the sheet clears it in the system
    t.google.edit(s3.id, key(a), '');
    r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.equal((await t.mark(s3.id, a)).status, 'cleared');

    // 8. a quiet round (nothing changed anywhere): one cheap check of the file, nothing read, nothing written
    const n = t.google.calls.length;
    r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.deepEqual([r.body.applied, r.body.rejected, r.body.conflicts, r.body.wrote], [0, 0, 0, false]);
    assert.deepEqual(t.google.calls.slice(n).map(c => c.url.split('/')[2]), ['www.googleapis.com']);

    // 9. only the settings manager can run it; a full rewrite keeps the same values
    const keep = [t.google.cell(s2.id, key(b)).value, t.google.cell(s4.id, key(b)).value, t.google.cell(s1.id, key(a)).value];
    assert.equal((await t.call('POST', '/api/live-sheet/sync', { full: true })).status, 200);
    assert.deepEqual([t.google.cell(s2.id, key(b)).value, t.google.cell(s4.id, key(b)).value, t.google.cell(s1.id, key(a)).value], keep);
    assert.equal(keep[1], 'ר');
    assert.ok(t.google.cell(s1.id, `week|${grid.slots[0].date}|total`, TAB_SUMMARY) !== undefined);
    assert.equal((await t.call('POST', '/api/live-sheet/sync', {}, 'registrar')).status, 401);
  } finally { await t.close(); }
});

test('live sheet: a change in the system reaches the sheet within seconds, writing only the changed cells', async () => {
  const t = await setup();
  try {
    await t.call('POST', '/api/live-sheet/create', {});
    const grid = await t.grid();
    const [s] = counted(grid);
    const a = grid.slots[0];
    await t.live.watchOnce();                                   // where the change log stands now
    const n = t.google.calls.length;
    await t.set(s.id, a, 'late', 7);                            // a registrar's mark (no sync request)
    assert.equal(await t.live.watchOnce(), true, 'the change is noticed in the change log');
    await t.live.idle();
    assert.equal(t.google.cell(s.id, key(a)).value, '7');
    const writes = t.google.calls.slice(n).filter(c => c.url.endsWith(':batchUpdate'));
    assert.equal(writes.length, 1, 'one write');
    const reqs = writes[0].body.requests;
    assert.ok(reqs.every(r => r.updateCells?.start), 'no clearing and no full rewrite');
    assert.ok(reqs.every(r => r.updateCells.rows[0].values.length <= Math.max(6, grid.buckets.length + 1)), 'only small pieces of rows');
    const cellWrites = reqs.filter(r => r.updateCells.fields === 'userEnteredValue' && r.updateCells.start.rowIndex >= FIRST_ROW && r.updateCells.start.columnIndex >= FIRST_DATA_COL);
    assert.ok(cellWrites.length >= 1 && cellWrites.every(r => r.updateCells.rows[0].values.length <= 2), 'the daily cells are written one by one');
    // the summaries follow too
    const st = (await t.call('GET', '/api/live-sheet')).body;
    assert.ok(st.lastPush);
    // a change with nothing to write makes no call to Google at all
    const m = t.google.calls.length;
    t.live.noteChange();
    await t.live.idle();
    assert.equal(t.google.calls.length, m);
    // a cancelled approval is a system change too
    const mate = mateOf(grid, s);
    await t.set(mate.id, a, 'present');
    await t.set(s.id, a, 'clear');
    await t.call('POST', '/api/approvals', { studentIds: [s.id], reason: 'home', startsOn: a.date, startSeder: a.sederId, endsOn: a.date, endSeder: a.sederId });
    await t.live.watchOnce(); await t.live.idle();
    assert.equal(t.google.cell(s.id, key(a)).value, 'ר');
    const id = (await t.db.query('SELECT approval_id FROM approval_students WHERE student_id = $1', [s.id])).rows[0].approval_id;
    await t.call('POST', '/api/approvals/cancel', { id });
    await t.live.watchOnce(); await t.live.idle();
    assert.equal(t.google.cell(s.id, key(a)).value, 'X');
  } finally { await t.close(); }
});

test('live sheet: an approval always beats an absence, in both directions', async () => {
  const t = await setup();
  try {
    await t.call('POST', '/api/live-sheet/create', {});
    const grid = await t.grid();
    const all = counted(grid);
    const s1 = all.find(s => mateOf(grid, s));
    const s2 = all.find(s => s.id !== s1.id && mateOf(grid, s, [s1.id]));
    const a = grid.slots[0];
    for (const s of [s1, s2]) await t.set(mateOf(grid, s, [s1.id, s2.id]).id, a, 'present');       // the seder was held in both groups
    await t.set(s1.id, a, 'present');
    await t.set(s2.id, a, 'late', 5);
    await t.call('POST', '/api/live-sheet/sync', {});
    assert.deepEqual([t.google.cell(s1.id, key(a)).value, t.google.cell(s2.id, key(a)).value], ['V', '5']);
    const approvals = async sid => (await t.db.query('SELECT count(*)::int AS n FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE x.student_id = $1 AND a.cancelled_at IS NULL', [sid])).rows[0].n;

    // A in the sheet, X in the system, and the system change is the later one: still, the approval is recorded
    t.google.edit(s1.id, key(a), 'A');
    await t.set(s1.id, a, 'absent');
    let r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.applied, r.body.conflicts], [1, 0]);
    assert.equal(await approvals(s1.id), 1);
    assert.equal(t.google.cell(s1.id, key(a)).value, 'ר');

    // an approval in the system, X in the sheet, and the sheet change is the later one: still, the approval stays
    await t.set(s2.id, a, 'clear');
    await t.call('POST', '/api/approvals', { studentIds: [s2.id], reason: 'home', startsOn: a.date, startSeder: a.sederId, endsOn: a.date, endSeder: a.sederId });
    t.google.jump(Date.now() + 3600_000);
    t.google.edit(s2.id, key(a), 'X');
    r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.deepEqual([r.body.applied, r.body.conflicts], [0, 1]);
    assert.equal(await approvals(s2.id), 1);
    assert.equal((await t.mark(s2.id, a)).status, 'cleared', 'no absence was recorded over the approval');
    assert.equal(t.google.cell(s2.id, key(a)).value, 'ר');
  } finally { await t.close(); }
});

test('live sheet: when both sides changed the same cell, the latest change wins', async () => {
  const t = await setup();
  try {
    await t.call('POST', '/api/live-sheet/create', {});
    const grid = await t.grid();
    const [s1, s2] = counted(grid);
    const a = grid.slots[0];
    // the system is later (the sheet's clock is behind): the system value stays
    t.google.edit(s1.id, key(a), '20');
    await t.set(s1.id, a, 'present');
    let r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.equal(r.body.conflicts, 1);
    assert.equal((await t.mark(s1.id, a)).status, 'present');
    assert.equal(t.google.cell(s1.id, key(a)).value, 'V');
    // the sheet is later: the sheet value is recorded
    await t.set(s2.id, a, 'present');
    t.google.jump(Date.now() + 3600_000);
    t.google.edit(s2.id, key(a), '20');
    r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.deepEqual([r.body.applied, r.body.conflicts], [1, 0]);
    assert.deepEqual(await t.mark(s2.id, a), { status: 'late', late_minutes: 20 });
    assert.equal(t.google.cell(s2.id, key(a)).value, '20');
  } finally { await t.close(); }
});

test('live sheet: with manual import, edits wait in the sheet until a refresh (button or the checkbox in the sheet)', async () => {
  const t = await setup();
  try {
    await t.call('POST', '/api/live-sheet/create', {});
    assert.equal((await t.call('POST', '/api/live-sheet/settings', { importMode: 'manual' })).status, 200);
    assert.equal((await t.call('POST', '/api/live-sheet/settings', { importMode: 'sometimes' })).status, 400);
    await t.call('POST', '/api/live-sheet/sync', {});
    const grid = await t.grid();
    const [s1, s2, s3] = counted(grid);
    const a = grid.slots[0];
    const was = (await t.mark(s1.id, a))?.status;
    t.google.edit(s1.id, key(a), '25', 'הערה של המשגיח');
    let r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.deepEqual([r.body.applied, r.body.pending], [0, 1]);
    assert.equal((await t.mark(s1.id, a))?.status, was, 'not in the system yet');
    assert.equal(t.google.cell(s1.id, key(a)).value, '25', 'the edit stays in the sheet');
    let st = (await t.call('GET', '/api/live-sheet')).body;
    assert.deepEqual([st.importMode, st.pending], ['manual', 1]);
    // system changes keep flowing to the sheet around the waiting edit
    await t.live.watchOnce();
    await t.set(s2.id, a, 'late', 9);
    await t.live.watchOnce(); await t.live.idle();
    assert.equal(t.google.cell(s2.id, key(a)).value, '9');
    assert.equal(t.google.cell(s1.id, key(a)).value, '25');
    // a full rewrite keeps the waiting edit (and its note)
    r = await t.call('POST', '/api/live-sheet/sync', { full: true });
    assert.deepEqual([r.body.applied, r.body.full], [0, true]);
    assert.deepEqual(t.google.cell(s1.id, key(a)), { value: '25', note: 'הערה של המשגיח' });
    // "refresh now" in the system
    r = await t.call('POST', '/api/live-sheet/sync', { refresh: true });
    assert.deepEqual([r.body.applied, r.body.pending], [1, 0]);
    assert.deepEqual(await t.mark(s1.id, a), { status: 'late', late_minutes: 25 });
    st = (await t.call('GET', '/api/live-sheet')).body;
    assert.equal(st.pending, 0);

    // the checkbox in the sheet: picked up by the next check of the file, and it unticks itself
    t.google.edit(s3.id, key(a), 'V');
    r = await t.live.poll();
    assert.equal(r.applied, 0, 'manual: a plain check does not import');
    t.google.set(TAB_DAILY, REFRESH_ROW, REFRESH_COL, REFRESH_ON);
    r = await t.live.poll();
    assert.deepEqual([r.applied, r.refreshed, r.full], [1, true, true]);
    assert.equal((await t.mark(s3.id, a)).status, 'present');
    assert.equal(t.google.at(TAB_DAILY, REFRESH_ROW, REFRESH_COL).value, '', 'unticked');
    // and the next check is quiet again
    r = await t.live.poll();
    assert.equal(r.quiet, true);
  } finally { await t.close(); }
});

test('live sheet: cells outside the edit window are not imported, and the edit window is a setting', async () => {
  const t = await setup();
  try {
    await t.call('POST', '/api/live-sheet/create', {});
    assert.equal((await t.call('POST', '/api/live-sheet/settings', { editDays: 0 })).status, 200);
    await t.call('POST', '/api/live-sheet/sync', { full: true });
    const grid = await t.grid();
    const s = counted(grid)[0];
    const k = key(grid.slots[0]);
    const was = t.google.cell(s.id, k).value;
    assert.ok(!t.google.validations.slice(-3).some(v => v.rule?.condition.type === 'CUSTOM_FORMULA'), 'nothing to edit: no validation');
    t.google.edit(s.id, k, was === 'X' ? 'V' : 'X');
    let r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.equal(r.body.applied, 0);
    r = await t.call('POST', '/api/live-sheet/sync', { refresh: true });
    assert.equal(r.body.applied, 0);
    assert.equal(t.google.cell(s.id, k).value, was, 'with editDays 0 nothing is editable, and the cell comes back');
    assert.equal((await t.call('POST', '/api/live-sheet/settings', { editDays: 99 })).status, 400);
  } finally { await t.close(); }
});

test('live sheet: a sheet made before this version is read in its old layout once, then written in the new one', async () => {
  const t = await setup();
  try {
    await t.call('POST', '/api/live-sheet/create', {});
    const cfg = (await t.db.query("SELECT value FROM settings WHERE key = 'live_sheet'")).rows[0].value;
    const grid = await t.grid();
    const rows = counted(grid);
    // the old layout: key row 7, ids in column A from row 8, sedarim from column J; the state was kept in settings
    t.google.clear(TAB_DAILY);
    const snapshot = {};
    grid.slots.forEach((sl, j) => t.google.set(TAB_DAILY, 6, 9 + j, key(sl)));
    rows.forEach((s, i) => {
      t.google.set(TAB_DAILY, 7 + i, 0, s.id);
      grid.slots.forEach((sl, j) => { const v = String(cellValue(s.cells[j], s.minutes?.[j])); t.google.set(TAB_DAILY, 7 + i, 9 + j, v); snapshot[`${s.id}|${key(sl)}`] = v; });
    });
    await t.db.query("UPDATE settings SET value = $1 WHERE key = 'live_sheet'", [JSON.stringify({ ...cfg, intervalMinutes: 3, layout: 'old', rowHashes: {}, snapshot })]);
    await t.db.query('DELETE FROM live_sheet_state');
    const [s] = rows;
    const a = grid.slots[0];
    t.google.edit(s.id, key(a), '33', '', 6);
    const r = await t.call('POST', '/api/live-sheet/sync', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.applied, r.body.full], [1, true]);
    assert.deepEqual(await t.mark(s.id, a), { status: 'late', late_minutes: 33 });
    assert.equal(t.google.cell(s.id, key(a)).value, '33', 'now in the new layout');
    const after = (await t.db.query("SELECT value FROM settings WHERE key = 'live_sheet'")).rows[0].value;
    assert.ok(!('snapshot' in after) && !('layout' in after), 'the settings keep only the configuration');
    assert.equal((await t.db.query("SELECT value->>'id' AS id FROM live_sheet_state WHERE key = 'main'")).rows[0].id, cfg.id);
  } finally { await t.close(); }
});
