// הכרטיס של תלמיד באזור האישי: פרטי התלמיד וההורים, והנוכחות (יום אחר יום, לפי שבוע ולפי חודש עברי).
// הכל מחושב כאן, מאותו מטמון ומאותם כללים שהצוות רואה במערכת הרישום, ולכן המספרים זהים בכל מקום. האזור האישי רק מציג.
// Approvals (the user, 2026-11-23): an approval reaches the portal only as the status "approved" of the seder it covers. Its
// details (reason, dates, id) and above all its note, which is always internal to the staff, are never sent from here.
import { getSedra, HDate, Locale } from '@hebcal/core';
import { cacheFor, outsideCode } from './cache.mjs';
import { getSetting, fullNameOf } from './store.mjs';
import { addDays, localDate, slotsBetween, zonedTime } from './schedule.mjs';
import { summaryFromCounts, colorFor, attendanceRules, calcLine } from './attendance.mjs';
import { registrationWindow, windowFor } from './permissions.mjs';
import { formatPhone } from './phones.mjs';
import { fullFirstName } from './names.mjs';
import { columnIdOf } from '../public/shared/summary-columns.mjs';
import { hebrewDate, hebrewParts, weekdayIndex, weekdayName, gregorianLong, gematria, hebrewMonthName } from '../public/hebrew.mjs';

const SYSTEM = { id: 'system-portal', name: 'system', role: 'admin', overrides: new Map(), scopes: { groups: new Set(), classes: new Set() }, studentOverrides: new Map() };
const iso = d => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const STATUS_LABEL = { active: 'פעיל', trial: 'בתקופת ניסיון', suspended: 'מושהה', left: 'עזב' };
// ניקוד וטעמים בלבד: המקף (U+05BE) נשאר, אחרת "לך־לך" הופך ל"לךלך"
const noNikud = s => String(s).replace(/[֑-ֽֿ-ׇ]/g, '');
/**
 * שמות הפרשות כפי שנהוג לכתוב אותם (כתיב מלא, בלי מקף): המפתח הוא השם של הפרשה בספריית הלוח.
 * בלי הטבלה השמות יוצאים בכתיב החסר של התורה ("מצרע", "קדשים", "בחקתי"). פרשה שאינה בטבלה: השם מהספרייה, בלי ניקוד.
 */
const PARSHA_NAME = {
  Bereshit: 'בראשית', Noach: 'נח', 'Lech-Lecha': 'לך־לך', Vayera: 'וירא', 'Chayei Sara': 'חיי שרה', Toldot: 'תולדות', Vayetzei: 'ויצא', Vayishlach: 'וישלח', Vayeshev: 'וישב', Miketz: 'מקץ', Vayigash: 'ויגש', Vayechi: 'ויחי',
  Shemot: 'שמות', Vaera: 'וארא', Bo: 'בא', Beshalach: 'בשלח', Yitro: 'יתרו', Mishpatim: 'משפטים', Terumah: 'תרומה', Tetzaveh: 'תצוה', 'Ki Tisa': 'כי תשא', Vayakhel: 'ויקהל', Pekudei: 'פקודי',
  Vayikra: 'ויקרא', Tzav: 'צו', Shmini: 'שמיני', Tazria: 'תזריע', Metzora: 'מצורע', 'Achrei Mot': 'אחרי מות', Kedoshim: 'קדושים', Emor: 'אמור', Behar: 'בהר', Bechukotai: 'בחוקותי',
  Bamidbar: 'במדבר', Nasso: 'נשא', "Beha'alotcha": 'בהעלותך', "Sh'lach": 'שלח', Korach: 'קרח', Chukat: 'חוקת', Balak: 'בלק', Pinchas: 'פינחס', Matot: 'מטות', Masei: 'מסעי',
  Devarim: 'דברים', Vaetchanan: 'ואתחנן', Eikev: 'עקב', "Re'eh": 'ראה', Shoftim: 'שופטים', 'Ki Teitzei': 'כי תצא', 'Ki Tavo': 'כי תבוא', Nitzavim: 'ניצבים', Vayeilech: 'וילך', "Ha'azinu": 'האזינו', 'Vezot Haberakhah': 'וזאת הברכה',
};
/** שם של פרשה אחת בעברית, כפי שהוא מוצג להורים */
export const parshaName = key => PARSHA_NAME[key] ?? noNikud(Locale.gettext(key, 'he')).replace(/־/g, ' ');
const pct = r => (r == null ? null : Math.round(r * 100));
/** תאריך לידה עברי כפי שנשמר ("23|כסלו|5766") -> "כ״ג בכסלו תשס״ו". מוצג רק כשנבחר במפורש: תאריך שמחושב מהלועזי שגוי למי שנולד אחרי השקיעה. */
export const hebrewBirthText = raw => { const [d, m, y] = String(raw ?? '').split('|'); return Number(d) && m && Number(y) ? `${gematria(Number(d))} ב${hebrewMonthName(m)} ${gematria(Number(y))}` : null; };

/** שם הפרשה של השבוע שמסתיים בשבת הזו ("וישלח", "לך־לך", "מטות־מסעי"), או null בשבת של חג */
export function parshaOf(shabbat) {
  try {
    const hd = new HDate(new Date(`${shabbat}T12:00:00Z`));
    const r = getSedra(hd.getFullYear(), false).lookup(hd);
    return r.chag ? null : r.parsha.map(parshaName).join('־');
  } catch { return null; }
}

/** טווח ימים בתאריך עברי קצר: "ג׳–ט׳ כסלו", "כ״ח מרחשון – ד׳ כסלו" */
export function hebrewRange(from, to) {
  if (from === to) return hebrewDate(from, { style: 'short' });
  const a = hebrewParts(from), b = hebrewParts(to);
  return a.month === b.month ? `${a.dayText}–${b.dayText} ${b.month}` : `${a.dayText} ${a.month} – ${b.dayText} ${b.month}`;
}

// ===== פרטי התלמיד וההורים =====
/**
 * @param {{ relation: string, familyId?: string }} access
 * הורה רואה את המשפחה שלו בלבד (תלמיד עם שתי משפחות: כל הורה רואה את שלו). תלמיד ואיש צוות רואים את כל המשפחות.
 */
export async function buildProfile(db, id, access) {
  const all = await cacheFor(db).students(SYSTEM, { tests: true });   // round 22: one student's card in the portal, test group or not
  const rows = all.filter(s => s.id === id);
  const s = rows[0];
  if (!s) return null;
  const familyIds = (await db.query('SELECT family_id FROM student_families WHERE student_id = $1 ORDER BY family_id', [id])).rows.map(r => r.family_id);
  const families = familyIds.length ? (await db.query('SELECT * FROM families WHERE id = ANY($1::text[]) ORDER BY id', [familyIds])).rows : [];
  const mine = access.relation === 'parent' && access.familyId ? families.filter(f => f.id === access.familyId) : families;
  const birth = iso(s.birth_date);
  const phone = v => (v ? { value: v, text: formatPhone(v) } : null);
  return {
    student: {
      id: s.id, name: `${s.first_name_full || fullFirstName(s.first_name ?? '')} ${s.last_name}`.trim(), fullName: fullNameOf(s),
      firstName: s.first_name_full || fullFirstName(s.first_name ?? ''), lastName: s.last_name, firstNameEn: s.first_name_en ?? null, lastNameEn: s.last_name_en ?? null,
      group: s.group_name ?? null, yeshiva: s.yeshiva_name ?? null, kvutzaYear: s.kvutza_year ?? null,
      status: s.status ?? 'active', statusLabel: STATUS_LABEL[s.status ?? 'active'],
      phone: phone(s.phone), phoneAlt: phone(s.phone_alt), email: s.email ?? null,
      birthDate: birth, birthText: birth ? gregorianLong(birth) : null, birthHebrew: hebrewBirthText(s.birth_hebrew), birthHebrewSet: !!s.birth_hebrew,
      dorm: s.dorm_name ?? null, dormRoom: s.dorm_room ?? null, enrolledOn: iso(s.enrolled_on), enrolledHebrew: s.enrolled_on ? hebrewDate(iso(s.enrolled_on)) : null,
      photoVersion: s.photo_v == null ? null : Number(s.photo_v),
    },
    families: mine.map(f => ({ id: f.id, father: f.father_name ?? null, mother: f.mother_name ?? null, fatherPhone: phone(f.father_phone), motherPhone: phone(f.mother_phone),
      parentsPhoneAlt: phone(f.parents_phone_alt), fatherEmail: f.father_email ?? null, motherEmail: f.mother_email ?? null,
      fatherOccupation: f.father_occupation ?? null, motherOccupation: f.mother_occupation ?? null,
      address: f.address ?? null, city: f.city ?? null, country: f.country ?? null, postalCode: f.postal_code ?? null })),
  };
}

// ===== נוכחות =====
/** the status of a seder by its code, as the portal and the PDF get it (src/portal-pdf.mjs, CELL_TEXT has a text for each) */
export const CODE_STATUS = Object.freeze({ P: 'present', L: 'late', A: 'absent', R: 'approved', '-': 'none', S: 'suspended', C: 'cancelled', O: 'open' });

// ===== מוצאי שבת (plan 4.4 R2, the contract of section 3.1) =====
/** the label of a day that has a seder of מוצאי שבת, and the mark under that seder in its column (the portal and the PDF) */
export const MOTZASH_LABEL = 'מוצאי שבת';
export const MOTZASH_MARK = 'מוצ״ש';
/**
 * The sedarim of מוצאי שבת: counted in another seder's column (נגלה מוצ"ש counts in נגלה אחה"צ) and held on Saturday alone in
 * the weekly table (so after Shabbat: no seder is held during it). A seder counted in another that is held on other days too (a
 * test seder of the whole week inside חסידות ערב) is not one, also on its Saturdays (the review of #60, 2026-11-25).
 * Their slots come from slotsBetween, with the seder rules (round 23), so a Saturday where one was planned is in the days even
 * when nobody registered it: its cell is "–" (status 'none').
 * @param {{ sedarim: any[], schedules?: any[] }} config  the cache's base.config
 * @returns {Set<string>}
 */
export function motzashSedarim(config) {
  const days = new Map();
  for (const s of config?.schedules ?? []) { if (!days.has(s.seder_id)) days.set(s.seder_id, new Set()); days.get(s.seder_id).add(Number(s.weekday)); }
  return new Set((config?.sedarim ?? []).filter(s => columnIdOf(s) !== s.id && days.get(s.id)?.size === 1 && days.get(s.id).has(6)).map(s => s.id));
}
/** a session of a day the portal gets (buildAttendance's days) that is a seder of מוצאי שבת: it says so (motzash: true) */
export const isMotzash = s => s?.motzash === true;

/**
 * הסדרים של היום שהרישום שלהם עדיין פתוח לתלמיד הזה: הסדר התחיל, וחלון הרישום (סוף הסדר ועוד הדקות שבהגדרות, או הכלל
 * של הסדר והקבוצה) עוד לא נסגר. זה אותו חלון שבו רושם יכול לרשום (src/marks.mjs). סדר כזה מוצג "הרישום עדיין פתוח" ואינו
 * נספר, כי עד שהרושם מגיע לתלמיד הוא נראה חסר.
 */
async function openSedarim(db, base, id, today, now) {
  const slots = slotsBetween(base.config, today, today).filter(s => s.startsAt <= now);
  if (!slots.length) return new Set();
  const group = (await db.query('SELECT group_id FROM students WHERE id = $1', [id])).rows[0]?.group_id ?? null;
  const setting = base.settings.get('registration_window') ?? { mode: 'after_end', minutes: 10 };
  const rules = base.settings.get('registration_window_rules') ?? [];
  return new Set(slots.filter(s => now < registrationWindow(s, windowFor(rules, setting, s.sederId, group)).closes).map(s => s.sederId));
}

// ===== פרסום לילי =====
/** השעה (בשעון ניו יורק) שבה הנוכחות של יום מתפרסמת להורים: ברירת המחדל 23:00 (ההגדרה show.publishHour, 0 עד 23) */
export const PUBLISH_HOUR_DEFAULT = 23;
const validHour = h => (Number.isInteger(h) && h >= 0 && h <= 23 ? h : null);
/** השעה שקבע האדמין במסך "האזור האישי" (show.publishHour), או ברירת המחדל */
export async function publishHourOf(db) {
  const stored = await getSetting(db, 'portal', {});
  return validHour(stored?.show?.publishHour) ?? PUBLISH_HOUR_DEFAULT;
}
/**
 * היום האחרון שהנוכחות שלו כבר פורסמה להורים ('YYYY-MM-DD', ניו יורק): היום, אם השעה כבר הגיעה לשעת הפרסום; אחרת אתמול.
 * הכרטיס, ה־PDF והסיכומים התקופתיים מגיעים כולם עד היום הזה, כך שסדר שהמשגיח עוד לא אישר לא נראה להורים כחיסור.
 */
export function lastPublishedDay(now = new Date(), hour = PUBLISH_HOUR_DEFAULT) {
  const h = validHour(hour) ?? PUBLISH_HOUR_DEFAULT;
  const day = localDate(now);
  return now >= zonedTime(day, `${String(h).padStart(2, '0')}:00`) ? day : addDays(day, -1);
}

/**
 * הנוכחות של תלמיד אחד מתחילת השנה עד היום האחרון שפורסם.
 * @param {{ today?: string, now?: Date, publishHour?: number|null, from?: string|null, to?: string|null }} options
 *   publishHour: שעת הפרסום הלילי (ברירת המחדל: מההגדרות, 23). null: בלי השהיה (עד היום, כמו במערכת הרישום עצמה).
 * ההורים והתלמידים לא יודעים על איחורים (the user, calc-line round): כל איחור מוצג כנוכחות (P) ונספר כנוכחות, גם איחור ארוך
 *   כשהכלל "איחור ארוך" דלוק (הכלל חל רק על הצוות) וגם איחור שיש עליו אישור. מספר האיחורים והדקות לא נשלחים בכלל
 *   (בסיכומים late הוא 0, והאיחורים נכללים ב־present), כך שגרסה ישנה של האזור האישי ממשיכה לעבוד.
 *   rules.calcLine: שורת החישוב להורים, מוכנה להצגה כמו שהיא (src/attendance.mjs, calcLine).
 * סדר של היום שהרישום שלו עדיין פתוח (now לפני סוף חלון הרישום): הסטטוס open, והוא לא נספר באף סיכום עד שהחלון נסגר.
 *   אישור, ביטול והשהיה ידועים מראש ומוצגים כרגיל, אבל גם הם לא נספרים עד אז (כמו "יום שהסתיים" בסיכום התקופתי).
 *   A seder an approval covers is only status 'approved': nothing says which approval it is (no approvalId, no reason, no note).
 * מחזיר: sedarim (עמודות הסיכום), days (יום אחר יום, החדש ראשון), overall, bySeder, recent (14 הימים האחרונים), weeks, months.
 * כל סיכום: { attended, of, percent, color, present, late, absent, approved, none } (אחוז אחד; none: "–" בלי רישום או סדר שבוטל, לא בחישוב).
 *   תקופה ריקה מחזירה את אותו מבנה, עם אפסים.
 */
export async function buildAttendance(db, id, { today = localDate(), now = new Date(), publishHour, from = null, to = null } = {}) {
  const cache = cacheFor(db);
  const yearStart = await getSetting(db, 'report_start', '2026-10-12');
  const start = from && from > yearStart ? from : yearStart;
  // עד היום האחרון שפורסם להורים (היום רק משעת הפרסום, ברירת המחדל 23:00 ניו יורק)
  const hour = publishHour === undefined ? await publishHourOf(db) : publishHour;
  const published = hour === null ? today : lastPublishedDay(now, hour);
  const last = published < today ? published : today;
  const end = to && to < last ? to : last;
  // תקופה ריקה (תחילת השנה נקבעה לתאריך שעוד לא הגיע) או תלמיד שאין לו שורה בדוח: אותו מבנה בדיוק, עם אפסים.
  // האזור האישי קורא את overall, recent ו־rules בכל כרטיס, ולכן הם לא חסרים אף פעם.
  const base = await cache.base();
  const report = start <= end ? await cache.report(SYSTEM, { from: start, to: end, studentIds: [id] }) : null;
  const st = report?.students[0] ?? null;
  const sedarim = (report?.buckets ?? base.buckets).map(b => ({ id: b.id, name: b.name, shortName: b.shortName }));
  const rules = report?.rules ?? attendanceRules(base.settings.get('attendance_rules'));
  const inOverall = new Map(base.config.sedarim.map(s => [s.id, s.counts_in_overall !== false]));
  const bucketIndex = new Map(sedarim.map((b, i) => [b.id, i]));

  // סדרים של היום שהרישום שלהם עדיין פתוח (רק כשהתקופה מגיעה עד היום)
  const open = st && end === today ? await openSedarim(db, base, id, today, now) : new Set();

  // כל סדר שהתלמיד היה שייך בו לישיבה
  const sessions = [];
  if (st) report.slots.forEach((sl, j) => {
    const code = outsideCode(st.cells[j]);
    if (!code || code === '.') return;
    const pending = sl.date === today && open.has(sl.sederId);
    // calc-line round: every late is presence to the parents, shown and counted (also a long late, also with an approval),
    // so the seder agrees with the percentage. raw keeps the late for the absent streak (a late stops it).
    // בסדר שהרישום שלו פתוח: נוכח, איחור, חסר ו"לא התקיים רישום" עדיין אינם סופיים, ומוצגים "הרישום עדיין פתוח".
    const shown = pending && ['P', 'L', 'A', '-'].includes(code) ? 'O' : code === 'L' ? 'P' : code;
    sessions.push({ date: sl.date, sederId: sl.sederId, name: sl.name, shortName: sl.shortName, bucket: sl.bucket ?? sl.sederId, order: sl.order,
      code: shown, raw: pending ? 'O' : code, counted: pending ? 'O' : shown, overall: inOverall.get(sl.sederId) !== false });
  });

  /** סיכום של קבוצת סדרים: כללי, ולכל עמודת סיכום */
  const summarize = list => {
    const zero = () => ({ present: 0, late: 0, absent: 0, approved: 0, none: 0 });
    const all = zero();
    const per = sedarim.map(zero);
    // none: the seders the PDF shows as "–" (no register, or cancelled), for its column "ללא רישום". Never in the percentage.
    const KEY = { P: 'present', L: 'late', A: 'absent', R: 'approved', '-': 'none', C: 'none' };
    for (const x of list) {
      const k = KEY[x.counted];
      if (!k) continue;
      if (x.overall) all[k] += 1;
      const b = bucketIndex.get(x.bucket);
      if (b != null) per[b][k] += 1;
    }
    // every late is already counted as present (above): late stays 0, so an older portal still reads present + late
    const shape = c => { const s = summaryFromCounts(c, rules); return { attended: s.attended, of: s.denominator, percent: pct(s.actual), color: colorFor(s.actual),
      ...c, present: c.present + c.late, late: 0 }; };
    return { overall: shape(all), bySeder: Object.fromEntries(sedarim.map((b, i) => [b.id, shape(per[i])])) };
  };

  // ימים, החדש ראשון
  const byDate = new Map();
  for (const x of sessions) { if (!byDate.has(x.date)) byDate.set(x.date, []); byDate.get(x.date).push(x); }
  // A day with a seder of מוצאי שבת has label 'מוצאי שבת', and that seder motzash: true (both only there; an older portal ignores them)
  const motzashIds = motzashSedarim(base.config);
  const dates = [...byDate.keys()].sort().reverse();
  const days = dates.map(date => {
    const list = byDate.get(date).sort((a, b) => a.order - b.order).map(x => ({ sederId: x.sederId, bucket: x.bucket, name: x.name, shortName: x.shortName,
      status: CODE_STATUS[x.code] ?? 'none', ...(weekdayIndex(date) === 6 && motzashIds.has(x.sederId) ? { motzash: true } : {}) }));
    return { date, hebrew: hebrewDate(date, { style: 'short' }), weekday: weekdayName(date), ...(list.some(x => x.motzash) ? { label: MOTZASH_LABEL } : {}), sessions: list };
  });

  // שבועות (ראשון עד שבת) וחודשים עבריים
  const groups = (keyOf, labelOf) => {
    const map = new Map();
    for (const x of sessions) { const k = keyOf(x.date); if (!map.has(k)) map.set(k, []); map.get(k).push(x); }
    return [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([key, list]) => {
      const ds = [...new Set(list.map(x => x.date))].sort();
      return { key, ...labelOf(key, ds), from: ds[0], to: ds.at(-1), days: ds.length, ...summarize(list) };
    });
  };
  const weekStart = d => addDays(d, -weekdayIndex(d));
  const weeks = groups(weekStart, (key, ds) => {
    const parsha = parshaOf(addDays(key, 6));
    const full = key >= start && addDays(key, 6) <= end;
    return { title: parsha ? `פרשת ${parsha}` : `שבוע ${hebrewRange(ds[0], ds.at(-1))}`, range: hebrewRange(ds[0], ds.at(-1)), partial: !full };
  });
  // מפתח החודש העברי: היום הראשון שלו שמופיע בנתונים (כדי למיין נכון), והשם לתצוגה
  const firstOfMonth = new Map();
  for (const d of [...byDate.keys()].sort()) { const h = hebrewParts(d); const k = `${h.year}|${h.month}`; if (!firstOfMonth.has(k)) firstOfMonth.set(k, d); }
  const months = groups(d => { const h = hebrewParts(d); return firstOfMonth.get(`${h.year}|${h.month}`); }, key => {
    const h = hebrewParts(key);
    return { title: `${h.month} ${h.yearText}`, range: null, partial: false };
  });

  const recentFrom = addDays(end, -13);
  const recentList = sessions.filter(x => x.date >= recentFrom);
  const whole = summarize(sessions);
  return {
    from: start, to: end, fromHebrew: hebrewDate(start, { style: 'short' }), toHebrew: hebrewDate(end, { style: 'short' }),
    // lateAbsentAfter is always null here: the long-late rule is the staff's alone (to the parents a long late is presence), and an
    // older portal app builds a sentence about it from this field (null rather than missing, so it writes none)
    rules: { lateAbsentAfter: null, approvalMode: rules.approvalMode, calcLine: calcLine(rules, { audience: 'parents' }).line },
    // שעת הפרסום הלילי (null: בלי השהיה), כדי שהאזור האישי יאמר מתי יום מופיע
    publishHour: hour,
    sedarim, days, overall: whole.overall, bySeder: whole.bySeder,
    recent: { from: recentFrom, to: end, ...summarize(recentList) },
    weeks, months,
    // רצף החיסורים עד היום, בדיוק כמו בממשק החיצוני (src/integration.mjs): איחור, גם ארוך, עוצר את הרצף
    absentStreak: (() => { let n = 0; for (const x of [...sessions].reverse()) { if (x.raw === 'A') n++; else if (['P', 'L', 'R'].includes(x.raw)) break; } return n; })(),
  };
}
