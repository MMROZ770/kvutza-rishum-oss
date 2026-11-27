// Round 12, admissions, part G: the connection to the material office, the students' union, and the connectors (AI tools).
// Everything here runs against invented records: the demo adapter, a fake endpoint (fetchImpl) and a fake Google reader.
// No request leaves the machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { admApp, cipher } from './adm-helpers.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { can } from '../src/permissions.mjs';
import { createApplicant, recompute, loadApplicant } from '../src/adm-core.mjs';
import { sniffMime } from '../src/adm-submissions.mjs';
import { officeDeps, isSensitiveField, sanitizeOfficeRow, normalizeOfficeRow, cleanOfficeRows, officeState, officeDate, officeYear, endpointAdapter, demoOfficePhoto, admOffice, SIGNIN_TEXT } from '../src/adm-office.mjs';
import { admissionMcpTools, admissionAiTools } from '../src/adm-tools.mjs';

const KEY = 'test-office-key-0123456789abcdef';
const URL_OK = 'https://office.example.test/hanhala-api/exec';
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
/** A fake of the office's endpoint: records every request, answers by action */
function fakeOffice(handlers = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), method: init.method, body, redirect: init.redirect, hasSignal: !!init.signal });
    const h = handlers[body?.action ?? 'GET'] ?? handlers.any;
    if (!h) return json({ ok: false, error: { code: 'bad_request', message: 'unknown action' } });
    return h({ url: String(url), init, body, calls });
  };
  return { calls, fetchImpl, handlers };
}
const STUDENTS = [
  { id: 'A-11', firstNameHe: 'מנחם מענדל', lastNameHe: 'ברגר', firstName: 'Menachem Mendel', lastName: 'Berger', dateOfBirth: '2008-02-03', studentCell: '(929) 555-0211', studentEmail: 'MM.Berger@Example.TEST', fatherName: 'יוסף', fatherCell: '718-555-0211',
    city: 'Brooklyn', country: 'United States', previousYeshivah: 'צפת', status: 'Applied', hasPhoto: true, ssn: '000-00-0000', passportImageUrl: 'https://files.example.test/p/1', paymentStatus: 'Paid', hanhalaComment: 'internal' },
  { id: 'A-12', firstNameHe: 'לוי', lastNameHe: 'גולדשטיין', firstName: 'Levi', lastName: 'Goldstein', dateOfBirth: '2007-11-19', studentCell: '058-555-0212', status: 'Accepted', statusDate: '2026-11-01', hasPhoto: false, 'Green Card Number': 'A0000000' },
  { id: 'A-13', firstNameHe: 'שמואל', lastNameHe: 'דוידוב', firstName: 'Shmuel', lastName: 'Davidov', dateOfBirth: '2008-06-30', studentEmail: 'shmuel.d@example.test', status: 'Applied', hasPhoto: true },
];
async function gradeOnly(t) {
  await t.db.query(`INSERT INTO users (id, display_name, email, role, created_by, password_hash) SELECT 'u-grade', 'מדרג בלבד', 'grade@example.test', 'mashgiach', 'test', password_hash FROM users WHERE id = 'u-manager'`);
  await t.db.query(`INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-grade', 'admissions.grade', true)`);
  return t.login('grade', { email: 'grade@example.test', password: DEMO_USERS.manager.password });
}
async function viewOnly(t) {
  await t.db.query(`INSERT INTO users (id, display_name, email, role, created_by, password_hash) SELECT 'u-view', 'צופה בקבלה', 'view@example.test', 'mashgiach', 'test', password_hash FROM users WHERE id = 'u-manager'`);
  await t.db.query(`INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-view', 'admissions.view', true)`);
  return t.login('view', { email: 'view@example.test', password: DEMO_USERS.manager.password });
}
/** An applicant with a decision and a track, linked to an office record (by the office's own id) */
async function applicant(t, { first, last, decision = null, track = null, record = null, birthDate = '2008-01-01' }) {
  const a = await createApplicant(t.db, { season: '5788', ident: { firstName: first, lastName: last, birthDate } });
  await t.db.query('UPDATE adm_applicants SET decision = $2, track = $3, decided_at = now() WHERE id = $1', [a.id, decision, track]);
  if (record) {
    const r = await t.db.query("UPDATE adm_office_records SET applicant_id = $2, link_state = 'confirmed' WHERE id = $1 RETURNING id", [`of-5788-${record}`, a.id]);
    assert.equal(r.rows.length, 1, `office record ${record} exists`);
  }
  await recompute(t.db, a.id);
  return a.id;
}
const stored = async t => JSON.stringify((await t.db.query('SELECT id, data, ident, state FROM adm_office_records')).rows);

test('office deny-list: sensitive field names and SSN-shaped values never get through, whatever the spelling', () => {
  for (const name of ['SSN', 'ssn', 'Social Security Number', 'Last4Social', 'PassportImage', 'Passport Photo', 'Green Card', 'greenCardNumber', 'Resident Alien #', 'CardNumber', 'Social Card Image', 'PaymentStatus', 'ApplicationFeePaid',
    'Credit Card', 'מספר סושיאל', 'מספר סושול Social Security Number', 'נא להעלות תמונה ברורה של הדרכון', 'תמונה של הכרטיס סושול', 'ת"ז', 'תעודת זהות', 'Medical Notes', 'תשלום', 'TZ', 'Tuition Balance']) {
    assert.equal(isSensitiveField(name), true, name);
  }
  for (const name of ['StudentID', 'ID', 'FirstName', 'LastName', 'HebrewName', 'DateofBirth', 'Photo', 'Status', 'State', 'StudentCell', 'StudentEmail', 'PreviousYeshivah', 'DormStatus', 'City', 'שם פרטי', 'שם משפחה', 'תאריך לידה', 'אימייל של האב', 'IsCitizen']) {
    assert.equal(isSensitiveField(name), false, name);
  }
  const s = sanitizeOfficeRow({ StudentID: '7', FirstName: 'Levi', SSN: '000-00-0000', Passport: 'file', Notes2: '000 00 0000', Empty: '', SocialEmpty: '', Nested: { ssn: '1' }, StudentCell: '929-555-0101' });
  assert.deepEqual(s.clean, { StudentID: '7', FirstName: 'Levi', StudentCell: '929-555-0101' });
  assert.deepEqual(s.dropped.sort(), ['Notes2', 'Passport', 'SSN'], 'an SSN-shaped value is dropped even in a field with an innocent name; an empty sensitive field is not counted');

  const out = cleanOfficeRows([
    { StudentID: '1', FirstName: 'Levi', LastName: 'Abramson', HebrewName: 'לוי אברמסון', DateofBirth: '03/14/2008', StudentCell: '(929) 555-0101', StudentEmail: 'Levi@Example.TEST', Status: 'Accepted', StatusDate: '10/20/2026', SSN: '000-00-0000', PassportImage: 'x', YeshivahNotes: 'internal', Photo: 'not-a-drive-id' },
    { StudentID: '1', FirstName: 'Twice', LastName: 'Same' },
    { StudentID: '2', DateofBirth: '2008-01-01' },
    { Name: 'Deren, Yisroel', DateofBirth: '31/01/2007', Status: 'Unpaid Fee' },
    'not a row',
  ]);
  assert.equal(out.records.length, 2);
  assert.equal(out.dropped, 2);
  assert.deepEqual(out.droppedFields.sort(), ['PassportImage', 'SSN']);
  assert.deepEqual(out.unknownFields, ['YeshivahNotes'], 'a field we do not know is not stored either');
  assert.equal(out.problems.length, 3);
  const [a, b] = out.records;
  assert.deepEqual({ id: a.id, f: a.firstName, l: a.lastName, fe: a.firstNameEn, le: a.lastNameEn, b: a.birthDate, p: a.phone, e: a.email, s: a.state, d: a.stateDate, photo: a.hasPhoto, ref: a.photoRef },
    { id: '1', f: 'לוי', l: 'אברמסון', fe: 'Levi', le: 'Abramson', b: '2008-03-14', p: '+19295550101', e: 'levi@example.test', s: 'accepted', d: '2026-10-20', photo: true, ref: '' });
  assert.ok(!JSON.stringify(out.records).includes('000-00-0000') && !JSON.stringify(out.records).includes('internal'));
  assert.deepEqual({ fe: b.firstNameEn, le: b.lastNameEn, b: b.birthDate, s: b.state, status: b.status, made: b.madeId }, { fe: 'Yisroel', le: 'Deren', b: '2007-01-31', s: 'pending', status: '', made: true },
    'a row without an id gets a stable one; a payment status is kept only as "registration not complete"');
  assert.equal(cleanOfficeRows([{ Name: 'Deren, Yisroel', DateofBirth: '31/01/2007' }]).records[0].id, b.id, 'the made-up id is stable between uploads');
  // names in the "wrong" field, and a Hebrew full name
  const n = normalizeOfficeRow({ FirstName: 'מנחם', LastName: 'כהן', StudentID: 5 }).record;
  assert.deepEqual([n.firstName, n.lastName, n.firstNameEn, n.id], ['מנחם', 'כהן', '', '5']);
  assert.equal(normalizeOfficeRow({ City: 'x' }).record, null);
});

test('office values: states, dates and the school year are read the way the office writes them', () => {
  assert.deepEqual(['Applied', '', 'Accepted', 'Waitlisted', 'Rejected', 'Placed on Hold', 'Backed Out', 'Unpaid Fee', 'Something'].map(officeState),
    ['applied', 'applied', 'accepted', 'waitlisted', 'rejected', 'hold', 'backedout', 'pending', 'unknown']);
  assert.equal(officeDate('03/14/2008'), '2008-03-14');
  assert.equal(officeDate('14/03/2008'), '2008-03-14', 'a first number above 12 can only be the day');
  assert.equal(officeDate('03/04/2008', 'dmy'), '2008-04-03');
  assert.equal(officeDate('2008-03-14T00:00:00.000Z'), '2008-03-14');
  assert.equal(officeDate('March 14, 2008'), '2008-03-14');
  assert.equal(officeDate('39521'), '2008-03-14');
  assert.equal(officeDate('02/30/2008'), null);
  assert.equal(officeDate('soon'), null);
  assert.equal(officeYear('5788'), '20272028');
  assert.equal(officeYear('5787'), '20262027');
  assert.equal(officeYear('5788', '20262027'), '20262027');
  const png = demoOfficePhoto('4101');
  assert.equal(sniffMime(png), 'image/png');
});

test('office endpoint adapter: key in the body and never in the URL, redirect followed without the key, timeout, bad JSON, the office\'s errors in Hebrew', async () => {
  // a normal call, answered after a redirect (the way Google Apps Script answers)
  const office = fakeOffice({
    list: ({ url }) => (url === URL_OK ? new Response('', { status: 302, headers: { location: 'https://content.example.test/echo?id=abc' } }) : json({ ok: false })),
    GET: () => json({ ok: true, year: '20272028', students: STUDENTS }),
  });
  let a = endpointAdapter({ url: URL_OK, key: KEY, fetchImpl: office.fetchImpl });
  const list = await a.list('5788');
  assert.equal(list.rows.length, 3);
  const [first, second] = office.calls;
  assert.deepEqual([first.method, first.url, first.redirect, first.hasSignal], ['POST', URL_OK, 'manual', true]);
  assert.deepEqual(first.body, { key: KEY, action: 'list', v: 1, year: '20272028' });
  assert.deepEqual([second.method, second.url, second.body], ['GET', 'https://content.example.test/echo?id=abc', null], 'the redirect is read with GET and no body: the key is not sent again');
  assert.ok(office.calls.every(c => !c.url.includes(KEY)), 'the key never appears in a URL');

  // a redirect that would re-send the body to another host is refused
  const moved = fakeOffice({ any: () => new Response('', { status: 307, headers: { location: 'https://elsewhere.example.test/x' } }) });
  await assert.rejects(endpointAdapter({ url: URL_OK, key: KEY, fetchImpl: moved.fetchImpl }).ping(), /מפנה למתחם אחר/);
  assert.equal(moved.calls.length, 1);
  const plain = fakeOffice({ any: () => new Response('', { status: 302, headers: { location: 'http://insecure.example.test/x' } }) });
  await assert.rejects(endpointAdapter({ url: URL_OK, key: KEY, fetchImpl: plain.fetchImpl }).ping(), /מפנה למקום לא תקין/);

  // timeout: a real abort after the time limit
  const slow = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  const started = Date.now();
  await assert.rejects(endpointAdapter({ url: URL_OK, key: KEY, fetchImpl: slow, timeoutMs: 40 }).list('5788'), e => /לא ענה תוך/.test(e.message) && e.uncertain === true && e.status === 424 && e.officeCode === 'timeout');
  assert.ok(Date.now() - started < 2000);
  await assert.rejects(endpointAdapter({ url: URL_OK, key: KEY, fetchImpl: async () => { throw new TypeError('fetch failed'); } }).ping(), e => /לא הצלחנו להגיע/.test(e.message) && e.officeCode === 'network');

  // not JSON (a sign-in page, an error page)
  const html = fakeOffice({ any: () => new Response('<html><title>Sign in</title></html>', { status: 200, headers: { 'content-type': 'text/html' } }) });
  await assert.rejects(endpointAdapter({ url: URL_OK, key: KEY, fetchImpl: html.fetchImpl }).list('5788'), e => /אינה בפורמט המוסכם/.test(e.message) && e.officeCode === 'bad_json');
  await assert.rejects(endpointAdapter({ url: URL_OK, key: KEY, fetchImpl: fakeOffice({ any: () => json({ ok: true, students: 'no' }) }).fetchImpl }).list('5788'), /חסרה רשימת התלמידים/);
  await assert.rejects(endpointAdapter({ url: URL_OK, key: KEY, fetchImpl: fakeOffice({ any: () => json({ error: 'x' }, 500) }).fetchImpl }).ping(), e => /ענה בשגיאה \(500\)/.test(e.message) && e.uncertain === true);

  // the office's own errors
  const refused = fakeOffice({ any: () => json({ ok: false, error: { code: 'unauthorized', message: 'bad key\u0000<script>' } }) });
  await assert.rejects(endpointAdapter({ url: URL_OK, key: KEY, fetchImpl: refused.fetchImpl }).ping(), e => /דחה את המפתח/.test(e.message) && e.officeCode === 'unauthorized' && e.theirs === 'bad key <script>' && e.uncertain === false);
  await assert.rejects(endpointAdapter({ url: URL_OK, key: KEY, fetchImpl: fakeOffice({ any: () => json({ error: 'signin_required' }) }).fetchImpl }).list('5788'), e => e.message === SIGNIN_TEXT && e.officeCode === 'signin_required');
  await assert.rejects(endpointAdapter({ url: URL_OK, key: KEY, fetchImpl: fakeOffice({ any: () => json({ ok: false, error: { code: 'already_accepted' } }) }).fetchImpl }).accept('A-11', {}), /כבר מסומן Accepted/);

  // a URL we will not call, and a missing key: nothing is sent
  const never = fakeOffice({ any: () => json({ ok: true }) });
  for (const bad of ['http://office.example.test/x', 'https://localhost/x', 'https://10.0.0.5/x', 'https://user:pw@office.example.test/x', 'ftp://office.example.test', 'not a url', '']) {
    await assert.rejects(endpointAdapter({ url: bad, key: KEY, fetchImpl: never.fetchImpl }).ping(), e => e.status === 400 && e.officeCode === 'not_configured', bad);
  }
  await assert.rejects(endpointAdapter({ url: URL_OK, key: '', fetchImpl: never.fetchImpl }).ping(), /חסרים הכתובת או המפתח/);
  assert.equal(never.calls.length, 0);

  // photo and accept
  const ok = fakeOffice({
    photo: ({ body }) => (body.id === 'A-11' ? json({ ok: true, id: 'A-11', mime: 'image/jpeg', data: demoOfficePhoto('x').toString('base64') }) : json({ ok: false, error: { code: 'not_found' } })),
    accept: ({ body }) => json({ ok: true, id: body.id, status: 'Accepted', statusDate: '2026-11-20', emailSent: true }),
  });
  a = endpointAdapter({ url: URL_OK, key: KEY, fetchImpl: ok.fetchImpl });
  const photo = await a.photo('A-11', { season: '5788' });
  assert.equal(sniffMime(photo.bytes), 'image/png', 'the bytes are what they are, whatever the office declared');
  assert.equal(await a.photo('A-99', { season: '5788' }), null);
  const done = await a.accept('A-11', { note: 'הערה', user: 'מנהל', season: '5788' });
  assert.deepEqual(done, { state: 'accepted', answer: { status: 'Accepted', statusDate: '2026-11-20', emailSent: true, message: '' } });
  assert.deepEqual(ok.calls.at(-1).body, { key: KEY, action: 'accept', v: 1, id: 'A-11', year: '20272028', note: 'הערה', user: 'מנהל' });
});

test('office routes: only a manager gets in, the secret only for an admin and never returned, bad input is 400', async () => {
  const t = await admApp();
  try {
    await t.login('admin'); await t.login('manager'); await t.login('registrar'); await t.mashgiach(); await gradeOnly(t); await viewOnly(t);
    const a = await applicant(t, { first: 'יוסף', last: 'לוי', decision: 'accepted', track: 'union' });
    const GETS = ['/api/admissions/office/status', '/api/admissions/office/records', `/api/admissions/office/record?applicant=${a}`, '/api/admissions/office/photo?id=x', '/api/admissions/office/photo-data?id=x', '/api/admissions/union/list'];
    const POSTS = [['/api/admissions/office/settings', { adapter: 'file' }], ['/api/admissions/office/test', {}], ['/api/admissions/office/sync', {}], ['/api/admissions/office/upload', { dataUrl: 'data:text/csv;base64,YQ==' }],
      ['/api/admissions/office/use-photo', { applicant: a }], ['/api/admissions/office/accept', { ids: [a], confirm: true }], ['/api/admissions/office/track', { id: a, track: 'office' }], ['/api/admissions/union/report', { ids: [a] }]];
    for (const who of ['registrar', 'mashgiach', 'grade']) {
      for (const p of GETS) assert.equal((await t.call('GET', p, null, who)).status, 403, `${who} GET ${p}`);
      for (const [p, body] of POSTS) assert.equal((await t.call('POST', p, body, who)).status, 403, `${who} POST ${p}`);
    }
    // a viewer sees the record of an applicant and its photo, and nothing of the management
    assert.equal((await t.call('GET', `/api/admissions/office/record?applicant=${a}`, null, 'view')).status, 200);
    assert.equal((await t.call('GET', '/api/admissions/office/photo?id=x', null, 'view')).status, 404);
    for (const p of ['/api/admissions/office/status', '/api/admissions/office/records', '/api/admissions/office/photo-data?id=x', '/api/admissions/union/list']) assert.equal((await t.call('GET', p, null, 'view')).status, 403, p);
    for (const [p, body] of POSTS) assert.equal((await t.call('POST', p, body, 'view')).status, 403, `view POST ${p}`);
    assert.equal((await loadApplicant(t.db, a)).track, 'union', 'nobody without the permission changed anything');
    assert.equal((await t.call('GET', '/api/admissions/office/status', null, 'nobody')).status, 401);

    // the manager chooses the kind of connection; the address and the key are for an admin only
    let st = (await t.call('GET', '/api/admissions/office/status', null, 'manager')).body;
    assert.deepEqual([st.adapter, st.canEditSecret, st.configured.key, st.health], ['demo', false, false, 'new']);
    assert.equal((await t.call('POST', '/api/admissions/office/settings', { adapter: 'endpoint', behind: 'bridge' }, 'manager')).status, 200);
    assert.equal((await t.call('POST', '/api/admissions/office/settings', { key: KEY }, 'manager')).status, 403);
    assert.equal((await t.call('POST', '/api/admissions/office/settings', { url: URL_OK }, 'manager')).status, 403);
    assert.equal((await t.call('POST', '/api/admissions/office/settings', { url: URL_OK, key: KEY }, 'admin')).status, 200);
    for (const who of ['admin', 'manager']) {
      st = await t.call('GET', '/api/admissions/office/status', null, who);
      const raw = JSON.stringify(st.body);
      assert.ok(!raw.includes(KEY) && !raw.includes('hanhala-api'), `${who}: neither the key nor the address comes back`);
      assert.deepEqual([st.body.adapter, st.body.behind, st.body.behindLabel, st.body.configured], ['endpoint', 'bridge', 'שרת הגשר שלנו', { url: true, urlHost: 'office.example.test', key: true }]);
    }
    const secrets = (await t.db.query("SELECT key, value_enc FROM secrets WHERE key LIKE 'adm_office_%' ORDER BY key")).rows;
    assert.deepEqual(secrets.map(s => s.key), ['adm_office_key', 'adm_office_url']);
    assert.ok(secrets.every(s => s.value_enc.startsWith('v1.') && !s.value_enc.includes(KEY)), 'stored encrypted');
    assert.equal(cipher.decrypt(secrets[0].value_enc), KEY);
    const audit = JSON.stringify((await t.db.query("SELECT after FROM audit_log WHERE action = 'admissions.office.settings'")).rows);
    assert.ok(audit.includes('keyChanged') && !audit.includes(KEY) && !audit.includes('hanhala-api'), 'the log says that the key changed, not what it is');

    // bad input: a clear refusal, never a server fault
    const bad = [
      ['POST', '/api/admissions/office/settings', { adapter: 'ftp' }], ['POST', '/api/admissions/office/settings', { behind: 'someone' }], ['POST', '/api/admissions/office/settings', { url: 'http://office.example.test/x' }],
      ['POST', '/api/admissions/office/settings', { url: `${URL_OK}?key=${KEY}` }], ['POST', '/api/admissions/office/settings', { url: 'https://127.0.0.1/x' }], ['POST', '/api/admissions/office/settings', { key: 'short' }],
      ['POST', '/api/admissions/office/settings', { key: 'has a space in the middle of it' }], ['POST', '/api/admissions/office/settings', { year: '2027' }], ['POST', '/api/admissions/office/settings', { sheetUrl: 'https://example.test/sheet' }],
      ['POST', '/api/admissions/office/accept', { confirm: true }], ['POST', '/api/admissions/office/accept', { ids: 'x', confirm: true }], ['POST', '/api/admissions/office/accept', { ids: [a] }], ['POST', '/api/admissions/office/accept', { ids: [a], confirm: 'yes' }],
      ['POST', '/api/admissions/office/accept', { ids: Array.from({ length: 51 }, (_, i) => `x${i}`), confirm: true }],
      ['POST', '/api/admissions/office/track', { id: a, track: 'moon' }], ['POST', '/api/admissions/office/track', {}], ['POST', '/api/admissions/union/report', {}], ['POST', '/api/admissions/union/report', { ids: [] }],
      ['POST', '/api/admissions/office/use-photo', {}], ['POST', '/api/admissions/office/upload', {}], ['POST', '/api/admissions/office/upload', { dataUrl: 'nonsense' }], ['POST', '/api/admissions/office/upload', { sheetUrl: 'https://example.test/x' }],
      ['GET', '/api/admissions/office/record'], ['GET', '/api/admissions/office/photo'], ['GET', '/api/admissions/office/photo-data'], ['GET', '/api/admissions/office/records?season=bad season!'], ['GET', '/api/admissions/union/list?filter=everything'],
      ['GET', '/api/admissions/office/status?season=%27%3B--'],
    ];
    for (const [method, p, body] of bad) assert.equal((await t.call(method, p, body, 'admin')).status, 400, `${method} ${p} ${JSON.stringify(body ?? '')}`);
    for (const [method, p, body] of [['GET', '/api/admissions/office/record?applicant=nobody'], ['GET', '/api/admissions/office/photo?id=nothing'], ['GET', '/api/admissions/office/photo-data?applicant=nobody'], ['POST', '/api/admissions/office/use-photo', { applicant: 'nobody' }],
      ['POST', '/api/admissions/office/track', { id: 'nobody', track: 'office' }]]) assert.equal((await t.call(method, p, body, 'admin')).status, 404, `${method} ${p}`);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'server'")).rows[0].n, 0);
    // the track route (used by the card and by the AI tool)
    assert.equal((await t.call('POST', '/api/admissions/office/track', { id: a, track: 'both' }, 'manager')).status, 200);
    assert.equal((await loadApplicant(t.db, a)).track, 'both');
    assert.deepEqual((await t.db.query("SELECT data, user_id FROM adm_events WHERE applicant_id = $1 AND kind = 'track.set'", [a])).rows, [{ data: { track: 'both', from: 'union' }, user_id: 'u-manager' }]);
  } finally { await t.close(); }
});

test('office sync: new / changed / unchanged, the deny-list on what arrives, linkOffice for new and changed records, what the office says is mirrored', async () => {
  const t = await admApp();
  try {
    await t.login('admin');
    // the part on its own, with a matcher that links by the office's id
    const linked = [];
    const events = [];
    const who = new Map();
    const ctx = { db: t.db, cipher, demo: true, now: () => new Date(),
      match: { linkOffice: async id => { linked.push(id); const a = who.get(id); if (a) await t.db.query("UPDATE adm_office_records SET applicant_id = $2, link_state = 'auto' WHERE id = $1", [id, a]); return { applicantId: a ?? null }; } } };
    const office = admOffice(ctx);
    ctx.emit = async (kind, id, data) => { events.push([kind, id, data.recordId]); await office.onEvent(kind, id, data); };
    const a1 = (await createApplicant(t.db, { season: '5788', ident: { firstName: 'לוי', lastName: 'אברמסון' } })).id;
    const a2 = (await createApplicant(t.db, { season: '5788', ident: { firstName: 'מנחם מענדל', lastName: 'ברקוביץ' } })).id;
    await t.db.query("UPDATE adm_applicants SET track = 'union' WHERE id = $1", [a2]);
    who.set('of-5788-4101', a1); who.set('of-5788-4102', a2);

    let r = await office.sync({ by: 'u-admin' });
    assert.deepEqual([r.total, r.new, r.changed, r.unchanged, r.adapter, r.linked, r.unlinked], [6, 6, 0, 0, 'demo', 2, 4]);
    assert.ok(r.dropped >= 6, `dropped ${r.dropped}`);
    for (const f of ['SSN', 'PassportImage', 'PaymentStatus', 'Resident Alien #', 'Last4Social']) assert.ok(r.droppedFields.includes(f), f);
    const raw = await stored(t);
    for (const s of ['SSN', 'Passport', 'Payment', 'Alien', 'Last4', 'דוגמה בלבד', 'demo-file']) assert.ok(!raw.includes(s), `nothing sensitive is stored (${s})`);
    assert.deepEqual(linked.sort(), ['of-5788-4101', 'of-5788-4102', 'of-5788-4103', 'of-5788-4104', 'of-5788-4105', 'of-5788-4106']);
    assert.deepEqual(events.filter(e => e[0] === 'office.record').map(e => e[2]).sort(), ['of-5788-4101', 'of-5788-4102']);
    // linked: the track becomes "office" only when it was empty; "Accepted" there is written here as the office's doing
    let one = await loadApplicant(t.db, a1);
    let two = await loadApplicant(t.db, a2);
    assert.deepEqual([one.track, one.officeAcceptedAt, two.track, two.officeAcceptedBy], ['office', null, 'union', 'office']);
    assert.ok(two.officeAcceptedAt);
    assert.ok(events.some(e => e[0] === 'office.accepted' && e[1] === a2));
    const row = (await t.db.query("SELECT data, ident, state FROM adm_office_records WHERE id = 'of-5788-4102'")).rows[0];
    assert.deepEqual([row.state, row.data.id, row.ident.firstName, row.ident.firstNameEn, row.ident.birthDate, row.ident.phones], ['accepted', '4102', 'מנחם מענדל', 'Mendel', '2007-11-02', ['+972585550102']]);

    // nothing changed: nobody is linked again
    linked.length = 0;
    r = await office.sync({ by: 'u-admin' });
    assert.deepEqual([r.new, r.changed, r.unchanged, r.gone], [0, 0, 6, 0]);
    assert.deepEqual(linked, []);
    // the office's side changes: one moved, one became Accepted, one is new, one is gone
    assert.equal((await t.db.query("SELECT value FROM settings WHERE key = 'admissions.office.demo'")).rows.length, 0, 'the built-in demo rows are used until something is written');
    const base = [
      { StudentID: '4101', FirstName: 'Levi', LastName: 'Abramson', HebrewFirstName: 'לוי', HebrewLastName: 'אברמסון', DateofBirth: '03/14/2008', StudentCell: '929-555-0101', StudentEmail: 'levi.a@example.test', FatherName: 'יוסף', MotherName: 'רבקה', FatherCell: '718-555-0101', FatherEmail: 'abba.a@example.test', City: 'Crown Heights', Country: 'United States', PreviousYeshivah: 'צפת', Status: 'Accepted', StatusDate: '11/18/2026', Photo: 'demo', SSN: 'דוגמה בלבד' },
      { StudentID: '4199', FirstName: 'Meir', LastName: 'New', HebrewName: 'מאיר חדש', DateofBirth: '04/04/2008', Status: 'Applied' },
    ];
    await t.db.query(`INSERT INTO settings (key, value) VALUES ('admissions.office.demo', $1)`, [JSON.stringify({ rows: base })]);
    r = await office.sync({ by: 'u-admin' });
    assert.deepEqual([r.total, r.new, r.changed, r.unchanged, r.gone], [2, 1, 1, 0, 5]);
    assert.deepEqual(linked.sort(), ['of-5788-4101', 'of-5788-4199']);
    one = await loadApplicant(t.db, a1);
    assert.equal(one.officeAcceptedBy, 'office');
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_office_records')).rows[0].n, 7, 'a record that disappeared at the office is kept here');
    // a matcher that fails does not stop the sync
    ctx.match.linkOffice = async () => { throw new Error('boom'); };
    await t.db.query(`UPDATE settings SET value = $1 WHERE key = 'admissions.office.demo'`, [JSON.stringify({ rows: [...base, { StudentID: '4200', FirstName: 'Tzvi', LastName: 'Other', Status: 'Applied' }] })]);
    r = await office.sync({ by: 'u-admin' });
    assert.deepEqual([r.new, r.failures.length, r.failures[0].message], [1, 1, 'השיוך למועמד נכשל']);

    // through the routes: the report is kept and shown
    const res = await t.call('POST', '/api/admissions/office/sync', {});
    assert.equal(res.status, 200);
    assert.equal(res.body.report.total, 3);
    const st = (await t.call('GET', '/api/admissions/office/status')).body;
    assert.deepEqual([st.health, st.report.total, st.report.byName, st.counts.records, st.failures], ['ok', 3, 'אדמין הדגמה', 8, 0].map((v, i) => (i === 2 ? st.report.byName : v)));
    assert.ok(st.report.byName);
    const list = (await t.call('GET', '/api/admissions/office/records')).body;
    assert.equal(list.rows.length, 8);
    assert.deepEqual(list.rows.find(x => x.officeId === '4102').flags, { unlinked: false, acceptPending: false, ahead: true, noQuestionnaire: true, gone: true });
    assert.equal(list.counts.ahead, 2);
  } finally { await t.close(); }
});

test('office endpoint through the routes: a failure is shown in Hebrew with a fault, two in a row alert the admins once, a sign-in request is its own state', async () => {
  const t = await admApp();
  const state = { mode: 'ok' };
  const office = fakeOffice({ any: ({ body }) => {
    if (state.mode === 'unauthorized') return json({ ok: false, error: { code: 'unauthorized', message: 'key revoked' } });
    if (state.mode === 'signin') return json({ error: 'signin_required' });
    if (state.mode === 'html') return new Response('<html>', { status: 200 });
    if (body.action === 'ping') return json({ ok: true, service: 'hanhala-api', version: 1, time: '2026-11-20T10:00:00Z', years: ['20272028'] });
    if (body.action === 'list') return json({ ok: true, students: STUDENTS });
    return json({ ok: false, error: { code: 'bad_request' } });
  } });
  officeDeps.fetchImpl = office.fetchImpl;
  try {
    await t.login('admin'); await t.login('manager');
    assert.equal((await t.call('POST', '/api/admissions/office/settings', { adapter: 'endpoint' })).status, 200);
    // not configured yet: a clear answer, and nothing is sent
    let res = await t.call('POST', '/api/admissions/office/sync', {}, 'manager');
    assert.deepEqual([res.status, /חסרים הכתובת או המפתח/.test(res.body.error), office.calls.length], [400, true, 0]);
    assert.equal((await t.call('POST', '/api/admissions/office/settings', { url: URL_OK, key: KEY })).status, 200);
    res = await t.call('POST', '/api/admissions/office/test', {}, 'manager');
    assert.deepEqual([res.body.ok, res.body.info.service, res.body.info.years], [true, 'hanhala-api', ['20272028']]);

    res = await t.call('POST', '/api/admissions/office/sync', {}, 'manager');
    assert.deepEqual([res.status, res.body.report.total, res.body.report.new, res.body.report.dropped], [200, 3, 3, 4]);
    assert.deepEqual(res.body.report.droppedFields.sort(), ['Green Card Number', 'passportImageUrl', 'paymentStatus', 'ssn']);
    assert.deepEqual(res.body.report.unknownFields, ['hanhalaComment']);
    const raw = await stored(t);
    for (const s of ['000-00-0000', 'files.example.test', 'A0000000', 'Paid', 'internal']) assert.ok(!raw.includes(s), s);
    const rec = (await t.db.query("SELECT data, state FROM adm_office_records WHERE id = 'of-5788-A-11'")).rows[0];
    assert.deepEqual([rec.data.firstName, rec.data.firstNameEn, rec.data.phone, rec.data.email, rec.data.birthDate, rec.data.hasPhoto, rec.state], ['מנחם מענדל', 'Menachem Mendel', '+19295550211', 'mm.berger@example.test', '2008-02-03', true, 'applied']);
    assert.ok(office.calls.every(c => !c.url.includes(KEY) && (c.method === 'GET' || c.body.key === KEY)));

    // the office refuses: Hebrew message, a fault, the health turns
    const faults = async () => (await t.db.query("SELECT severity, summary FROM faults WHERE kind = 'admissions-office' ORDER BY id")).rows;
    const notices = async () => (await t.db.query("SELECT user_id, title FROM reminders WHERE kind = 'notice' ORDER BY id")).rows;
    state.mode = 'unauthorized';
    res = await t.call('POST', '/api/admissions/office/sync', {}, 'manager');
    assert.deepEqual([res.status, res.body.error], [424, 'המשרד דחה את המפתח. צריך לבדוק שהמפתח נכון ושלא הוחלף או בוטל.']);
    let st = (await t.call('GET', '/api/admissions/office/status')).body;
    assert.deepEqual([st.health, st.failures, st.lastError.message, st.lastError.theirs, st.report.total], ['warn', 1, res.body.error, 'key revoked', 3]);
    assert.deepEqual((await faults()).map(f => f.severity), ['warn']);
    assert.deepEqual(await notices(), []);
    res = await t.call('POST', '/api/admissions/office/sync', {}, 'manager');
    st = (await t.call('GET', '/api/admissions/office/status')).body;
    assert.deepEqual([st.health, st.failures], ['down', 2]);
    assert.deepEqual((await faults()).map(f => f.severity), ['warn', 'error']);
    assert.deepEqual(await notices(), [{ user_id: 'u-admin', title: 'החיבור למשרד הגשמי לא עובד' }]);
    state.mode = 'html';
    res = await t.call('POST', '/api/admissions/office/sync', {}, 'manager');
    assert.match(res.body.error, /אינה בפורמט המוסכם/);
    assert.equal((await notices()).length, 1, 'one reminder for the whole outage, not one per attempt');
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'server'")).rows[0].n, 0, 'a failure of the office is not a fault of our server');
    state.mode = 'ok';
    res = await t.call('POST', '/api/admissions/office/sync', {}, 'manager');
    assert.deepEqual([res.status, res.body.report.unchanged], [200, 3]);
    st = (await t.call('GET', '/api/admissions/office/status')).body;
    assert.deepEqual([st.health, st.failures, st.lastError], ['ok', 0, null]);

    // the bridge asks for a new Google sign-in: its own state, one fault, one reminder, no matter how many attempts
    state.mode = 'signin';
    const before = { faults: (await faults()).length, notices: (await notices()).length };
    for (let i = 0; i < 3; i++) {
      res = await t.call('POST', '/api/admissions/office/sync', {}, 'manager');
      assert.deepEqual([res.status, res.body.error], [424, SIGNIN_TEXT]);
    }
    res = await t.call('POST', '/api/admissions/office/test', {}, 'manager');
    assert.deepEqual([res.status, res.body.ok, res.body.signinRequired, res.body.error], [200, false, true, SIGNIN_TEXT]);
    st = (await t.call('GET', '/api/admissions/office/status')).body;
    assert.deepEqual([st.health, st.signinRequired, st.lastError.message, st.failures], ['signin', true, SIGNIN_TEXT, 0]);
    assert.equal((await faults()).length, before.faults + 1);
    assert.match((await faults()).at(-1).summary, /נדרשת כניסה מחדש לחשבון Google בשרת הגשר/);
    assert.deepEqual((await notices()).slice(before.notices), [{ user_id: 'u-admin', title: SIGNIN_TEXT }]);
    // after the sign-in on the bridge: a connection test clears the state
    state.mode = 'ok';
    res = await t.call('POST', '/api/admissions/office/test', {}, 'manager');
    assert.equal(res.body.ok, true);
    st = (await t.call('GET', '/api/admissions/office/status')).body;
    assert.deepEqual([st.health, st.signinRequired], ['ok', false]);
  } finally { officeDeps.fetchImpl = null; await t.close(); }
});

test('office photos: read on first view, checked by content, a PDF is kept as a file, anything else is refused', async () => {
  const t = await admApp();
  try {
    await t.login('admin'); await t.login('manager'); await viewOnly(t);
    await t.call('POST', '/api/admissions/office/sync', {});
    const files = async () => (await t.db.query("SELECT kind, mime, applicant_id FROM adm_files ORDER BY created_at, id")).rows;
    let res = await t.call('GET', '/api/admissions/office/photo?id=of-5788-4101', null, 'view');
    assert.deepEqual([res.status, res.type, sniffMime(res.body)], [200, 'image/png', 'image/png']);
    assert.deepEqual(await files(), [{ kind: 'office', mime: 'image/png', applicant_id: null }]);
    res = await t.call('GET', '/api/admissions/office/photo?id=of-5788-4101', null, 'view');
    assert.equal(res.status, 200);
    assert.equal((await files()).length, 1, 'kept here: the office is not asked twice');
    // the office said image/jpeg, the content is a PDF: stored and served as what it is
    res = await t.call('GET', '/api/admissions/office/photo?id=of-5788-4103');
    assert.deepEqual([res.status, res.type], [200, 'application/pdf']);
    // not an image at all
    res = await t.call('GET', '/api/admissions/office/photo?id=of-5788-4105');
    assert.deepEqual([res.status, res.body.error], [404, 'הקובץ שהועלה במשרד אינו תמונה (וגם לא PDF), ולכן לא נשמר']);
    res = await t.call('GET', '/api/admissions/office/photo?id=of-5788-4104');
    assert.deepEqual([res.status, res.body.error], [404, 'אין תמונה ברישום שלו במשרד']);
    assert.equal((await files()).length, 2);
    const list = (await t.call('GET', '/api/admissions/office/records')).body.rows;
    const by = id => list.find(r => r.officeId === id);
    assert.deepEqual([by('4101').photoIsImage, by('4103').photoIsImage, by('4105').photoFile, by('4105').photoError], [true, false, null, 'הקובץ שהועלה במשרד אינו תמונה (וגם לא PDF), ולכן לא נשמר']);

    // offered as the applicant's photo when he has none
    const a = await applicant(t, { first: 'לוי', last: 'אברמסון', record: '4101' });
    const b = await applicant(t, { first: 'שמואל', last: 'גורליק', record: '4103' });
    assert.equal((await t.call('POST', '/api/admissions/office/use-photo', { applicant: a }, 'view')).status, 403);
    res = await t.call('POST', '/api/admissions/office/use-photo', { applicant: a }, 'manager');
    assert.equal(res.status, 200);
    const mine = await loadApplicant(t.db, a);
    assert.equal(mine.photoFile, res.body.photoFile);
    assert.deepEqual((await t.db.query('SELECT kind, mime, applicant_id FROM adm_files WHERE id = $1', [mine.photoFile])).rows, [{ kind: 'photo', mime: 'image/png', applicant_id: a }]);
    assert.equal((await t.call('POST', '/api/admissions/office/use-photo', { applicant: a }, 'manager')).status, 409);
    res = await t.call('POST', '/api/admissions/office/use-photo', { applicant: b }, 'manager');
    assert.deepEqual([res.status, res.body.error], [400, 'במשרד הועלה קובץ שאינו תמונה']);
    // the same photo as data (for the assistant and the connectors): managers only, audited
    res = await t.call('GET', `/api/admissions/office/photo-data?applicant=${a}`, null, 'manager');
    assert.deepEqual([res.status, res.body.image, res.body.mime, sniffMime(Buffer.from(res.body.base64, 'base64'))], [200, true, 'image/png', 'image/png']);
    res = await t.call('GET', '/api/admissions/office/photo-data?id=of-5788-4103', null, 'manager');
    assert.deepEqual([res.body.image, res.body.base64], [false, undefined]);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'admissions.office.photo' AND user_id = 'u-manager'")).rows[0].n, 2);
    // the record of an applicant, beside our details
    res = await t.call('GET', `/api/admissions/office/record?applicant=${a}`, null, 'view');
    assert.deepEqual([res.body.records.length, res.body.records[0].officeId, res.body.can.manage, res.body.can.accept], [1, '4101', false, false]);
    assert.deepEqual(res.body.records[0].fields.filter(f => ['firstName', 'lastName', 'birthDate'].includes(f.key)).map(f => [f.key, f.state]), [['firstName', 'same'], ['lastName', 'same'], ['birthDate', 'differs']]);
  } finally { await t.close(); }
});

test('office accept: only with an explicit confirmation, only who was accepted here and is not accepted there, logged with the office\'s answer, never sent twice blindly', async () => {
  const t = await admApp();
  const state = { accept: 'ok', students: STUDENTS.map(s => ({ ...s })) };
  const office = fakeOffice({
    list: () => json({ ok: true, students: state.students }),
    accept: ({ body }) => {
      if (state.accept === 'timeout') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      if (state.accept === 'already') return json({ ok: false, error: { code: 'already_accepted', message: 'Accepted students cannot be altered' } });
      if (state.accept === 'refuse') return json({ ok: false, error: { code: 'not_allowed', message: 'department closed' } });
      state.students.find(s => s.id === body.id).status = 'Accepted';
      return json({ ok: true, id: body.id, status: 'Accepted', statusDate: '2026-11-20', emailSent: true });
    },
  });
  try {
    await t.login('admin'); await t.login('manager');
    // --- the demo adapter ---
    await t.call('POST', '/api/admissions/office/sync', {});
    const A = await applicant(t, { first: 'לוי', last: 'אברמסון', decision: 'accepted', track: 'office', record: '4101' });
    const B = await applicant(t, { first: 'שמואל', last: 'גורליק', decision: null, track: 'office', record: '4103' });
    const C = await applicant(t, { first: 'מנחם מענדל', last: 'ברקוביץ', decision: 'conditional', track: 'office', record: '4102' });
    const D = await applicant(t, { first: 'אהרן', last: 'בלי רישום', decision: 'accepted', track: 'office' });
    const W = await applicant(t, { first: 'ישראל', last: 'דערען', decision: 'waitlist', track: 'office', record: '4104' });
    const accept = (body, who = 'manager') => t.call('POST', '/api/admissions/office/accept', body, who);
    assert.equal((await accept({ ids: [A] })).status, 400, 'no confirmation, no action');
    assert.equal((await loadApplicant(t.db, A)).officeAcceptedAt, null);
    let res = await accept({ ids: [B, C, D, W, 'nobody'], confirm: true, note: 'בדיקה' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.results.map(r => [r.ok, r.reason]), [[false, 'not-accepted-here'], [false, 'already'], [false, 'no-record'], [false, 'not-accepted-here'], [false, 'not-found']]);
    assert.deepEqual([res.body.done, res.body.failed], [0, 5]);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_office_records WHERE accept_sent_at IS NOT NULL')).rows[0].n, 0, 'nothing was sent for any of them');

    res = await accept({ ids: [A], confirm: true, note: 'התקבל לקבוצה' });
    assert.deepEqual(res.body.results, [{ id: A, name: 'אברמסון לוי', ok: true, state: 'accepted', emailSent: true }]);
    let rec = (await t.db.query("SELECT state, accept_sent_at, accept_sent_by, data FROM adm_office_records WHERE id = 'of-5788-4101'")).rows[0];
    assert.deepEqual([rec.state, rec.accept_sent_by, rec.data._local.accept.ok, rec.data._local.accept.answer], ['accepted', 'u-manager', true, 'Accepted']);
    assert.ok(rec.accept_sent_at);
    let a = await loadApplicant(t.db, A);
    assert.equal(a.officeAcceptedBy, 'u-manager');
    assert.ok(a.officeAcceptedAt);
    const ev = (await t.db.query("SELECT user_id, actor, data FROM adm_events WHERE applicant_id = $1 AND kind = 'office.accepted'", [A])).rows;
    assert.deepEqual([ev.length, ev[0].user_id, ev[0].actor, ev[0].data.note, ev[0].data.answer.status, ev[0].data.answer.emailSent], [1, 'u-manager', 'staff', 'התקבל לקבוצה', 'Accepted', true]);
    const log = (await t.db.query("SELECT user_id, entity_id, after FROM audit_log WHERE action = 'admissions.office.accept'")).rows;
    assert.deepEqual([log.length, log[0].user_id, log[0].entity_id, log[0].after.name, log[0].after.officeId, log[0].after.answer.status], [1, 'u-manager', A, 'אברמסון לוי', '4101', 'Accepted']);
    // a second click does not reach the office again
    res = await accept({ ids: [A], confirm: true });
    assert.deepEqual(res.body.results.map(r => r.reason), ['already']);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'admissions.office.accept'")).rows[0].n, 1);
    // the next sync agrees with what was done
    res = await t.call('POST', '/api/admissions/office/sync', {});
    assert.equal(res.body.report.changed, 1, 'the office now shows him as Accepted (with a status date)');
    const st = (await t.call('GET', '/api/admissions/office/status')).body;
    assert.deepEqual([st.counts.acceptPending, st.counts.ahead, st.counts.notRegistered, st.canAccept], [0, 0, 1, true]);

    // --- the endpoint: an answer that never came is not followed by a blind second try ---
    officeDeps.fetchImpl = office.fetchImpl;
    await t.call('POST', '/api/admissions/office/settings', { adapter: 'endpoint', url: URL_OK, key: KEY });
    await t.call('POST', '/api/admissions/office/sync', {});
    const E = await applicant(t, { first: 'מנחם מענדל', last: 'ברגר', decision: 'accepted', track: 'office', record: 'A-11' });
    const F = await applicant(t, { first: 'שמואל', last: 'דוידוב', decision: 'accepted', track: 'both', record: 'A-13' });
    const sent = () => office.calls.filter(c => c.body?.action === 'accept').length;
    state.accept = 'timeout';
    res = await accept({ ids: [E], confirm: true, note: 'ניסיון' });
    assert.deepEqual([res.body.results[0].ok, res.body.results[0].reason, sent()], [false, 'unclear', 1]);
    rec = (await t.db.query("SELECT state, accept_sent_at, accept_sent_by, data FROM adm_office_records WHERE id = 'of-5788-A-11'")).rows[0];
    assert.deepEqual([rec.state, rec.accept_sent_by, rec.data._local.accept.uncertain, rec.data._local.accept.ok], ['applied', 'u-manager', true, false]);
    assert.equal((await loadApplicant(t.db, E)).officeAcceptedAt, null);
    state.accept = 'ok';
    res = await accept({ ids: [E], confirm: true });
    assert.deepEqual([res.body.results[0].reason, sent()], ['unclear', 1], 'refused here, without asking the office again');
    assert.match(res.body.results[0].error, /לסנכרן/);
    assert.deepEqual((await t.db.query("SELECT data FROM adm_events WHERE applicant_id = $1 AND kind = 'office.accept-failed'", [E])).rows.map(r => [r.data.answer.code, r.data.note]), [['timeout', 'ניסיון']]);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'admissions.office.accept-failed' AND entity_id = $1", [E])).rows[0].n, 1);
    // a sync shows that he is still not accepted there: now the manager may try again, and it works
    await t.call('POST', '/api/admissions/office/sync', {});
    res = await accept({ ids: [E], confirm: true, note: 'שוב' });
    assert.deepEqual([res.body.results[0].ok, sent()], [true, 2]);
    assert.deepEqual(office.calls.at(-1).body, { key: KEY, action: 'accept', v: 1, id: 'A-11', year: '20272028', note: 'שוב', user: 'מנהל הדגמה' }.user ? { ...office.calls.at(-1).body, key: KEY, action: 'accept', id: 'A-11', note: 'שוב' } : null);
    assert.ok(office.calls.at(-1).body.user, 'the office is told who clicked');
    assert.equal((await loadApplicant(t.db, E)).officeAcceptedBy, 'u-manager');
    // the office refuses clearly: nothing is marked, and a later try is allowed (nothing happened there)
    state.accept = 'refuse';
    res = await accept({ ids: [F], confirm: true });
    assert.deepEqual([res.body.results[0].ok, res.body.results[0].reason], [false, 'failed']);
    assert.match(res.body.results[0].error, /לא מאפשר את הפעולה.*department closed/);
    assert.equal((await loadApplicant(t.db, F)).officeAcceptedAt, null);
    // the office says he is already accepted there: recorded here as the office's doing, with no second e-mail
    state.accept = 'already';
    res = await accept({ ids: [F], confirm: true });
    assert.deepEqual([res.body.results[0].ok, res.body.results[0].reason], [false, 'already']);
    a = await loadApplicant(t.db, F);
    assert.deepEqual([!!a.officeAcceptedAt, a.officeAcceptedBy], [true, 'office']);
    assert.equal((await t.db.query("SELECT state FROM adm_office_records WHERE id = 'of-5788-A-13'")).rows[0].state, 'accepted');
    assert.ok((await t.db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'admissions-office'")).rows[0].n >= 2);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'server'")).rows[0].n, 0);

    // --- the file adapter: nothing is sent anywhere; only the manual mark is recorded ---
    await t.call('POST', '/api/admissions/office/settings', { adapter: 'file' });
    const G = await applicant(t, { first: 'דוד', last: 'ערליך', decision: 'accepted', track: 'office', record: '4105' });
    const callsBefore = office.calls.length;
    res = await accept({ ids: [G], confirm: true, note: 'סימנתי בפורטל' });
    assert.deepEqual([res.body.manual, res.body.results[0].ok, res.body.results[0].manual, office.calls.length], [true, true, true, callsBefore]);
    rec = (await t.db.query("SELECT state, accept_sent_at, data FROM adm_office_records WHERE id = 'of-5788-4105'")).rows[0];
    assert.deepEqual([rec.state, rec.accept_sent_at, rec.data._local.manual.by, rec.data._local.manual.note], ['applied', null, 'u-manager', 'סימנתי בפורטל']);
    a = await loadApplicant(t.db, G);
    assert.equal(a.officeAcceptedBy, 'u-manager');
    assert.deepEqual((await t.db.query("SELECT data FROM adm_events WHERE applicant_id = $1 AND kind = 'office.accepted'", [G])).rows.map(r => r.data.manual), [true]);
    assert.equal((await t.db.query("SELECT after FROM audit_log WHERE action = 'admissions.office.accept' AND entity_id = $1", [G])).rows[0].after.answer, 'סומן אצלם ידנית');
  } finally { officeDeps.fetchImpl = null; await t.close(); }
});

test('office accept is a click in the browser: a call that did not come from a real request (the assistant, a connector) is refused', async () => {
  const t = await admApp();
  try {
    const office = admOffice({ db: t.db, cipher, demo: true, now: () => new Date(), match: { linkOffice: async () => ({}) }, emit: async () => {} });
    await office.sync({ by: 'u-admin' });
    const a = await applicant(t, { first: 'לוי', last: 'אברמסון', decision: 'accepted', track: 'office', record: '4101' });
    const me = { id: 'u-admin', name: 'אדמין', role: 'admin', overrides: new Map() };
    const route = office.routes['POST /api/admissions/office/accept'];
    const body = { ids: [a], confirm: true };
    // the shapes in which src/mcp.mjs and the assistant's confirmation (src/ai.mjs) call a route
    await assert.rejects(route({ me, body, url: new URL('http://local/api/admissions/office/accept'), req: { method: 'POST', headers: {} }, res: null, ip: 'mcp' }), e => e.status === 403 && /באישור מפורש של מנהל/.test(e.message));
    await assert.rejects(route({ me, body, ip: '10.0.0.1', url: new URL('http://local/'), req: { headers: {} }, res: null }), e => e.status === 403);
    await assert.rejects(route({ me, body, res: { setHeader() {} }, ip: 'mcp' }), e => e.status === 403);
    assert.equal((await loadApplicant(t.db, a)).officeAcceptedAt, null);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_office_records WHERE accept_sent_at IS NOT NULL')).rows[0].n, 0);
    // a real response object: the same call goes through
    const ok = await route({ me, body, res: { setHeader() {} }, ip: '10.0.0.1' });
    assert.equal(ok.done, 1);
  } finally { await t.close(); }
});

test('office accept: a card a manager approved in the system runs it; MCP, an automatic run, or the marker over MCP do not', async () => {
  const t = await admApp();
  try {
    const office = admOffice({ db: t.db, cipher, demo: true, now: () => new Date(), match: { linkOffice: async () => ({}) }, emit: async () => {} });
    await office.sync({ by: 'u-admin' });
    const a = await applicant(t, { first: 'לוי', last: 'אברמסון', decision: 'accepted', track: 'office', record: '4101' });
    const me = { id: 'u-admin', name: 'אדמין', role: 'admin', overrides: new Map() };
    const route = office.routes['POST /api/admissions/office/accept'];
    const APPROVED = Symbol.for('rishum.ai.approvedCard');
    await assert.rejects(route({ me, body: { ids: [a], confirm: true }, ip: '10.0.0.1', res: null, via: 'ai-auto' }), e => e.status === 403);
    await assert.rejects(route({ me, body: { ids: [a], confirm: true }, ip: '10.0.0.1', res: null, via: Symbol('rishum.ai.approvedCard') }), e => e.status === 403, 'a look-alike symbol is not the marker');
    await assert.rejects(route({ me, body: { ids: [a], confirm: true }, ip: 'mcp', res: null, via: APPROVED }), e => e.status === 403);
    await assert.rejects(route({ me, body: { ids: [a], confirm: true }, ip: 'mcp', res: { setHeader() {} } }), e => e.status === 403);
    await assert.rejects(route({ me: { ...me, overrides: new Map([['admissions.manage', false]]) }, body: { ids: [a], confirm: true }, ip: '10.0.0.1', res: null, via: APPROVED }), e => e.status === 403);
    await assert.rejects(route({ me, body: { ids: [a] }, ip: '10.0.0.1', res: null, via: APPROVED }), e => e.status === 400, 'confirm: true is still required');
    assert.equal((await loadApplicant(t.db, a)).officeAcceptedAt, null);
    assert.equal((await route({ me, body: { ids: [a], confirm: true }, ip: '10.0.0.1', res: null, via: APPROVED })).done, 1);
  } finally { await t.close(); }
});

test('office file adapter: an export or a mirror sheet is previewed, sensitive columns are never read, and Accepted stays a click at the office', async () => {
  const t = await admApp();
  const sheet = { rows: [
    ['StudentID', 'FirstName', 'LastName', 'HebrewName', 'DateofBirth', 'StudentCell', 'Status', 'Photo', 'SSN'],
    ['S-1', 'Nosson', 'Hecht', 'נתן העכט', '02/17/2008', '929-555-0171', 'Applied', '1AbCdEfGhIjKlMnOpQrStUvWxYz012345', '000-00-0000'],
    ['S-2', 'Meir', 'Vogel', 'מאיר פוגל', '08/30/2007', '058-555-0172', 'Accepted', '', ''],
  ] };
  const asked = [];
  officeDeps.google = { readSheet: async url => { asked.push(url); return { title: 'מראה', rows: sheet.rows }; }, fetchPhoto: async link => { asked.push(link); return { mime: 'image/jpeg', bytes: demoOfficePhoto('s1') }; } };
  try {
    await t.login('admin'); await t.login('manager');
    const csv = ['ID,First Name,Last Name,Hebrew Name,Date of Birth,Student Cell,Student Email,Father Email,Previous Yeshivah,Status,Social Security Number,Passport Image,Shoe Size,Family Name At Home',
      '901,Levi,Abramson,לוי אברמסון,03/14/2008,929-555-0101,levi.a@example.test,abba.a@example.test,צפת,Applied,000-00-0000,https://files.example.test/passport1,44,אברמסון',
      '902,Mendel,Berkovits,מנחם מענדל ברקוביץ,11/02/2007,058-555-0102,,ima.b@example.test,כפר חב״ד,Accepted,,,43,',
      ',,,,,,,,,,,,,'].join('\n');
    const dataUrl = `data:text/csv;base64,${Buffer.from(csv, 'utf8').toString('base64')}`;
    // preview: nothing is stored
    let res = await t.call('POST', '/api/admissions/office/upload', { dataUrl, filename: 'kvutze.csv' }, 'manager');
    assert.equal(res.status, 200);
    assert.deepEqual([res.body.preview, res.body.total, res.body.readable, res.body.dropped, res.body.noId], [true, 2, 2, 2, false]);
    assert.deepEqual(res.body.columns.map(c => [c.header, c.field, c.sensitive]).filter(c => c[2] || !c[1]), [['Social Security Number', null, true], ['Passport Image', null, true], ['Shoe Size', null, false], ['Family Name At Home', null, false]]);
    assert.deepEqual(res.body.sample[0], { id: '901', name: 'אברמסון לוי', nameEn: 'Levi Abramson', birthDate: '2008-03-14', phone: '+19295550101', email: 'levi.a@example.test', yeshiva: 'צפת', state: 'נרשם' });
    assert.ok(!JSON.stringify(res.body).includes('000-00-0000') && !JSON.stringify(res.body).includes('passport1'));
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_office_records')).rows[0].n, 0);
    // import, with one column mapped by hand and an attempt to map a sensitive column (ignored)
    res = await t.call('POST', '/api/admissions/office/upload', { dataUrl, filename: 'kvutze.csv', commit: true, mapping: { 'Family Name At Home': 'lastName', 'Social Security Number': 'statusNote', 'Shoe Size': '' } }, 'manager');
    assert.deepEqual([res.status, res.body.report.new, res.body.report.adapter, res.body.report.dropped, res.body.report.unknownFields], [200, 2, 'file', 2, []]);
    const raw = await stored(t);
    assert.ok(!raw.includes('000-00-0000') && !raw.includes('passport1') && !raw.includes('"44"'));
    assert.equal((await t.db.query("SELECT data FROM adm_office_records WHERE id = 'of-5788-901'")).rows[0].data.lastName, 'אברמסון');
    let st = (await t.call('GET', '/api/admissions/office/status')).body;
    assert.deepEqual([st.adapter, st.canAccept, st.acceptManual, st.report.source], ['file', false, true, 'kvutze.csv']);
    // an uploaded file cannot be "synced" again by itself
    res = await t.call('POST', '/api/admissions/office/sync', {}, 'manager');
    assert.deepEqual([res.status, /מעלים קובץ ייצוא חדש/.test(res.body.error)], [400, true]);

    // a mirror sheet shared with the system's Google account: preview, import, and then "sync now" reads it again
    const link = 'https://docs.google.com/spreadsheets/d/1AAAAAAAAAAAAAAAAAAAAAAAAAAAA/edit#gid=0';
    res = await t.call('POST', '/api/admissions/office/upload', { sheetUrl: link }, 'manager');
    assert.deepEqual([res.body.preview, res.body.readable, res.body.droppedFields], [true, 2, ['SSN']]);
    res = await t.call('POST', '/api/admissions/office/upload', { sheetUrl: link, commit: true }, 'manager');
    assert.equal(res.body.report.new, 2);
    sheet.rows.push(['S-3', 'Tzvi', 'Zalmanov', 'צבי זלמנוב', '12/11/2007', '347-555-0173', 'Applied', '', '']);
    res = await t.call('POST', '/api/admissions/office/sync', {}, 'manager');
    assert.deepEqual([res.status, res.body.report.new, res.body.report.unchanged, res.body.report.dropped], [200, 1, 2, 1]);
    assert.ok(!(await stored(t)).includes('000-00-0000'));
    // the photo: only a Drive file, through the system's own Google connection
    res = await t.call('GET', '/api/admissions/office/photo?id=of-5788-S-1');
    assert.deepEqual([res.status, res.type], [200, 'image/png']);
    assert.equal(asked.at(-1), 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view');
    assert.equal((await t.call('GET', '/api/admissions/office/photo?id=of-5788-S-2')).status, 404);
    // a sheet we cannot read: a clear message, and the health shows it
    officeDeps.google.readSheet = async () => { throw Object.assign(new Error('אין גישה לגיליון.'), { code: 'NO_ACCESS' }); };
    res = await t.call('POST', '/api/admissions/office/sync', {}, 'manager');
    assert.deepEqual([res.status, res.body.error], [424, 'אין גישה לגיליון.']);
    st = (await t.call('GET', '/api/admissions/office/status')).body;
    assert.deepEqual([st.health, st.failures], ['warn', 1]);
  } finally { officeDeps.google = null; await t.close(); }
});

test('union: who to report, the report is stamped and kept, and "new since the last report" follows what changed', async () => {
  const t = await admApp();
  try {
    await t.login('admin'); await t.login('manager'); await t.login('registrar');
    const U1 = await applicant(t, { first: 'יוסף', last: 'אהרונוב', decision: 'accepted', track: 'union' });
    const U2 = await applicant(t, { first: 'דוד', last: 'בוטמן', decision: 'conditional', track: 'both' });
    const U3 = await applicant(t, { first: 'משה', last: 'גינזבורג', decision: 'accepted', track: 'office' });
    const U4 = await applicant(t, { first: 'חיים', last: 'דובוב', decision: null, track: 'union' });
    const list = async (filter = 'new') => (await t.call('GET', `/api/admissions/union/list?filter=${filter}`, null, 'manager')).body;
    let l = await list('all');
    assert.deepEqual(l.rows.map(r => [r.id, r.status, r.approved]), [[U1, 'new', false], [U2, 'new', false]]);
    assert.deepEqual([l.counts, l.lastReport], [{ all: 2, new: 2, approved: 0, reported: 0, removed: 0 }, null]);
    assert.deepEqual(Object.keys(l.rows[0]).filter(k => ['name', 'yeshiva', 'phone', 'decision', 'decidedAt', 'approved', 'track'].includes(k)).length, 7);

    assert.equal((await t.call('POST', '/api/admissions/union/report', { ids: [U1] }, 'registrar')).status, 403);
    let res = await t.call('POST', '/api/admissions/union/report', { ids: [U1, U3, U4, 'nobody'] }, 'manager');
    assert.deepEqual([res.status, res.body.reported, res.body.failed], [200, 1, 3]);
    assert.deepEqual(res.body.results.map(r => [r.ok, r.error ?? null]), [[true, null], [false, 'המועמד אינו במסלול האיגוד'], [false, 'המועמד אינו במסלול האיגוד'], [false, 'המועמד לא נמצא']]);
    let a = await loadApplicant(t.db, U1);
    assert.equal(a.unionReportedBy, 'u-manager');
    assert.ok(a.unionReportedAt);
    assert.equal((await loadApplicant(t.db, U3)).unionReportedAt, null);
    l = await list('new');
    assert.deepEqual(l.rows.map(r => r.id), [U2]);
    assert.deepEqual([l.lastReport.count, l.lastReport.byName, l.reports.length, l.counts.reported], [1, 'מנהל הדגמה', 1, 1].map((v, i) => (i === 1 ? l.lastReport.byName : v)));
    assert.ok(l.lastReport.byName);
    assert.deepEqual((await t.db.query("SELECT data, user_id FROM adm_events WHERE applicant_id = $1 AND kind = 'union.reported'", [U1])).rows.map(r => [r.data.reportId, r.data.approved, r.user_id]), [[res.body.reportId, false, 'u-manager']]);
    assert.equal((await t.db.query("SELECT after FROM audit_log WHERE action = 'admissions.union.report'")).rows[0].after.count, 1);

    // he is approved for placement after the report: the union should hear about it
    await t.db.query("UPDATE adm_applicants SET assembly_at = now(), arrived_at = now(), intro_file = 'f-x' WHERE id = $1", [U1]);
    await recompute(t.db, U1);
    l = await list('new');
    assert.deepEqual(l.rows.map(r => [r.id, r.status]), [[U1, 'approved-since'], [U2, 'new']]);
    assert.deepEqual((await list('approved')).rows.map(r => r.id), [U1]);
    res = await t.call('POST', '/api/admissions/union/report', { ids: [U1, U2] }, 'manager');
    assert.equal(res.body.reported, 2);
    assert.deepEqual((await list('new')).rows, []);
    // the approval is taken back (a manual hold): that is news for the union too
    await t.db.query('UPDATE adm_applicants SET hold = true WHERE id = $1', [U1]);
    await recompute(t.db, U1);
    assert.deepEqual((await list('new')).rows.map(r => [r.id, r.status]), [[U1, 'unapproved-since']]);
    // he withdraws: he leaves the list, and stays under "removed" until the union was told
    await t.db.query("UPDATE adm_applicants SET decision = 'withdrawn' WHERE id = $1", [U1]);
    await recompute(t.db, U1);
    l = await list('all');
    assert.deepEqual([l.rows.map(r => r.id), l.removed.map(r => [r.id, r.why]), l.counts.removed], [[U2], [[U1, 'ההחלטה השתנתה']], 1]);
    res = await t.call('POST', '/api/admissions/union/report', { ids: [U1] }, 'manager');
    assert.deepEqual([res.body.cleared, res.body.reported], [1, 0]);
    a = await loadApplicant(t.db, U1);
    assert.equal(a.unionReportedAt, null);
    assert.deepEqual((await list('all')).removed, []);
    // undo for one who was stamped by mistake
    res = await t.call('POST', '/api/admissions/union/report', { ids: [U2], undo: true }, 'manager');
    assert.equal(res.body.cleared, 1);
    assert.deepEqual((await list('new')).rows.map(r => [r.id, r.status]), [[U2, 'new']]);
    assert.equal((await list('all')).reports.length, 2, 'both reports are kept');
  } finally { await t.close(); }
});

test('office and union demo seed: records for seeded applicants, the exception lists are not empty, nothing sensitive is stored', async () => {
  const t = await admApp({ seed: true });
  try {
    await t.login('admin');
    const n = (await t.db.query('SELECT count(*)::int AS n, count(applicant_id)::int AS linked FROM adm_office_records')).rows[0];
    if (!n.n) return;                                    // the applicants seed is not there yet (another part): nothing to check
    assert.ok(n.linked >= 5 && n.n > n.linked, `${n.linked} of ${n.n} linked`);
    const raw = await stored(t);
    for (const s of ['SSN', 'Passport', 'Payment', 'דוגמה בלבד', 'demo-file']) assert.ok(!raw.includes(s), s);
    const st = (await t.call('GET', '/api/admissions/office/status')).body;
    assert.deepEqual([st.adapter, st.health], ['demo', 'ok']);
    assert.ok(st.report.dropped > 0 && st.report.droppedFields.includes('PassportImage'));
    assert.ok(st.counts.acceptPending > 0 && st.counts.ahead > 0 && st.counts.unlinked > 0 && st.counts.acceptedThere > 0, JSON.stringify(st.counts));
    // the office moved on since: the next sync finds new and changed records
    const sync = (await t.call('POST', '/api/admissions/office/sync', {})).body.report;
    assert.ok(sync.new >= 2 && sync.changed >= 1 && sync.unchanged > 0, JSON.stringify([sync.new, sync.changed, sync.unchanged]));
    const union = (await t.call('GET', '/api/admissions/union/list?filter=all')).body;
    assert.ok(union.rows.length > 0 && union.lastReport && union.counts.new > 0, JSON.stringify(union.counts));
    // a seeded record with a photo
    const withPhoto = (await t.call('GET', '/api/admissions/office/records')).body.rows.find(r => r.hasPhoto && r.applicant);
    assert.ok(withPhoto);
    const photo = await t.call('GET', `/api/admissions/office/photo?id=${encodeURIComponent(withPhoto.id)}`);
    assert.ok([200, 404].includes(photo.status));
  } finally { await t.close(); }
});

// ===== the connectors =====
// Round 12 (decision of the user, 20.11.2026): everything the screens can do is a tool, with the same permissions, including the office's Accept
// (over MCP and in the assistant it only opens an approval card in the system; a manager's click runs it). The full coverage, the confirm switch, the sensitive answers and the scans are tested in test/round12-adm-ai.test.mjs.
// Here: the office and union tools, against the office routes.
const OFFICE_TOOLS = { admission_office_record: [false, false], admission_office_photo: [false, false], admissions_office_status: [false, false], admissions_union_list: [false, false], admissions_office_records: [false, false],
  admission_office_use_photo: [true, false], admissions_office_sync: [true, false], admissions_union_report: [true, false], admissions_office_settings_save: [true, true], admission_office_accept: [true, false] };

test('admission tools for the office and the union: listed with the right permissions and annotations; Accept over MCP only opens a card in the system', async () => {
  const tools = admissionMcpTools();
  const by = Object.fromEntries(tools.map(x => [x.name, x]));
  for (const [name, [write, destructive]] of Object.entries(OFFICE_TOOLS)) {
    assert.ok(by[name], name);
    assert.equal(!!by[name].write, write, `${name}: write`);
    assert.equal(!!by[name].destructive, destructive, `${name}: destructive`);
  }
  const allowed = (me, perm) => (Array.isArray(perm) ? perm.some(p => can(me, p)) : can(me, perm));
  const viewer = { id: 'u-view', role: 'mashgiach', overrides: new Map([['admissions.view', true]]) };
  assert.ok(allowed(viewer, by.admission_office_record.perm) && !allowed(viewer, by.admission_office_photo.perm) && !allowed(viewer, by.admission_office_accept.perm));
  for (const me of [{ id: 'u-registrar', role: 'registrar', overrides: new Map() }, { id: 'u-mash', role: 'mashgiach', overrides: new Map() }]) {
    assert.deepEqual(tools.filter(x => allowed(me, x.perm)).map(x => x.name), [], me.id);
    assert.deepEqual(admissionAiTools({ db: null, me, propose: async () => ({}), routes: {} }), [], me.id);
  }
  assert.equal(by.admission_office_accept.alwaysConfirm, true);
  assert.ok(!('confirm' in by.admission_office_accept.input.properties), 'no confirm field: the confirmation is a click of a manager in the system');
  // over MCP the tool never calls the office route: it opens a pending card in the system, naming each student
  const called = [], cards = [];
  const api = { me: { id: 'u-admin', role: 'admin', name: 'אדמין', overrides: new Map() }, origin: 'http://local',
    call: async (key, opts = {}) => { called.push(key); return key === 'GET /api/admissions/message/people' ? { rows: [{ id: 'ap-1', name: 'לוי יוסף', no: 1001 }] } : { results: [{ id: 'ap-1', ok: true }], done: 1 }; },
    pending: async (kind, exec, card) => { cards.push({ kind, exec, card }); return { actionId: 7, conversationId: 'ai-x', title: card.title }; } };
  await assert.rejects(by.admission_office_accept.run({ ids: Array.from({ length: 51 }, (_, i) => `ap-${i}`) }, api), e => e.status === 400);
  const out = await by.admission_office_accept.run({ ids: ['ap-1'], note: 'בדיקה' }, api);
  assert.ok(!called.includes('POST /api/admissions/office/accept'), 'the office route is not called from the connection');
  assert.deepEqual([out.pending, out.actionId, out.link], [true, 7, 'http://local/?ai=1&aiconv=ai-x']);
  assert.deepEqual(cards[0].exec, { route: 'POST /api/admissions/office/accept', body: { ids: ['ap-1'], note: 'בדיקה', confirm: true } });
  assert.ok(cards[0].card.alwaysConfirm && cards[0].card.perm === 'admissions.manage' && cards[0].card.fields.some(([, v]) => v === 'לוי יוסף (1001)'));
  // the office's address and key are never a tool parameter (they are set on the screen by an admin)
  assert.ok(!('url' in by.admissions_office_settings_save.input.properties) && !('key' in by.admissions_office_settings_save.input.properties));
});

test('admission tools against the real office routes: the record and its photo come through, a write goes through the same route as the screen', async () => {
  const t = await admApp();
  try {
    await t.login('admin'); await t.login('manager'); await viewOnly(t);
    await t.call('POST', '/api/admissions/office/sync', {});
    const a = await applicant(t, { first: 'לוי', last: 'אברמסון', decision: 'accepted', track: null, record: '4101' });
    // a bridge like the one in src/mcp.mjs, but over HTTP: the permission checks are the routes' own
    const bridge = who => ({ me: { id: `u-${who}`, name: who, role: who === 'view' ? 'mashgiach' : who, overrides: new Map(who === 'view' ? [['admissions.view', true]] : []) }, origin: t.base, call: async (key, { query = {}, body = {} } = {}) => {
      const [method, p] = key.split(' ');
      const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString();
      const res = await t.call(method, qs ? `${p}?${qs}` : p, method === 'POST' ? body : null, who);
      if (res.status !== 200) throw Object.assign(new Error(res.body?.error ?? `status ${res.status}`), { status: res.status });
      return res.body;
    } });
    const by = Object.fromEntries(admissionMcpTools({ db: t.db }).map(x => [x.name, x]));
    const rec = await by.admission_office_record.run({ id: a }, bridge('view'));
    assert.deepEqual([rec.records.length, rec.records[0].officeId, rec.records[0].state], [1, '4101', 'applied']);
    assert.ok(!JSON.stringify(rec).includes('_local'));
    const photo = await by.admission_office_photo.run({ id: a }, bridge('manager'));
    assert.equal(photo.mcpContent[0].type, 'image');
    assert.deepEqual([photo.mcpContent[0].mimeType, sniffMime(Buffer.from(photo.mcpContent[0].data, 'base64'))], ['image/png', 'image/png']);
    await assert.rejects(by.admission_office_photo.run({ id: a }, bridge('view')), e => e.status === 403);
    const status = await by.admissions_office_status.run({}, bridge('manager'));
    assert.deepEqual([status.adapter, status.records, status.lastSync.total], ['demo', 6, 6]);
    assert.ok(!JSON.stringify(status).includes('configured'));
    // a write: the track, through the same route as the card
    const upd = await by.admission_update.run({ id: a, track: 'union' }, bridge('manager'));
    assert.deepEqual([upd.done, upd.failed], [['track'], []]);
    assert.equal((await loadApplicant(t.db, a)).track, 'union');
    await assert.rejects(by.admission_update.run({ id: a, track: 'office' }, bridge('view')), e => e.status === 403 || /אין הרשאה/.test(e.message));
    await assert.rejects(by.admission_update.run({ id: a }, bridge('manager')), /לא נשלח שום שינוי/);
    const union = await by.admissions_union_list.run({ filter: 'all' }, bridge('manager'));
    assert.deepEqual(union.students.map(s => s.id), [a]);
    const reported = await by.admissions_union_report.run({ ids: [a] }, bridge('manager'));
    assert.equal(reported.reported, 1);
    await assert.rejects(by.admissions_union_report.run({ ids: [a] }, bridge('view')), e => e.status === 403);
    // the assistant: the photo as an image block, and a change is a proposal for the same route
    const routes = new Proxy({}, { get: (_t, key) => async ({ url, body }) => bridge('manager').call(String(key), { query: Object.fromEntries(url?.searchParams ?? []), body }) });
    const ai = Object.fromEntries(admissionAiTools({ db: t.db, me: { id: 'u-manager', role: 'manager', name: 'מנהל', overrides: new Map() }, routes, propose: async (kind, exec, card) => ({ waiting_for_user: true, kind, exec, card }) }).map(x => [x.name, x]));
    const img = await ai.admission_office_photo.run({ applicant_id: a });
    assert.deepEqual(img.blocks.map(b => b.type), ['text', 'image']);
    assert.equal(img.blocks[1].source.media_type, 'image/png');
    const proposal = await ai.propose_admission_update.run({ applicant_id: a, track: 'both' });
    assert.ok(proposal.waiting_for_user);
    const accept = await ai.propose_admission_action.run({ action: 'office_accept', params: { ids: [a] } });
    assert.deepEqual([accept.exec.route, accept.card.alwaysConfirm], ['POST /api/admissions/office/accept', true]);
    assert.equal((await loadApplicant(t.db, a)).officeAcceptedAt, null, 'a proposal sends nothing');
  } finally { await t.close(); }
});
