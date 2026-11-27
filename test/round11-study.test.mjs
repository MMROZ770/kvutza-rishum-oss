// סבב 11: חומר לימוד לכל סדר. רשומה של זוג (מופיעה אצל שניהם), אישית, או אישית עם החברותא (גוברת אצלו).
// שם אחיד, איחוד שמות, היסטוריה, היקף, סינון מתקדם, וחיבורים.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { cleanMaterial, materialKey, studyOf, materialNames, studyIndex, studyText, entryText } from '../public/study-core.mjs';

const cipher = internalCipher('7b'.repeat(32));
const PASSWORD = 'study-pass-12345';
const M = { id: 'u-mash', name: 'הרב משגיח', email: 'mash-study@example.test' };

test('core: clean names, one key for spelling variants, pair material for both unless one has his own', () => {
  assert.equal(cleanMaterial('  המשך  תרס"ו   מסלול א '), 'המשך תרס״ו מסלול א');
  assert.equal(cleanMaterial("שו''ע אדה\"ז"), 'שו״ע אדה״ז');
  assert.equal(materialKey('המשך תרס״ו מסלול א׳'), materialKey('המשך תרסו מסלול א'));
  assert.equal(materialKey('פסחים.'), materialKey('פסחים'));
  assert.notEqual(materialKey('פסחים'), materialKey('ברכות'));

  const data = {
    pairs: [{ id: 1, sederId: 'nb', a: 'x', b: 'y' }, { id: 2, sederId: 'chb', a: 'x', b: 'z' }],
    study: [
      { id: 10, sederId: 'nb', studentId: null, chavrutaId: 1, material: 'גמרא פסחים', detail: 'עם גפ״ת' },
      { id: 11, sederId: 'nb', studentId: 'x', chavrutaId: null, material: 'שו״ע אדה״ז', detail: null },
      { id: 12, sederId: 'chb', studentId: null, chavrutaId: 2, material: 'המשך תרס״ו מסלול א' },
      { id: 13, sederId: 'chb', studentId: 'z', chavrutaId: 2, material: 'תניא' },
    ],
  };
  assert.deepEqual(studyOf(data, 'x', 'nb').map(e => e.item.id), [10, 11], 'pair first, then his own');
  assert.deepEqual(studyOf(data, 'y', 'nb').map(e => e.item.id), [10], 'the partner sees only the pair material');
  assert.equal(studyOf(data, 'y', 'nb')[0].partnerId, 'x');
  assert.deepEqual(studyOf(data, 'z', 'chb').map(e => e.item.id), [13], 'his own material with this chavruta wins for him');
  assert.deepEqual(studyOf(data, 'x', 'chb').map(e => e.item.id), [12], 'and the partner keeps the pair material');
  assert.equal(entryText(data.study[0]), 'גמרא פסחים (עם גפ״ת)');
  const idx = studyIndex(data, ['x', 'y', 'z']);
  assert.equal(studyText(idx.get('x'), [{ id: 'chb', shortName: 'ח״ב' }, { id: 'nb', shortName: 'נ״ב' }]), 'ח״ב: המשך תרס״ו מסלול א; נ״ב: גמרא פסחים (עם גפ״ת), שו״ע אדה״ז');
  const names = materialNames([...data.study, { id: 14, material: 'גמרא  פסחים' }, { id: 15, material: 'גמרא פסחים', ended: '2026-01-01' }]);
  assert.equal(names[0].name, 'גמרא פסחים');
  assert.equal(names[0].count, 2, 'spelling variants grouped, ended ones not counted');
});

async function setup() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  await db.query("INSERT INTO users (id, display_name, email, role, password_hash, scope_all) VALUES ($1,$2,$3,'mashgiach',$4,false)", [M.id, M.name, M.email, await hashPassword(PASSWORD)]);
  await db.query("INSERT INTO user_scopes VALUES ($1, 'group', 'friedman')", [M.id]);
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  await call('POST', '/api/login/password', { email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password }, 'admin');
  await call('POST', '/api/login/password', { email: M.email, password: PASSWORD }, M.id);
  await call('POST', '/api/login/password', { email: DEMO_USERS.registrar.email, password: DEMO_USERS.registrar.password }, 'registrar');
  return { db, base, call, close: async () => { server.close(); await db.close(); } };
}

test('study: pair and personal material, one name per material, rename, history, pair changes, scope', async () => {
  const t = await setup();
  try {
    const pair = (await t.call('POST', '/api/chavrutas/save', { sederId: 'nb', studentId: 's001', partnerId: 's004' })).body.id;
    const save = (body, who = 'admin') => t.call('POST', '/api/study/save', body, who);
    const shared = await save({ sederId: 'nb', studentId: 's001', chavrutaId: pair, material: 'גמרא  פסחים', detail: 'עם גפ"ת' });
    assert.equal(shared.status, 200, JSON.stringify(shared.body));
    assert.equal(shared.body.material, 'גמרא פסחים');
    const own = await save({ sederId: 'nb', studentId: 's004', material: 'שו"ע אדה"ז' });
    assert.equal(own.status, 200);
    const of = async (id, who = 'admin') => (await t.call('GET', `/api/study?student=${id}`, null, who)).body.rows;
    assert.deepEqual((await of('s001')).map(r => [r.material, r.shared ?? false, r.partner ? 'partner' : '']), [['גמרא פסחים', true, 'partner']]);
    assert.deepEqual((await of('s004')).map(r => r.material), ['גמרא פסחים', 'שו״ע אדה״ז'], 'both see the pair material');
    assert.equal((await of('s004'))[0].detail, 'עם גפ״ת');

    // the same material for the same owner is not written twice; another spelling keeps the existing one
    const again = await save({ sederId: 'nb', studentId: 's004', chavrutaId: pair, material: 'גמרא פסחים.' });
    assert.equal(again.body.existed, true);
    assert.equal(again.body.id, shared.body.id);
    const other = await save({ sederId: 'nb', studentId: 's007', material: 'גמרא פסחים.' });
    assert.equal(other.body.material, 'גמרא פסחים', 'the existing spelling is kept');

    // his own material with this chavruta wins for him; the partner keeps the pair material
    const mine = await save({ sederId: 'nb', studentId: 's001', chavrutaId: pair, onlyForStudent: true, material: 'גמרא ברכות' });
    assert.equal(mine.status, 200);
    assert.deepEqual((await of('s001')).map(r => r.material), ['גמרא ברכות']);
    assert.deepEqual((await of('s004')).map(r => r.material), ['גמרא פסחים', 'שו״ע אדה״ז']);

    // also visible in the chavrutas list (screen, card, students column) with the common names
    const cv = (await t.call('GET', '/api/chavrutas')).body;
    assert.equal(cv.study.length, 4);
    assert.deepEqual(cv.materials.map(m => [m.name, m.count]), [['גמרא פסחים', 2], ['גמרא ברכות', 1], ['שו״ע אדה״ז', 1]]);

    // validation
    assert.equal((await save({ sederId: 'nope', studentId: 's001', material: 'x' })).status, 400);
    assert.equal((await save({ sederId: 'nb', studentId: 's001', material: '  ' })).status, 400);
    assert.equal((await save({ sederId: 'chb', studentId: 's001', chavrutaId: pair, material: 'x' })).status, 400, 'pair from another seder');
    assert.equal((await save({ sederId: 'nb', studentId: 's010', chavrutaId: pair, material: 'x' })).status, 400, 'pair without this student');

    // edit in place, rename everywhere, remove (kept in history)
    assert.equal((await save({ id: own.body.id, sederId: 'nb', studentId: 's004', material: 'שולחן ערוך אדמו״ר הזקן', detail: 'הלכות פסח' })).status, 200);
    const ren = await t.call('POST', '/api/study/rename', { from: 'גמרא פסחים', to: 'פסחים' });
    assert.equal(ren.body.count, 2);
    assert.deepEqual((await of('s007')).map(r => r.material), ['פסחים']);
    assert.equal((await t.call('POST', '/api/study/remove', { id: other.body.id })).status, 200);
    assert.equal((await of('s007')).length, 0);
    assert.ok((await t.db.query('SELECT ended_at FROM study_items WHERE id = $1', [other.body.id])).rows[0].ended_at, 'kept in history');
    const log = (await t.db.query("SELECT action FROM audit_log WHERE entity = 'study' ORDER BY id")).rows.map(r => r.action);
    assert.deepEqual([...new Set(log)].sort(), ['study.add', 'study.remove', 'study.rename', 'study.update']);

    // changing the partner moves the pair material to the new pair; his own "with" material stays with him
    const moved = (await t.call('POST', '/api/chavrutas/save', { id: pair, sederId: 'nb', studentId: 's004', partnerId: 's010' })).body.id;
    assert.notEqual(moved, pair);
    assert.deepEqual((await of('s010')).map(r => r.material), ['פסחים'], 'the new partner sees the pair material');
    assert.deepEqual((await of('s001')).map(r => [r.material, r.partner ?? null]), [['גמרא ברכות', null]], 'his own material stays, now personal');
    // removing the pair ends its shared material
    assert.equal((await t.call('POST', '/api/chavrutas/remove', { id: moved })).status, 200);
    assert.deepEqual((await of('s004')).map(r => r.material), ['שולחן ערוך אדמו״ר הזקן']);
    assert.equal((await of('s010')).length, 0);

    // scope: the friedman mashgiach edits his students, not others; a registrar cannot read
    assert.equal((await save({ sederId: 'chb', studentId: 's013', material: 'תניא' }, M.id)).status, 200);
    assert.equal((await save({ sederId: 'chb', studentId: 's002', material: 'תניא' }, M.id)).status, 403);
    const outside = await save({ sederId: 'chb', studentId: 's002', material: 'תניא' });
    assert.equal((await t.call('POST', '/api/study/remove', { id: outside.body.id }, M.id)).status, 403);
    assert.ok(!(await t.call('GET', '/api/chavrutas', null, M.id)).body.study.some(x => x.id === outside.body.id), 'out of scope: not shown');
    assert.equal((await t.call('GET', '/api/study', null, 'registrar')).status, 403);
    assert.equal((await save({ sederId: 'chb', studentId: 's013', material: 'x' }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('study: the shared advanced filter and the connectors', async () => {
  const t = await setup();
  try {
    const pair = (await t.call('POST', '/api/chavrutas/save', { sederId: 'chb', studentId: 's001', partnerId: 's004' })).body.id;
    await t.call('POST', '/api/study/save', { sederId: 'chb', studentId: 's001', chavrutaId: pair, material: 'המשך תרס"ו מסלול א' });
    await t.call('POST', '/api/study/save', { sederId: 'nb', studentId: 's007', material: 'המשך תרסו מסלול א' });
    const lk = (await t.call('GET', '/api/filters/lookups')).body;
    const key = materialKey('המשך תרס״ו מסלול א');
    assert.ok(lk.fields.includes('study'));
    assert.deepEqual(lk.materials.map(m => m.id), [`*|${key}`, `chb|${key}`, `nb|${key}`]);
    const match = async values => (await t.call('POST', '/api/filters/match', { filter: { op: 'and', rules: [{ field: 'study', values }] } })).body.ids.sort();
    assert.deepEqual(await match([`*|${key}`]), ['s001', 's004', 's007'], 'any seder, both partners of the pair');
    assert.deepEqual(await match([`chb|${key}`]), ['s001', 's004']);
    const not = (await t.call('POST', '/api/filters/match', { filter: { op: 'and', rules: [{ field: 'study', cmp: 'notIn', values: [`*|${key}`] }] } })).body.ids;
    assert.ok(!not.includes('s001') && not.includes('s010'));

    // MCP, with a personal key: list, save (source: connector), rename, remove
    const token = (await t.call('POST', '/api/mcp/token', { name: 'test' })).body.token;
    const rpc = async (name, args) => {
      const r = await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      return (await r.json()).result;
    };
    const saved = await rpc('study_save', { sederId: 'na', studentId: 's010', material: 'גמרא פסחים', detail: 'בקיאות' });
    assert.equal(saved.isError, false, JSON.stringify(saved));
    assert.equal((await t.db.query('SELECT source FROM study_items WHERE id = $1', [saved.structuredContent.id])).rows[0].source, 'connector');
    const listed = await rpc('study_list', { material: 'תרסו' });
    assert.deepEqual(listed.structuredContent.rows.map(r => r.studentId).sort(), ['s001', 's004', 's007']);
    assert.equal((await rpc('study_rename', { from: 'גמרא פסחים', to: 'פסחים' })).structuredContent.count, 1);
    assert.equal((await rpc('study_remove', { id: saved.structuredContent.id })).isError, false);
    assert.equal((await rpc('study_list', { studentId: 's010' })).structuredContent.rows.length, 0);
  } finally { await t.close(); }
});
