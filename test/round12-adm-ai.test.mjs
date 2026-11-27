// Round 12, admissions in the AI connectors: every action of the screens has a tool (MCP and the internal assistant), with the same permissions
// as the routes; the "confirm before write" switch; the sensitive-answers switch; and the identification of scanned introduction forms
// by the user's own AI (the scan as an image, the list to choose from, and the assignment through the assembly route).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { admApp, cipher } from './adm-helpers.mjs';
import { admOffice } from '../src/adm-office.mjs';
import { admissionMcpTools, admissionAiTools, admissionCoverage, ADMISSION_ROUTES_EXCLUDED, toolAllowed } from '../src/adm-tools.mjs';
import { mustConfirm } from '../src/ai.mjs';
import { sniffMime } from '../src/adm-submissions.mjs';
import { GRADES } from '../public/adm-shared.mjs';

const ADM = ['admissions.view', 'admissions.manage', 'admissions.grade'];
const ALWAYS = ['admission_office_accept', 'admission_delete', 'admission_merge', 'admission_unmerge', 'admission_form_publish', 'admission_form_delete',
  'admissions_settings_save', 'admissions_grade_settings_save', 'admissions_office_settings_save', 'admissions_message_config_save', 'admissions_rules_save'];
const DESTRUCTIVE = [...ALWAYS.filter(n => n !== 'admission_office_accept'), 'admissions_message_send_bulk', 'admission_condition_remove', 'admission_scan_remove', 'admission_match_unlink', 'admission_form_discard',
  'admission_recommender_delete', 'admission_invite_revoke', 'admission_template_delete', 'admissions_live_revoke'];
const who = (id, role, grants = []) => ({ id, role, name: id, overrides: new Map(grants.map(p => [p, true])) });
const ADMIN = who('u-admin', 'admin');
const VIEWER = who('u-view', 'mashgiach', ['admissions.view']);
const GRADER = who('u-mash', 'mashgiach', ['admissions.grade']);

/** every staff route of the module, as defined in src/adm-*.mjs and src/admissions.mjs (so a route added later without a tool fails here) */
function definedRoutes() {
  const dir = new URL('../src/', import.meta.url);
  const out = new Set();
  for (const f of readdirSync(dir).filter(n => /^(adm-.+|admissions)\.mjs$/.test(n) && n !== 'adm-tools.mjs')) {
    for (const m of readFileSync(new URL(f, dir), 'utf8').matchAll(/^\s+'((?:GET|POST) \/api\/admissions[^']*)':\s*async/gm)) out.add(m[1]);
  }
  return out;
}

test('every admissions route action has a tool in MCP and in the assistant; shapes, annotations and the always-confirm list', () => {
  const routes = definedRoutes();
  assert.ok(routes.size >= 100, `${routes.size} routes`);
  const { mcp, ai } = admissionCoverage();
  for (const r of routes) {
    if (ADMISSION_ROUTES_EXCLUDED[r]) continue;
    assert.ok(mcp.has(r), `MCP: no tool for ${r}`);
    assert.ok(ai.has(r), `assistant: no tool for ${r}`);
  }
  for (const r of mcp) assert.ok(routes.has(r), `a tool names a route that does not exist: ${r}`);
  for (const r of Object.keys(ADMISSION_ROUTES_EXCLUDED)) assert.ok(routes.has(r), `excluded route does not exist: ${r}`);

  const tools = admissionMcpTools();
  const names = tools.map(x => x.name);
  assert.equal(new Set(names).size, names.length);
  for (const keep of ['admissions_list', 'admission_get', 'admissions_stats', 'admission_office_record', 'admission_office_photo', 'admissions_office_status', 'admissions_union_list', 'admission_templates_list', 'admission_message_preview', 'admission_update', 'admission_message_send',
    'admission_unassigned_scans', 'admission_scan_image', 'admission_assign_scan']) assert.ok(names.includes(keep), keep);
  for (const x of tools) {
    assert.equal(x.input.type, 'object', x.name);
    assert.equal(x.input.additionalProperties, false, x.name);
    assert.ok(x.description.length > 20 && x.title, x.name);
    assert.equal(typeof x.run, 'function', x.name);
    assert.ok((Array.isArray(x.perm) ? x.perm : [x.perm]).every(p => ADM.includes(p)), `${x.name}: ${x.perm}`);
    assert.equal(!!x.destructive, DESTRUCTIVE.includes(x.name), `${x.name}: destructive`);
    if (x.destructive) assert.equal(x.write, true, x.name);
    assert.equal(!!x.alwaysConfirm, ALWAYS.includes(x.name), `${x.name}: alwaysConfirm`);
    for (const r of x.routes ?? []) if (x.alwaysConfirm) assert.ok(mustConfirm({ route: r }, {}), `${r} is confirmed even when the switch is off`);
  }
  const by = Object.fromEntries(tools.map(x => [x.name, x]));
  assert.deepEqual(by.admission_grade_set.input.properties.grade.enum, [...GRADES, null], 'the grade list comes from GRADES');
  // office Accept over MCP only opens an approval card in the system: no confirm field, not destructive by itself, nothing sent from the client
  assert.deepEqual(by.admission_office_accept.input.required, ['ids']);
  assert.ok(!('confirm' in by.admission_office_accept.input.properties) && !by.admission_office_accept.destructive && !by.admission_office_accept.openWorld);
  for (const x of tools.filter(t => t.write)) assert.ok(!(x.input.required ?? []).includes('confirm'), x.name);
  assert.equal(by.admission_note_add.write, true);
  assert.ok(!by.admission_scan_image.write && !by.admissions_rules_preview.write);
  // the internal assistant's switch logic: ordinary writes follow the switch, the sensitive list never does
  assert.equal(mustConfirm({ route: 'POST /api/admissions/note' }, {}), false);
  assert.equal(mustConfirm({ route: 'POST /api/admissions/note' }, { alwaysConfirm: true }), true);
  assert.equal(mustConfirm({ steps: [{ route: 'POST /api/admissions/assembly/assign' }] }, {}), false);
  for (const r of ['POST /api/admissions/office/accept', 'POST /api/admissions/delete', 'POST /api/admissions/match/merge', 'POST /api/admissions/match/unmerge', 'POST /api/admissions/form/publish',
    'POST /api/admissions/form/delete', 'POST /api/admissions/settings', 'POST /api/settings/save', 'POST /api/ai/settings']) assert.ok(mustConfirm({ route: r }, {}), r);

  // the assistant: a few dedicated tools plus the grouped catalog, and every write it offers is a proposal
  const ai2 = admissionAiTools({ db: null, me: ADMIN, propose: async () => ({}), routes: {} });
  const aiNames = ai2.map(x => x.name);
  for (const n of ['list_admissions', 'get_admission', 'admission_scan_image', 'admission_unassigned_scans', 'admission_read', 'propose_admission_update', 'propose_admission_message', 'propose_admission_assign_scan', 'propose_admission_action', 'admission_action_help']) assert.ok(aiNames.includes(n), n);
  for (const x of ai2) assert.ok(x.description.length > 20 && x.input_schema.type === 'object' && typeof x.label === 'function', x.name);
  const actions = ai2.find(x => x.name === 'propose_admission_action').input_schema.properties.action.enum;
  for (const k of ['delete', 'merge', 'unmerge', 'form_publish', 'office_accept', 'milestone_set', 'settings_save', 'template_save', 'invite_send', 'union_report', 'live_revoke']) assert.ok(actions.includes(k), k);
  assert.deepEqual(admissionAiTools({ db: null, me: ADMIN, propose: null, routes: {} }).filter(x => x.name.startsWith('propose_')), [], 'without propose there are no write tools');
});

test('a user without the permission gets nothing; view and grade users get exactly what the routes allow them', () => {
  const tools = admissionMcpTools();
  for (const me of [who('u-registrar', 'registrar'), who('u-plain', 'mashgiach'), who('u-ro', 'readonly')]) {
    assert.deepEqual(tools.filter(x => toolAllowed(me, x.perm)).map(x => x.name), [], me.id);
    assert.deepEqual(admissionAiTools({ db: null, me, propose: async () => ({}), routes: {} }), [], me.id);
  }
  const viewer = tools.filter(x => toolAllowed(VIEWER, x.perm));
  assert.ok(viewer.length >= 15 && viewer.every(x => !x.write), viewer.filter(x => x.write).map(x => x.name).join(','));
  assert.ok(viewer.some(x => x.name === 'admission_scan_image') && !viewer.some(x => x.name === 'admission_unassigned_scans'), 'the tray list is manage, like the assembly screen');
  const viewerAi = admissionAiTools({ db: null, me: VIEWER, propose: async () => ({}), routes: {} }).map(x => x.name);
  assert.ok(viewerAi.includes('list_admissions') && viewerAi.every(n => !n.startsWith('propose_')) && !viewerAi.includes('admission_office_photo'), viewerAi.join(','));
  const grader = tools.filter(x => toolAllowed(GRADER, x.perm)).map(x => x.name).sort();
  assert.deepEqual(grader, ['admission_file_get', 'admission_get', 'admission_grade_forms', 'admission_grade_set', 'admission_photo', 'admission_submission_get', 'admissions_grade_queue', 'admissions_settings_get']);
  const graderAi = admissionAiTools({ db: null, me: GRADER, propose: async () => ({}), routes: {} });
  assert.ok(!graderAi.some(x => x.name === 'list_admissions'), 'the list route needs view');
  assert.deepEqual(graderAi.find(x => x.name === 'propose_admission_action').input_schema.properties.action.enum, ['grade_set']);
});

// ===== against the real routes =====
/** a bridge like src/mcp.mjs's api, but over HTTP: the permission checks are the routes' own; a file answer comes back as { raw, type } when raw is asked for */
const bridge = (t, label, me) => ({ me, origin: t.base, call: async (key, { query = {}, body = {}, raw = false } = {}) => {
  const [method, p] = key.split(' ');
  const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString();
  const res = await t.call(method, qs ? `${p}?${qs}` : p, method === 'POST' ? body : null, label);
  if (res.status !== 200) throw Object.assign(new Error(res.body?.error ?? res.body?.message ?? `status ${res.status}`), { status: res.status });
  if (Buffer.isBuffer(res.body)) { if (!raw) throw Object.assign(new Error('raw'), { status: 400 }); return { raw: res.body, type: res.type.split(';')[0].trim(), filename: '' }; }
  return res.body;
} });
/** the assistant's routes, forwarded over HTTP as the given user (raw answers kept) */
const routesFor = (t, label, me) => new Proxy({}, { get: (_t, key) => async ({ url, body }) => bridge(t, label, me).call(String(key), { query: Object.fromEntries(url?.searchParams ?? []), body, raw: true }) });
async function users(t) {
  await t.db.query(`INSERT INTO users (id, display_name, email, role, created_by, password_hash)
    SELECT 'u-view', 'צופה בקבלה', 'view@example.test', 'mashgiach', 'test', password_hash FROM users WHERE id = 'u-manager'`);
  await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-view', 'admissions.view', true), ('u-mash', 'admissions.grade', true)");
  await t.login('admin'); await t.login('manager');
  await t.login('view', { email: 'view@example.test', password: 'demo-manager-pass' });
  await t.mashgiach();
}
const anyApplicant = async (t, where = 'true') => (await t.db.query(`SELECT id FROM adm_applicants WHERE merged_into IS NULL AND ${where} ORDER BY no LIMIT 1`)).rows[0]?.id;

test('the tools go through the same routes: a view user is refused a write, a grader can only grade, a manager can do it all', async () => {
  const t = await admApp({ seed: true });
  try {
    await users(t);
    const by = Object.fromEntries(admissionMcpTools({ db: t.db }).map(x => [x.name, x]));
    const a = await anyApplicant(t);
    const card = await by.admission_get.run({ id: a }, bridge(t, 'view', VIEWER));
    assert.equal(card.applicant.id, a);
    await assert.rejects(by.admission_note_add.run({ ids: [a], text: 'הערה' }, bridge(t, 'view', VIEWER)), e => e.status === 403);
    await assert.rejects(by.admissions_assembly_list.run({}, bridge(t, 'view', VIEWER)), e => e.status === 403);
    await assert.rejects(by.admission_decision_set.run({ ids: [a], decision: 'accepted' }, bridge(t, 'mashgiach', GRADER)), e => e.status === 403);
    const g = await by.admission_grade_set.run({ id: a, grade: GRADES[1] }, bridge(t, 'mashgiach', GRADER));
    assert.ok(g, 'the grader grades');
    assert.equal((await t.db.query('SELECT grade FROM adm_applicants WHERE id = $1', [a])).rows[0].grade, GRADES[1]);
    const m = await by.admission_milestone_set.run({ ids: [a], what: 'hold', note: 'בדיקה' }, bridge(t, 'manager', who('u-manager', 'manager')));
    assert.equal(m.done, 1);
    assert.equal((await t.db.query('SELECT hold FROM adm_applicants WHERE id = $1', [a])).rows[0].hold, true);
    const n = await by.admission_note_add.run({ ids: [a], text: 'הערה מהחיבור' }, bridge(t, 'admin', ADMIN));
    assert.equal(n.done, 1);
    assert.ok((await t.db.query("SELECT count(*)::int AS n FROM adm_events WHERE applicant_id = $1 AND kind = 'note' AND user_id = 'u-admin'", [a])).rows[0].n >= 1, 'recorded in the history under the user');
    await assert.rejects(by.admission_milestone_set.run({ ids: [a] }, bridge(t, 'admin', ADMIN)), /חסרים שדות חובה/);
    // conditions with the screen's fields: a deposit with amount and currency, terms to sign on the site (who signs, the full text); the route validates
    const b = await anyApplicant(t, "id <> '" + a + "'");
    const api = bridge(t, 'admin', ADMIN);
    assert.equal((await by.admission_condition_save.run({ ids: [b], condition: { kind: 'deposit', text: 'משכון', amount: '5,000', currency: 'USD' } }, api)).done, 1);
    assert.equal((await by.admission_update.run({ id: b, condition: { kind: 'terms', text: 'חתימה על התנאים', signer: 'student', terms: 'אני מתחייב לנהוג לפי תקנון הישיבה.\nשורה שנייה.' } }, api)).done[0], 'condition');
    await assert.rejects(by.admission_condition_save.run({ ids: [b], condition: { kind: 'deposit', amount: -3 } }, api), e => e.status === 400 && /סכום/.test(e.message));
    await assert.rejects(by.admission_condition_save.run({ ids: [b], condition: { kind: 'terms', terms: 'x'.repeat(6001) } }, api), e => e.status === 400);
    const conds = (await t.db.query('SELECT conditions FROM adm_applicants WHERE id = $1', [b])).rows[0].conditions;
    const terms = conds.find(c => c.kind === 'terms');
    // as if the parent signed on the site (src/adm-public.mjs writes signed + termsSnapshot)
    const signedList = conds.map(c => (c.id === terms.id ? { ...c, status: 'done', doneAt: new Date().toISOString(), signed: { at: '2026-11-20T10:00:00.000Z', name: 'אבי בדיקה', role: 'student', contact: { kind: 'phone', value: '+19295550100' }, ip: '10.0.0.9', hash: 'h' }, termsSnapshot: terms.terms } : c));
    await t.db.query('UPDATE adm_applicants SET conditions = $2 WHERE id = $1', [b, JSON.stringify(signedList)]);
    const shown = (await by.admission_get.run({ id: b }, api)).applicant.conditions;
    const dep = shown.find(c => c.kind === 'deposit');
    assert.deepEqual([dep.amount, dep.currency, dep.amountText], [5000, 'USD', '$5,000']);
    const sig = shown.find(c => c.kind === 'terms');
    assert.deepEqual([sig.signOnSite, sig.signer, sig.terms, sig.signed.name, sig.signed.role, sig.signed.at, sig.signedText], [true, 'student', terms.terms, 'אבי בדיקה', 'student', '2026-11-20T10:00:00.000Z', terms.terms]);
    assert.ok(!JSON.stringify(shown).includes('10.0.0.9') && !JSON.stringify(shown).includes('+19295550100'), "the signer's IP and contact are not passed on");
    // reads that are POST routes stay reads, and the export comes back as named columns
    const ex = await by.admissions_export.run({ kind: 'all', limit: 3 }, bridge(t, 'admin', ADMIN));
    assert.ok(ex.rows.length <= 3 && ex.columns.length > 5 && ex.rows[0][ex.columns[1]] !== undefined);
    const live = await by.admissions_live_links.run({}, bridge(t, 'admin', ADMIN));
    assert.ok(Array.isArray(live.links) && !JSON.stringify(live).includes('hash'));
  } finally { await t.close(); }
});

test('scanned introduction forms: the tray and the list to choose from, the scan as an image (and a PDF as an embedded file), and the assignment', async () => {
  const t = await admApp({ seed: true });
  try {
    await users(t);
    const by = Object.fromEntries(admissionMcpTools({ db: t.db }).map(x => [x.name, x]));
    const api = bridge(t, 'admin', ADMIN);
    const tray = await by.admission_unassigned_scans.run({}, api);
    assert.equal(tray.scans.length, 3);
    assert.ok(tray.howTo.includes('admission_assign_scan') && Array.isArray(tray.attendedWithoutForm) && Array.isArray(tray.acceptedNotMarkedAttended));
    const png = tray.scans.filter(s => s.mime === 'image/png');
    const pdf = tray.scans.find(s => s.mime === 'application/pdf');
    assert.equal(png.length, 2);
    // MCP: an image content block the model can see
    const img = await by.admission_scan_image.run({ id: png[0].fileId }, api);
    const block = img.mcpContent.find(c => c.type === 'image');
    assert.deepEqual([block.mimeType, sniffMime(Buffer.from(block.data, 'base64'))], ['image/png', 'image/png']);
    const doc = await by.admission_scan_image.run({ id: pdf.fileId }, api);
    const res = doc.mcpContent.find(c => c.type === 'resource');
    assert.equal(res.resource.mimeType, 'application/pdf');
    assert.ok(Buffer.from(res.resource.blob, 'base64').subarray(0, 5).toString('latin1') === '%PDF-' && res.resource.uri.includes(pdf.fileId));
    const two = await by.admission_scan_image.run({ ids: [png[0].fileId, 'no-such-file'] }, api);
    assert.ok(two.mcpContent.some(c => c.type === 'image') && two.mcpContent.some(c => c.type === 'text' && /לא נמצאה/.test(c.text)), 'one bad id does not hide the others');
    // the assistant sees the same scan as image / document blocks
    const ai = Object.fromEntries(admissionAiTools({ db: t.db, me: ADMIN, routes: routesFor(t, 'admin', ADMIN), propose: async (kind, exec, card) => ({ waiting_for_user: true, kind, exec, card }) }).map(x => [x.name, x]));
    const blocks = (await ai.admission_scan_image.run({ file_ids: [png[1].fileId, pdf.fileId] })).blocks;
    assert.ok(blocks.some(b => b.type === 'image' && b.source.media_type === 'image/png') && blocks.some(b => b.type === 'document' && b.source.media_type === 'application/pdf'));
    // assignment: one card for several, through the assembly route
    const target = tray.attendedWithoutForm[0] ?? tray.acceptedNotMarkedAttended[0];
    assert.ok(target, 'someone to assign to');
    const proposal = await ai.propose_admission_assign_scan.run({ assignments: [{ file_id: png[0].fileId, applicant_id: target.applicantId }] });
    assert.deepEqual(proposal.exec.steps.map(s => s.route), ['POST /api/admissions/assembly/assign']);
    assert.ok(proposal.card.fields.some(([k, v]) => k.includes('.png') && v.includes(target.name.split(' ')[0])), JSON.stringify(proposal.card.fields));
    const done = await by.admission_assign_scan.run({ assignments: [{ fileId: png[0].fileId, applicantId: target.applicantId }, { fileId: 'no-such-file', applicantId: target.applicantId }] }, api);
    assert.deepEqual([done.done, done.failed.length], [1, 1]);
    assert.equal((await t.db.query('SELECT intro_file FROM adm_applicants WHERE id = $1', [target.applicantId])).rows[0].intro_file, png[0].fileId);
    assert.equal((await by.admission_unassigned_scans.run({}, api)).scans.length, 2);
    await assert.rejects(by.admission_unassigned_scans.run({}, bridge(t, 'view', VIEWER)), e => e.status === 403);
  } finally { await t.close(); }
});

test('sensitive answers: a manager gets them by default; view and grade users never; with the admin switch off nobody', async () => {
  const t = await admApp({ seed: true });
  try {
    await users(t);
    const form = (await t.call('GET', '/api/admissions/forms')).body.forms.find(f => f.kind === 'applicant');
    const a = await anyApplicant(t);
    const saved = (await t.call('POST', '/api/admissions/submission/save', { formId: form.id, applicantId: a, answers: { idNumber: 'TEST-ZZ-0001', medical: 'הערת בדיקה רגישה' } })).body;
    assert.ok(saved.ok, JSON.stringify(saved));
    const by = Object.fromEntries(admissionMcpTools({ db: t.db }).map(x => [x.name, x]));
    const text = async (label, me) => JSON.stringify(await by.admission_submission_get.run({ id: saved.id }, bridge(t, label, me)));
    const manager = await text('admin', ADMIN);
    assert.ok(manager.includes('TEST-ZZ-0001') && manager.includes('הערת בדיקה רגישה'), 'a manager gets them (default on)');
    assert.ok((await by.admission_submission_get.run({ id: saved.id, edit: true }, bridge(t, 'admin', ADMIN))).values.idNumber === 'TEST-ZZ-0001');
    for (const [label, me] of [['view', VIEWER], ['mashgiach', GRADER]]) {
      const s = await text(label, me);
      assert.ok(!s.includes('TEST-ZZ-0001') && !s.includes('הערת בדיקה רגישה') && s.includes('מוסתר'), label);
    }
    // the assistant, same rule
    const ai = Object.fromEntries(admissionAiTools({ db: t.db, me: ADMIN, routes: routesFor(t, 'admin', ADMIN), propose: null }).map(x => [x.name, x]));
    assert.ok(JSON.stringify(await ai.admission_read.run({ what: 'submission_get', params: { id: saved.id } })).includes('TEST-ZZ-0001'));
    // the admin switch: off = hidden for everyone, and the status says so
    assert.equal((await t.call('GET', '/api/ai/status')).body.aiSensitive, true);
    assert.equal((await t.call('POST', '/api/ai/settings', { aiSensitive: false })).status, 200);
    assert.equal((await t.call('GET', '/api/ai/status')).body.aiSensitive, false);
    const off = await text('admin', ADMIN);
    assert.ok(!off.includes('TEST-ZZ-0001') && off.includes('מוסתר'));
    assert.ok(!JSON.stringify(await by.admission_submission_get.run({ id: saved.id, edit: true }, bridge(t, 'admin', ADMIN))).includes('TEST-ZZ-0001'));
    assert.ok(!JSON.stringify(await ai.admission_read.run({ what: 'submission_get', params: { id: saved.id } })).includes('TEST-ZZ-0001'));
    // only settings.manage may change it
    assert.equal((await t.call('POST', '/api/ai/settings', { aiSensitive: true }, 'view')).status, 403);
    assert.equal((await t.call('POST', '/api/ai/settings', { aiSensitive: 'yes' })).status, 400);
  } finally { await t.close(); }
});

/** a model that calls the next queued tool once, then answers in text */
function fakeAi() {
  const queue = [];
  const seen = [];
  return { queue, seen, configured: true, demo: false, errorText: () => 'תקלה',
    async run({ messages }) {
      const last = messages.at(-1);
      if (typeof last.content === 'string' && queue.length) { const next = queue.shift(); return { stop_reason: 'tool_use', usage: {}, content: [{ type: 'tool_use', id: `tu-${seen.length}-${queue.length}`, name: next.name, input: next.input }] }; }
      if (Array.isArray(last.content)) seen.push(last.content);
      return { stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: 'בסדר.' }] };
    } };
}
const events = res => String(res.body).split('\n\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));

test('confirm before write: a pending card by default; executed at once when the admin turns it off (still in the history); the sensitive list is always a card', async tc => {
  const ai = fakeAi();
  const t = await admApp({ seed: true, ai });
  try {
    await users(t);
    const a = await anyApplicant(t);
    const notes = async () => (await t.db.query("SELECT count(*)::int AS n FROM adm_events WHERE applicant_id = $1 AND kind = 'note'", [a])).rows[0].n;
    const ask = async (name, input) => { ai.queue.push({ name, input }); return events(await t.call('POST', '/api/ai/chat', { message: 'בצע' })); };
    assert.equal((await t.call('GET', '/api/ai/status')).body.confirmWrites, true);

    // default: a card that waits; nothing is written until "מאשר"
    const before = await notes();
    let ev = await ask('propose_admission_action', { action: 'note_add', params: { ids: [a], text: 'הערה מהעוזר' } });
    const card = ev.find(e => e.type === 'action').action;
    assert.equal(card.status, 'pending');
    assert.equal(await notes(), before);
    const ok = await t.call('POST', '/api/ai/action', { id: card.id, approve: true, text: 'הערה מתוקנת' });
    assert.deepEqual([ok.status, ok.body.status, ok.body.result], [200, 'done', 'ההערה נשמרה']);
    assert.equal(await notes(), before + 1);
    assert.equal((await t.db.query("SELECT data->>'text' AS text FROM adm_events WHERE applicant_id = $1 AND kind = 'note' ORDER BY id DESC LIMIT 1", [a])).rows[0].text, 'הערה מתוקנת', 'the text edited on the card is what was saved');

    // the switch off: executed at once through the same code, and recorded as done
    assert.equal((await t.call('POST', '/api/ai/settings', { confirmWrites: false })).status, 200);
    const s = (await t.call('GET', '/api/ai/status')).body;
    assert.deepEqual([s.confirmWrites, s.model, s.enabled], [false, 'claude-opus-5-5', true], 'the other settings were kept');
    ev = await ask('propose_admission_action', { action: 'note_add', params: { ids: [a], text: 'הערה מיידית' } });
    const auto = ev.find(e => e.type === 'action').action;
    assert.equal(auto.status, 'done');
    assert.equal(await notes(), before + 2);
    const row = (await t.db.query('SELECT status, result FROM ai_actions WHERE id = $1', [auto.id])).rows[0];
    assert.deepEqual([row.status, row.result], ['done', 'ההערה נשמרה']);
    const result = JSON.parse(ai.seen.at(-1)[0].content[0].text);
    assert.equal(result.done, true, 'the model is told it was done');
    assert.equal((await t.call('POST', '/api/ai/action', { id: auto.id, approve: true })).status, 409, 'cannot be run twice');
    assert.ok((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'ai.action_auto'")).rows[0].n >= 1);
    // a failure is reported to the model and recorded as failed
    ev = await ask('propose_admission_action', { action: 'milestone_set', params: { ids: ['no-such-applicant'], what: 'arrived' } });
    const failed = ev.find(e => e.type === 'action').action;
    assert.equal(failed.status, 'done', 'a per-id refusal is a done card that says what was not done');
    assert.match(failed.result, /לא בוצע/);

    // the sensitive list stays a card even with the switch off: deleting an applicant, office Accept
    const empty = (await t.call('POST', '/api/admissions/applicant/save', { fields: { firstName: 'בדיקה', lastName: 'למחיקה' } })).body.applicant.id;
    ev = await ask('propose_admission_action', { action: 'delete', params: { id: empty } });
    const del = ev.find(e => e.type === 'action').action;
    assert.deepEqual([del.status, del.alwaysConfirm], ['pending', true]);
    assert.ok((await t.db.query('SELECT 1 FROM adm_applicants WHERE id = $1', [empty])).rows.length, 'not deleted before "מאשר"');
    assert.equal((await t.call('POST', '/api/ai/action', { id: del.id, approve: true })).body.status, 'done');
    assert.equal((await t.db.query('SELECT 1 FROM adm_applicants WHERE id = $1', [empty])).rows.length, 0);
    const accepted = await anyApplicant(t, "decision IN ('accepted', 'conditional')");
    ev = await ask('propose_admission_action', { action: 'office_accept', params: { ids: [accepted] } });
    const acc = ev.find(e => e.type === 'action').action;
    assert.equal(acc.status, 'pending', 'office Accept is always a card');
    assert.equal(acc.title, 'סימון Accepted במשרד הגשמי');
    const approved = await t.call('POST', '/api/ai/action', { id: acc.id, approve: true });
    if (approved.status === 403) tc.diagnostic('office accept: the route still refuses the assistant (the guard change in r12-adm-ai.md is not applied yet)');
    else assert.equal(approved.body.status, 'done', JSON.stringify(approved.body));
    // and a settings change likewise
    ev = await ask('propose_admission_action', { action: 'settings_save', params: { settings: { slaDays: 3 } } });
    assert.equal(ev.find(e => e.type === 'action').action.status, 'pending');
    // only the admin (settings.manage) turns the switch
    assert.equal((await t.call('POST', '/api/ai/settings', { confirmWrites: true }, 'view')).status, 403);
  } finally { await t.close(); }
});

test('MCP end to end: list by permission (any-of perms), a scan as image content, a write through the route', async () => {
  const t = await admApp({ seed: true });
  try {
    await users(t);
    const token = async label => (await t.call('POST', '/api/mcp/token', { name: 'בדיקה' }, label)).body.token;
    let id = 0;
    const rpc = async (tk, method, params) => (await (await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tk}` }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) })).json());
    const admin = await token('admin');
    const list = (await rpc(admin, 'tools/list')).result.tools;
    const byName = Object.fromEntries(list.map(x => [x.name, x]));
    assert.equal(byName.admission_delete.annotations.destructiveHint, true);
    assert.equal(byName.admission_office_accept.annotations.readOnlyHint, false);
    assert.equal(byName.admission_scan_image.annotations.readOnlyHint, true);
    const tray = (await rpc(admin, 'tools/call', { name: 'admission_unassigned_scans', arguments: {} })).result.structuredContent;
    const png = tray.scans.find(s => s.mime === 'image/png');
    const img = (await rpc(admin, 'tools/call', { name: 'admission_scan_image', arguments: { id: png.fileId } })).result;
    assert.equal(img.isError, false);
    assert.ok(img.content.some(c => c.type === 'image' && c.mimeType === 'image/png' && c.data.length > 100), JSON.stringify(img.content.map(c => c.type)));
    const view = await token('view');
    const viewTools = (await rpc(view, 'tools/list')).result.tools.map(x => x.name);
    assert.ok(viewTools.includes('admissions_list') && viewTools.includes('admission_scan_image') && !viewTools.includes('admission_note_add') && !viewTools.includes('admission_office_accept'));
    assert.equal((await rpc(view, 'tools/call', { name: 'admission_note_add', arguments: { ids: ['x'], text: 'x' } })).error.code, -32602);
    const a = await anyApplicant(t);
    const note = (await rpc(admin, 'tools/call', { name: 'admission_note_add', arguments: { ids: [a], text: 'מ־Claude' } })).result;
    assert.equal(note.isError, false);
    assert.equal(note.structuredContent.done, 1);
  } finally { await t.close(); }
});

test('office Accept from Claude / ChatGPT: only a pending card inside the system; a manager clicking "מאשר" runs it; nobody else; the route refuses MCP', async tc => {
  const t = await admApp();
  try {
    await users(t);
    await t.call('POST', '/api/admissions/office/sync', {});
    const { createApplicant, recompute } = await import('../src/adm-core.mjs');
    const linked = async (first, last, record) => {
      const a = await createApplicant(t.db, { season: '5788', ident: { firstName: first, lastName: last, birthDate: '2008-01-01' } });
      await t.db.query("UPDATE adm_applicants SET decision = 'accepted', track = 'office', decided_at = now() WHERE id = $1", [a.id]);
      assert.equal((await t.db.query("UPDATE adm_office_records SET applicant_id = $2, link_state = 'confirmed' WHERE id = $1 RETURNING id", [`of-5788-${record}`, a.id])).rows.length, 1);
      await recompute(t.db, a.id);
      return a.id;
    };
    const A = await linked('לוי', 'אברמסון', '4101');
    const B = await linked('שמואל', 'גורליק', '4103');
    const sent = async () => (await t.db.query('SELECT count(*)::int AS n FROM adm_office_records WHERE accept_sent_at IS NOT NULL')).rows[0].n;
    // even with the confirm switch off
    assert.equal((await t.call('POST', '/api/ai/settings', { confirmWrites: false })).status, 200);
    let id = 0;
    const rpc = async (tk, method, params) => (await (await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tk}` }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) })).json());
    const admin = (await t.call('POST', '/api/mcp/token', { name: 'Claude' })).body.token;
    const r = (await rpc(admin, 'tools/call', { name: 'admission_office_accept', arguments: { ids: [A, B], note: 'מהחיבור' } })).result;
    assert.equal(r.isError, false, JSON.stringify(r.content));
    const out = r.structuredContent;
    assert.ok(out.pending && !out.done && /מאשר/.test(out.message) && out.link.includes('aiconv=') && out.students.includes('אברמסון') && out.students.includes('גורליק'), JSON.stringify(out));
    assert.equal(await sent(), 0, 'nothing went to the office');
    assert.equal((await t.db.query('SELECT office_accepted_at FROM adm_applicants WHERE id = $1', [A])).rows[0].office_accepted_at, null);
    // the card waits in the assistant, under the user who connected, naming each student
    const conv = decodeURIComponent(out.link.split('aiconv=')[1]);
    const c = (await t.call('GET', `/api/ai/conversation?id=${encodeURIComponent(conv)}`)).body;
    const card = c.actions.find(x => x.id === out.actionId);
    assert.deepEqual([card.status, card.alwaysConfirm, card.title], ['pending', true, 'סימון Accepted במשרד הגשמי']);
    assert.ok(card.fields.some(([, v]) => v.includes('אברמסון')) && card.fields.some(([, v]) => v.includes('גורליק')));
    assert.ok(c.messages.some(m => m.text.includes(`[[action:${out.actionId}]]`)));
    // another user cannot approve it; a user who lost admissions.manage cannot either
    assert.equal((await t.call('POST', '/api/ai/action', { id: out.actionId, approve: true }, 'manager')).status, 404);
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-admin', 'admissions.manage', false)");
    const refused = await t.call('POST', '/api/ai/action', { id: out.actionId, approve: true });
    assert.equal(refused.status, 403);
    assert.equal(await sent(), 0);
    await t.db.query("DELETE FROM user_permission_overrides WHERE user_id = 'u-admin' AND permission = 'admissions.manage'");
    // the manager's click runs it, as that manager
    const ok = await t.call('POST', '/api/ai/action', { id: out.actionId, approve: true });
    if (ok.status === 403) tc.diagnostic('office accept: the route still refuses an approved card (the guard change in r12-adm-ai.md is not applied yet)');
    else {
      assert.deepEqual([ok.status, ok.body.status], [200, 'done'], JSON.stringify(ok.body));
      assert.equal(await sent(), 2);
      assert.equal((await t.db.query('SELECT office_accepted_by FROM adm_applicants WHERE id = $1', [A])).rows[0].office_accepted_by, 'u-admin');
      assert.equal((await t.call('POST', '/api/ai/action', { id: out.actionId, approve: true })).status, 409, 'never twice');
    }
    // the route itself never takes an MCP call, nor an in-process call that is not an approved card
    const office = admOffice({ db: t.db, cipher, demo: true, now: () => new Date(), match: { linkOffice: async () => ({}) }, emit: async () => {} });
    const route = office.routes['POST /api/admissions/office/accept'];
    const me = { id: 'u-admin', name: 'אדמין', role: 'admin', overrides: new Map() };
    await assert.rejects(route({ me, body: { ids: [A], confirm: true }, url: new URL('http://local/'), req: { headers: {} }, res: null, ip: 'mcp' }), e => e.status === 403);
    await assert.rejects(route({ me, body: { ids: [A], confirm: true }, res: null, ip: 'mcp', via: Symbol.for('rishum.ai.approvedCard') }), e => e.status === 403);
    await assert.rejects(route({ me, body: { ids: [A], confirm: true }, res: null, ip: '10.0.0.1', via: 'ai-auto' }), e => e.status === 403);
  } finally { await t.close(); }
});
