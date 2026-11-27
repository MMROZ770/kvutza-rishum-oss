// Round 12, admissions: the module never reveals students outside a scoped user's groups.
// The admissions routes are admin/manager by default (full scope), but a manager may grant the admissions permissions to a
// group-scoped user. That user must not learn names, ids or the existence of students outside his groups through the
// student-card summary (by-student) or "link to an existing student" in the hand-over.
import test from 'node:test';
import assert from 'node:assert/strict';
import { admApp } from './adm-helpers.mjs';
import { createApplicant } from '../src/adm-core.mjs';

test('admissions: a scoped user sees only students of his groups (by-student and link-to-existing); admin sees all', async () => {
  const t = await admApp({ students: 24 });
  try {
    // the demo registrar is scoped to some groups; give him the admissions permissions so he can reach the routes.
    // Round 15: a registrar never gets more than attendance, so he becomes a rav kita of the same groups (scoped too).
    await t.db.query("UPDATE users SET role = 'rav_kita' WHERE id = 'u-registrar'");
    for (const p of ['admissions.view', 'admissions.manage', 'students.create']) {
      await t.db.query('INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, $2, true)', ['u-registrar', p]);
    }
    const groups = (await t.db.query("SELECT scope_id FROM user_scopes WHERE user_id = 'u-registrar' AND scope_kind = 'group'")).rows.map(r => r.scope_id);
    assert.ok(groups.length, 'the demo registrar is scoped to at least one group');
    const inScope = (await t.db.query('SELECT id FROM students WHERE group_id = ANY($1) AND deleted_at IS NULL ORDER BY id LIMIT 1', [groups])).rows[0]?.id;
    const outScope = (await t.db.query('SELECT id FROM students WHERE (group_id IS NULL OR NOT (group_id = ANY($1))) AND deleted_at IS NULL ORDER BY id LIMIT 1', [groups])).rows[0]?.id;
    assert.ok(inScope && outScope, 'the demo has students both inside and outside the registrar groups');

    await t.login('registrar');
    await t.login('admin');

    // by-student: in scope answers (no admission file → applicant null); out of scope is a 404, exactly like a missing student
    const inRes = await t.call('GET', `/api/admissions/by-student?id=${encodeURIComponent(inScope)}`, null, 'registrar');
    assert.equal(inRes.status, 200);
    assert.equal(inRes.body.applicant, null);
    assert.equal((await t.call('GET', `/api/admissions/by-student?id=${encodeURIComponent(outScope)}`, null, 'registrar')).status, 404);
    assert.equal((await t.call('GET', '/api/admissions/by-student?id=st-does-not-exist', null, 'registrar')).status, 404);
    // admin has full scope: the same out-of-scope student is visible
    assert.equal((await t.call('GET', `/api/admissions/by-student?id=${encodeURIComponent(outScope)}`, null, 'admin')).status, 200);

    // hand-over, link to an existing student: an out-of-scope student is "not found" for the scoped user, and nothing is linked
    const a = await createApplicant(t.db, { season: '5788', ident: { firstName: 'יעקב', lastName: 'בדיקה' } });
    await t.db.query("UPDATE adm_applicants SET decision = 'accepted' WHERE id = $1", [a.id]);
    const linkOut = await t.call('POST', '/api/admissions/handover', { ids: [a.id], linkTo: outScope }, 'registrar');
    assert.equal(linkOut.status, 200);
    assert.equal(linkOut.body.results[0].ok, false);
    assert.equal(linkOut.body.results[0].error, 'התלמיד לא נמצא');
    assert.equal(linkOut.body.results[0].name, 'בדיקה יעקב');
    assert.equal(linkOut.body.results[0].studentNo, undefined, 'the out-of-scope student number is not revealed');
    assert.equal((await t.db.query('SELECT student_id FROM adm_applicants WHERE id = $1', [a.id])).rows[0].student_id, null);
  } finally { await t.close(); }
});
