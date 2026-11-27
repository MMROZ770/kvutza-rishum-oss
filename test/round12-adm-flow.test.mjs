// Round 12, admissions, part D: grading (the nine grades and the computed hint), the introduction assembly
// (check-in, the phone given at the door, scanned forms), and the hand-over of an accepted applicant to the students module.
import test from 'node:test';
import assert from 'node:assert/strict';
import { admApp, cipher } from './adm-helpers.mjs';
import { cleanDefinition } from '../public/adm-form-core.mjs';
import { GRADES } from '../public/adm-shared.mjs';
import { createApplicant, recompute, loadApplicant } from '../src/adm-core.mjs';
import { createSubmission, storeAnswers, saveFile, FILE_LIMITS } from '../src/adm-submissions.mjs';
import { admFlow, computeHint, hintConfig, cleanHintConfig, DEFAULT_HINT, matchScanName, findDuplicates, demoScan, demoPdf, refreshHints } from '../src/adm-flow.mjs';

// ===== two small forms of our own, so the tests do not depend on the wording of the default forms =====
const SCALE = ['מצוין מאוד', 'מצוין', 'טוב מאוד', 'טוב', 'ממוצע', 'חלש'].map((label, i) => ({ id: `s${i + 1}`, label }));
const ROWS = [['nigleh', 'לימוד נגלה'], ['chassidus', 'לימוד חסידות'], ['kima', 'קימה בבוקר'], ['zmanim', 'שמירת הזמנים'], ['hasmada', 'שקידה והתמדה'],
  ['midos', 'מידות ומזג'], ['chassidish', 'הנהגה חסידית'], ['chaver', 'בין אדם לחברו'], ['levush', 'לבוש ותספורת']].map(([id, label]) => ({ id, label }));
const REC = cleanDefinition({ items: [
  { id: 'recName', type: 'text', label: 'שם הממליץ', role: 'recName' },
  { id: 'recYeshiva', type: 'text', label: 'ישיבה', role: 'recYeshiva' },
  { id: 'recPhone', type: 'phone', label: 'טלפון של הממליץ', role: 'recPhone' },
  { id: 'lastName', type: 'text', label: 'שם משפחה', role: 'lastName' },
  { id: 'firstName', type: 'text', label: 'שם פרטי', role: 'firstName' },
  { id: 'rating', type: 'grid', label: 'מצבו של התלמיד', rows: ROWS, scale: SCALE },
  { id: 'fullDay', type: 'choice', label: 'מסוגל ללמוד כל היום?', options: [{ id: 'o1', label: 'מסוגל ללמוד כל היום' }, { id: 'o2', label: 'רוב היום' }, { id: 'o3', label: 'מתקשה' }] },
  { id: 'devices', type: 'choice', label: 'ציות לתקנון המכשירים', options: [{ id: 'o1', label: 'לכתחילה' }, { id: 'o2', label: 'צריך מעקב' }] },
  { id: 'smartphone', type: 'choice', label: 'יש לו סמרטפון מחוץ לישיבה?', options: [{ id: 'no', label: 'לא' }, { id: 'yes', label: 'כן' }, { id: 'maybe', label: 'ספק' }] },
  { id: 'howLong', type: 'choice', label: 'לכמה זמן אתם ממליצים שייסע לכאן', options: [{ id: 'o1', label: 'שנה מלאה' }, { id: 'o2', label: 'ניסיון לתקופה ובהמשך להכריע' }] },
  { id: 'notes', type: 'longtext', label: 'הערות' },
] });
const QUEST = cleanDefinition({ items: [
  { id: 'lastName', type: 'text', label: 'שם משפחה', role: 'lastName' },
  { id: 'firstName', type: 'text', label: 'שם פרטי', role: 'firstName' },
  { id: 'phone', type: 'phone', label: 'טלפון', role: 'phone' },
  { id: 'fatherEmail', type: 'email', label: 'מייל של האב', role: 'fatherEmail' },
  { id: 'material', type: 'longtext', label: 'איזה חומר למדת בחסידות' },
  { id: 'otherPlans', type: 'choice', label: 'האם אתה מתכנן עיסוק נוסף חוץ מלימוד התורה?', options: [{ id: 'yes', label: 'כן' }, { id: 'no', label: 'לא' }] },
  { id: 'smartphone', type: 'longtext', label: 'האם אתה מחזיק ברשותך סמרטפון מחוץ לישיבה?' },
  { id: 'terms', type: 'consent', label: 'אני מתחייב' },
] });
const TOP = Object.fromEntries(ROWS.map(r => [r.id, 's1']));
const rec = (rating, more = {}) => ({ def: REC, answers: { rating: { ...TOP, ...rating }, ...more } });
const quest = answers => ({ def: QUEST, answers });
const CFG = hintConfig({});

async function testForms(t) {
  for (const [id, kind, def] of [['tq', 'applicant', QUEST], ['tr', 'recommendation', REC]]) {
    await t.db.query(`INSERT INTO adm_forms (id, kind, slug, title, draft, published, version) VALUES ($1, $2, $1, $3, $4, $4, 1)`, [id, kind, kind === 'applicant' ? 'שאלון בדיקה' : 'המלצת בדיקה', JSON.stringify(def)]);
    await t.db.query('INSERT INTO adm_form_versions (form_id, version, definition) VALUES ($1, 1, $2)', [id, JSON.stringify(def)]);
  }
}
async function submit(t, formId, def, applicantId, answers) {
  const row = await createSubmission(t.db, { form: { id: formId, version: 1 }, applicantId, db: t.db });
  await storeAnswers(t.db, cipher, row, def, answers, { partial: true });
  await t.db.query(`UPDATE adm_submissions SET status = 'submitted', submitted_at = now() WHERE id = $1`, [row.id]);
  return row.id;
}
/** an applicant with optional column values, recomputed */
async function applicant(t, ident, set = {}) {
  const a = await createApplicant(t.db, { season: '5788', ident });
  const cols = Object.keys(set);
  if (cols.length) await t.db.query(`UPDATE adm_applicants SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [a.id, ...cols.map(c => set[c])]);
  await recompute(t.db, a.id);
  return loadApplicant(t.db, a.id);
}
const grant = (t, userId, permission, granted = true) => t.db.query(`INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, $2, $3)
  ON CONFLICT (user_id, permission) DO UPDATE SET granted = EXCLUDED.granted`, [userId, permission, granted]);
const dataUrl = (bytes, mime) => `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
const kinds = async (t, id) => (await t.db.query('SELECT kind, data FROM adm_events WHERE applicant_id = $1 ORDER BY id', [id])).rows;
const manual = t => t.call('POST', '/api/admissions/settings', { settings: { handover: 'manual' } });

test('grade hint: the recommendation score, the flags, the per-yeshiva calibration, always explained and deterministic', () => {
  // every counted row at the top: the best grade
  let h = computeHint({ recommendations: [rec({})] }, CFG);
  assert.equal(h.score, 100);
  assert.equal(h.grade, 'א+');
  assert.ok(h.reasons.some(r => r.includes('100 מתוך 100')) && h.reasons.some(r => r.includes('ההערכה הגבוהה ביותר')));
  // this year's sheet: 20 / 15 / 10 / 5 / 1 points per learning row
  h = computeHint({ recommendations: [rec({ kima: 's2' })] }, CFG);
  assert.deepEqual([h.score, h.grade], [95, 'א']);
  assert.ok(h.reasons.some(r => r.includes('קימה בבוקר (מצוין)')), 'says what lowered the score');
  h = computeHint({ recommendations: [rec({ nigleh: 's2', chassidus: 's2', kima: 's2', zmanim: 's2', hasmada: 's2' })] }, CFG);
  assert.deepEqual([h.score, h.grade], [75, 'ב-']);
  h = computeHint({ recommendations: [rec({ nigleh: 's3', chassidus: 's3', kima: 's4', zmanim: 's4', hasmada: 's5' })] }, CFG);
  assert.deepEqual([h.score, h.grade], [31, 'ג-'], 'below every threshold: ג-, never ד (only the mashgiach gives ד)');
  // the character rows are shown and not counted
  h = computeHint({ recommendations: [rec({ midos: 's4', levush: 's5' })] }, CFG);
  assert.deepEqual([h.score, h.grade], [100, 'א+']);
  assert.ok(h.reasons.some(r => r.includes('לא נספר בציון') && r.includes('מידות ומזג (טוב)')));
  assert.equal(h.ratings[0].length, 9);
  assert.deepEqual(h.ratings[0].find(r => r.id === 'midos'), { id: 'midos', label: 'מידות ומזג', value: 'טוב', pos: 3, of: 6, weight: 0 });

  // flags from the questionnaire and from the recommendation pull the hint down, each with its reason
  h = computeHint({ questionnaire: quest({ smartphone: 'כן, יש לי אייפון' }), recommendations: [rec({ kima: 's2' })] }, CFG);
  assert.deepEqual([h.base, h.grade], ['א', 'א-']);
  assert.ok(h.reasons.some(r => r.includes('סמרטפון') && r.includes('דרגה אחת למטה')));
  h = computeHint({ questionnaire: quest({ smartphone: 'לא', otherPlans: 'no' }), recommendations: [rec({ kima: 's2' })] }, CFG);
  assert.deepEqual([h.grade, h.flags], ['א', []]);
  // "cannot learn all day", a smartphone according to the recommender, other plans: three flags, at most two steps
  h = computeHint({ questionnaire: quest({ otherPlans: 'yes' }), recommendations: [rec({}, { fullDay: 'o3', smartphone: 'yes' })] }, CFG);
  assert.deepEqual(h.flags.map(f => f.key).sort(), ['fullDay', 'otherPlans', 'recSmartphone']);
  assert.deepEqual([h.base, h.grade], ['א+', 'א-']);
  assert.ok(h.reasons.some(r => r.includes('לכל היותר')));
  assert.ok(h.reasons.some(r => r.includes('מתקשה')));
  // an unclear answer and a flag that only informs do not change the hint
  h = computeHint({ questionnaire: quest({ smartphone: 'רק מכשיר כשר עם וואטסאפ' }), recommendations: [rec({}, { smartphone: 'maybe', howLong: 'o2', devices: 'o2' })] }, CFG);
  assert.equal(h.flags.find(f => f.key === 'smartphone').level, 'soft');
  assert.equal(h.flags.find(f => f.key === 'recSmartphone').steps, 0);
  assert.equal(h.flags.find(f => f.key === 'period').steps, 0);
  assert.equal(h.flags.find(f => f.key === 'devices').steps, 1);
  assert.equal(h.grade, 'א');
  assert.ok(h.reasons.some(r => r.includes('לידיעה')));

  // a yeshiva whose recommender is strict gets a calibration, and the reasons say so
  const lenient = hintConfig({ gradeHint: { perYeshiva: { 'צפת': { shift: 1, add: 0 } } } });
  h = computeHint({ recommendations: [rec({ kima: 's2', zmanim: 's2' })], yeshiva: 'ישיבת חב״ד צפת' }, lenient);
  assert.deepEqual([h.score, h.grade], [90, 'א']);
  assert.ok(h.reasons.some(r => r.includes('כיול לישיבה "צפת"') && r.includes('למעלה')));
  assert.equal(computeHint({ recommendations: [rec({ kima: 's2', zmanim: 's2' })], yeshiva: 'קרית גת' }, lenient).grade, 'א-');
  assert.equal(computeHint({ recommendations: [rec({ kima: 's2', zmanim: 's2' })], yeshiva: 'כפר חב״ד' }, hintConfig({ gradeHint: { perYeshiva: { 'כפר חב״ד': { add: 6 } } } })).grade, 'א');

  // two recommendations: the average; no recommendation: no hint, the flags still listed
  h = computeHint({ recommendations: [rec({}), rec({ nigleh: 's3', chassidus: 's3' })] }, CFG);
  assert.equal(h.score, 90);
  assert.ok(h.reasons[0].includes('ממוצע של 2 המלצות'));
  h = computeHint({ questionnaire: quest({ otherPlans: 'yes' }), recommendations: [] }, CFG);
  assert.equal(h.grade, null);
  assert.ok(h.reasons[0].includes('עוד לא התקבלה המלצה') && h.reasons.some(r => r.includes('עיסוק נוסף')));

  // survives an edited form: the position in the scale counts, not the ids; another grid gets equal weights and says so
  const other = cleanDefinition({ items: [{ id: 'g', type: 'grid', label: 'הערכה', rows: [{ id: 'x1', label: 'לימוד' }, { id: 'x2', label: 'התנהגות' }], scale: ['גבוה', 'בינוני', 'נמוך'].map((label, i) => ({ id: `v${i}`, label })) }] });
  h = computeHint({ recommendations: [{ def: other, answers: { g: { x1: 'v0', x2: 'v1' } } }] }, CFG);
  assert.equal(h.score, 75);
  assert.ok(h.reasons.some(r => r.includes('באותו משקל')));

  // deterministic
  const input = { questionnaire: quest({ smartphone: 'כן', otherPlans: 'yes' }), recommendations: [rec({ kima: 's3', midos: 's4' }, { fullDay: 'o2' })], yeshiva: 'צפת' };
  assert.deepEqual(computeHint(input, lenient), computeHint(input, lenient));
  for (const g of [computeHint(input, lenient).grade, computeHint(input, CFG).grade]) assert.ok(GRADES.includes(g));

  // the settings are validated
  assert.throws(() => cleanHintConfig({ thresholds: [100, 95, 96, 85, 78, 66, 60, 49] }), /לרדת/);
  assert.throws(() => cleanHintConfig({ thresholds: [100, 95] }), /שמונה/);
  assert.throws(() => cleanHintConfig({ weights: { nigleh: 99 } }), /משקל/);
  assert.throws(() => cleanHintConfig({ perYeshiva: { 'צפת': { shift: 9 } } }), /כיול/);
  assert.deepEqual(cleanHintConfig({ flags: { smartphone: 2, nonsense: 3 }, perYeshiva: { ' צפת ': { shift: 1 }, 'לוד': { shift: 0, add: 0 } } }), { flags: { smartphone: 2 }, perYeshiva: { 'צפת': { shift: 1, add: 0 } } });
  assert.equal(DEFAULT_HINT.thresholds.length, 8);
});

test('grading: who may grade, only the nine grades, what a grader sees, and the queue', async () => {
  const t = await admApp();
  try {
    await testForms(t);
    await t.login('admin'); await t.login('registrar'); await t.mashgiach();
    const a = await applicant(t, { firstName: 'נחמן', lastName: 'אלטמן', birthDate: '2007-05-06', phone: '+972585550101', phones: ['+972585550101'], yeshiva: 'צפת' });
    await submit(t, 'tq', QUEST, a.id, { lastName: 'אלטמן', firstName: 'נחמן', phone: '0585550101', fatherEmail: 'abba101@example.test', material: 'המשך תרס״ו', otherPlans: 'no', smartphone: 'כן', terms: true });
    await submit(t, 'tr', REC, a.id, { recName: 'הרב לוין', recYeshiva: 'תומכי תמימים צפת', recPhone: '+972535550001', lastName: 'אלטמן', firstName: 'נחמן', rating: { ...TOP, kima: 's2' }, fullDay: 'o1', notes: 'בחור רציני' });
    const b = await applicant(t, { firstName: 'זאב', lastName: 'בלוי', yeshiva: 'לוד' });
    await submit(t, 'tq', QUEST, b.id, { lastName: 'בלוי', firstName: 'זאב', otherPlans: 'no', smartphone: 'לא' });
    await recompute(t.db, a.id); await recompute(t.db, b.id);

    // a registrar and a mashgiach without the permission are refused everywhere
    for (const who of ['registrar', 'mashgiach']) {
      assert.equal((await t.call('GET', '/api/admissions/grade/queue', null, who)).status, 403, who);
      assert.equal((await t.call('POST', '/api/admissions/grade', { id: a.id, grade: 'א' }, who)).status, 403, who);
      assert.equal((await t.call('GET', `/api/admissions/grade/forms?id=${a.id}`, null, who)).status, 403, who);
      assert.equal((await t.call('GET', `/api/admissions/flow/card?id=${a.id}`, null, who)).status, 403, who);
      assert.equal((await t.call('GET', `/api/admissions/flow/photo?id=${a.id}`, null, who)).status, 403, who);
    }
    assert.equal((await loadApplicant(t.db, a.id)).grade, null);

    // a mashgiach who was given "grading" only: the queue, the forms for grading and the grade, nothing else
    await grant(t, 'u-mash', 'admissions.grade');
    const queue = await t.call('GET', '/api/admissions/grade/queue', null, 'mashgiach');
    assert.equal(queue.status, 200);
    assert.deepEqual(queue.body.rows.map(r => r.id), [a.id], 'by default: whoever has both forms and no grade');
    assert.deepEqual(queue.body.counts, { total: 2, graded: 0, ungraded: 1, partial: 1 });
    const row = queue.body.rows[0];
    assert.deepEqual([row.hint.score, row.hint.base, row.hint.grade], [95, 'א', 'א-']);
    assert.ok(row.hint.reasons.length >= 3 && row.hint.flags[0].text.includes('סמרטפון'));
    assert.equal(row.ratings[0].length, 9);
    assert.equal(JSON.stringify(queue.body).includes('5550101'), false, 'no phone in the grading queue');
    assert.equal((await loadApplicant(t.db, a.id)).gradeHint, 'א-', 'the stored hint follows');
    assert.deepEqual((await t.call('GET', '/api/admissions/grade/queue?filter=partial', null, 'mashgiach')).body.rows.map(r => r.id), [b.id]);
    assert.deepEqual((await t.call('GET', `/api/admissions/grade/queue?filter=all&yeshiva=${encodeURIComponent('לוד')}`, null, 'mashgiach')).body.rows.map(r => r.id), [b.id]);
    assert.equal((await t.call('GET', '/api/admissions/grade/queue?filter=zzz', null, 'mashgiach')).status, 400);
    assert.equal((await t.call('GET', '/api/admissions/grade/queue?season=%3Cx%3E', null, 'mashgiach')).status, 400);
    const forms = await t.call('GET', `/api/admissions/grade/forms?id=${a.id}`, null, 'mashgiach');
    assert.equal(forms.status, 200);
    assert.deepEqual(forms.body.questionnaires[0].answers.map(x => x.id), ['material', 'otherPlans', 'smartphone'], 'the content answers, without names, contacts and consents');
    assert.deepEqual(forms.body.recommendations[0].by, { name: 'הרב לוין', role: null, yeshiva: 'תומכי תמימים צפת' });
    assert.deepEqual(forms.body.recommendations[0].answers.map(x => x.id), ['fullDay', 'notes']);
    assert.equal(/5550101|5550001|example\.test/.test(JSON.stringify(forms.body)), false, 'no contact details for a grader');
    const card = await t.call('GET', `/api/admissions/flow/card?id=${a.id}`, null, 'mashgiach');
    assert.equal(card.status, 200);
    assert.deepEqual(Object.keys(card.body).sort(), ['can', 'grade', 'id', 'name', 'no']);
    assert.deepEqual(card.body.can, { grade: true, view: false, manage: false, handover: false });
    for (const [method, path, body] of [['GET', '/api/admissions/assembly/list'], ['POST', '/api/admissions/assembly/checkin', { id: a.id }], ['POST', '/api/admissions/assembly/scans', { files: [] }],
      ['POST', '/api/admissions/assembly/assign', { fileId: 'x', applicantId: a.id }], ['POST', '/api/admissions/assembly/scan/remove', { fileId: 'x' }], ['GET', '/api/admissions/assembly/scan?id=x'],
      ['POST', '/api/admissions/handover', { ids: [a.id] }], ['GET', '/api/admissions/by-student?id=s001'], ['GET', '/api/admissions/grade/settings'], ['POST', '/api/admissions/grade/settings', { hint: {} }]]) {
      assert.equal((await t.call(method, path, body, 'mashgiach')).status, 403, `${method} ${path}`);
    }

    // only the ten grades (א, ב, ג with plus, minus or neither, and ד)
    for (const bad of ['ה', 'ד+', 'A', 'א +', 'א++', '', 7, ['א']]) assert.equal((await t.call('POST', '/api/admissions/grade', { id: a.id, grade: bad }, 'mashgiach')).status, 400, JSON.stringify(bad));
    assert.equal((await t.call('POST', '/api/admissions/grade', { grade: 'א' }, 'mashgiach')).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/grade', { id: a.id }, 'mashgiach')).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/grade', { id: 'ap-nothing', grade: 'א' }, 'mashgiach')).status, 404);
    for (const g of GRADES) {
      const r = await t.call('POST', '/api/admissions/grade', { id: a.id, grade: g }, 'mashgiach');
      assert.deepEqual([r.status, r.body.applicant.grade], [200, g], g);
    }
    let saved = await loadApplicant(t.db, a.id);
    assert.deepEqual([saved.grade, saved.gradedBy, saved.stage], ['ד', 'u-mash', 'graded']);
    assert.ok(saved.gradedAt);
    // a note alone, then clearing the grade
    let r = await t.call('POST', '/api/admissions/grade', { id: a.id, note: 'לדבר עם ראש הישיבה' }, 'mashgiach');
    assert.deepEqual([r.body.applicant.grade, r.body.applicant.gradeNote], ['ד', 'לדבר עם ראש הישיבה']);
    r = await t.call('POST', '/api/admissions/grade', { id: a.id, grade: 'ב+', note: '' }, 'mashgiach');
    assert.deepEqual([r.body.applicant.grade, r.body.applicant.gradeNote], ['ב+', null]);
    assert.equal((await t.call('POST', '/api/admissions/grade', { id: a.id, grade: 'ב+' }, 'mashgiach')).body.unchanged, true);
    r = await t.call('POST', '/api/admissions/grade', { id: a.id, grade: null }, 'mashgiach');
    saved = await loadApplicant(t.db, a.id);
    assert.deepEqual([saved.grade, saved.gradedBy, saved.gradedAt, saved.stage], [null, null, null, 'ready']);
    const events = (await kinds(t, a.id)).filter(e => e.kind === 'grade.set');
    assert.equal(events.length, GRADES.length + 2);
    assert.deepEqual([events.at(-1).data.grade, events.at(-1).data.from], [null, 'ב+']);
    assert.ok((await t.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'admissions.grade' AND entity_id = $1 AND user_id = 'u-mash'`, [a.id])).rows[0].n >= GRADES.length);
    // a merged file is not graded
    await t.db.query('UPDATE adm_applicants SET merged_into = $2 WHERE id = $1', [b.id, a.id]);
    assert.equal((await t.call('POST', '/api/admissions/grade', { id: b.id, grade: 'א' }, 'mashgiach')).status, 409);

    // the manager changes the rules of the hint; the stored hints follow
    const settings = await t.call('GET', '/api/admissions/grade/settings');
    assert.deepEqual(settings.body.rows.map(x => x.id), ROWS.map(x => x.id));
    assert.equal(settings.body.scale.length, 6);
    assert.equal((await t.call('POST', '/api/admissions/grade/settings', { hint: { thresholds: [1, 2, 3, 4, 5, 6, 7, 8] } })).status, 400);
    r = await t.call('POST', '/api/admissions/grade/settings', { hint: { flags: { smartphone: 0 }, perYeshiva: { 'צפת': { shift: 1 } } } });
    assert.deepEqual([r.status, r.body.changed, r.body.hint.flags.smartphone, r.body.hint.flags.fullDay], [200, 1, 0, 1]);
    saved = await loadApplicant(t.db, a.id);
    assert.equal(saved.gradeHint, 'א+');
    assert.ok(saved.details.gradeHint.reasons.some(x => x.includes('כיול')));
    assert.equal((await t.call('POST', '/api/admissions/settings', { settings: { slaDays: 4 } })).body.settings.gradeHint.flags.smartphone, 0, 'the general settings keep the hint rules');
    assert.equal((await t.call('POST', '/api/admissions/grade/settings', { reset: true })).body.hint.flags.smartphone, 1);
  } finally { await t.close(); }
});

test('grade hint: recomputed when a form enters the file', async () => {
  const t = await admApp();
  try {
    await testForms(t);
    const flow = admFlow({ db: t.db, cipher, now: () => new Date(), routes: {}, emit: async () => {} });
    const a = await applicant(t, { firstName: 'פסח', lastName: 'גורביץ', yeshiva: 'טבריה' });
    await submit(t, 'tq', QUEST, a.id, { lastName: 'גורביץ', firstName: 'פסח', otherPlans: 'yes', smartphone: 'אין' });
    await flow.onEvent('submission.received', a.id, { formKind: 'applicant' });
    let saved = await loadApplicant(t.db, a.id);
    assert.equal(saved.gradeHint, null);
    assert.ok(saved.details.gradeHint.reasons[0].includes('עוד לא התקבלה המלצה'));
    await submit(t, 'tr', REC, a.id, { lastName: 'גורביץ', firstName: 'פסח', rating: { ...TOP, nigleh: 's2', hasmada: 's3' } });
    await flow.onEvent('submission.received', a.id, { formKind: 'recommendation' });
    saved = await loadApplicant(t.db, a.id);
    assert.deepEqual([saved.details.gradeHint.score, saved.gradeHint], [85, 'ב']);
    assert.deepEqual(saved.details.gradeHint.flags.map(f => f.key), ['otherPlans']);
    assert.equal(await refreshHints(t.db, { season: '5788' }), 0, 'nothing to update the second time');
    assert.equal((await flow.hintFor(a.id)).grade, 'ב');
  } finally { await t.close(); }
});

test('assembly: check-in sets the facts, the phone given at the door is kept beside the old one, and recompute approves for placement', async () => {
  const t = await admApp();
  try {
    await t.login('admin');
    await manual(t);
    const ok = await applicant(t, { firstName: 'אשר', lastName: 'דייטש', phone: '+972585550201', phones: ['+972585550201'] }, { decision: 'accepted' });
    const cond = await applicant(t, { firstName: 'ברוך', lastName: 'הלפרין', phone: '+19295550202', phones: ['+19295550202'] },
      { decision: 'conditional', conditions: JSON.stringify([{ id: 'c1', kind: 'deposit', text: 'משכון', blocks: 'placement', status: 'open' }]) });
    const early = await applicant(t, { firstName: 'גד', lastName: 'וולף' }, { decision: 'accepted', arrived_at: '2026-11-01T10:00:00Z', arrived_by: 'u-manager' });
    const open = await applicant(t, { firstName: 'דן', lastName: 'זילברשטיין' });

    assert.equal((await t.call('POST', '/api/admissions/assembly/checkin', {})).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/assembly/checkin', { id: 'ap-none' })).status, 404);
    assert.equal((await t.call('POST', '/api/admissions/assembly/checkin', { id: ok.id, phone: '12345' })).status, 400);
    assert.equal((await loadApplicant(t.db, ok.id)).assemblyAt, null, 'a bad phone changes nothing');

    // accepted, nothing blocks: attending the assembly leads to "approved for placement"
    let r = await t.call('POST', '/api/admissions/assembly/checkin', { id: ok.id, phone: '(929) 555-0142', arrived: true });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.first, r.body.approved, r.body.phoneDiffers, r.body.applicant.stage], [true, true, true, 'approved']);
    let a = await loadApplicant(t.db, ok.id);
    assert.ok(a.arrivedAt && a.assemblyAt && a.approvedAt);
    assert.deepEqual([a.arrivedBy, a.assemblyBy, a.approvedBy], ['u-admin', 'u-admin', 'auto']);
    assert.deepEqual([a.phone, a.assemblyPhone, a.phones], ['+972585550201', '+19295550142', ['+972585550201', '+19295550142']], 'the phone on file stays, the new one is added');
    const ev = await kinds(t, ok.id);
    assert.ok(['arrived', 'assembly', 'placement.approved'].every(k => ev.some(e => e.kind === k)));
    assert.equal(ev.find(e => e.kind === 'assembly').data.phoneDiffers, true);
    // again with the same details: nothing changes; the same number written differently is the same number
    r = await t.call('POST', '/api/admissions/assembly/checkin', { id: ok.id, phone: '+1 929 555 0142' });
    assert.equal(r.body.unchanged, true);
    assert.equal((await kinds(t, ok.id)).filter(e => e.kind === 'assembly').length, 1);

    // accepted on a condition that blocks: attended, not approved, and the answer says why
    r = await t.call('POST', '/api/admissions/assembly/checkin', { id: cond.id });
    assert.deepEqual([r.body.approved, r.body.applicant.stage, r.body.phoneDiffers], [false, 'assembly', false]);
    assert.ok(r.body.blockers[0].includes('משכון'));
    assert.equal((await loadApplicant(t.db, cond.id)).assemblyPhone, null);
    // not accepted yet: the fact is recorded, the approval waits for the decision
    r = await t.call('POST', '/api/admissions/assembly/checkin', { id: open.id, phone: '058-555-0204' });
    assert.deepEqual([r.body.approved, r.body.applicant.accepted], [false, false]);
    a = await loadApplicant(t.db, open.id);
    assert.deepEqual([a.phone, a.assemblyPhone, !!a.assemblyAt, a.approvedAt], ['+972585550204', '+972585550204', true, null], 'an empty phone on file is filled');

    // the list for the door, with counters
    let list = await t.call('GET', '/api/admissions/assembly/list');
    assert.deepEqual(list.body.counters, { accepted: 3, arrived: 3, attended: 2, scanned: 0, approved: 1, waiting: 1, blocked: 1, noScan: 2, others: 1 });
    assert.equal(list.body.rows.length, 4);
    assert.deepEqual((await t.call('GET', `/api/admissions/assembly/list?q=${encodeURIComponent('וולף')}`)).body.rows.map(x => x.id), [early.id]);
    assert.deepEqual((await t.call('GET', `/api/admissions/assembly/list?q=${ok.no}`)).body.rows.map(x => x.id), [ok.id]);
    assert.equal((await t.call('GET', '/api/admissions/assembly/list?season=bad%20one')).status, 400);

    // undo: the attendance, the arrival that the check-in itself set, the phone it added, and with them the approval
    r = await t.call('POST', '/api/admissions/assembly/checkin', { id: ok.id, undo: true });
    assert.deepEqual([r.body.undone, r.body.applicant.stage], [true, 'accepted']);
    a = await loadApplicant(t.db, ok.id);
    assert.deepEqual([a.assemblyAt, a.arrivedAt, a.approvedAt, a.assemblyPhone, a.phones], [null, null, null, null, ['+972585550201']]);
    assert.ok((await kinds(t, ok.id)).some(e => e.kind === 'placement.revoked'));
    // whoever arrived before the assembly stays "arrived" after an undo
    await t.call('POST', '/api/admissions/assembly/checkin', { id: early.id });
    assert.equal((await loadApplicant(t.db, early.id)).stage, 'approved');
    await t.call('POST', '/api/admissions/assembly/checkin', { id: early.id, undo: true });
    a = await loadApplicant(t.db, early.id);
    assert.deepEqual([!!a.arrivedAt, a.arrivedBy, a.assemblyAt, a.stage], [true, 'u-manager', null, 'arrived']);
    assert.equal((await t.call('POST', '/api/admissions/assembly/checkin', { id: early.id, undo: true })).body.undone, false);
  } finally { await t.close(); }
});

test('scanned introduction forms: the type by content, the size, matching by number and by name, the tray, manual assignment', async () => {
  const t = await admApp();
  try {
    await t.login('admin');
    await manual(t);
    const one = await applicant(t, { firstName: 'הלל', lastName: 'חדד' }, { decision: 'accepted', assembly_at: '2026-11-10T15:00:00Z', arrived_at: '2026-11-10T15:00:00Z' });
    const two = await applicant(t, { firstName: 'יוסף יצחק', lastName: 'טייכמן' }, { decision: 'accepted' });
    const twinA = await applicant(t, { firstName: 'זלמן', lastName: 'כץ' }, { decision: 'accepted' });
    const twinB = await applicant(t, { firstName: 'זלמן', lastName: 'כץ' }, { decision: 'accepted' });
    assert.ok((await loadApplicant(t.db, one.id)).missing.includes('intro'));
    const png = demoScan(1), pdf = demoPdf();

    assert.equal((await t.call('POST', '/api/admissions/assembly/scans', {})).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/assembly/scans', { files: Array.from({ length: 41 }, () => ({ filename: 'a.png', dataUrl: dataUrl(png, 'image/png') })) })).status, 400);
    let r = await t.call('POST', '/api/admissions/assembly/scans', { files: [
      { filename: `${one.no} סריקה.png`, dataUrl: dataUrl(png, 'application/pdf') },                       // the number at the start; the browser lied about the type
      { filename: 'טופס היכרות טייכמן יוסף יצחק.pdf', dataUrl: dataUrl(pdf, 'application/pdf') },              // the name inside the file name
      { filename: 'IMG_0042.png', dataUrl: dataUrl(png, 'image/png') },                                     // nobody
      { filename: 'כץ זלמן.png', dataUrl: dataUrl(png, 'image/png') },                                        // two applicants with this name
      { filename: 'virus.pdf', dataUrl: dataUrl(Buffer.from('<html><script>alert(1)</script></html>'), 'application/pdf') },
      { filename: 'empty.png', dataUrl: 'data:image/png;base64,' },
    ] });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.saved, r.body.matched, r.body.unassigned], [4, 2, 2]);
    const [byNo, byName, nobody, twins, bad, empty] = r.body.results;
    assert.deepEqual([byNo.applicantId, byNo.matched, byNo.mime], [one.id, 'number', 'image/png'], 'the type comes from the content');
    assert.deepEqual([byName.applicantId, byName.matched, byName.mime], [two.id, 'name', 'application/pdf']);
    assert.deepEqual([nobody.applicantId, nobody.reason], [null, 'none']);
    assert.deepEqual([twins.applicantId, twins.reason, twins.candidates.map(c => c.id).sort()], [null, 'ambiguous', [twinA.id, twinB.id].sort()]);
    assert.ok(!bad.ok && /אפשר להעלות/.test(bad.error) && !empty.ok);
    let a = await loadApplicant(t.db, one.id);
    assert.equal(a.introFile, byNo.fileId);
    assert.equal(a.missing.includes('intro'), false);
    assert.ok((await kinds(t, one.id)).some(e => e.kind === 'intro.scanned' && e.data.by === 'number'));
    assert.deepEqual(r.body.tray.map(f => f.filename), ['IMG_0042.png', 'כץ זלמן.png']);

    // too big: refused, nothing stored
    const before = (await t.db.query('SELECT count(*)::int AS n FROM adm_files')).rows[0].n;
    const huge = Buffer.concat([png, Buffer.alloc(FILE_LIMITS.intro)]);
    r = await t.call('POST', '/api/admissions/assembly/scans', { files: [{ applicantId: two.id, filename: 'big.png', dataUrl: dataUrl(huge, 'image/png') }] });
    assert.ok(!r.body.results[0].ok && /גדול מדי/.test(r.body.results[0].error));
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_files')).rows[0].n, before);
    // a named applicant wins over the file name; an unknown applicant is an error for that file only
    r = await t.call('POST', '/api/admissions/assembly/scans', { files: [{ applicantId: twinA.id, filename: `${one.no}.png`, dataUrl: dataUrl(png, 'image/png') }, { applicantId: 'ap-none', filename: 'x.png', dataUrl: dataUrl(png, 'image/png') }] });
    assert.deepEqual([r.body.results[0].applicantId, r.body.results[0].matched, r.body.results[1].ok], [twinA.id, 'given', false]);

    // the tray: view, assign by hand, give back, delete
    const view = await t.call('GET', `/api/admissions/assembly/scan?id=${twins.fileId}`);
    assert.deepEqual([view.status, view.type, Buffer.compare(view.body, png)], [200, 'image/png', 0]);
    assert.equal((await t.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'admissions.intro.view' AND entity_id = $1`, [twins.fileId])).rows[0].n, 1);
    assert.equal((await t.call('GET', '/api/admissions/assembly/scan')).status, 400);
    assert.equal((await t.call('GET', '/api/admissions/assembly/scan?id=f-nothing')).status, 404);
    r = await t.call('POST', '/api/admissions/assembly/assign', { fileId: twins.fileId, applicantId: twinB.id });
    assert.deepEqual([r.status, r.body.applicant.introFile, r.body.tray.map(f => f.id)], [200, twins.fileId, [nobody.fileId]]);
    assert.equal((await t.call('POST', '/api/admissions/assembly/scan/remove', { fileId: twins.fileId })).status, 409, 'an assigned scan is not deleted');
    // moving a wrongly matched scan to another applicant clears the first one
    r = await t.call('POST', '/api/admissions/assembly/assign', { fileId: twins.fileId, applicantId: twinA.id });
    assert.equal((await loadApplicant(t.db, twinB.id)).introFile, null);
    assert.equal((await loadApplicant(t.db, twinA.id)).introFile, twins.fileId);
    r = await t.call('POST', '/api/admissions/assembly/assign', { fileId: twins.fileId, applicantId: null });
    assert.equal((await loadApplicant(t.db, twinA.id)).introFile, null);
    assert.equal(r.body.tray.length, 2);
    assert.equal((await t.call('POST', '/api/admissions/assembly/assign', { fileId: 'f-nothing', applicantId: twinA.id })).status, 404);
    assert.equal((await t.call('POST', '/api/admissions/assembly/assign', { fileId: twins.fileId, applicantId: 'ap-none' })).status, 404);
    r = await t.call('POST', '/api/admissions/assembly/scan/remove', { fileId: nobody.fileId });
    assert.deepEqual([r.status, r.body.tray.map(f => f.id)], [200, [twins.fileId]]);
    assert.equal((await t.call('GET', '/api/admissions/assembly/list')).body.tray.length, 1);

    // the matching itself
    const list = [{ id: 'a', no: 1042, firstName: 'מנחם מענדל', lastName: 'לנדא' }, { id: 'b', no: 1043, firstName: 'שלום', lastName: 'מרגליות' }];
    assert.equal(matchScanName('1042.pdf', list).applicant.id, 'a');
    assert.equal(matchScanName('מס׳ 1043 - טופס.jpg', list).applicant.id, 'b');
    assert.equal(matchScanName('scan_20261042.pdf', list).applicant, undefined, 'a number in the middle of the name is not an applicant number');
    assert.equal(matchScanName('מרגליות_שלום_היכרות.pdf', list).applicant.id, 'b');
    assert.equal(matchScanName('לנדא מענדל.jpg', list).applicant?.id, 'a', 'a close spelling, one clear candidate');
    assert.equal(matchScanName('טופס.pdf', list).reason, 'none');
  } finally { await t.close(); }
});

test('hand-over: one student with the right fields, the scanned form in his documents, duplicates block, a second hand-over does nothing', async () => {
  const t = await admApp();
  try {
    await t.login('admin'); await t.login('manager'); await t.login('registrar'); await t.mashgiach();
    await manual(t);
    const count = async () => (await t.db.query('SELECT count(*)::int AS n FROM students')).rows[0].n;
    const start = await count();
    // an applicant from Israel who got an American number at the assembly
    const a = await applicant(t, { firstName: 'מנחם מענדל', lastName: 'נחשון', nickname: 'מענדי', birthDate: '2007-03-04', phone: '+972585550301', email: 'talmid301@example.test',
      fatherName: 'יעקב', motherName: 'רבקה', fatherPhone: '+972525550301', motherPhone: '+972545550301', fatherEmail: 'abba301@example.test', city: 'צפת', country: 'ישראל', yeshiva: 'צפת' },
    { decision: 'accepted', yeshiva_id: 'y0' });
    const photo = await saveFile(t.db, { kind: 'photo', applicantId: a.id, filename: 'p.png', mime: 'image/png', bytes: demoScan(3) });
    await t.db.query('UPDATE adm_applicants SET photo_file = $2 WHERE id = $1', [a.id, photo.id]);
    await t.call('POST', '/api/admissions/assembly/checkin', { id: a.id, phone: '929-555-0301' });
    const scan = (await t.call('POST', '/api/admissions/assembly/scans', { files: [{ applicantId: a.id, filename: 'intro.pdf', dataUrl: dataUrl(demoPdf(), 'application/pdf') }] })).body.results[0];
    assert.equal(await count(), start, 'nothing was created yet (the setting is "manual")');

    // who may: full management and "adding students"
    for (const who of ['registrar', 'mashgiach']) assert.equal((await t.call('POST', '/api/admissions/handover', { ids: [a.id] }, who)).status, 403, who);
    await grant(t, 'u-manager', 'students.create', false);
    assert.equal((await t.call('POST', '/api/admissions/handover', { ids: [a.id] }, 'manager')).status, 403, 'a manager who may not add students');
    await grant(t, 'u-manager', 'students.create', true);
    for (const body of [{}, { ids: [] }, { ids: [a.id], status: 'left' }, { ids: [a.id], enrolledOn: '2026-13-01' }, { ids: [a.id], groupId: 'no-such-group' }, { ids: [a.id], kvutzaYear: 'תש״ך' }, { ids: [a.id, 'x'], linkTo: 's001' }]) {
      assert.equal((await t.call('POST', '/api/admissions/handover', body)).status, 400, JSON.stringify(body));
    }
    assert.equal(await count(), start);

    let r = await t.call('POST', '/api/admissions/handover', { ids: [a.id], groupId: 'friedman' }, 'manager');
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.created, r.body.results[0].ok, r.body.results[0].introCopied], [1, true, true]);
    const sid = r.body.results[0].studentId;
    assert.equal(await count(), start + 1);
    const s = (await t.db.query('SELECT *, birth_date::text AS birth, enrolled_on::text AS enrolled FROM students WHERE id = $1', [sid])).rows[0];
    assert.deepEqual([s.last_name, s.first_name, s.first_name_full, s.nickname, s.birth], ['נחשון', 'מ"מ', 'מנחם מענדל', 'מענדי', '2007-03-04']);
    assert.deepEqual([s.phone, s.phone_alt, s.email], ['+19295550301', '+972585550301', 'talmid301@example.test'], 'the American number is the phone, the other one is the second phone');
    assert.deepEqual([s.yeshiva_id, s.kvutza_year, s.group_id, s.source, s.created_by], ['y0', 'תשפ״ח', 'friedman', 'manual', 'u-manager']);
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(s.enrolled) && s.student_no);
    assert.equal((await t.db.query('SELECT status FROM student_status_periods WHERE student_id = $1', [sid])).rows[0].status, 'trial');
    const fam = (await t.db.query('SELECT f.* FROM families f JOIN student_families sf ON sf.family_id = f.id WHERE sf.student_id = $1', [sid])).rows[0];
    assert.deepEqual([fam.father_name, fam.mother_name, fam.father_phone, fam.mother_phone, fam.father_email, fam.city, fam.country],
      ['יעקב', 'רבקה', '+972525550301', '+972545550301', 'abba301@example.test', 'צפת', 'ישראל']);
    const ph = (await t.db.query('SELECT mime, bytes FROM student_photos WHERE student_id = $1', [sid])).rows[0];
    assert.deepEqual([ph.mime, Buffer.compare(Buffer.from(ph.bytes), demoScan(3))], ['image/png', 0]);
    // the scanned introduction form sits in the student's documents, in its category, internal (encrypted)
    const docs = (await t.call('GET', `/api/documents?studentId=${sid}`)).body.documents;
    assert.deepEqual(docs.map(d => [d.title, d.category, d.visibility, d.mime]), [['טופס היכרות (תקנון)', 'טופס היכרות (תקנון)', 'internal', 'application/pdf']]);
    const doc = (await t.db.query('SELECT bytes_plain, bytes_enc FROM documents WHERE id = $1', [docs[0].id])).rows[0];
    assert.equal(doc.bytes_plain, null);
    assert.equal(Buffer.compare(cipher.decryptBytes(Buffer.from(doc.bytes_enc)), demoPdf()), 0);
    const file = await t.call('GET', `/api/document?id=${docs[0].id}`);
    assert.deepEqual([file.status, file.type], [200, 'application/pdf']);
    // links both ways
    let saved = await loadApplicant(t.db, a.id);
    assert.deepEqual([saved.studentId, saved.handedBy, !!saved.handedAt, saved.details.flow.introDocs[scan.fileId]], [sid, 'u-manager', true, docs[0].id]);
    assert.ok((await kinds(t, a.id)).some(e => e.kind === 'handover' && e.data.studentId === sid));
    const by = await t.call('GET', `/api/admissions/by-student?id=${sid}`);
    assert.deepEqual([by.status, by.body.applicant.id, by.body.applicant.no, by.body.applicant.stage, by.body.applicant.hasIntro], [200, a.id, a.no, 'approved', true]);
    assert.deepEqual((await t.call('GET', '/api/admissions/by-student?id=s005')).body, { applicant: null });
    assert.equal((await t.call('GET', '/api/admissions/by-student')).status, 400);
    assert.equal((await t.call('GET', '/api/admissions/by-student?id=st-nothing')).status, 404);
    for (const who of ['registrar', 'mashgiach']) assert.equal((await t.call('GET', `/api/admissions/by-student?id=${sid}`, null, who)).status, 403, who);
    const card = (await t.call('GET', `/api/admissions/flow/card?id=${a.id}`)).body;
    assert.deepEqual([card.handover.student.id, card.handover.introCopied, card.assembly.phoneDiffers, card.assembly.intro.id, card.can.handover], [sid, true, true, scan.fileId, true]);

    // a second hand-over of the same applicant does nothing
    r = await t.call('POST', '/api/admissions/handover', { ids: [a.id], force: true });
    assert.deepEqual([r.body.created, r.body.already, r.body.results[0].studentId], [0, 1, sid]);
    assert.equal(await count(), start + 1);
    // a scan that arrives after the hand-over also reaches the student's documents; the same file is never copied twice
    await t.call('POST', '/api/admissions/assembly/scans', { files: [{ applicantId: a.id, filename: 'intro2.png', dataUrl: dataUrl(demoScan(4), 'image/png') }] });
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM documents WHERE student_id = $1', [sid])).rows[0].n, 2);

    // only an Israeli phone, no known yeshiva: no "phone", no yeshiva id
    const b = await applicant(t, { firstName: 'נתן', lastName: 'סגל', phone: '+972585550302', yeshiva: 'ישיבה שאינה ברשימה' }, { decision: 'conditional' });
    r = await t.call('POST', '/api/admissions/handover', { ids: [b.id], status: 'active', enrolledOn: '2026-11-22' });
    const sb = (await t.db.query('SELECT *, enrolled_on::text AS enrolled FROM students WHERE id = $1', [r.body.results[0].studentId])).rows[0];
    assert.deepEqual([sb.phone, sb.phone_alt, sb.yeshiva_id, sb.group_id, sb.enrolled, sb.first_name], [null, '+972585550302', null, null, '2026-11-22', 'נתן']);
    assert.equal((await t.db.query('SELECT status FROM student_status_periods WHERE student_id = $1', [sb.id])).rows[0].status, 'active');
    // not accepted: not handed over
    const open = await applicant(t, { firstName: 'עזרא', lastName: 'עמר' });
    r = await t.call('POST', '/api/admissions/handover', { ids: [open.id, 'ap-none'] });
    assert.deepEqual(r.body.results.map(x => x.ok), [false, false]);
    assert.ok(r.body.results[0].error.includes('שהתקבל'));

    // likely duplicates block unless forced: the same name without a birth date to compare, the same phone, the same birth date with a similar name
    const now = await count();
    await t.db.query(`UPDATE students SET birth_date = '2008-02-03' WHERE id = 's003'`);
    const s1 = (await t.db.query(`SELECT last_name, first_name, phone FROM students WHERE id = 's001'`)).rows[0];
    const s2 = (await t.db.query(`SELECT phone FROM students WHERE id = 's002'`)).rows[0];
    const s3 = (await t.db.query(`SELECT last_name FROM students WHERE id = 's003'`)).rows[0];
    const sameName = await applicant(t, { firstName: s1.first_name, lastName: s1.last_name }, { decision: 'accepted' });
    const samePhone = await applicant(t, { firstName: 'צבי', lastName: 'פלדמן', phone: `+1${s2.phone}`.replace('+1+1', '+1') }, { decision: 'accepted' });
    const sameBirth = await applicant(t, { firstName: 'מענדל', lastName: s3.last_name, birthDate: '2008-02-03' }, { decision: 'accepted' });
    const brother = await applicant(t, { firstName: 'קלמן', lastName: s1.last_name, birthDate: '2009-01-01', fatherPhone: '+17185551000', phones: ['+17185551000'] }, { decision: 'accepted' });
    r = await t.call('POST', '/api/admissions/handover', { ids: [sameName.id, samePhone.id, sameBirth.id, brother.id] });
    assert.deepEqual(r.body.results.map(x => [x.ok, x.duplicateOf?.id ?? null, x.duplicateOf?.reason ?? null]),
      [[false, 's001', 'name'], [false, 's002', 'phone'], [false, 's003', 'birth-name'], [true, null, null]]);
    assert.deepEqual([r.body.created, r.body.duplicates], [1, 3]);
    assert.equal(await count(), now + 1, 'only the brother (shared parents\' phone, another name and birth date) was created');
    assert.equal((await loadApplicant(t.db, sameName.id)).studentId, null);
    // "it is the same student": the file is linked to the existing student, nothing is created
    r = await t.call('POST', '/api/admissions/handover', { ids: [sameName.id], linkTo: 's001' });
    assert.deepEqual([r.body.linked, r.body.results[0].studentId], [1, 's001']);
    assert.equal((await loadApplicant(t.db, sameName.id)).studentId, 's001');
    assert.equal((await t.call('POST', '/api/admissions/handover', { ids: [samePhone.id], linkTo: 's001' })).body.results[0].ok, false, 'a student is linked to one admission file');
    assert.equal((await t.call('POST', '/api/admissions/handover', { ids: [samePhone.id], linkTo: 'st-nothing' })).body.results[0].ok, false);
    // "another student": forced
    r = await t.call('POST', '/api/admissions/handover', { ids: [samePhone.id, sameBirth.id], force: true });
    assert.deepEqual([r.body.created, r.body.results.every(x => x.ok)], [2, true]);
    assert.equal(await count(), now + 3);

    // the duplicate rule itself: brothers share their parents' contacts and are not one person
    const students = [{ id: 'x1', last_name: 'צוקרמן', first_name: 'שלום', birth_date: '2007-01-01', phone: '+19295550900', email: 'home@example.test' }];
    assert.deepEqual(findDuplicates({ lastName: 'צוקרמן', firstName: 'דוד', birthDate: '2008-05-05', phone: '+19295550900', email: 'home@example.test' }, students), []);
    assert.equal(findDuplicates({ lastName: 'צוקרמן', firstName: 'שלום', birthDate: '2007-01-02', phone: '9295550900' }, students)[0].reason, 'phone', 'the same name and phone, a typo in the birth date');
    assert.deepEqual(findDuplicates({ lastName: 'צוקרמן', firstName: 'שלום', birthDate: '2008-05-05' }, students), [], 'namesakes born on different days');
    assert.equal(findDuplicates({ lastName: 'צוקרמן', firstName: 'שלום' }, students)[0].reason, 'name');
  } finally { await t.close(); }
});

test('automatic hand-over by the setting, only when the duplicate check is clean', async () => {
  const t = await admApp();
  try {
    await t.login('admin');
    const count = async () => (await t.db.query('SELECT count(*)::int AS n FROM students')).rows[0].n;
    const start = await count();
    // the default: when an accepted applicant arrives
    const a = await applicant(t, { firstName: 'קלונימוס', lastName: 'קרליבך', birthDate: '2007-07-07', phone: '+19295550401' }, { decision: 'accepted' });
    const waiting = await applicant(t, { firstName: 'ראובן', lastName: 'רבינוביץ' });
    await t.call('POST', '/api/admissions/assembly/checkin', { id: waiting.id });
    assert.equal(await count(), start, 'whoever was not accepted is not opened as a student');
    await t.call('POST', '/api/admissions/assembly/checkin', { id: a.id });
    let saved = await loadApplicant(t.db, a.id);
    assert.equal(await count(), start + 1);
    assert.deepEqual([!!saved.studentId, saved.handedBy], [true, 'auto']);
    const s = (await t.db.query('SELECT phone, created_by, kvutza_year FROM students WHERE id = $1', [saved.studentId])).rows[0];
    assert.deepEqual([s.phone, s.created_by, s.kvutza_year], ['+19295550401', 'system', 'תשפ״ח']);
    assert.equal((await t.db.query('SELECT status FROM student_status_periods WHERE student_id = $1', [saved.studentId])).rows[0].status, 'trial');
    assert.ok((await kinds(t, a.id)).some(e => e.kind === 'handover' && e.data.auto === true));
    await t.call('POST', '/api/admissions/assembly/scans', { files: [{ applicantId: a.id, filename: 'x.png', dataUrl: dataUrl(demoScan(1), 'image/png') }] });
    assert.equal(await count(), start + 1, 'later events never create a second student');
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM documents WHERE student_id = $1', [saved.studentId])).rows[0].n, 1);

    // a likely duplicate: nothing is created, the file waits and says why (once)
    const s1 = (await t.db.query(`SELECT last_name, first_name FROM students WHERE id = 's001'`)).rows[0];
    const dup = await applicant(t, { firstName: s1.first_name, lastName: s1.last_name }, { decision: 'accepted' });
    await t.call('POST', '/api/admissions/assembly/checkin', { id: dup.id });
    await t.call('POST', '/api/admissions/assembly/scans', { files: [{ applicantId: dup.id, filename: 'y.png', dataUrl: dataUrl(demoScan(2), 'image/png') }] });
    saved = await loadApplicant(t.db, dup.id);
    assert.equal(await count(), start + 1);
    assert.deepEqual([saved.studentId, saved.handedAt, saved.details.flow.blocked.studentId, saved.stage], [null, null, 's001', 'approved']);
    assert.equal((await kinds(t, dup.id)).filter(e => e.kind === 'handover.blocked').length, 1);
    assert.equal((await t.call('GET', `/api/admissions/flow/card?id=${dup.id}`)).body.handover.blocked.studentId, 's001');

    // "approved for placement": not on arrival, only once nothing blocks
    await t.call('POST', '/api/admissions/settings', { settings: { handover: 'approved' } });
    const cond = [{ id: 'c1', kind: 'terms', text: 'חתימה על תנאים', blocks: 'placement', status: 'open' }];
    const c = await applicant(t, { firstName: 'שמעיה', lastName: 'שטרן', birthDate: '2007-08-08' }, { decision: 'conditional', conditions: JSON.stringify(cond) });
    await t.call('POST', '/api/admissions/assembly/checkin', { id: c.id });
    assert.equal(await count(), start + 1);
    await t.db.query('UPDATE adm_applicants SET conditions = $2 WHERE id = $1', [c.id, JSON.stringify([{ ...cond[0], status: 'done' }])]);
    await t.call('POST', '/api/admissions/assembly/scans', { files: [{ applicantId: c.id, filename: 'z.png', dataUrl: dataUrl(demoScan(5), 'image/png') }] });
    saved = await loadApplicant(t.db, c.id);
    assert.deepEqual([await count(), saved.stage, !!saved.studentId], [start + 2, 'approved', true]);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM documents WHERE student_id = $1', [saved.studentId])).rows[0].n, 1, 'the scan that completed the file went with him');

    // "manual": nothing by itself
    await manual(t);
    const m = await applicant(t, { firstName: 'תנחום', lastName: 'תורג׳מן', birthDate: '2007-09-09' }, { decision: 'accepted' });
    await t.call('POST', '/api/admissions/assembly/checkin', { id: m.id });
    assert.deepEqual([await count(), (await loadApplicant(t.db, m.id)).stage], [start + 2, 'approved']);
  } finally { await t.close(); }
});
