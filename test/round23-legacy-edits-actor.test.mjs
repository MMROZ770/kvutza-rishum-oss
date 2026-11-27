// Task 4.7 (2026-11-25): "who edited and when" in the edits of details from the old portal: the report (GET /api/portal/legacy) and
// the import read the old portal's actor, created and last decision (read only), say who the actor is by the student's card, and
// the tab "עריכות פרטים" shows it for every edit, with a filter by who. Migration 057 (actor_roles, legacy).
// Task 6.10: a parent's e-mail or phone that is the student's own, marked for the staff only (the card, the edits, the students
// list, the advanced filter, the AI assistant and the connector). All the data here is invented (seedDemo, example.test, 555).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startServer } from './helpers.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { hashPassword, internalCipher } from '../src/security.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { assistantToolset } from '../src/ai.mjs';
import { portalProfile } from '../src/portal-profile.mjs';
import { portalModule } from '../src/portal-admin.mjs';
import { portalMcpTools, portalAiTools } from '../src/portal-tools.mjs';
import { parseActor, classifyActor } from '../src/portal-legacy.mjs';
import { sameEmail, samePhone, parentSameAsStudent, sameAsStudentFor, EDITOR_ROLES } from '../public/contact-checks.mjs';
import { FIELD } from '../public/filter-core.mjs';

const OLD_TABLES = `CREATE TABLE public.portal_changes (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, student TEXT NOT NULL, name TEXT NOT NULL, created TEXT NOT NULL, fields JSONB NOT NULL, photo BYTEA, approved TEXT, sent TEXT, actor TEXT, previous JSONB);
  CREATE TABLE public.portal_change_decisions (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, change_id BIGINT NOT NULL, decision TEXT NOT NULL, actor TEXT NOT NULL, created TIMESTAMPTZ NOT NULL DEFAULT now());`;
/** the old portal's edits: [student, actor, created, fields] (ids 1..6, in this order) */
const OLD_EDITS = [
  ['s002', 'Parent1@Example.test', '2026-01-05T15:30:00.000Z', { motherEmail: 'new-mother@example.test' }],   // 1: the father (other letters), kept there
  ['s002', 'sms:+19295551001:s002', '2026-01-07T12:00:00.000Z', { parentsExtraPhone: '929-555-1001' }],      // 2: the student (SMS); the student's own phone
  ['s004', 'mashgiach@example.test', '2026-01-08T09:00:00.000Z', { fatherPhone: '718-555-0199' }],           // 3: a staff member, "pending" there
  ['s006', null, '2026-01-09T09:00:00.000Z', { usPhone: '929-555-0177' }],                                   // 4: no actor recorded
  ['s004', 'other@example.test', '2026-01-10T09:00:00.000Z', { motherEmail: 'STUDENT3@example.test' }],     // 5: nobody on the card; the student's own e-mail, approved
  ['s002', '+1 347 555 1001', '2026-01-11T09:00:00.000Z', { extraPhone: '+972 52-123-4567' }],              // 6: the mother, by her phone written another way
];

async function setup(t) {
  const s = await startServer({ students: 14, t });
  const pass = await hashPassword('test-pass-123');
  // a manager who may not see contact details, and a mashgiach who edits students but may not see contact details either
  await s.db.query("INSERT INTO users (id, display_name, email, role, password_hash, scope_all) VALUES ('u-nc-mgr', 'מנהל בלי פרטי קשר', 'nc-mgr@example.test', 'manager', $1, true), ('u-nc-edit', 'עורך בלי פרטי קשר', 'nc-edit@example.test', 'mashgiach', $1, true)", [pass]);
  await s.db.query("INSERT INTO user_permission_overrides VALUES ('u-nc-mgr', 'students.view_full', false), ('u-nc-edit', 'students.view_full', false)");
  // a mashgiach (the old portal's actor 3 is his address): staff, without settings.manage
  await s.db.query("INSERT INTO users (id, display_name, email, role, password_hash, phone) VALUES ('u-mashgiach', 'משגיח לדוגמה', 'mashgiach@example.test', 'mashgiach', $1, '+19295550190')", [pass]);
  const cookies = {};
  const login = async (who, email, password) => {
    const res = await fetch(`${s.base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.base }, body: JSON.stringify({ email, password }) });
    cookies[who] = res.headers.get('set-cookie').split(';')[0];
  };
  await login('admin', DEMO_USERS.admin.email, DEMO_USERS.admin.password);
  await login('nc-mgr', 'nc-mgr@example.test', 'test-pass-123');
  await login('nc-edit', 'nc-edit@example.test', 'test-pass-123');
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(s.base + path, { method, headers: { 'content-type': 'application/json', origin: s.base, cookie: cookies[who] }, body: body && JSON.stringify(body) });
    return { status: res.status, body: (res.headers.get('content-type') ?? '').startsWith('application/json') ? await res.json() : null };
  };
  const oldPortal = async () => {
    await s.db.exec(OLD_TABLES);
    for (const [student, actor, created, fields] of OLD_EDITS) await s.db.query("INSERT INTO public.portal_changes (student, name, created, fields, actor) VALUES ($1, 'x', $2, $3, $4)", [student, created, JSON.stringify(fields), actor]);
    await s.db.query(`INSERT INTO public.portal_change_decisions (change_id, decision, actor, created) VALUES (1, 'keep', 'admin@example.test', '2026-01-06T10:00:00Z'),
      (3, 'pending', 'admin@example.test', '2026-01-08T10:00:00Z'), (5, 'approve', 'admin@example.test', '2026-01-10T11:00:00Z')`);
  };
  return { ...s, call, oldPortal };
}

test('contact checks: the same e-mail in other letters, the same phone written another way; who the old portal\'s actor is', () => {
  assert.ok(sameEmail('Student3@Example.TEST ', 'student3@example.test'));
  assert.ok(!sameEmail('', ''));
  for (const [a, b] of [['+1-718-555-0101', '7185550101'], ['1 (718) 555-0101', '+17185550101'], ['052-123-4567', '+972 52 1234567'], ['00972521234567', '0521234567']]) assert.ok(samePhone(a, b), `${a} = ${b}`);
  assert.ok(!samePhone('7185550101', '7185550102'));
  assert.ok(!samePhone('', ''));
  assert.deepEqual(parentSameAsStudent({ email: 'Kid@example.test', phone: '9295551001', phoneAlt: '+972 52-123-4567' },
    { fatherEmail: 'kid@EXAMPLE.test', motherEmail: 'mom@example.test', fatherPhone: '718-555-1001', motherPhone: '+1 (929) 555-1001', parentsPhoneAlt: '0521234567' }),
  [{ field: 'fatherEmail', label: 'מייל האב', text: 'זהה למייל של התלמיד' }, { field: 'motherPhone', label: 'טלפון האם', text: 'זהה לטלפון של התלמיד' },
    { field: 'parentsPhoneAlt', label: 'טלפון נוסף של ההורים', text: 'זהה לפלאפון הנוסף של התלמיד' }]);
  assert.deepEqual(parentSameAsStudent({}, { fatherEmail: 'a@example.test' }), []);
  assert.equal(sameAsStudentFor('motherEmail', 'KID@example.test', { email: 'kid@example.test' }), 'זהה למייל של התלמיד');
  assert.equal(sameAsStudentFor('phone', '+1 718 555 1001', {}, { fatherPhone: '7185551001' }), 'זהה לטלפון האב');
  assert.equal(sameAsStudentFor('city', 'x', {}, {}), null);
  assert.equal(sameAsStudentFor('motherEmail', 'other@example.test', { email: 'kid@example.test' }), null);
  // the old portal's actor: an e-mail, an SMS sign-in, a phone, or nothing
  assert.deepEqual(parseActor(' Parent1@Example.test '), { kind: 'email', value: 'parent1@example.test' });
  assert.deepEqual(parseActor('sms:+19295551001:s002'), { kind: 'phone', value: '+19295551001' });
  assert.deepEqual(parseActor('+1 347 555 1001'), { kind: 'phone', value: '+1 347 555 1001' });
  assert.equal(parseActor(null), null);
  assert.equal(parseActor('portal-qa-reusable').kind, 'other');
  const card = { student: { email: 'kid@example.test', phone: '9295551001', phone_alt: null }, families: [{ father_email: 'dad@example.test', mother_email: null, father_phone: '7185551001', mother_phone: '3475551001', parents_phone_alt: '2125550000' }],
    staff: { emails: new Set(['rav@example.test']), phones: ['+19295550190'] } };
  const role = raw => classifyActor(parseActor(raw), card).role;
  assert.deepEqual(['DAD@example.test', '+1 347 555 1001', '212-555-0000', 'sms:+19295551001:s1', 'rav@example.test', '929 555 0190', 'who@example.test', null, 'portal-qa-reusable'].map(role),
    ['father', 'mother', 'parent', 'student', 'staff', 'staff', 'unknown', 'unknown', 'unknown']);
  // a detail the parent and the student share: the parent first (as at sign-in), and both are in matches
  const shared = classifyActor(parseActor('kid@example.test'), { ...card, families: [{ ...card.families[0], father_email: 'Kid@example.test' }] });
  assert.deepEqual([shared.role, shared.matches], ['father', ['father', 'student']]);
  assert.deepEqual(EDITOR_ROLES.map(([k]) => k), ['student', 'father', 'mother', 'parent', 'staff', 'unknown']);
});

test('the report and the import: who edited in the old portal (by the card), when, the decision there; the old tables only read', async t => {
  const s = await setup(t);
  await s.oldPortal();
  const r = (await s.call('GET', '/api/portal/legacy')).body;
  const by = id => r.edits.find(e => e.changeId === id);
  assert.deepEqual(r.edits.map(e => e.changeId).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(id => by(id).actorRole), ['father', 'student', 'staff', 'unknown', 'unknown', 'mother']);
  assert.deepEqual([by(1).actorRoleText, by(1).actor, by(1).at, by(1).decision, by(1).decisionText], ['אב', 'parent1@example.test', '2026-01-05T15:30:00.000Z', 'keep', 'הצוות השאיר אותה באזור האישי הישן (לא נכתבה בדעתא)']);
  assert.match(by(1).atText, /, 10:30$/, 'a Hebrew date and the time in New York (15:30 UTC in January = 10:30)');
  assert.equal(by(1).decidedAt, '2026-01-06T10:00:00.000Z');
  assert.deepEqual([by(2).actor, by(2).decision, by(2).reviewed], ['+19295551001', null, false]);
  assert.deepEqual([by(3).decision, by(3).decisionText], ['pending', 'סומנה כממתינה, ולא נבדקה']);
  assert.deepEqual([by(4).actor, by(4).actorRole, by(4).at], [null, 'unknown', '2026-01-09T09:00:00.000Z']);
  assert.deepEqual([by(5).decision, by(5).reviewed, by(5).login], ['approve', true, true]);
  // a parent's detail that is the student's own (task 6.10): the parents' extra phone = the student's phone; the mother's e-mail = his
  assert.equal(by(2).sameAsStudent, 'זהה לטלפון של התלמיד');
  assert.equal(by(5).sameAsStudent, 'זהה למייל של התלמיד');
  assert.ok(!('sameAsStudent' in by(1)));
  // whoever may not see contact details gets who by the card, without the address (also not who decided)
  const hidden = (await s.call('GET', '/api/portal/legacy', null, 'nc-mgr')).body.edits.find(e => e.changeId === 1);
  assert.deepEqual([hidden.actorRole, hidden.actor, hidden.decidedBy, hidden.decision], ['father', null, null, 'keep']);

  // the import: one edit here for each edit there, with who, when and the decision
  const imp = (await s.call('POST', '/api/portal/legacy/import-edits', {})).body;
  assert.equal(imp.added, 6);
  const rows = (await s.db.query("SELECT actor_roles, legacy, changes FROM portal_edits WHERE viewer_kind = 'legacy' ORDER BY (legacy->>'changeId')::int")).rows;
  assert.deepEqual(rows.map(x => x.actor_roles[0]), ['father', 'student', 'staff', 'unknown', 'unknown', 'mother']);
  assert.deepEqual([rows[0].legacy.actor, rows[0].legacy.at, rows[0].legacy.decision, rows[0].legacy.decidedBy], ['parent1@example.test', '2026-01-05T15:30:00.000Z', 'keep', 'admin@example.test']);
  assert.deepEqual(Object.keys(rows[0].changes), ['motherEmail']);

  // the tab: who and when for every edit, and the filter by who
  const list = async (q = '', who = 'admin') => (await s.call('GET', `/api/portal/edits${q}`, null, who)).body;
  const all = await list();
  assert.deepEqual(all.roles.map(x => x.key), EDITOR_ROLES.map(([k]) => k));
  const first = all.edits.find(e => e.legacy?.changeId === 1);
  assert.deepEqual([first.whoText, first.legacy.actor, first.legacy.decisionText, first.relationLabel], ['אב', 'parent1@example.test', 'הצוות השאיר אותה באזור האישי הישן (לא נכתבה בדעתא)', 'האזור האישי הישן']);
  assert.match(first.legacy.atText, /, 10:30$/);
  assert.equal(all.edits.find(e => e.legacy?.changeId === 2).changes[0].sameAsStudent, 'זהה לטלפון של התלמיד');
  assert.deepEqual((await list('?who=father')).edits.map(e => e.legacy?.changeId), [1]);
  assert.deepEqual((await list('?who=unknown')).edits.map(e => e.legacy?.changeId).sort(), [4, 5]);
  assert.deepEqual((await list('?who=staff&status=pending')).edits.map(e => e.legacy?.changeId), [3]);
  assert.equal((await list('?who=nobody')).edits.length, 6, 'an unknown "who" is no filter');
  // whoever edits students but may not see contact details: who by the card, no address
  const nc = (await list('', 'nc-edit')).edits.find(e => e.legacy?.changeId === 1);
  assert.deepEqual([nc.whoText, nc.legacy.actor, nc.legacy.decidedBy], ['אב', null, null]);

  // the connector and the assistant: the report (read only, the same permission) and the edits with who
  const tools = portalMcpTools();
  const tool = tools.find(x => x.name === 'portal_legacy_report');
  assert.ok(tool && !tool.write && tool.perm === 'settings.manage');
  const apiFor = who => ({ call: async (route, { query = {} } = {}) => {
    const [method, path] = route.split(' ');
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== ''));
    const res = await s.call(method, `${path}${[...qs].length ? `?${qs}` : ''}`, null, who);
    if (res.status !== 200) throw Object.assign(new Error(String(res.status)), { status: res.status });
    return res.body;
  } });
  assert.equal((await tool.run({}, apiFor('admin'))).edits.find(e => e.changeId === 6).actorRole, 'mother');
  await assert.rejects(tool.run({}, apiFor('nc-edit')), e => e.status === 403, 'a mashgiach (no settings.manage) does not read it, as on the screen');
  assert.deepEqual(tools.find(x => x.name === 'portal_edits_list').input.properties.who.enum, EDITOR_ROLES.map(([k]) => k));
  assert.deepEqual((await tools.find(x => x.name === 'portal_edits_list').run({ who: 'mother' }, apiFor('admin'))).edits.map(e => e.legacy?.changeId), [6]);
  const mod = portalModule({ db: s.db, cipher: internalCipher('cd'.repeat(32)) });
  const admin = await loadPrincipal(s.db, 'u-admin');
  const ai = portalAiTools({ me: admin, propose: null, routes: mod.routes });
  assert.equal((await ai.find(x => x.name === 'portal_legacy').run({})).edits.length, 6);
  assert.deepEqual((await ai.find(x => x.name === 'portal_edits').run({ who: 'student' })).edits.map(e => e.legacy?.changeId), [2]);
  const mashgiach = await loadPrincipal(s.db, 'u-mashgiach');
  assert.ok(!portalAiTools({ me: mashgiach, propose: null, routes: mod.routes }).some(x => x.name === 'portal_legacy'), 'the same permission as the screen');

  // the old tables were only read
  assert.equal((await s.db.query('SELECT count(*)::int AS n FROM public.portal_changes')).rows[0].n, 6);
  assert.equal((await s.db.query('SELECT count(*)::int AS n FROM public.portal_change_decisions')).rows[0].n, 3);
});

test('edits imported before migration 057 get who and when once; a field written by two people has its own', async t => {
  const s = await setup(t);
  // without the old tables: unknown, once
  await s.db.query("INSERT INTO portal_edits (student_id, viewer, viewer_kind, relation, changes, status, flags) VALUES ('s010', 'האזור האישי הישן', 'legacy', 'legacy', $1, 'pending', '{legacy}')", [JSON.stringify({ city: { from: null, to: 'מונסי' } })]);
  await s.call('GET', '/api/portal/edits');
  assert.deepEqual((await s.db.query("SELECT actor_roles, legacy FROM portal_edits WHERE student_id = 's010'")).rows[0], { actor_roles: ['unknown'], legacy: null });
  await s.oldPortal();
  // as the import made them before: one row for s002 with fields of the father (1) and of the mother (6), and one that matches nothing
  await s.db.query(`INSERT INTO portal_edits (student_id, family_id, viewer, viewer_kind, relation, changes, status, flags) VALUES
    ('s002', 'fam-s002', 'האזור האישי הישן', 'legacy', 'legacy', $1, 'pending', '{legacy}'), ('s006', 'fam-s006', 'האזור האישי הישן', 'legacy', 'legacy', $2, 'pending', '{legacy}')`,
  [JSON.stringify({ motherEmail: { from: null, to: 'new-mother@example.test' }, phoneAlt: { from: null, to: '+972521234567' } }), JSON.stringify({ phone: { from: null, to: '9295559999' } })]);
  const rows = (await s.call('GET', '/api/portal/edits')).body.edits;
  const mixed = rows.find(e => e.studentId === 's002');
  assert.deepEqual(mixed.roles.sort(), ['father', 'mother']);
  assert.equal(mixed.legacy.changeId, 6, 'the row shows the newest of its edits there');
  assert.deepEqual([mixed.legacy.fields.motherEmail.roleText, mixed.legacy.fields.motherEmail.actor, mixed.legacy.fields.phoneAlt.roleText], ['אב', 'parent1@example.test', 'אם']);
  assert.match(mixed.legacy.fields.phoneAlt.atText, /, 04:00$/);
  const none = rows.find(e => e.studentId === 's006');
  assert.deepEqual([none.roles, none.legacy], [['unknown'], null]);
  // done once: the rows are not read again (the old tables can change or go away)
  await s.db.query("UPDATE public.portal_changes SET actor = 'changed@example.test'");
  assert.equal((await s.call('GET', '/api/portal/edits')).body.edits.find(e => e.studentId === 's002').legacy.fields.motherEmail.actor, 'parent1@example.test');
  assert.deepEqual((await s.call('GET', '/api/portal/edits?who=mother')).body.edits.map(e => e.studentId), ['s002']);
});

test('who made a new edit: father, mother, parent, student, staff; migration 057 filled in the edits saved before it', async t => {
  const s = await setup(t);
  const profile = portalProfile({ db: s.db });
  const settings = { show: {} };
  await s.db.query("UPDATE families SET mother_phone = NULL WHERE id = 'fam-s012'");
  const save = (access, viewer, changes) => profile.save({ canEdit: true, settings, ...access }, viewer, { changes });
  await save({ id: 's002', relation: 'parent', parent: 'father', familyId: 'fam-s002' }, { kind: 'email', value: 'parent1@example.test' }, { country: 'ארה"ב' });
  await save({ id: 's012', relation: 'parent', parent: 'mother', familyId: 'fam-s012' }, { kind: 'phone', value: '3475551011' }, { motherPhone: '929-555-1011' });
  await save({ id: 's010', relation: 'parent', familyId: 'fam-s010' }, { kind: 'phone', value: '2125550000' }, { country: 'ישראל' });
  await save({ id: 's004', relation: 'student' }, { kind: 'phone', value: '9295551003' }, { firstNameEn: 'Test' });
  await save({ id: 's006', relation: 'staff', staff: { id: 'u-admin' } }, { kind: 'email', value: 'admin@example.test' }, { city: 'מונסי' });
  const roles = Object.fromEntries((await s.db.query('SELECT student_id, actor_roles FROM portal_edits')).rows.map(r => [r.student_id, r.actor_roles]));
  assert.deepEqual(roles, { s002: ['father'], s012: ['mother'], s010: ['parent'], s004: ['student'], s006: ['staff'] });
  // the tab: a mother who wrote the student's own phone as hers is marked (task 6.10); the address only with contact details
  const all = (await s.call('GET', '/api/portal/edits')).body.edits;
  const mom = all.find(e => e.studentId === 's012');
  assert.deepEqual([mom.whoText, mom.viewer, mom.changes[0].sameAsStudent], ['אם', '3475551011', 'זהה לטלפון של התלמיד']);
  assert.equal(all.find(e => e.studentId === 's002').changes[0].sameAsStudent, undefined);
  assert.equal((await s.call('GET', '/api/portal/edits', null, 'nc-edit')).body.edits.find(e => e.studentId === 's012').viewer, null);
  assert.deepEqual((await s.call('GET', '/api/portal/edits?who=staff')).body.edits.map(e => e.studentId), ['s006']);

  // migration 057 on the rows saved before it: by who signed in, and for a parent by his address or phone on the family
  await s.db.query('DELETE FROM portal_edits');
  const add = (student, family, viewer, kind, relation) => s.db.query("INSERT INTO portal_edits (student_id, family_id, viewer, viewer_kind, relation, changes, status) VALUES ($1, $2, $3, $4, $5, '{}', 'applied') RETURNING id", [student, family, viewer, kind, relation]);
  for (const r of [['s002', 'fam-s002', 'parent1@example.test', 'email', 'parent'], ['s002', 'fam-s002', '3475551001', 'phone', 'parent'], ['s002', 'fam-s002', '7185551001', 'phone', 'parent'],
    ['s004', 'fam-s004', 'x@example.test', 'email', 'parent'], ['s004', null, '9295551003', 'phone', 'student'], ['s006', null, 'admin@example.test', 'email', 'staff'], ['s006', null, 'האזור האישי הישן', 'legacy', 'legacy']]) await add(...r);
  await s.db.query("UPDATE portal_edits SET actor_roles = '{}'");
  const sql = readFileSync(new URL('../db/migrations/057_portal_edit_actor.sql', import.meta.url), 'utf8');
  await s.db.exec(sql.slice(sql.indexOf('UPDATE portal_edits')));
  assert.deepEqual((await s.db.query('SELECT actor_roles FROM portal_edits ORDER BY id')).rows.map(r => r.actor_roles), [['father'], ['mother'], ['father'], ['parent'], ['student'], ['staff'], []]);
});

test('a parent\'s detail that is the student\'s own: on the card, in the advanced filter, in the assistant and the connector; never for the family', async t => {
  const s = await setup(t);
  // s008: the mother's phone is the student's phone written another way; s010: the mother's e-mail is his, in other letters
  await s.db.query("UPDATE families SET mother_phone = '+1 (929) 555-1007' WHERE id = 'fam-s008'");
  await s.db.query("UPDATE families SET mother_email = 'Student9@Example.test' WHERE id = 'fam-s010'");
  const card = id => s.call('GET', `/api/student?id=${id}`);
  assert.deepEqual((await card('s008')).body.student.contactWarnings, [{ field: 'motherPhone', label: 'טלפון האם', text: 'זהה לטלפון של התלמיד' }]);
  assert.deepEqual((await card('s010')).body.student.contactWarnings, [{ field: 'motherEmail', label: 'מייל האם', text: 'זהה למייל של התלמיד' }]);
  assert.deepEqual((await card('s002')).body.student.contactWarnings, []);
  // the advanced filter (the screens and the assistant's students_filter / filter_from_text)
  assert.equal(FIELD.parentSameContact.kind, 'bool');
  const match = async value => (await s.call('POST', '/api/filters/match', { filter: { op: 'and', rules: [{ field: 'parentSameContact', value }] } })).body.ids.sort();
  assert.deepEqual(await match(true), ['s008', 's010']);
  assert.ok(!(await match(false)).includes('s008') && (await match(false)).includes('s002'));
  // the internal assistant's card of a student
  const me = await loadPrincipal(s.db, 'u-admin');
  const tools = assistantToolset({ db: s.db, cipher: internalCipher('cd'.repeat(32)), me, touched: new Set(), propose: async () => ({ waiting_for_user: true }) });
  assert.deepEqual((await tools.find(x => x.name === 'get_student_file').run({ student_id: 's008', sections: ['family'] })).family.sameAsStudent, ['טלפון האם: זהה לטלפון של התלמיד']);
  assert.equal((await tools.find(x => x.name === 'get_student_file').run({ student_id: 's002', sections: ['family'] })).family.sameAsStudent, undefined);
  // the connector's student_get (GET /api/student)
  const token = (await s.call('POST', '/api/mcp/token', { name: 'same' })).body.token;
  const mcp = await (await fetch(`${s.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'student_get', arguments: { id: 's010' } } }) })).json();
  assert.match(JSON.stringify(mcp.result), /זהה למייל של התלמיד/);
  // never for parents and students: the portal's code and /api/v1 do not read the check at all
  for (const f of ['portal-card.mjs', 'portal-api.mjs', 'integration.mjs', 'portal-core.mjs']) {
    const code = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    assert.ok(!/contact-checks|contactWarnings|sameAsStudent/.test(code), `${f} does not use the staff's check`);
  }
});
