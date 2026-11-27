// מנוע חישוב הנוכחות. קוד טהור, בלי מסד נתונים, כדי שאפשר יהיה לבדוק כל כלל בנפרד.
// הכללים: plan.md, סעיף 6.4.

/** @typedef {'present'|'late'|'absent'} MarkStatus */
/**
 * 'uncounted-present' / 'uncounted-late': התלמיד נרשם, אבל הסדר לא נספר (לא הגיע לסף, או שהרושם לא חתם על הצהרה כשהיא נדרשת).
 * 'suspended-marked': תלמיד מושהה שנרשם. לא נספר באחוזים, ומשמש רק כסימן שהוא חזר.
 * שלושתם מוצגים במערכת הרישום בלבד; באזור האישי הם "לא התקיים רישום" או "מושהה".
 * @typedef {'present'|'late'|'absent'|'approved'|'no-registration'|'suspended'|'not-eligible'|'cancelled'|'uncounted-present'|'uncounted-late'|'suspended-marked'} Cell
 */

/**
 * @typedef {object} Student
 * @property {string} id
 * @property {string|null} groupId
 * @property {string|null} [enrolledOn]   ISO date, inclusive
 * @property {string|null} [exitOn]       ISO date, exclusive (the exit day itself is not counted)
 * @property {{status: 'active'|'suspended'|'trial'|'left', startsOn: string}[]} [statusPeriods]
 */

/**
 * @typedef {object} Slot  a seder on a date
 * @property {string} date
 * @property {string} sederId
 * @property {number} order        seder sort order within the day
 * @property {string} [bucket]     seder id this slot is summed into (נגלה מוצ"ש -> נגלה אחה"צ)
 * @property {boolean} [countsInOverall]
 * @property {Set<string>|null} [cancelledFor]  group ids for which the seder was cancelled; null/undefined = none; contains '*' = all
 */

/**
 * @typedef {object} Approval
 * @property {string} id
 * @property {string[]} studentIds
 * @property {string} startsOn
 * @property {number} startOrder
 * @property {string} endsOn
 * @property {number} endOrder
 * @property {number[]|null} [recurrenceWeekdays]  0=Sunday
 * @property {string|null} [recurrenceUntil]
 * @property {boolean} [cancelled]
 */

/** @typedef {{kind: 'count'|'percent', value: number}} Threshold */

export const DEFAULT_THRESHOLD = Object.freeze({ kind: 'count', value: 15 });

const weekday = iso => new Date(iso + 'T12:00:00Z').getUTCDay();

/** סטטוס התלמיד בתאריך מסוים, לפי היסטוריית הסטטוסים. */
export function statusOn(student, date) {
  let current = 'active';
  const periods = [...(student.statusPeriods ?? [])].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  for (const period of periods) {
    if (period.startsOn <= date) current = period.status;
    else break;
  }
  return current;
}

/** האם התלמיד בכלל שייך לישיבה בתאריך (לפני הצטרפות או מיום העזיבה = לא). */
export function enrolledOn(student, date) {
  if (student.enrolledOn && date < student.enrolledOn) return false;
  if (student.exitOn && date >= student.exitOn) return false;
  return statusOn(student, date) !== 'left';
}

/** האם התלמיד נספר באחוזים בתאריך (מושהה = לא נספר). */
export function countedOn(student, date) {
  return enrolledOn(student, date) && statusOn(student, date) !== 'suspended';
}

/** האם אישור מכסה סדר מסוים. */
export function approvalCovers(approval, date, order) {
  if (approval.cancelled) return false;
  if (approval.recurrenceWeekdays?.length) {
    const until = approval.recurrenceUntil ?? approval.endsOn;
    if (date < approval.startsOn || date > until) return false;
    if (!approval.recurrenceWeekdays.includes(weekday(date))) return false;
    return order >= approval.startOrder && order <= approval.endOrder;
  }
  const afterStart = date > approval.startsOn || (date === approval.startsOn && order >= approval.startOrder);
  const beforeEnd = date < approval.endsOn || (date === approval.endsOn && order <= approval.endOrder);
  return afterStart && beforeEnd;
}

const slotKey = (date, sederId) => `${date}|${sederId}`;
export const markKey = (studentId, date, sederId) => `${studentId}|${date}|${sederId}`;

/**
 * הכנה לחישוב, פעם אחת לכל קבוצת נתונים: תלמידים לפי קבוצה, אישורים לפי תלמיד, ותקופות סטטוס ממוינות.
 * @param {{ students: Student[], approvals: Approval[] }} input
 */
export function prepareEngine({ students, approvals }) {
  const approvalsByStudent = new Map();
  for (const approval of approvals) {
    for (const id of approval.studentIds) {
      if (!approvalsByStudent.has(id)) approvalsByStudent.set(id, []);
      approvalsByStudent.get(id).push(approval);
    }
  }
  const byGroup = new Map();
  for (const student of students) {
    const group = student.groupId ?? `__solo:${student.id}`; // תלמיד בלי קבוצה מבודד
    if (!byGroup.has(group)) byGroup.set(group, []);
    byGroup.get(group).push({
      student,
      periods: [...(student.statusPeriods ?? [])].sort((a, b) => a.startsOn.localeCompare(b.startsOn)),
      approvals: approvalsByStudent.get(student.id) ?? [],
    });
  }
  return { byGroup };
}

function statusAt(periods, date) {
  let current = 'active';
  for (const period of periods) {
    if (period.startsOn <= date) current = period.status;
    else break;
  }
  return current;
}

/**
 * חישוב סדר אחד (תאריך + סדר) לכל הקבוצות. זה הלב של המנוע; גם computeCells וגם המטמון של השרת משתמשים בו.
 * @param {ReturnType<typeof prepareEngine>} prep
 * @param {Slot} slot
 * @param {(studentId: string) => MarkStatus|undefined} markOf
 * @param {Map<string, Threshold>} thresholds
 * @param {Threshold} defaultThreshold
 * @param {(student: Student, cell: Cell) => void} onCell
 * @param {(groupId: string, info: {held: boolean, marked: number, members: number}) => void} onHeld
 */
export function computeSlot(prep, slot, markOf, thresholds, defaultThreshold, onCell, onHeld) {
  const date = slot.date;
  for (const [groupId, members] of prep.byGroup) {
    // 0 = לא שייך לישיבה בתאריך, 1 = מושהה, 2 = נספר
    const kinds = new Array(members.length);
    const marks = new Array(members.length);
    let countedN = 0;
    let marked = 0;
    for (let i = 0; i < members.length; i++) {
      const { student, periods } = members[i];
      const status = statusAt(periods, date);
      const enrolled = !(student.enrolledOn && date < student.enrolledOn) && !(student.exitOn && date >= student.exitOn) && status !== 'left';
      const kind = !enrolled ? 0 : status === 'suspended' ? 1 : 2;
      kinds[i] = kind;
      if (kind === 1) marks[i] = markOf(student.id);       // מושהה: הרישום מוצג, לא נספר
      if (kind === 2) {
        countedN += 1;
        const m = markOf(student.id);
        marks[i] = m;
        // רק נוכח או מאחר בפועל קובע שהתקיים רישום. היעדרות ואישורים לא.
        if (m === 'present' || m === 'late') marked += 1;
      }
    }
    const threshold = thresholds.get(groupId) ?? defaultThreshold;
    const required = threshold.kind === 'percent'
      ? Math.max(1, Math.ceil((threshold.value / 100) * countedN))
      : threshold.value;
    const cancelled = !!slot.cancelledFor && (slot.cancelledFor.has('*') || slot.cancelledFor.has(groupId));
    // slot.undeclared: נדרשת הצהרת רושם לסדר הזה ואף רושם לא חתם. הרישום מוצג, אבל הסדר לא נספר.
    const reached = !cancelled && countedN > 0 && marked >= required;
    // הצהרה חסרה: לכל הקבוצות (undeclared) או רק לחלקן (undeclaredFor, הקבוצות שרושם רשם בהן ולא חתם)
    const missingDeclaration = slot.undeclared === true || !!slot.undeclaredFor?.has(groupId);
    const isHeld = reached && !missingDeclaration;
    onHeld(groupId, { held: isHeld, marked, members: countedN, undeclared: reached && !isHeld });

    for (let i = 0; i < members.length; i++) {
      let cell;
      if (kinds[i] === 0) cell = 'not-eligible';
      else if (cancelled) cell = 'cancelled';
      else if (kinds[i] === 1) cell = marks[i] === 'present' || marks[i] === 'late' ? 'suspended-marked' : 'suspended';
      else if (!isHeld) cell = marks[i] === 'present' ? 'uncounted-present' : marks[i] === 'late' ? 'uncounted-late' : 'no-registration';
      else {
        const mark = marks[i];
        if (mark === 'present' || mark === 'late') cell = mark;
        else cell = members[i].approvals.some(a => approvalCovers(a, date, slot.order)) ? 'approved' : 'absent';
      }
      // round 22 (the user: "אם יש גם אישור וגם איחור להציג את שניהם"): a late seder that an approval covers says so too,
      // so nobody reads a late without permission; a long late with an approval counts as the approvals do (summaryFromCounts)
      const lateApproved = cell === 'late' && members[i].approvals.some(a => approvalCovers(a, date, slot.order));
      onCell(members[i].student, cell, lateApproved);
    }
  }
}

/**
 * מחשב לכל תלמיד ולכל סדר את התא המוצג.
 * @param {{ students: Student[], slots: Slot[], marks: Map<string, MarkStatus>, approvals: Approval[],
 *           thresholds?: Map<string, Threshold>, defaultThreshold?: Threshold }} input
 * @returns {{ cells: Map<string, Cell>, held: Map<string, {held: boolean, marked: number, members: number}> }}
 *   cells by markKey; held by `${groupId}|${date}|${sederId}`
 */
export function computeCells({ students, slots, marks, approvals, thresholds = new Map(), defaultThreshold = DEFAULT_THRESHOLD }) {
  const prep = prepareEngine({ students, approvals });
  const cells = new Map();
  const held = new Map();
  for (const slot of slots) {
    computeSlot(prep, slot, id => marks.get(markKey(id, slot.date, slot.sederId)), thresholds, defaultThreshold,
      (student, cell) => cells.set(markKey(student.id, slot.date, slot.sederId), cell),
      (groupId, info) => held.set(`${groupId}|${slot.date}|${slot.sederId}`, info));
  }
  return { cells, held };
}

/**
 * סיכום לתלמיד על קבוצת סדרים: ספירות והאחוז.
 * @param {Iterable<Cell>} cellList
 */
export function summarize(cellList) {
  const c = { present: 0, late: 0, absent: 0, approved: 0 };
  for (const cell of cellList) if (cell in c) c[cell] += 1;
  return summaryFromCounts(c);
}

/**
 * כללי החישוב של האחוזים (ההגדרה attendance_rules). אותה הגדרה לצוות ולהורים (the user, calc-line round):
 * איחור נספר כנוכחות. היעדרות באישור אינה נספרת כנוכחות אף פעם; ההגדרה קובעת רק אם היא נכללת בחישוב.
 * lateAbsentAfter: איחור של יותר מ־X דקות אינו נספר כנוכחות (null = כל איחור נספר כנוכחות). הכלל חל רק על הצוות:
 *   אצל ההורים והתלמידים כל איחור הוא נוכחות (src/portal-card.mjs).
 * approvalMode: excluded (המתג "היעדרות באישור אינה נספרת כנוכחות" כבוי) = היעדרות באישור אינה נכללת בחישוב כלל ·
 *   separate (המתג דלוק, ברירת המחדל מ־2026-11-25) = היא נכללת בחישוב, ואינה נספרת כנוכחות.
 *   The default applies only when nothing was saved (no setting, or a setting without approvalMode); a saved excluded stays.
 *   The old choice present ("an approval counts as attendance") is gone: a stored present is read as excluded,
 *   and saving it is refused (src/staff.mjs).
 */
export const APPROVAL_MODES = Object.freeze(['excluded', 'separate']);
export const DEFAULT_RULES = Object.freeze({ lateAbsentAfter: null, approvalMode: 'separate' });
export function attendanceRules(value) {
  const v = value && typeof value === 'object' ? value : {};
  const late = v.lateAbsentAfter === '' || v.lateAbsentAfter == null ? null : Number(v.lateAbsentAfter);
  return {
    lateAbsentAfter: Number.isInteger(late) && late >= 0 && late <= 600 ? late : null,
    approvalMode: v.approvalMode == null ? DEFAULT_RULES.approvalMode : v.approvalMode === 'separate' ? 'separate' : 'excluded',
  };
}
/** האם איחור של כך וכך דקות אינו נספר כנוכחות (רק אצל הצוות) */
export const lateCountsAbsent = (minutes, rules) => rules.lateAbsentAfter != null && minutes != null && minutes > rules.lateAbsentAfter;

/** The label of the calculation line (bold in the PDF's new design, docs/pdf-design.md section 8) */
export const CALC_LABEL = 'חישוב אחוז הנוכחות:';
/**
 * שורת החישוב: מה נספר באחוז הנוכחות. בכל דוח, הדפסה, PDF, באזור האישי ובסיכומים, ורק מכאן (הטקסט לא מועתק לשום מקום).
 * audience 'parents': איחור תמיד נספר כנוכחות (ההורים והתלמידים לא יודעים על איחורים), גם כשהכלל "איחור ארוך" דלוק.
 * audience 'staff': כשהכלל "איחור ארוך" דלוק, החלק על האיחור אומר זאת.
 * @param {{ lateAbsentAfter?: number|null, approvalMode?: string }} rules
 * @param {{ audience?: 'parents'|'staff' }} [options]
 * @returns {{ label: string, text: string, line: string }} line = label, רווח, text
 */
export function calcLine(rules, { audience = 'staff' } = {}) {
  const r = attendanceRules(rules);
  const late = audience === 'staff' && r.lateAbsentAfter != null
    ? `איחור נספר כנוכחות, חוץ מאיחור של יותר מ־${r.lateAbsentAfter} דקות, שאינו נספר כנוכחות.`
    : 'איחור נספר כנוכחות.';
  const rest = r.approvalMode === 'separate'
    ? 'היעדרות באישור אינה נספרת כנוכחות. סדר שלא התקיים בו רישום אינו נכלל בחישוב כלל.'
    : 'היעדרות באישור, וסדר שלא התקיים בו רישום, אינם נכללים בחישוב כלל.';
  const text = `${late} ${rest}`;
  return { label: CALC_LABEL, text, line: `${CALC_LABEL} ${text}` };
}

/**
 * אותו סיכום, מספירות מוכנות: { present, late, absent, approved }. אחוז אחד (actual): נוכחות מתוך מה שנכלל בחישוב.
 * (calc-line round: no "with approvals" figure anywhere, the students' bot included.)
 */
export function summaryFromCounts(c, rules = DEFAULT_RULES) {
  const attended = c.present + c.late;
  const denominator = attended + c.absent + (rules.approvalMode === 'separate' ? c.approved : 0);
  return {
    ...c,
    attended,
    denominator,
    actual: denominator ? attended / denominator : null,
  };
}

/** צבע לפי האחוז המדויק (לא המעוגל): ירוק מעל 70%, צהוב מעל 40% ועד 70% כולל, אדום 40% ומטה. */
export function colorFor(ratio) {
  if (ratio == null) return 'none';
  if (ratio > 0.7) return 'green';
  if (ratio > 0.4) return 'yellow';
  return 'red';
}

/** תצוגת אחוז: אחוז אחד בלבד (בלי שורה שנייה של "כולל אישורים") */
export function percentLabel(summary) {
  return { primary: summary.actual == null ? '—' : `${Math.round(summary.actual * 100)}%` };
}

/**
 * סיכום לפי "דלי" סדרים: כל סדר נספר בדלי שלו (summary bucket), למשל נגלה מוצ"ש בתוך נגלה אחה"צ.
 * @param {Map<string, Cell>} cells
 * @param {Slot[]} slots
 * @param {string} studentId
 * @param {{ from?: string, to?: string, sederIds?: Set<string> }} [filter]  sederIds refers to buckets
 */
export function studentSummary(cells, slots, studentId, filter = {}) {
  const selected = [];
  for (const slot of slots) {
    if (filter.from && slot.date < filter.from) continue;
    if (filter.to && slot.date > filter.to) continue;
    if (slot.countsInOverall === false && !filter.sederIds) continue;
    const bucket = slot.bucket ?? slot.sederId;
    if (filter.sederIds && !filter.sederIds.has(bucket)) continue;
    const cell = cells.get(markKey(studentId, slot.date, slot.sederId));
    if (cell) selected.push(cell);
  }
  return summarize(selected);
}
