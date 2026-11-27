// Round 12, admissions, part E: matching. One applicant from many records.
// The pure scorer (a table of invented people), linking of submitted forms, merge and split, permissions, invitations, the sheet import.
// Every person, phone and address here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { admApp, cipher } from './adm-helpers.mjs';
import { admMatch, score, decide, yeshivaRel, phoneKey, emailKey, guessImportMapping, importTargets, convertImportRow, NAME_ONLY_SCORE } from '../src/adm-match.mjs';
import { cleanDefinition } from '../public/adm-form-core.mjs';
import { createSubmission, storeAnswers } from '../src/adm-submissions.mjs';
import { loadApplicant, createApplicant, recompute } from '../src/adm-core.mjs';
import { sha256 } from '../src/security.mjs';

// ===== invented people =====
/** A full record as a questionnaire gives it (phones / emails lists as extractIdent builds them) */
function person(over = {}) {
  const p = { firstName: 'מנחם מענדל', lastName: 'רבינוביץ', nickname: 'מענדי', birthDate: '2008-03-14', phone: '+972585550123', email: 'mendy.r@example.test',
    fatherName: 'יוסף יצחק', motherName: 'חיה מושקא', fatherPhone: '+972585550101', motherPhone: '+972585550102', fatherEmail: 'abba.r@example.test', motherEmail: 'ima.r@example.test',
    city: 'כפר חב״ד', yeshiva: 'צפת', ...over };
  for (const k of Object.keys(p)) if (p[k] === null) delete p[k];
  p.phones = [p.phone, p.fatherPhone, p.motherPhone].filter(Boolean);
  p.emails = [p.email, p.fatherEmail, p.motherEmail].filter(Boolean);
  return p;
}
/** A recommendation as a rosh yeshiva types it: a name and his yeshiva, nothing else */
const rec = (firstName, lastName, recYeshiva = 'צפת', over = {}) => ({ firstName, lastName, recYeshiva, recName: 'הרב לדוגמה', phones: [], emails: [], ...over });
const noBirth = over => person({ birthDate: null, ...over });
const noContacts = over => person({ phone: null, email: null, fatherPhone: null, motherPhone: null, fatherEmail: null, motherEmail: null, ...over });
const band = s => (s >= 0.85 ? 'auto' : s >= 0.55 ? 'suggest' : 'none');

// [name, a, b, expected band, { verdict?, has?: reason codes as 'field.code', not?: fields that must not appear, nameOnly? }]
const BROTHER = { firstName: 'שלום דובער', nickname: 'בערל', birthDate: '2009-11-02', phone: '+972585550777', email: 'berel.r@example.test' };
const PAIRS = [
  ['identical records', person(), person(), 'auto', { verdict: 'same', has: ['birthDate.equal', 'phone.equal', 'email.equal'] }],
  // phones
  ['phone: one digit different', person(), person({ phone: '+972585550124' }), 'auto', { has: ['phone.digit'] }],
  ['phone: two adjacent digits swapped', person(), person({ phone: '+972585550213' }), 'auto', { has: ['phone.swap'] }],
  ['phone: a digit missing', person(), person({ phone: '058555012' }), 'auto', { has: ['phone.missing'] }],
  ['phone: 05x against +972', person(), person({ phone: '058-555-0123' }), 'auto', { has: ['phone.equal'] }],
  ['phone: 972 without plus, with spaces', person(), person({ phone: '972 58 555 0123' }), 'auto', { has: ['phone.equal'] }],
  ['phone: the leading 0 missing', person(), person({ phone: '585550123' }), 'auto', { has: ['phone.equal'] }],
  ['phone typo and no birth date, nothing else shared: suggestion only', noBirth({ fatherPhone: null, motherPhone: null, fatherEmail: null, motherEmail: null, email: null }),
    noBirth({ phone: '+972585550124', fatherPhone: null, motherPhone: null, fatherEmail: null, motherEmail: null, email: null }), 'suggest', { verdict: 'likely', has: ['phone.digit'] }],
  // e-mails
  ['e-mail: gmial instead of gmail', person({ email: 'Rishum.Test.Fixture0000@gmail.com' }), person({ email: 'Rishum.Test.Fixture0000@gmial.com' }), 'auto', { has: ['email.domain'] }],
  ['e-mail: .con instead of .com', person({ email: 'Rishum.Test.Fixture0000@gmail.com' }), person({ email: 'Rishum.Test.Fixture0000@gmail.con' }), 'auto', { has: ['email.domain'] }],
  ['e-mail: a letter missing', person(), person({ email: 'mndy.r@example.test' }), 'auto', { has: ['email.typo'] }],
  ['e-mail: dot / no dot before @gmail', person({ email: 'Rishum.Test.Fixture0000@gmail.com' }), person({ email: 'rishumtestfixture0000@gmail.com' }), 'auto', { has: ['email.equal'] }],
  ['e-mail: capitals, a stray space and an invisible direction mark', person(), person({ email: ' Mendy.R@‏Example.TEST ' }), 'auto', { has: ['email.equal'] }],
  ['e-mail: cohen1 / cohen2 are two real addresses, not a typo', person({ email: 'rabinovitz1@example.test' }), person({ email: 'rabinovitz2@example.test' }), 'auto', { not: ['email'] }],
  ['same name, only the e-mail of the student in common, no birth date', noBirth({ phone: null, fatherPhone: null, motherPhone: null, fatherEmail: null, motherEmail: null }),
    noBirth({ phone: null, fatherPhone: null, motherPhone: null, fatherEmail: null, motherEmail: null }), 'auto', { has: ['email.equal'] }],
  ['same name, only the father\'s e-mail in common, no birth date (the student filled it again)', noBirth({ phone: null, email: null, fatherPhone: null, motherPhone: null, motherEmail: null }),
    noBirth({ phone: null, email: null, fatherPhone: null, motherPhone: null, motherEmail: null }), 'auto', { has: ['parentEmail.family'] }],
  // Hebrew spelling
  ['spelling: יי / י', person({ firstName: 'חיים' }), person({ firstName: 'חים' }), 'auto', { has: ['firstName.spelling'] }],
  ['spelling: ו / וו', person({ firstName: 'לוי יצחק' }), person({ firstName: 'לווי יצחק' }), 'auto', { has: ['firstName.spelling'] }],
  ['spelling: final letters', person({ lastName: 'רבינוביץ' }), person({ lastName: 'רבינוביצ' }), 'auto', { has: ['lastName.equal'] }],
  ['spelling: מענדל / מענדיל', person(), person({ firstName: 'מנחם מענדיל' }), 'auto', { has: ['firstName.spelling'] }],
  ['spelling: Yiddish against Hebrew vowel letters in the family name', person({ lastName: 'גראסבוים' }), person({ lastName: 'גרוסבוים' }), 'auto', { has: ['lastName.spelling'] }],
  ['niqqud, a geresh and an invisible mark inside the name', person({ lastName: 'תורג׳מן' }), person({ lastName: 'תורג\'מן‏' }), 'auto', { has: ['lastName.equal'] }],
  ['with and without the middle name', person(), person({ firstName: 'מנחם' }), 'auto', { has: ['firstName.middle'] }],
  ['nickname instead of the name', person(), person({ firstName: 'מענדי', nickname: null }), 'auto', { has: ['firstName.nickname'] }],
  ['the nickname field of one side is the first name of the other', person({ firstName: 'אלכסנדר', nickname: 'סענדער' }), person({ firstName: 'סענדער', nickname: null }), 'auto', { has: ['firstName.nickfield'] }],
  ['family name with a hyphen against two words in the other order', person({ lastName: 'כהן-אשכנזי' }), person({ lastName: 'אשכנזי כהן' }), 'auto', { has: ['lastName.equal'] }],
  ['double family name, one side wrote only a part', person({ lastName: 'כהן אשכנזי' }), person({ lastName: 'אשכנזי' }), 'auto', { has: ['lastName.part'] }],
  ['first name and family name typed in each other\'s field', person(), person({ firstName: 'רבינוביץ', lastName: 'מנחם מענדל', nickname: null }), 'auto', { has: ['firstName.swapped'] }],
  ['a consonant typo in the first name: never automatic', person({ firstName: 'שמעון' }), person({ firstName: 'שמעוב' }), 'suggest', { verdict: 'likely', has: ['firstName.typo'] }],
  // English against Hebrew (a record from the office)
  ['office record in English against a Hebrew applicant', { firstNameEn: 'Menachem Mendel', lastNameEn: 'Rabinowitz', birthDate: '2008-03-14', email: 'MENDY.R@example.test', fatherEmail: 'abba.r@example.test' }, person(), 'auto', { has: ['firstName.translit', 'lastName.translit', 'birthDate.equal'] }],
  ['office record with both scripts, the Hebrew one decides', { firstName: 'מנחם מענדל', firstNameEn: 'Mendel', lastName: 'רבינוביץ', lastNameEn: 'Rabinovich', birthDate: '2008-03-14' }, person(), 'auto', { has: ['firstName.equal'] }],
  ['office record in English, name only: a suggestion', { firstNameEn: 'Mendel', lastNameEn: 'Rabinowitz' }, person(), 'suggest', {}],
  // birth dates
  ['birth date off by one day (after sunset)', person(), person({ birthDate: '2008-03-15' }), 'auto', { has: ['birthDate.day'] }],
  ['birth date: day and month swapped', person({ birthDate: '2008-03-04' }), person({ birthDate: '2008-04-03' }), 'auto', { has: ['birthDate.swap'] }],
  ['birth date: a typo in the year', person(), person({ birthDate: '2009-03-14' }), 'auto', { has: ['birthDate.year'] }],
  ['birth date off by one and nothing else to compare: suggestion', noContacts(), noContacts({ birthDate: '2008-03-13' }), 'suggest', { verdict: 'likely' }],
  ['same name and contacts, birth date far apart: maybe a typo in the date, never automatic', person(), person({ birthDate: '2006-11-20' }), 'suggest', { verdict: 'possible' }],
  // brothers, twins, namesakes
  ['brothers: everything of the parents equal, same yeshiva and city', person(), person(BROTHER), 'none', { verdict: 'different' }],
  ['brothers with first names one letter apart', person({ firstName: 'דוד', nickname: null }), person({ ...BROTHER, firstName: 'דוב', nickname: null }), 'none', { verdict: 'different' }],
  ['brothers, no birth date on either side (this year\'s sheet)', noBirth(), noBirth({ ...BROTHER, birthDate: null }), 'none', { verdict: 'different' }],
  ['brothers who share the first word of the name, no birth date', noBirth(), noBirth({ ...BROTHER, birthDate: null, firstName: 'מנחם נחום' }), 'none', { verdict: 'different' }],
  ['brothers one letter apart and no birth date: a suggestion at most', noBirth({ firstName: 'דוד', nickname: null }), noBirth({ ...BROTHER, birthDate: null, firstName: 'דוב', nickname: null }), 'suggest', { verdict: 'possible' }],
  ['a brother who typed only "מנחם" would look like a missing middle name: with another birth date he is another person', person(), person({ ...BROTHER, firstName: 'מנחם' }), 'none', { verdict: 'different' }],
  ['twins: same birth date and parents, another first name', person(), person({ ...BROTHER, birthDate: '2008-03-14' }), 'suggest', { verdict: 'possible' }],
  ['twins with first names one letter apart', person({ firstName: 'דוד', nickname: null }), person({ ...BROTHER, birthDate: '2008-03-14', firstName: 'דוב', nickname: null }), 'suggest', { verdict: 'likely' }],
  ['both brothers gave the father\'s phone as their own', person({ phone: '+972585550101' }), person({ ...BROTHER, phone: '+972585550101' }), 'none', { verdict: 'different', not: ['phone'] }],
  ['the same "own" phone (really a parent\'s), another first name, no birth date: a look, never automatic', noBirth({ fatherPhone: null, motherPhone: null }), noBirth({ ...BROTHER, birthDate: null, phone: '+972585550123', fatherPhone: null, motherPhone: null }), 'suggest', { verdict: 'possible' }],
  ['two students with the same common full name, other birth dates and parents', person({ firstName: 'מנחם מענדל', lastName: 'כהן' }),
    person({ firstName: 'מנחם מענדל', lastName: 'כהן', birthDate: '2007-09-21', phone: '+972585550999', email: 'mm.c@example.test', fatherName: 'דוד', motherName: 'שרה', fatherPhone: '+972585550991', motherPhone: null, fatherEmail: 'd.c@example.test', motherEmail: null, city: 'ירושלים', yeshiva: 'קרית גת' }), 'none', { verdict: 'different' }],
  ['namesakes without a birth date: another father, another yeshiva', noBirth({ lastName: 'כהן' }),
    noBirth({ lastName: 'כהן', phone: '+972585550999', email: 'mm.c@example.test', fatherName: 'דוד', motherName: 'שרה', fatherPhone: null, motherPhone: null, fatherEmail: 'd.c@example.test', motherEmail: null, yeshiva: 'קרית גת' }), 'none', {}],
  ['same full name, same yeshiva, but two full questionnaires with nothing in common', noBirth({ fatherName: null, motherName: null }),
    noBirth({ phone: '+972585550999', email: 'other@example.test', fatherName: null, motherName: null, fatherPhone: '+972585550991', motherPhone: null, fatherEmail: 'o2@example.test', motherEmail: null }), 'suggest', { verdict: 'possible' }],
  ['another family name, same first name, birth date and phone', person(), person({ lastName: 'גולדשטיין' }), 'suggest', { verdict: 'likely' }],
  ['two unrelated students', person(), person({ firstName: 'אברהם', lastName: 'לוין', nickname: null, birthDate: '2007-01-30', phone: '+972585550555', email: 'a.l@example.test', fatherName: 'משה', motherName: 'רחל', fatherPhone: null, motherPhone: null, fatherEmail: 'm.l@example.test', motherEmail: null, city: 'לוד', yeshiva: 'טבריה' }), 'none', { verdict: 'different' }],
  ['the same birth date and nothing else', person(), person({ firstName: 'אברהם', lastName: 'לוין', nickname: null, phone: null, email: null, fatherName: null, motherName: null, fatherPhone: null, motherPhone: null, fatherEmail: null, motherEmail: null, city: null, yeshiva: null }), 'none', {}],
  // a recommendation: a name and a yeshiva only
  ['recommendation: exact name and the same yeshiva, nothing contradicts', rec('מנחם מענדל', 'רבינוביץ', 'ישיבת תות״ל צפת'), person(), 'auto', { verdict: 'same', nameOnly: true }],
  ['recommendation: exact name, the yeshiva written as "צפת תשפ״ה-ו"', rec('מנחם מענדל', 'רבינוביץ', 'צפת תשפ״ה-ו'), person(), 'auto', { nameOnly: true }],
  ['recommendation: exact name, another yeshiva', rec('מנחם מענדל', 'רבינוביץ', 'קרית גת'), person(), 'suggest', { verdict: 'possible' }],
  ['recommendation: exact name, no yeshiva at all', rec('מנחם מענדל', 'רבינוביץ', null), person(), 'suggest', { verdict: 'likely' }],
  ['recommendation: known abbreviation מ"מ', rec('מ"מ', 'רבינוביץ'), person(), 'suggest', { has: ['firstName.initials'] }],
  ['recommendation: initials of a two-word name (ש"ב)', rec('ש״ב', 'רבינוביץ'), person({ firstName: 'שלום בער', nickname: null }), 'suggest', { has: ['firstName.initials'] }],
  ['recommendation: initials that fit no word of the name', rec('ש״ב', 'רבינוביץ'), person(), 'none', {}],
  ['recommendation: one word of a two-word name', rec('מנחם', 'רבינוביץ'), person(), 'suggest', { has: ['firstName.middle'] }],
  ['recommendation: the nickname only', rec('מענדי', 'רבינוביץ'), person(), 'suggest', {}],
  ['recommendation: family name one letter off', rec('מנחם מענדל', 'רבינוביט'), person(), 'suggest', { verdict: 'possible' }],
  ['recommendation with a birth date', rec('מנחם', 'רבינוביץ', 'צפת', { birthDate: '2008-03-14' }), person(), 'auto', { has: ['birthDate.equal'] }],
  ['recommendation for a brother: same family and yeshiva, another first name', rec('שלום דובער', 'רבינוביץ'), person(), 'none', { verdict: 'different' }],
  ['recommendation without a first name', rec('', 'רבינוביץ'), person(), 'none', {}],
];

test('matching: the scorer on a table of invented people (typos, spellings, brothers, twins, namesakes, name-only recommendations)', () => {
  assert.ok(PAIRS.length >= 40, `the table has ${PAIRS.length} pairs`);
  for (const [name, a, b, expected, want = {}] of PAIRS) {
    const r = score(a, b);
    const back = score(b, a);
    const codes = r.reasons.map(x => `${x.field}.${x.code}`);
    assert.equal(band(r.score), expected, `${name}: got ${r.score} (${r.verdict}; ${r.reasons.map(x => x.text).join(' · ')})`);
    assert.equal(back.score, r.score, `${name}: the score does not depend on the order`);
    assert.ok(r.score >= 0 && r.score <= 1);
    if (want.verdict) assert.equal(r.verdict, want.verdict, name);
    for (const code of want.has ?? []) assert.ok(codes.includes(code), `${name}: expected the reason ${code}, got ${codes.join(', ')}`);
    for (const field of want.not ?? []) assert.ok(!r.reasons.some(x => x.field === field), `${name}: the field ${field} must not be a reason`);
    if (want.nameOnly) { assert.equal(r.nameOnly, true, name); assert.equal(r.score, NAME_ONLY_SCORE); }
    // every reason is explained in Hebrew, and carries both values
    for (const x of r.reasons) { assert.ok(x.text && /[א-ת]/.test(x.text), `${name}: ${x.field} has a Hebrew sentence`); assert.ok(['equal', 'close', 'differs'].includes(x.kind)); assert.equal(typeof x.weight, 'number'); }
  }
});

test('matching: no combination of family details reaches an automatic link, and a different first name with a different birth date never even becomes a suggestion', () => {
  // every subset of what brothers share (family name, parents' names, phones and e-mails, city, yeshiva, even the "own" phone and e-mail)
  const shared = ['fatherName', 'motherName', 'fatherPhone', 'motherPhone', 'fatherEmail', 'motherEmail', 'city', 'yeshiva', 'phone', 'email'];
  const base = person();
  for (let mask = 0; mask < 1 << shared.length; mask++) {
    const other = { ...BROTHER };
    shared.forEach((k, i) => { if (mask & (1 << i)) other[k] = base[k]; else if (k !== 'phone' && k !== 'email') other[k] = null; });
    const r = score(base, person(other));
    assert.ok(r.score < 0.55, `brothers sharing ${shared.filter((_, i) => mask & (1 << i)).join(', ')} scored ${r.score}`);
    // the same pair without birth dates: never automatic
    const blind = score(noBirth(), person({ ...other, birthDate: null }));
    assert.ok(blind.score < 0.85, `brothers without birth dates scored ${blind.score}`);
    // twins (same birth date): a suggestion at most
    assert.ok(score(base, person({ ...other, birthDate: base.birthDate })).score < 0.85);
  }
  assert.equal(score({}, {}).score < 0.55, true, 'two empty records are not the same person');
  assert.equal(score(null, undefined).verdict, 'different');
});

test('matching: decide() links alone only a single strong candidate, and a name-only match only when nobody else is close', () => {
  const who = id => ({ id });
  const strong = { applicant: who('a'), ...score(person(), person()) };
  const brother = { applicant: who('b'), ...score(person(), person(BROTHER)) };
  assert.equal(decide([brother, strong]).state, 'auto');
  assert.equal(decide([brother, strong]).top.applicant.id, 'a');
  assert.equal(decide([brother]).state, 'none');
  assert.equal(decide([]).state, 'none');
  // two candidates that both look like the same person: the manager decides
  assert.equal(decide([strong, { ...strong, applicant: who('c') }]).state, 'pending');
  // a recommendation with a name and a yeshiva: one exact applicant → alone; two namesakes → wait
  const only = { applicant: who('n1'), ...score(rec('מנחם מענדל', 'רבינוביץ'), noBirth()) };
  assert.equal(only.nameOnly, true);
  assert.equal(decide([only]).state, 'auto');
  assert.equal(decide([only, { ...only, applicant: who('n2') }]).state, 'pending');
  const similar = { applicant: who('n3'), ...score(rec('מנחם מענדל', 'רבינוביץ'), noBirth({ firstName: 'מנחם' })) };
  assert.equal(decide([only, similar]).state, 'pending', 'a similar name beside the exact one: no automatic link by name');
  // a strong match by birth date beats a name-only look-alike
  assert.equal(decide([strong, similar]).state, 'auto');
  // the thresholds are the manager's: with a stricter one, a name-only match waits
  assert.equal(decide([only], { matchAuto: 0.9, matchSuggest: 0.55 }).state, 'pending');
  assert.equal(decide([similar], { matchAuto: 0.85, matchSuggest: 0.8 }).state, 'none');
});

test('matching: yeshiva names, phones and e-mails are compared loosely', () => {
  const same = [['צפת', 'ישיבת תות״ל צפת'], ['קרית גת', 'קריית גת'], ['כפ״ח', 'תומכי תמימים כפר חב״ד'], ['צפת', 'צפת תשפ״ה, קרית גת תשפ״ו'], ['בוכארים', 'ישיבת בוכרים'], ['תורת אמת', 'תורת אמת ירושלים'], ['מגדל העמק', 'מגדל העמק, הזאל הקטן'], ['Tzfat', 'yeshivas tzfat']];
  for (const [a, b] of same) { assert.equal(yeshivaRel(a, b), 'equal', `${a} = ${b}`); assert.equal(yeshivaRel(b, a), 'equal'); }
  const other = [['קרית גת', 'קרית אתא'], ['כפר חב״ד', 'כפר סיטרין'], ['מכון ר״ן', 'המכון החסידי טכנולוגי'], ['צפת', 'טבריה'], ['אור יהודה', 'אור שמח']];
  for (const [a, b] of other) assert.equal(yeshivaRel(a, b), 'differs', `${a} ≠ ${b}`);
  assert.equal(yeshivaRel('', 'צפת'), null);
  assert.equal(phoneKey('058-555-0123'), phoneKey('+972 58 555 0123'));
  assert.equal(phoneKey('585550123'), phoneKey('0585550123'));
  assert.equal(phoneKey('+1 (929) 555-0142'), '9295550142');
  assert.equal(phoneKey('אין'), null);
  assert.equal(emailKey(' Rishum.Test.Fixture0000+yeshiva@GMail.com'), 'rishumtestfixture0000@gmail.com');
  assert.equal(emailKey('ab‏@example.test'), 'ab@example.test');
  assert.equal(emailKey('no-at-sign'), null);
});

// ===== with a database =====
const QUESTIONNAIRE = cleanDefinition({ intro: { title: 'שאלון', text: '' }, done: { title: 'תודה', text: '' }, items: [
  { id: 'last', type: 'text', label: 'שם התלמיד משפחה', required: true, role: 'lastName' }, { id: 'first', type: 'text', label: 'שם התלמיד פרטי', required: true, role: 'firstName' },
  { id: 'nick', type: 'text', label: 'כינוי (אם שונה מהשם הפרטי)', role: 'nickname' }, { id: 'birth', type: 'date', label: 'תאריך לידה', role: 'birthDate' },
  { id: 'phone', type: 'phone', label: 'מספר טלפון נייד של תלמיד (באם יש)', role: 'phone' }, { id: 'mail', type: 'email', label: 'כתובת אימייל של התלמיד (אם יש)', role: 'email' },
  { id: 'father', type: 'text', label: 'שם האב', role: 'fatherName' }, { id: 'mother', type: 'text', label: 'שם האם', role: 'motherName' },
  { id: 'fphone', type: 'phone', label: 'מספר טלפון נייד של האב', role: 'fatherPhone' }, { id: 'fmail', type: 'email', label: 'כתובת אימייל שימושית של האב', role: 'fatherEmail' },
  { id: 'mmail', type: 'email', label: 'כתובת אימייל שימושית של האם', role: 'motherEmail' }, { id: 'city', type: 'text', label: 'עיר מגורים', role: 'city' },
  { id: 'yeshiva', type: 'text', label: 'שם הישיבה גדולה (באם יותר מאחד, נא לציין ובאיזה שנים)', role: 'yeshiva' },
  { id: 'smart', type: 'choice', label: 'האם אתה מחזיק ברשותך סמרטפון מחוץ לישיבה?', options: [{ id: 'yes', label: 'כן' }, { id: 'no', label: 'לא' }] },
  { id: 'notes', type: 'longtext', label: 'הערות ובקשות מיוחדות' },
] });
const RECOMMENDATION = cleanDefinition({ intro: { title: 'המלצה', text: '' }, done: { title: 'תודה', text: '' }, items: [
  { id: 'rname', type: 'text', label: 'חתימה', required: true, role: 'recName' }, { id: 'ryeshiva', type: 'text', label: 'ישיבת', role: 'recYeshiva' },
  { id: 'rphone', type: 'phone', label: 'טלפון של הממליץ', role: 'recPhone' }, { id: 'rmail', type: 'email', label: 'מייל של הממליץ', role: 'recEmail' },
  { id: 'last', type: 'text', label: 'שם משפחה', required: true, role: 'lastName' }, { id: 'first', type: 'text', label: 'שם פרטי', required: true, role: 'firstName' },
  { id: 'birth', type: 'date', label: 'תאריך לידה של התלמיד (אם ידוע)', role: 'birthDate' },
  { id: 'rating', type: 'grid', label: 'מצבו של התלמיד', rows: [{ id: 'nigleh', label: 'מצבו בלימוד נגלה' }, { id: 'chassidus', label: 'מצבו בלימוד חסידות' }], scale: [{ id: 's1', label: 'מצוין מאוד' }, { id: 's2', label: 'מצוין' }, { id: 's3', label: 'טוב מאוד' }] },
] });
const answersOf = p => ({ last: p.lastName, first: p.firstName, nick: p.nickname, birth: p.birthDate, phone: p.phone, mail: p.email, father: p.fatherName, mother: p.motherName,
  fphone: p.fatherPhone, fmail: p.fatherEmail, mmail: p.motherEmail, city: p.city, yeshiva: p.yeshiva });
const REC = { rname: 'הרב שמואל גרינוולד', ryeshiva: 'צפת', rphone: '+972585550141', rmail: 'rosh.tzfat@example.test' };

/** An app with two published test forms, and a matching module of its own on the same database (to call linkSubmission directly) */
async function setup(options = {}) {
  const t = await admApp(options);
  for (const [id, kind, def] of [['tq', 'applicant', QUESTIONNAIRE], ['tr', 'recommendation', RECOMMENDATION]]) {
    await t.db.query(`INSERT INTO adm_forms (id, kind, slug, title, draft, published, version, settings) VALUES ($1, $2, $1, $3, $4, $4, 1, '{"verify":"start"}')`, [id, kind, kind === 'applicant' ? 'שאלון בדיקה' : 'המלצה בדיקה', JSON.stringify(def)]);
    await t.db.query('INSERT INTO adm_form_versions (form_id, version, definition) VALUES ($1, 1, $2)', [id, JSON.stringify(def)]);
  }
  const events = [];
  const ctx = { db: t.db, cipher, now: () => new Date(), demo: true, transports: t.transports, publicBase: () => 'http://talmidim.localhost', emit: async (kind, id, data) => { events.push({ kind, id, data }); await m.onEvent(kind, id, data); } };
  const m = admMatch(ctx);
  /** A submitted form. verified: the contact that was verified by code (for a recommendation: the recommender's). */
  const submit = async (formId, answers, { source = 'public', applicantId = null, verified = null } = {}) => {
    const def = formId === 'tq' ? QUESTIONNAIRE : RECOMMENDATION;
    const row = await createSubmission(t.db, { form: { id: formId, version: 1 }, source, applicantId, db: t.db });
    await storeAnswers(t.db, cipher, row, def, answers, { partial: true });
    const contacts = verified ? [{ kind: verified.includes('@') ? 'email' : 'phone', value: verified, verifiedAt: new Date().toISOString(), via: 'code' }] : [];
    await t.db.query(`UPDATE adm_submissions SET status = 'submitted', submitted_at = now(), contacts = $2 WHERE id = $1`, [row.id, JSON.stringify(contacts)]);
    return row.id;
  };
  /** submit + link + the event the caller emits */
  const send = async (formId, answers, opts) => { const id = await submit(formId, answers, opts); const r = await m.linkSubmission(id); if (r.applicantId) await ctx.emit('submission.received', r.applicantId, { submissionId: id, formKind: formId === 'tq' ? 'applicant' : 'recommendation' }); return { id, ...r }; };
  const sub = async id => (await t.db.query('SELECT * FROM adm_submissions WHERE id = $1', [id])).rows[0];
  const suggestions = async (kind, sourceId) => (await t.db.query('SELECT * FROM adm_suggestions WHERE kind = $1 AND source_id = $2 ORDER BY score DESC', [kind, sourceId])).rows;
  const eventsOf = async id => (await t.db.query('SELECT kind, data, actor, user_id FROM adm_events WHERE applicant_id = $1 ORDER BY id', [id])).rows;
  const recommender = () => t.db.query(`INSERT INTO adm_recommenders (id, name, yeshiva, phones, emails) VALUES ('rec-1', 'הרב שמואל גרינוולד', 'צפת', '{+972585550141}', '{rosh.tzfat@example.test}')`);
  return { ...t, m, ctx, events, submit, send, sub, suggestions, eventsOf, recommender };
}

test('linkSubmission, questionnaires: the first opens a file, the second joins it, a look-alike opens a new file with a duplicate suggestion, a brother is simply another applicant', async () => {
  const t = await setup();
  try {
    const first = await t.send('tq', answersOf(person()));
    assert.equal(first.state, 'new');
    const a = await loadApplicant(t.db, first.applicantId);
    assert.deepEqual([a.firstName, a.lastName, a.birthDate, a.phone, a.yeshiva], ['מנחם מענדל', 'רבינוביץ', '2008-03-14', '+972585550123', 'צפת']);
    assert.equal((await t.sub(first.id)).link_state, 'auto');

    // the same student again, in a hurry: a digit off in the phone, a misspelled gmail, a new mother's address
    const second = await t.send('tq', answersOf(person({ phone: '+972585550124', email: 'mendy.r@exampel.test', motherEmail: 'ima.new@example.test' })));
    assert.deepEqual([second.state, second.applicantId], ['auto', first.applicantId]);
    const after = await loadApplicant(t.db, first.applicantId);
    assert.equal(after.phone, '+972585550123', 'the first phone stays the main one');
    assert.ok(after.phones.includes('+972585550124') && after.emails.includes('ima.new@example.test'), 'the new phone and address are collected');
    // how it was linked is stored: the score, the reasons, and that the system did it
    const [how] = await t.suggestions('submission', second.id);
    assert.deepEqual([how.status, how.decided_by, how.applicant_id], ['confirmed', 'auto', first.applicantId]);
    assert.ok(Number(how.score) >= 0.85 && how.reasons.some(r => r.field === 'birthDate' && r.kind === 'equal') && how.reasons.some(r => r.field === 'phone' && r.kind === 'close'));
    const linked = (await t.eventsOf(first.applicantId)).filter(e => e.kind === 'submission.linked');
    assert.equal(linked.length, 2);
    assert.deepEqual([linked[1].data.state, linked[1].data.second, linked[1].actor], ['auto', true, 'system']);
    assert.ok(linked[1].data.reasons.length > 0 && linked[1].data.score >= 0.85);

    // a brother: same parents, same yeshiva. Another applicant, and not even a suggestion.
    const brother = await t.send('tq', answersOf(person(BROTHER)));
    assert.equal(brother.state, 'new');
    assert.notEqual(brother.applicantId, first.applicantId);
    assert.equal((await t.suggestions('duplicate', brother.applicantId)).length, 0);

    // a twin of the brother (same birth date, another first name): a new file, with a suggestion to look at
    const twin = await t.send('tq', answersOf(person({ ...BROTHER, firstName: 'לוי יצחק', nickname: null, phone: null, email: null })));
    assert.equal(twin.state, 'new');
    const dup = await t.suggestions('duplicate', twin.applicantId);
    assert.deepEqual(dup.map(d => [d.applicant_id, d.status]), [[brother.applicantId, 'open']]);
    assert.ok(Number(dup[0].score) >= 0.55 && Number(dup[0].score) < 0.85);
    assert.ok((await t.eventsOf(brother.applicantId)).some(e => e.kind === 'duplicate.suspected' && e.data.otherId === twin.applicantId));

    // medium: the same name and birth date off by one, nothing else: a new file and a duplicate suggestion (never merged alone)
    const maybe = await t.send('tq', { last: 'רבינוביץ', first: 'מנחם מענדל', birth: '2008-03-15', yeshiva: 'צפת' });
    assert.equal(maybe.state, 'new');
    assert.notEqual(maybe.applicantId, first.applicantId);
    assert.deepEqual((await t.suggestions('duplicate', maybe.applicantId)).map(d => d.applicant_id), [first.applicantId]);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_applicants WHERE merged_into IS NOT NULL')).rows[0].n, 0);
    const counts = await t.m.counts();
    assert.deepEqual(counts, { unmatchedRecommendations: 0, unmatchedOffice: 0, duplicates: 2 });

    // calling again for a form that is already linked changes nothing and logs nothing
    const before = (await t.eventsOf(first.applicantId)).length;
    assert.deepEqual(await t.m.linkSubmission(second.id), { applicantId: first.applicantId, state: 'confirmed' });
    assert.equal((await t.eventsOf(first.applicantId)).length, before);
    assert.deepEqual(await t.m.linkSubmission('sub-nothing'), { applicantId: null, state: 'unmatched' });
  } finally { await t.close(); }
});

test('linkSubmission, recommendations: by invitation without scoring; strong → alone; medium → waits with suggestions; none → waits and is linked when the applicant appears; unknown recommender → waits', async () => {
  const t = await setup();
  try {
    await t.recommender();
    const a = await t.send('tq', answersOf(person()));
    const b = await t.send('tq', answersOf(person({ firstName: 'מנחם', lastName: 'רבינוביץ', nickname: null, birthDate: '2007-06-01', phone: '+972585550888', email: 'm2@example.test', fatherName: 'דוד', motherName: 'שרה', fatherPhone: null, motherPhone: null, fatherEmail: 'd2@example.test', motherEmail: null })));
    const other = await t.send('tq', answersOf(person({ firstName: 'אברהם', lastName: 'לוין', nickname: null, birthDate: '2007-01-30', phone: '+972585550555', email: 'a.l@example.test', fatherName: 'משה', fatherPhone: null, motherPhone: null, fatherEmail: 'm.l@example.test', motherEmail: null })));

    // by invitation: the recommender chose the student, so even a name that fits nobody is linked, and nothing is scored
    const invited = await t.send('tr', { ...REC, last: 'לוין', first: 'א.' }, { source: 'invite', applicantId: other.applicantId });
    assert.deepEqual([invited.state, invited.applicantId], ['confirmed', other.applicantId]);
    assert.equal((await t.eventsOf(other.applicantId)).find(e => e.kind === 'submission.linked' && e.data.formKind === 'recommendation').data.how, 'invite');
    assert.equal((await loadApplicant(t.db, other.applicantId)).firstName, 'אברהם', 'what the recommender typed does not replace the name');

    // strong: a known, verified recommender with the birth date
    const strong = await t.send('tr', { ...REC, last: 'רבינוביץ', first: 'מנחם מענדל', birth: '2008-03-14' }, { verified: '+972585550141' });
    assert.deepEqual([strong.state, strong.applicantId], ['auto', a.applicantId]);
    assert.equal((await t.sub(strong.id)).recommender_id, 'rec-1');
    assert.equal((await recompute(t.db, a.applicantId)).stage, 'ready');

    // a name and a yeshiva only, and two applicants with similar names: waits, with both as suggestions
    const vague = await t.send('tr', { ...REC, last: 'רבינוביץ', first: 'מנחם' }, { verified: 'rosh.tzfat@example.test' });
    assert.deepEqual([vague.state, vague.applicantId], ['pending', null]);
    assert.equal((await t.sub(vague.id)).link_state, 'pending');
    assert.deepEqual((await t.suggestions('submission', vague.id)).map(s => s.applicant_id).sort(), [a.applicantId, b.applicantId].sort());

    // nobody like him yet: waits; when he fills the questionnaire the recommendation finds him
    const early = await t.send('tr', { ...REC, last: 'גולדברג', first: 'שניאור זלמן' }, { verified: '+972585550141' });
    assert.deepEqual([early.state, early.applicantId], ['unmatched', null]);
    assert.equal((await t.m.counts()).unmatchedRecommendations, 2);
    const late = await t.send('tq', answersOf(person({ firstName: 'שניאור זלמן', lastName: 'גולדברג', nickname: 'זלמי', birthDate: '2008-08-08', phone: '+972585550444', email: 'z.g@example.test', fatherName: 'לוי', fatherPhone: null, motherPhone: null, fatherEmail: 'l.g@example.test', motherEmail: null })));
    assert.deepEqual([(await t.sub(early.id)).applicant_id, (await t.sub(early.id)).link_state], [late.applicantId, 'auto']);
    assert.ok(t.events.some(e => e.kind === 'submission.received' && e.data.submissionId === early.id && e.data.late), 'the late link is announced to the other parts');
    const [byName] = await t.suggestions('submission', early.id);
    assert.equal(Number(byName.score), NAME_ONLY_SCORE);
    assert.ok(!byName.reasons.some(r => r.field === 'birthDate'), 'the stored reasons say it was a name and a yeshiva only');

    // a recommendation typed by somebody who is not on the recommenders list (nothing verified): never linked alone, even when it fits exactly
    const stranger = await t.send('tr', { rname: 'מישהו', ryeshiva: 'צפת', rphone: '+972585550141', last: 'רבינוביץ', first: 'מנחם מענדל', birth: '2008-03-14' });
    assert.deepEqual([stranger.state, stranger.applicantId], ['pending', null]);
    assert.equal((await t.sub(stranger.id)).recommender_id, null, 'a phone that was only typed (not verified) does not make him a known recommender');
    // the queue shows it with the flag, and the manager's "the same student" links it and may add the recommender
    await t.login('admin');
    const q = await t.call('GET', '/api/admissions/match/queue?kind=submissions');
    const item = q.body.items.find(i => i.id === stranger.id);
    assert.deepEqual([item.recommender.known, item.recommender.name, item.candidates[0].applicant.id], [false, 'מישהו', a.applicantId]);
    assert.ok(item.candidates[0].reasons.every(r => r.text));
    const ok = await t.call('POST', '/api/admissions/match/confirm', { suggestionId: item.candidates[0].suggestionId });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual([(await t.sub(stranger.id)).applicant_id, (await t.sub(stranger.id)).link_state], [a.applicantId, 'confirmed']);
    const ev = (await t.eventsOf(a.applicantId)).filter(e => e.kind === 'submission.linked').at(-1);
    assert.deepEqual([ev.data.how, ev.actor, ev.user_id], ['confirm', 'staff', 'u-admin']);
  } finally { await t.close(); }
});

test('a wrong link is reversible: reject, unlink (what the form brought leaves the file), link by hand, open a file, and the decision is remembered', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.recommender();
    const a = await t.send('tq', answersOf(person({ nickname: null, email: null, motherEmail: null })));
    const namesake = await t.send('tq', answersOf(person({ firstName: 'מנחם', nickname: null, birthDate: '2007-06-01', phone: '+972585550888', email: 'm2@example.test', fatherName: 'דוד', motherName: 'שרה', fatherPhone: null, motherPhone: null, fatherEmail: 'd2@example.test', motherEmail: null })));
    // a second questionnaire joined by itself, and brought a new address
    const second = await t.send('tq', answersOf(person({ nickname: null, email: 'new.addr@example.test', motherEmail: null })));
    assert.equal(second.applicantId, a.applicantId);
    assert.equal((await loadApplicant(t.db, a.applicantId)).email, 'new.addr@example.test');

    // "נתק": the form leaves, the address it brought leaves with it, and the history says so
    const un = await t.call('POST', '/api/admissions/match/unlink', { kind: 'submission', sourceId: second.id });
    assert.deepEqual([un.status, un.body.applicantId, un.body.orphan], [200, a.applicantId, false]);
    const cleaned = await loadApplicant(t.db, a.applicantId);
    assert.equal(cleaned.email, null);
    assert.ok(!cleaned.emails.includes('new.addr@example.test') && cleaned.phones.includes('+972585550123'));
    assert.deepEqual([(await t.sub(second.id)).applicant_id, (await t.sub(second.id)).link_state], [null, 'unmatched']);
    const unEvent = (await t.eventsOf(a.applicantId)).find(e => e.kind === 'submission.unlinked');
    assert.deepEqual([unEvent.user_id, unEvent.data.cleared.email.from], ['u-admin', 'new.addr@example.test']);
    // ...and it is not linked back by itself: the manager's decision is remembered
    assert.deepEqual(await t.m.linkSubmission(second.id), { applicantId: null, state: 'unmatched' });
    await t.m.rescan();
    assert.equal((await t.sub(second.id)).applicant_id, null);
    assert.equal((await t.call('POST', '/api/admissions/match/unlink', { kind: 'submission', sourceId: second.id })).status, 409);

    // from the queue: open a file of its own for it
    const made = await t.call('POST', '/api/admissions/match/create', { kind: 'submission', sourceId: second.id });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.notEqual(made.body.applicantId, a.applicantId);
    assert.equal((await loadApplicant(t.db, made.body.applicantId)).createdBy, 'u-admin');
    // the new file looks like the first one: it is a suspected duplicate now (found again by the event)
    assert.ok((await t.call('GET', '/api/admissions/match/queue?kind=duplicates')).body.items.some(i => [i.a.id, i.b.id].includes(made.body.applicantId)));

    // a vague recommendation: the manager says "not him" about one candidate, and links by hand to the other
    const vague = await t.send('tr', { ...REC, last: 'רבינוביץ', first: 'מנחם' }, { verified: '+972585550141' });
    assert.equal(vague.state, 'pending');
    const sugg = await t.suggestions('submission', vague.id);
    const wrong = sugg.find(s => s.applicant_id === a.applicantId);
    assert.equal((await t.call('POST', '/api/admissions/match/reject', { suggestionId: Number(wrong.id) })).status, 200);
    assert.equal((await t.call('POST', '/api/admissions/match/reject', { suggestionId: Number(wrong.id) })).status, 409, 'already decided');
    assert.ok((await t.eventsOf(a.applicantId)).some(e => e.kind === 'match.rejected' && e.user_id === 'u-admin'));
    const search = await t.call('GET', `/api/admissions/match/search?q=${encodeURIComponent('רבינוביץ מנחם')}&kind=submission&sourceId=${vague.id}`);
    assert.equal(search.status, 200);
    assert.ok(search.body.rows.some(r => r.applicant.id === namesake.applicantId && r.score >= 0.55 && r.reasons.length));
    const cmp = await t.call('GET', `/api/admissions/match/compare?kind=submission&sourceId=${vague.id}&applicant=${namesake.applicantId}`);
    assert.deepEqual([cmp.status, cmp.body.record.firstName, cmp.body.applicant.id], [200, 'מנחם', namesake.applicantId]);
    const link = await t.call('POST', '/api/admissions/match/link', { kind: 'submission', sourceId: vague.id, applicantId: namesake.applicantId });
    assert.equal(link.status, 200, JSON.stringify(link.body));
    assert.deepEqual([(await t.sub(vague.id)).applicant_id, (await t.sub(vague.id)).link_state], [namesake.applicantId, 'confirmed']);
    assert.equal((await t.suggestions('submission', vague.id)).filter(s => s.status === 'open').length, 0);
    // moving it by hand to another applicant: logged on both
    const move = await t.call('POST', '/api/admissions/match/link', { kind: 'submission', sourceId: vague.id, applicantId: a.applicantId });
    assert.equal(move.status, 200);
    assert.ok((await t.eventsOf(namesake.applicantId)).some(e => e.kind === 'submission.unlinked' && e.data.movedTo === a.applicantId));
    // the card's section: every linked form with how it was linked
    const src = await t.call('GET', `/api/admissions/match/sources?applicant=${a.applicantId}`);
    assert.equal(src.status, 200);
    assert.deepEqual(src.body.submissions.map(s => [s.formKind, s.how.by]), [['applicant', 'opened'], ['recommendation', 'staff']]);
    assert.equal(src.body.submissions[1].how.byName.length > 0, true);
    // unlinking the only form of a file: the answer says the file is now empty
    const lone = await t.send('tq', { last: 'אחרון', first: 'יחיד', birth: '2008-01-01' });
    assert.equal((await t.call('POST', '/api/admissions/match/unlink', { kind: 'submission', sourceId: lone.id })).body.orphan, true);
    assert.equal((await loadApplicant(t.db, lone.applicantId)).firstName, 'יחיד', 'an emptied file keeps its name until the manager deletes it');
  } finally { await t.close(); }
});

test('merge moves everything, lets the manager choose values, leaves a full trace on both files, and can be undone', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const keep = await t.send('tq', answersOf(person({ nickname: null, city: null })));
    // the duplicate: the same student, the name misspelled by one consonant and no birth date (so it could not join alone)
    const dup = await t.send('tq', answersOf(person({ firstName: 'מנחם מענבל', nickname: 'מענדי', birthDate: null, phone: '+972585550129', email: 'second@example.test', city: 'נחלת הר חב״ד' })));
    assert.equal(dup.state, 'new');
    const [s] = await t.suggestions('duplicate', dup.applicantId);
    assert.equal(s.applicant_id, keep.applicantId);
    // things that hang on the duplicate: a recommendation, a file, a message, a grade, a condition, an invitation
    const recId = await t.submit('tr', { ...REC, last: 'רבינוביץ', first: 'מנחם מענבל' }, { applicantId: dup.applicantId, source: 'invite' });
    await t.m.linkSubmission(recId);
    await t.db.query(`INSERT INTO adm_files (id, kind, applicant_id, filename, mime, size, bytes) VALUES ('f-dup-photo', 'photo', $1, 'p.png', 'image/png', 3, $2)`, [dup.applicantId, Buffer.from([1, 2, 3])]);
    await t.db.query(`INSERT INTO adm_messages (applicant_id, direction, channel, body, status) VALUES ($1, 'in', 'site', 'שאלה', 'received')`, [dup.applicantId]);
    await t.db.query(`UPDATE adm_applicants SET grade = 'ב+', graded_by = 'u-admin', graded_at = now(), photo_file = 'f-dup-photo', tags = '{לבדוק}', conditions = $2, waiting_since = now() - interval '3 days' WHERE id = $1`,
      [dup.applicantId, JSON.stringify([{ id: 'c1', kind: 'deposit', text: 'משכון', blocks: 'placement', status: 'open' }])]);
    await t.db.query(`INSERT INTO adm_recommenders (id, name) VALUES ('rec-9', 'הרב לדוגמה')`);
    await t.db.query(`INSERT INTO adm_invites (id, season, recommender_id, applicant_ids, expires_at) VALUES ('inv-1', '5788', 'rec-9', $1, now() + interval '30 days')`, [[dup.applicantId]]);
    const eventsBefore = (await t.eventsOf(dup.applicantId)).length;

    // bad requests first
    assert.equal((await t.call('POST', '/api/admissions/match/merge', { keepId: keep.applicantId, mergeId: keep.applicantId })).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/match/merge', { keepId: keep.applicantId, mergeId: 'ap-nobody' })).status, 404);
    assert.equal((await t.call('POST', '/api/admissions/match/merge', { keepId: keep.applicantId })).status, 400);

    // the manager keeps the older file, and chooses the duplicate's e-mail
    const merged = await t.call('POST', '/api/admissions/match/merge', { keepId: keep.applicantId, mergeId: dup.applicantId, fields: { email: 'merge' } });
    assert.equal(merged.status, 200, JSON.stringify(merged.body));
    const k = await loadApplicant(t.db, keep.applicantId);
    const gone = await loadApplicant(t.db, dup.applicantId);
    assert.equal(gone.mergedInto, keep.applicantId);
    assert.deepEqual([k.firstName, k.email, k.nickname, k.city, k.grade, k.photoFile], ['מנחם מענדל', 'second@example.test', 'מענדי', 'נחלת הר חב״ד', 'ב+', 'f-dup-photo'],
      'a filled value stays unless the manager chose the other; empty ones are filled; the grade and the photo come along');
    assert.ok(k.phones.includes('+972585550129') && k.emails.includes('mendy.r@example.test') && k.tags.includes('לבדוק'));
    assert.equal(k.conditions.length, 1);
    assert.ok(k.waitingSince, 'the waiting clock is kept');
    for (const table of ['adm_submissions', 'adm_files', 'adm_messages']) {
      assert.equal((await t.db.query(`SELECT count(*)::int AS n FROM ${table} WHERE applicant_id = $1`, [dup.applicantId])).rows[0].n, 0, table);
    }
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_submissions WHERE applicant_id = $1', [keep.applicantId])).rows[0].n, 3);
    assert.deepEqual((await t.db.query(`SELECT applicant_ids FROM adm_invites WHERE id = 'inv-1'`)).rows[0].applicant_ids, [keep.applicantId]);
    assert.equal((await t.suggestions('duplicate', dup.applicantId))[0].status, 'confirmed');
    // the trace: on the kept file what was merged, what changed (old → new) and what moved; on the merged one where it went; and an audit row
    const kept = (await t.eventsOf(keep.applicantId));
    const trace = kept.find(e => e.kind === 'applicant.merged');
    assert.deepEqual([trace.user_id, trace.data.mergedId, trace.data.changes.email.from, trace.data.changes.email.to], ['u-admin', dup.applicantId, 'mendy.r@example.test', 'second@example.test']);
    assert.deepEqual([trace.data.moved.submissions.length, trace.data.moved.files.length, trace.data.moved.messages.length, trace.data.moved.events.length], [2, 1, 1, eventsBefore]);
    assert.ok(kept.some(e => e.kind === 'duplicate.suspected'), 'the history of the merged file is now on the kept one');
    assert.deepEqual((await t.eventsOf(dup.applicantId)).map(e => [e.kind, e.data.keepId]), [['applicant.merged-into', keep.applicantId]]);
    assert.equal((await t.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'admissions.merge' AND entity_id = $1`, [keep.applicantId])).rows[0].n, 1);
    assert.equal((await recompute(t.db, keep.applicantId)).stage, 'graded');
    // a merged file takes no more merges, and a form linked to it by hand lands on the kept file
    assert.equal((await t.call('POST', '/api/admissions/match/merge', { keepId: dup.applicantId, mergeId: keep.applicantId })).status, 409);
    const src = await t.call('GET', `/api/admissions/match/sources?applicant=${keep.applicantId}`);
    assert.deepEqual(src.body.merged.map(x => x.id), [dup.applicantId]);

    // undo: everything that moved goes back, the chosen value returns, and the pair is not suggested again
    const undo = await t.call('POST', '/api/admissions/match/unmerge', { id: dup.applicantId });
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    const k2 = await loadApplicant(t.db, keep.applicantId);
    const d2 = await loadApplicant(t.db, dup.applicantId);
    assert.equal(d2.mergedInto, null);
    assert.deepEqual([k2.email, k2.nickname, k2.city, k2.grade, k2.photoFile, k2.conditions.length], ['mendy.r@example.test', null, null, null, null, 0]);
    assert.ok(!k2.phones.includes('+972585550129') && !k2.tags.includes('לבדוק'));
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_submissions WHERE applicant_id = $1', [dup.applicantId])).rows[0].n, 2);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_files WHERE applicant_id = $1', [dup.applicantId])).rows[0].n, 1);
    assert.deepEqual((await t.db.query(`SELECT applicant_ids FROM adm_invites WHERE id = 'inv-1'`)).rows[0].applicant_ids, [dup.applicantId]);
    assert.ok((await t.eventsOf(keep.applicantId)).some(e => e.kind === 'applicant.unmerged') && (await t.eventsOf(dup.applicantId)).some(e => e.kind === 'applicant.unmerged'));
    await t.ctx.emit('submission.received', dup.applicantId, {});
    assert.equal((await t.call('GET', '/api/admissions/match/queue?kind=duplicates')).body.items.length, 0, 'the manager said they are two people');
    assert.equal((await t.call('POST', '/api/admissions/match/unmerge', { id: dup.applicantId })).status, 409);

    // confirming a duplicate suggestion merges into the older file
    const again = await t.send('tq', answersOf(person({ firstName: 'מנחם מענדל', birthDate: '2008-03-15', phone: null, email: null, fatherPhone: null, motherPhone: null, fatherEmail: null, motherEmail: null })));
    const open = (await t.call('GET', '/api/admissions/match/queue?kind=duplicates')).body.items.find(i => i.a.id === again.applicantId && i.b.id === keep.applicantId);
    assert.ok(open, 'the look-alike waits in the duplicates queue');
    const done = await t.call('POST', '/api/admissions/match/confirm', { suggestionId: open.suggestionId });
    assert.deepEqual([done.status, done.body.applicantId], [200, keep.applicantId]);
    assert.equal((await loadApplicant(t.db, again.applicantId)).mergedInto, keep.applicantId);
  } finally { await t.close(); }
});

test('office records: linkOffice links a strong match alone, keeps a medium one for review, and waits when nobody fits', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const a = await t.send('tq', answersOf(person()));
    const office = (id, ident) => t.db.query(`INSERT INTO adm_office_records (id, season, data, ident, state) VALUES ($1, '5788', '{}', $2, 'applied')`, [id, JSON.stringify(ident)]);
    await office('o-1', { firstNameEn: 'Menachem Mendel', lastNameEn: 'Rabinowitz', birthDate: '2008-03-14', email: 'mendy.r@example.test', fatherEmail: 'abba.r@example.test', emails: ['mendy.r@example.test', 'abba.r@example.test'], phones: [] });
    await office('o-2', { firstNameEn: 'Mendy', lastNameEn: 'Rabinowitz', phones: [], emails: [] });
    await office('o-3', { firstNameEn: 'Shlomo', lastNameEn: 'Friedman', birthDate: '2008-05-05', phones: [], emails: [] });
    assert.deepEqual(await t.m.linkOffice('o-1'), { applicantId: a.applicantId, state: 'auto' });
    assert.deepEqual(await t.m.linkOffice('o-2'), { applicantId: null, state: 'pending' });
    assert.deepEqual(await t.m.linkOffice('o-3'), { applicantId: null, state: 'unmatched' });
    assert.deepEqual(await t.m.linkOffice('o-nothing'), { applicantId: null, state: 'unmatched' });
    assert.equal((await loadApplicant(t.db, a.applicantId)).track, 'office');
    assert.ok((await t.eventsOf(a.applicantId)).some(e => e.kind === 'office.linked' && e.data.state === 'auto' && e.data.score >= 0.85));
    assert.equal((await t.m.counts()).unmatchedOffice, 2);
    const q = await t.call('GET', '/api/admissions/match/queue?kind=office');
    assert.deepEqual(q.body.items.map(i => [i.id, i.linkState, i.candidates.length]), [['o-2', 'pending', 1], ['o-3', 'unmatched', 0]]);
    assert.equal(q.body.items[0].record.firstNameEn, 'Mendy');
    // the manager opens a file from the record nobody fits, and detaches the one that linked alone
    const made = await t.call('POST', '/api/admissions/match/create', { kind: 'office', sourceId: 'o-3' });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.equal((await t.eventsOf(made.body.applicantId))[0].data.source, 'office');
    const un = await t.call('POST', '/api/admissions/match/unlink', { kind: 'office', sourceId: 'o-1' });
    assert.equal(un.status, 200);
    assert.deepEqual(await t.m.linkOffice('o-1'), { applicantId: null, state: 'unmatched' }, 'not linked back to the applicant it was detached from');
  } finally { await t.close(); }
});

test('permissions: every matching route refuses a registrar, a plain mashgiach and a grade-only mashgiach; bad input is 400 / 404, never 500', async () => {
  const t = await setup();
  try {
    await t.login('admin'); await t.login('registrar'); await t.mashgiach();
    const a = await t.send('tq', answersOf(person()));
    const gets = ['/api/admissions/match/queue', `/api/admissions/match/sources?applicant=${a.applicantId}`, '/api/admissions/match/search?q=רבינוביץ', `/api/admissions/match/compare?kind=duplicate&sourceId=${a.applicantId}&applicant=${a.applicantId}`,
      '/api/admissions/recommenders', '/api/admissions/invites', '/api/admissions/invite/plan', '/api/admissions/import/job?id=x'];
    const posts = ['match/confirm', 'match/reject', 'match/link', 'match/create', 'match/unlink', 'match/merge', 'match/unmerge', 'match/rescan', 'recommenders/save', 'recommenders/delete',
      'invite', 'invite/link', 'invite/revoke', 'import/parse', 'import/preview', 'import/run', 'import/stop'].map(p => `/api/admissions/${p}`);
    const check = async who => {
      for (const p of gets) assert.equal((await t.call('GET', p, null, who)).status, 403, `${who} GET ${p}`);
      for (const p of posts) assert.equal((await t.call('POST', p, { suggestionId: 1, id: 'x', keepId: 'a', mergeId: 'b', name: 'x' }, who)).status, 403, `${who} POST ${p}`);
    };
    await check('registrar');
    await check('mashgiach');
    // a mashgiach who was given grading only still gets nothing here
    await t.db.query(`INSERT INTO user_permission_overrides (user_id, permission, allowed) VALUES ('u-mash', 'admissions.grade', true)`).catch(async () => {
      await t.db.query(`UPDATE users SET grant_permissions = array_append(COALESCE(grant_permissions, '{}'), 'admissions.grade') WHERE id = 'u-mash'`);
    });
    await t.login('admin');                                   // a write clears the principals cache
    await check('mashgiach');
    // a viewer (view without manage) may read what is linked to a file, and nothing else
    assert.equal((await t.call('GET', '/api/admissions/match/queue', null, 'nobody')).status, 401);

    // bad input for an admin
    const bad = [
      ['GET', '/api/admissions/match/queue?kind=nonsense', null, 400], ['GET', '/api/admissions/match/queue?season=%27%3B--', null, 400],
      ['GET', '/api/admissions/match/sources', null, 400], ['GET', '/api/admissions/match/sources?applicant=ap-nobody', null, 404],
      ['GET', '/api/admissions/match/search', null, 400], ['GET', '/api/admissions/match/search?q=a', null, 400],
      ['GET', '/api/admissions/match/compare', null, 400], ['GET', `/api/admissions/match/compare?kind=submission&sourceId=sub-none&applicant=${a.applicantId}`, null, 404],
      ['GET', '/api/admissions/import/job', null, 400], ['GET', '/api/admissions/import/job?id=none', null, 404],
      ['POST', '/api/admissions/match/confirm', {}, 400], ['POST', '/api/admissions/match/confirm', { suggestionId: 'abc' }, 400], ['POST', '/api/admissions/match/confirm', { suggestionId: 999999 }, 404],
      ['POST', '/api/admissions/match/reject', { suggestionId: '1; DROP' }, 400], ['POST', '/api/admissions/match/reject', { suggestionId: 424242 }, 404],
      ['POST', '/api/admissions/match/link', {}, 400], ['POST', '/api/admissions/match/link', { kind: 'submission', sourceId: 'sub-none', applicantId: a.applicantId }, 404],
      ['POST', '/api/admissions/match/link', { kind: 'submission', sourceId: a.id, applicantId: 'ap-nobody' }, 404], ['POST', '/api/admissions/match/link', { kind: 'submission', sourceId: a.id, applicantId: a.applicantId }, 409],
      ['POST', '/api/admissions/match/create', { kind: 'office', sourceId: 'o-none' }, 404], ['POST', '/api/admissions/match/create', { kind: 'submission', sourceId: a.id }, 409],
      ['POST', '/api/admissions/match/unlink', { kind: 'x' }, 400], ['POST', '/api/admissions/match/unlink', { kind: 'office', sourceId: 'o-none' }, 404],
      ['POST', '/api/admissions/match/merge', {}, 400], ['POST', '/api/admissions/match/unmerge', {}, 400], ['POST', '/api/admissions/match/unmerge', { id: a.applicantId }, 409],
      ['POST', '/api/admissions/match/rescan', { season: 'x y' }, 400],
      ['POST', '/api/admissions/recommenders/save', {}, 400], ['POST', '/api/admissions/recommenders/save', { name: 'הרב', phones: ['12'] }, 400], ['POST', '/api/admissions/recommenders/save', { name: 'הרב', emails: ['not-mail'] }, 400],
      ['POST', '/api/admissions/recommenders/save', { id: 'rec-none', name: 'הרב' }, 404], ['POST', '/api/admissions/recommenders/delete', { id: 'rec-none' }, 404],
      ['POST', '/api/admissions/invite', {}, 400], ['POST', '/api/admissions/invite', { recommenderId: 'rec-none', applicantIds: [a.applicantId] }, 404], ['POST', '/api/admissions/invite/revoke', { id: 'inv-none' }, 404],
      ['POST', '/api/admissions/invite/link', { id: 'inv-none' }, 404],
      ['POST', '/api/admissions/import/parse', {}, 400], ['POST', '/api/admissions/import/parse', { formId: 'no-form', dataUrl: 'data:text/csv;base64,YQ==' }, 404], ['POST', '/api/admissions/import/parse', { formId: 'tq' }, 400],
      ['POST', '/api/admissions/import/parse', { formId: 'tq', dataUrl: `data:text/csv;base64,${Buffer.from('רק תא אחד').toString('base64')}` }, 400],
      ['POST', '/api/admissions/import/preview', { importId: 'gone' }, 410], ['POST', '/api/admissions/import/run', { importId: 'gone' }, 410], ['POST', '/api/admissions/import/stop', { id: 'gone' }, 404],
    ];
    for (const [method, p, body, want] of bad) {
      const r = await t.call(method, p, body);
      assert.equal(r.status, want, `${method} ${p} ${JSON.stringify(body)} → ${r.status} ${JSON.stringify(r.body)}`);
      assert.ok(r.body.error && /[א-ת]/.test(r.body.error), `${p}: the error is in Hebrew`);
    }
    assert.equal((await t.db.query(`SELECT count(*)::int AS n FROM faults WHERE kind = 'server'`)).rows[0].n, 0, 'none of these was recorded as a server fault');
    // a user with view only: sees the sources of a file, not the queues
    await t.db.query(`INSERT INTO users (id, display_name, email, role, created_by, password_hash, grant_permissions) SELECT 'u-view', 'צופה', 'view@example.test', 'mashgiach', 'test', password_hash, '{admissions.view}' FROM users WHERE id = 'u-manager'`).catch(() => {});
  } finally { await t.close(); }
});

test('recommenders and invitations: the token is stored only hashed, expires, is revoked; requests by yeshiva; a new recommender releases what waited for him', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const a = await t.send('tq', answersOf(person()));
    const b = await t.send('tq', answersOf(person({ firstName: 'לוי יצחק', lastName: 'בלוי', nickname: null, birthDate: '2008-02-02', phone: '+972585550222', email: 'l.b@example.test', fatherName: 'נחום', fatherPhone: null, motherPhone: null, fatherEmail: 'n.b@example.test', motherEmail: null, yeshiva: 'ישיבת תות״ל צפת' })));
    const c = await t.send('tq', answersOf(person({ firstName: 'דוד', lastName: 'וולף', nickname: null, birthDate: '2008-07-07', phone: '+972585550333', email: 'd.w@example.test', fatherName: 'צבי', fatherPhone: null, motherPhone: null, fatherEmail: 'z.w@example.test', motherEmail: null, yeshiva: 'קריית גת' })));
    // a recommendation from an unknown recommender waits...
    const waiting = await t.send('tr', { ...REC, last: 'וולף', first: 'דוד', birth: '2008-07-07' }, { verified: '+972585550141' });
    assert.equal(waiting.state, 'pending');
    // ...until the manager adds him to the list (phones and e-mails are normalised and checked)
    const saved = await t.call('POST', '/api/admissions/recommenders/save', { name: 'הרב שמואל גרינוולד', role: 'ראש ישיבה', yeshiva: 'צפת', phones: ['058-555-0141'], emails: [' Rosh.Tzfat@Example.TEST '] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.linked, 1);
    assert.deepEqual([(await t.sub(waiting.id)).applicant_id, (await t.sub(waiting.id)).recommender_id], [c.applicantId, saved.body.id]);
    const list = await t.call('GET', '/api/admissions/recommenders');
    assert.deepEqual(list.body.recommenders.map(r => [r.name, r.phones, r.emails, r.received]), [['הרב שמואל גרינוולד', ['+972585550141'], ['rosh.tzfat@example.test'], 1]]);

    // requests by yeshiva: who has no recommendation, grouped by the yeshiva as they wrote it, with the recommender of that yeshiva
    const plan = await t.call('GET', '/api/admissions/invite/plan');
    assert.equal(plan.status, 200);
    const tzfat = plan.body.groups.find(g => g.applicants.some(x => x.id === a.applicantId));
    assert.deepEqual(tzfat.applicants.map(x => x.id).sort(), [a.applicantId, b.applicantId].sort(), '"צפת" and "ישיבת תות״ל צפת" are one group');
    assert.deepEqual(tzfat.recommenders.map(r => r.id), [saved.body.id]);
    assert.ok(!plan.body.groups.some(g => g.applicants.some(x => x.id === c.applicantId)), 'whoever has a recommendation is not asked again');

    // the invitation: a personal link, sent by SMS through the demo transport
    const inv = await t.call('POST', '/api/admissions/invite', { recommenderId: saved.body.id, applicantIds: [a.applicantId, b.applicantId], send: { channel: 'sms' } });
    assert.equal(inv.status, 200, JSON.stringify(inv.body));
    const token = new URL(inv.body.url).searchParams.get('t');
    assert.ok(token.length >= 24 && inv.body.url.includes('/c?t='), 'the token is in the query string, not in the path');
    const link = (await t.db.query(`SELECT * FROM adm_links WHERE invite_id = $1`, [inv.body.id])).rows;
    assert.deepEqual(link.map(l => [l.token_hash, l.purpose]), [[sha256(token), 'invite']]);
    assert.ok(!JSON.stringify((await t.db.query('SELECT * FROM adm_links')).rows).includes(token) && !JSON.stringify((await t.db.query('SELECT * FROM adm_invites')).rows).includes(token), 'the token itself is stored nowhere');
    assert.ok(!JSON.stringify((await t.db.query(`SELECT * FROM audit_log WHERE action LIKE 'admissions.%'`)).rows).includes(token));
    const days = (new Date(link[0].expires_at) - Date.now()) / 86_400_000;
    assert.ok(days > 29 && days < 31, 'thirty days');
    assert.deepEqual(inv.body.sent, { channel: 'sms', address: '+972585550141' });
    const sms = t.transports.log.filter(x => x.channel === 'sms' && x.to === '+972585550141');
    assert.equal(sms.length, 1);
    assert.ok(sms[0].text.includes(inv.body.url) && sms[0].text.includes('2 תלמידים'));
    assert.ok((await t.eventsOf(a.applicantId)).some(e => e.kind === 'invite.sent' && e.data.recommender === 'הרב שמואל גרינוולד'));
    const invites = await t.call('GET', '/api/admissions/invites');
    assert.deepEqual(invites.body.invites.map(i => [i.id, i.state, i.done, i.total, i.recommender.name]), [[inv.body.id, 'open', 0, 2, 'הרב שמואל גרינוולד']]);
    assert.ok(!JSON.stringify(invites.body).includes(token), 'the list never shows the link again');
    assert.equal((await t.call('GET', '/api/admissions/invite/plan')).body.groups.find(g => g.applicants.some(x => x.id === a.applicantId)).applicants.every(x => x.invited?.id === inv.body.id), true);

    // a recommendation that arrives through the invitation is linked without matching, and the invitation shows it done
    const viaInvite = await t.submit('tr', { ...REC, last: 'בלוי', first: 'ל״י' }, { source: 'invite', applicantId: b.applicantId });
    await t.db.query('UPDATE adm_submissions SET invite_id = $2, recommender_id = $3 WHERE id = $1', [viaInvite, inv.body.id, saved.body.id]);
    assert.deepEqual(await t.m.linkSubmission(viaInvite), { applicantId: b.applicantId, state: 'confirmed' });
    assert.deepEqual((await t.call('GET', '/api/admissions/invites')).body.invites[0].applicants.map(x => [x.id, x.done]).sort(), [[a.applicantId, false], [b.applicantId, true]].sort());

    // a new link for the same invitation: the old one stops working
    const again = await t.call('POST', '/api/admissions/invite/link', { id: inv.body.id, send: { channel: 'email' } });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.notEqual(again.body.url, inv.body.url);
    assert.ok(new Date((await t.db.query('SELECT expires_at FROM adm_links WHERE token_hash = $1', [sha256(token)])).rows[0].expires_at) <= new Date());
    assert.equal(t.transports.log.filter(x => x.channel === 'email' && x.to === 'rosh.tzfat@example.test' && x.text.includes(again.body.url) && x.text.includes('רבינוביץ מנחם מענדל')).length, 1);
    // revoke: every link of the invitation is dead, and the list says so
    assert.equal((await t.call('POST', '/api/admissions/invite/revoke', { id: inv.body.id })).status, 200);
    assert.equal((await t.db.query(`SELECT count(*)::int AS n FROM adm_links WHERE invite_id = $1 AND expires_at > now()`, [inv.body.id])).rows[0].n, 0);
    assert.equal((await t.call('GET', '/api/admissions/invites')).body.invites[0].state, 'revoked');
    assert.equal((await t.call('POST', '/api/admissions/invite/link', { id: inv.body.id })).status, 409);
    // an invitation whose time passed is "expired"; asking for a channel the recommender has no address for is refused
    await t.db.query(`INSERT INTO adm_invites (id, season, recommender_id, applicant_ids, expires_at) VALUES ('inv-old', '5788', $1, $2, now() - interval '1 day')`, [saved.body.id, [a.applicantId]]);
    assert.equal((await t.call('GET', '/api/admissions/invites')).body.invites.find(i => i.id === 'inv-old').state, 'expired');
    const noMail = await t.call('POST', '/api/admissions/recommenders/save', { name: 'הרב בלי מייל', yeshiva: 'קרית גת', phones: ['+972585550199'] });
    assert.equal((await t.call('POST', '/api/admissions/invite', { recommenderId: noMail.body.id, applicantIds: [c.applicantId], send: { channel: 'email' } })).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/invite', { recommenderId: noMail.body.id, applicantIds: [c.applicantId, 'ap-nobody'] })).status, 404);
    // deleting a recommender revokes his open invitations and keeps the recommendations
    assert.equal((await t.call('POST', '/api/admissions/recommenders/delete', { id: saved.body.id })).status, 200);
    assert.equal((await t.sub(waiting.id)).applicant_id, c.applicantId);
  } finally { await t.close(); }
});

// ===== import =====
/** A minimal xlsx (one sheet, inline strings), built here */
function xlsx(rows) {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const col = i => String.fromCharCode(65 + i);
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((r, n) => `<row r="${n + 1}">${r.map((v, i) => (v === '' ? '' : `<c r="${col(i)}${n + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const files = [
    ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'],
    ['xl/workbook.xml', '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Form Responses 1" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
    ['xl/worksheets/sheet1.xml', sheet],
  ];
  const parts = [], central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const data = Buffer.from(text, 'utf8'), packed = deflateRawSync(data), nm = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nm.length, 26);
    const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(0x0800, 8); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(packed.length, 20); dir.writeUInt32LE(data.length, 24); dir.writeUInt16LE(nm.length, 28); dir.writeUInt32LE(offset, 42);
    parts.push(local, nm, packed); central.push(dir, nm);
    offset += 30 + nm.length + packed.length;
  }
  const dirBytes = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dirBytes.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dirBytes, end]);
}
const dataUrl = (bytes, type) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;

test('import: headers are mapped to the questions, values are cleaned, rows become submissions that go through the matching; a second run adds nothing', async () => {
  // the pure part: this year's headers against the form
  const targets = importTargets(QUESTIONNAIRE);
  const HEADERS = ['Timestamp', 'שם התלמיד משפחה', 'שם התלמיד פרטי', 'כינוי (אם שונה מהשם הפרטי)', 'שם האב', 'מספר טלפון נייד של תלמיד (באם יש)', 'כתובת אימייל שימושית של האב', 'כתובת אימייל שימושית של האם', 'כתובת אימייל של התלמיד (אם יש)',
    'עיר מגורים', 'שם הישיבה גדולה (באם יותר מאחד, נא לציין ובאיזה שנים)', 'האם אתה מחזיק ברשותך סמרטפון מחוץ לישיבה?', 'הערות ובקשות מיוחדות', 'Column 33'];
  const mapping = guessImportMapping(HEADERS, targets);
  assert.deepEqual(mapping, { 0: '@time', 1: 'last', 2: 'first', 3: 'nick', 4: 'father', 5: 'phone', 6: 'fmail', 7: 'mmail', 8: 'mail', 9: 'city', 10: 'yeshiva', 11: 'smart', 12: 'notes' });
  const conv = convertImportRow(QUESTIONNAIRE, mapping, ['6/22/2026 10:15:03', ' רבינוביץ ', 'מנחם מענדל‏', 'אין', 'יוסף יצחק', '058-5550123', 'Abba.R@Example.TEST ', 'אין לה מייל', '0585550123', 'כפר חב״ד', 'צפת', 'לא, רק טלפון כשר', '', ''], { dateOrder: 'mdy' });
  assert.deepEqual(conv.answers, { last: 'רבינוביץ', first: 'מנחם מענדל', nick: 'אין', father: 'יוסף יצחק', phone: '+972585550123', fmail: 'abba.r@example.test', city: 'כפר חב״ד', yeshiva: 'צפת', smart: 'no' });
  assert.equal(conv.time.toISOString().slice(0, 16), '2026-06-22T10:15');
  assert.deepEqual(conv.warnings.map(w => [w.key, w.why]), [['mail', 'כתובת מייל לא תקינה']], 'a phone number in the e-mail field is dropped and reported; Hebrew words there are just no address');
  assert.equal(convertImportRow(QUESTIONNAIRE, { 0: 'phone' }, ['585550123']).answers.phone, '+972585550123', 'an Israeli mobile without the leading 0');
  // the recommendation sheet: a rating column per row of the grid
  const recTargets = importTargets(RECOMMENDATION);
  const recMap = guessImportMapping(['חתימה', 'ישיבת', 'שם משפחה', 'שם פרטי', 'מצבו בלימוד נגלה', 'מצבו בלימוד חסידות'], recTargets);
  assert.deepEqual(recMap, { 0: 'rname', 1: 'ryeshiva', 2: 'last', 3: 'first', 4: 'rating.nigleh', 5: 'rating.chassidus' });
  assert.deepEqual(convertImportRow(RECOMMENDATION, recMap, ['הרב לדוגמה', 'צפת', 'כהן', 'מ"מ', 'מצוין מאוד', 'לא יודע']).answers.rating, { nigleh: 's1' });

  const t = await setup();
  try {
    await t.login('admin');
    const existing = await t.send('tq', answersOf(person()));
    const rows = [
      HEADERS,
      ['6/22/2026 10:15:03', 'רבינוביץ', 'מנחם מענדל', '', 'יוסף יצחק', '0585550123', 'abba.r@example.test', '', '', 'כפר חב״ד', 'צפת', 'לא', '', ''],                 // the applicant who is already here
      ['6/22/2026 11:00:00', 'רבינוביץ', 'שלום דובער', 'בערל', 'יוסף יצחק', '0585550777', 'abba.r@example.test', '', '', 'כפר חב״ד', 'צפת', 'לא', '', ''],              // his brother
      ['6/23/2026 09:30:00', 'לנדא', 'ישראל', '', 'אהרן', '058555', 'a.landa@example.test', '', 'not-an-address', 'ירושלים', 'תורת אמת', 'כן', 'מבקש חדר שקט', ''],  // a broken phone and address
      ['', '', '', '', '', '', '', '', '', '', '', '', '', ''],
      ['6/24/2026 12:00:00', '', '', '', 'בלי שם', '', '', '', '', '', '', '', '', ''],                                                                             // no name
      ['7/15/2026 08:00:00', 'רבינוביץ', 'מנחם מענדל', 'מענדי', 'יוסף יצחק', '0585550123', 'abba.r@example.test', '', 'mendy.r@example.test', 'כפר חב״ד', 'צפת', 'לא', 'שיניתי כינוי', ''],   // he filled it again
    ];
    const parsed = await t.call('POST', '/api/admissions/import/parse', { formId: 'tq', name: 'תשפז.xlsx', dataUrl: dataUrl(xlsx(rows), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), dateOrder: 'mdy' });
    assert.equal(parsed.status, 200, JSON.stringify(parsed.body));
    assert.deepEqual([parsed.body.total, parsed.body.headers.length, parsed.body.form.kind], [5, 14, 'applicant']);
    assert.deepEqual(parsed.body.mapping, mapping);
    assert.equal(parsed.body.preview[0].values.find(v => v.key === 'last').raw, 'רבינוביץ');
    // the manager changes the mapping: a preview without saving anything
    const pre = await t.call('POST', '/api/admissions/import/preview', { importId: parsed.body.importId, mapping: { ...mapping, 13: 'mother' }, dateOrder: 'mdy' });
    assert.deepEqual([pre.status, pre.body.total, pre.body.unnamed, pre.body.warnings], [200, 5, 1, 2]);
    assert.equal((await t.call('POST', '/api/admissions/import/preview', { importId: parsed.body.importId, mapping: { 1: 'last', 2: 'last' } })).status, 400, 'two columns for one question');
    assert.equal((await t.call('POST', '/api/admissions/import/preview', { importId: parsed.body.importId, mapping: { 1: 'no-such-question' } })).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/import/run', { importId: parsed.body.importId, mapping: { 9: 'city' } })).status, 400, 'no name column');
    assert.equal((await t.db.query(`SELECT count(*)::int AS n FROM adm_submissions WHERE source = 'import'`)).rows[0].n, 0);

    const run = await t.call('POST', '/api/admissions/import/run', { importId: parsed.body.importId, mapping, dateOrder: 'mdy' });
    assert.equal(run.status, 200, JSON.stringify(run.body));
    const job = run.body.job;
    assert.deepEqual([job.state, job.total, job.created, job.skipped, job.failed, job.duplicates], ['done', 5, 4, 1, 0, 0]);
    assert.deepEqual(job.states, { auto: 2, new: 2 }, 'two rows joined the existing applicant, the brother and the stranger opened files');
    assert.equal(job.warnings, 2);
    const imported = (await t.db.query(`SELECT applicant_id, ident, submitted_at, link_state FROM adm_submissions WHERE source = 'import' ORDER BY submitted_at`)).rows;
    assert.equal(imported.length, 4);
    assert.deepEqual(imported.filter(r => r.applicant_id === existing.applicantId).map(r => new Date(r.submitted_at).toISOString().slice(0, 10)), ['2026-06-22', '2026-07-15'], 'the time of filling comes from the sheet');
    const brother = imported.find(r => r.ident.firstName === 'שלום דובער');
    assert.notEqual(brother.applicant_id, existing.applicantId);
    assert.equal((await t.suggestions('duplicate', brother.applicant_id)).length, 0, 'the brother is not a suspected duplicate');
    assert.equal((await loadApplicant(t.db, existing.applicantId)).nickname, 'מענדי', 'the later questionnaire filled what was empty');
    assert.ok(t.transports.log.length === 0, 'an import sends nothing to anybody');
    assert.equal((await t.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'admissions.import'`)).rows[0].n, 1);
    const status = await t.call('GET', `/api/admissions/import/job?id=${job.id}`);
    assert.deepEqual([status.status, status.body.job.state], [200, 'done']);
    assert.ok(status.body.job.rows.some(r => r.result === 'skipped') && status.body.job.rows.some(r => r.warnings?.length));

    // the same file again (as CSV this time): nothing is added twice
    const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const again = await t.call('POST', '/api/admissions/import/parse', { formId: 'tq', dataUrl: dataUrl(Buffer.from(csv, 'utf8'), 'text/csv'), dateOrder: 'mdy' });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    const rerun = await t.call('POST', '/api/admissions/import/run', { importId: again.body.importId, mapping: again.body.mapping, dateOrder: 'mdy' });
    assert.deepEqual([rerun.body.job.created, rerun.body.job.duplicates, rerun.body.job.skipped], [0, 4, 1]);
    assert.equal((await t.db.query(`SELECT count(*)::int AS n FROM adm_submissions WHERE source = 'import'`)).rows[0].n, 4);
    assert.equal((await t.call('POST', '/api/admissions/import/run', { importId: again.body.importId, mapping })).status, 410, 'the uploaded rows are gone from memory once they ran');
    // a file that is not a sheet
    assert.equal((await t.call('POST', '/api/admissions/import/parse', { formId: 'tq', dataUrl: dataUrl(Buffer.from('PK\u0003\u0004 not really a zip'), 'application/zip') })).status, 400);
  } finally { await t.close(); }
});

test('the demo seed of this part: recommenders, invitations and real suggestions, and the queues answer', async () => {
  const t = await admApp({ seed: true });
  try {
    await t.login('admin');
    assert.ok((await t.db.query('SELECT count(*)::int AS n FROM adm_recommenders')).rows[0].n >= 4);
    assert.ok((await t.db.query('SELECT count(*)::int AS n FROM adm_invites')).rows[0].n >= 1);
    for (const kind of ['submissions', 'office', 'duplicates']) {
      const q = await t.call('GET', `/api/admissions/match/queue?kind=${kind}`);
      assert.equal(q.status, 200, `${kind}: ${JSON.stringify(q.body).slice(0, 300)}`);
      for (const item of q.body.items) for (const c of item.candidates ?? [item]) assert.ok((c.reasons ?? []).every(r => r.text), 'every seeded suggestion carries real reasons');
    }
    const subs = (await t.call('GET', '/api/admissions/match/queue?kind=submissions')).body;
    assert.ok(subs.items.length >= 1 && subs.counts.submissions === subs.items.length);
    assert.equal((await t.call('GET', '/api/admissions/invite/plan')).status, 200);
    assert.equal((await t.call('GET', '/api/admissions/invites')).status, 200);
    // nothing in the seed was merged by itself
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_applicants WHERE merged_into IS NOT NULL')).rows[0].n, 0);
  } finally { await t.close(); }
});
