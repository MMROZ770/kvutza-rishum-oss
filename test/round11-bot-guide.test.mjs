// The staff channel's instructions are an editable guide (staff.guide): the default is composed from the general rules and the
// packages' rules; sections follow the topic switches; an edited guide replaces it; the fixed core in code is always there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupBot, endTurn, ADMIN_PHONE } from './bot-setup.mjs';
import { defaultStaffGuide, staffGuideText } from '../src/staff-guide.mjs';
import { STAFF_RULES } from '../src/bot-staff.mjs';

test('staff guide: composed default, topic sections, nested headings stay with their section', () => {
  const g = defaultStaffGuide();
  for (const part of ['# התחום', '# נוכחות {students}', 'attendance_day', 'source=verbatim', 'propose_student_phones', 'propose_bot_channel']) assert.ok(g.includes(part), part);
  assert.ok(!STAFF_RULES.includes('נגלה א = נגלה בוקר'), 'behaviour rules left the code');
  assert.match(STAFF_RULES, /לעולם אל תכתוב שבוצע/);
  const off = staffGuideText('', { messages: false, groups: false, phones: false, admin: false, students: true, approvals: true });
  assert.ok(!off.includes('source=verbatim') && !off.includes('## הנוסח'), 'the messages section and its sub-headings are dropped');
  assert.ok(!off.includes('propose_student_phones') && !off.includes('propose_bot_channel'));
  assert.ok(off.includes('attendance_day') && off.includes('# נוכחות'));
  assert.ok(!/\{[a-z|]+\}/.test(off), 'markers are not sent');
  const one = staffGuideText('', { messages: false, groups: true });
  assert.ok(one.includes('source=verbatim'), 'either topic of {messages|groups} keeps the section');
});

test('staff guide: the model gets the guide; an edited guide replaces it; saving the default stores it empty', async () => {
  const t = await setupBot();
  try {
    await t.config({ testPhones: [ADMIN_PHONE], staff: { enabled: true, shabbat: 'answer', quiet: { enabled: false } } });
    t.out.staff = [endTurn('בסדר.')];
    await t.sms(ADMIN_PHONE, 'מה נשמע בישיבה?');
    let system = t.calls.at(-1).system;
    assert.match(system, /# ההנחיות של הישיבה לערוץ הרבנים/);
    assert.match(system, /נגלה א = נגלה בוקר/);
    assert.match(system, /כללים קבועים/);
    // an edited guide replaces the default; the core stays
    await t.config({ staff: { guide: '# כלל מיוחד\n- לענות תמיד בקצרה מאוד.' } });
    t.out.staff = [endTurn('בסדר.')];
    await t.sms(ADMIN_PHONE, 'ומה עוד?');
    system = t.calls.at(-1).system;
    assert.match(system, /לענות תמיד בקצרה מאוד/);
    assert.ok(!system.includes('נגלה א = נגלה בוקר'));
    assert.match(system, /כללים קבועים/);
    // saving the default text as is keeps it empty (later improvements reach it)
    const r = await t.call('POST', '/api/bot/config', { patch: { staff: { guide: defaultStaffGuide() } } });
    assert.equal(r.body.config.staff.guide, '');
    const cfg = (await t.call('GET', '/api/bot/config')).body;
    assert.equal(cfg.options.staffGuideDefault, defaultStaffGuide());
  } finally { await t.close(); }
});
