// הגיליון החי ב־Google Sheets ("נוכחות תשפ״ז מתעדכן"), במבנה של הגיליון הישן, מהנתונים של מערכת הרישום.
// שתי לשוניות: "סיכומי תקופות" (שבועות וחודשים) ו"רישום יומי" (סדר־סדר).
//
// מהמערכת לגיליון: כל שינוי במערכת (רישום, אישור, ביטול) נכתב לגיליון תוך שניות: המערכת מזהה אותו ביומן השינויים (change_log),
//   ממתינה כמה שניות אחרי השינוי האחרון (כדי לאסוף סדר שלם), וכותבת רק את המשבצות שהשתנו.
//   כתיבה מלאה: כשהמבנה משתנה (יום חדש, תלמיד חדש, מיון שורות בגיליון), פעם בלילה, וב"רענון עכשיו".
// מהגיליון למערכת ("רישום יומי"): מי שיש לו הרשאת עריכה לקובץ יכול לשנות משבצת בימים האחרונים (ברירת מחדל: 14):
//   V = נוכח · X = נעדר · מספר = איחור בדקות · A (או א / ר) = אישור לסדר הזה, והערה על המשבצת נשמרת כהערת האישור · ריק = ניקוי
//   בדיקה זולה (שעת השינוי האחרון של הקובץ ב־Drive) כל פחות מדקה; את המשבצות קוראים רק כשהקובץ השתנה אחרי הכתיבה שלנו.
//   קליטה אוטומטית (ברירת מחדל), או רק ברענון ידני: כפתור במערכת, או תיבת הסימון "רענון עכשיו" בראש הלשונית.
//   עד הרענון השינוי נשאר בגיליון (גם בכתיבה מלאה), ושינויים אחרים מהמערכת ממשיכים להיכתב סביבו.
// התנגשות (אותה משבצת השתנתה גם במערכת וגם בגיליון): אישור מנצח תמיד חיסור, לשני הכיוונים. אחרת קובע השינוי האחרון שבוצע:
//   שעת השינוי במערכת (שעת הרישום / האישור) מול שעת העריכה בגיליון (שעת השינוי של הקובץ ב־Drive כשהעריכה נראתה לראשונה).
//   ערך לא מוכר נדחה, והמשבצת חוזרת לערך שבמערכת. כל שינוי מהגיליון נרשם ביומן הפעולות בשם "גיליון Google".
import crypto from 'node:crypto';
import { audit, getSetting } from './store.mjs';
import { recordFault } from './faults.mjs';
import { can } from './permissions.mjs';
import { attendanceReport } from './staff.mjs';
import { createApproval } from './approvals.mjs';
import { createGoogleApi } from './sheets.mjs';
import { loadToken } from './integrations/google.mjs';
import { localDate } from './schedule.mjs';
import { cacheFor } from './cache.mjs';
import { hebrewDate, hebrewParts, hebrewMonth, weekdayIndex, addDays } from '../public/hebrew.mjs';
import { summaryFromCounts, lateCountsAbsent, calcLine } from './attendance.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';

/** מי שמבצע את השינויים שמגיעים מהגיליון */
export const SHEET_USER = Object.freeze({ id: 'sheet:live', role: 'admin', scopeAll: true, overrides: new Map(), displayName: 'גיליון Google' });

export const TAB_DAILY = 'רישום יומי';
export const TAB_SUMMARY = 'סיכומי תקופות';
// עמודה A (מוסתרת): מזהה התלמיד. שם המשפחה הוא קישור לכרטיס התלמיד במערכת.
const FIXED = ['id', 'ישיבה', 'משפחה', 'שם פרטי', 'נוכחות כללית', 'שבוע קודם', 'חודש עברי קודם'];
const FIRST_DATA_COL = FIXED.length;        // H
// שורות 1–3: כותרת והסבר קצר · 4: יום / תקופה · 5: שמות העמודות · 6 (מוסתרת): מזהה הסדר בכל עמודה · 7: התלמיד הראשון
const GROUP_ROW = 3, HEAD_ROW = 4, KEY_ROW = 5, FIRST_ROW = 6;
const LEGACY = { keyRow: 6, firstRow: 7, firstCol: 9 };     // המבנה שלפני סבב 9 (לקריאה אחת לפני הכתיבה המלאה הראשונה)
const REFRESH = { row: 1, col: 1, a1: 'B2', on: 'רענון' };  // תיבת הסימון "רענון עכשיו" בלשונית "רישום יומי"
const FORMAT_VERSION = 3;   // סבב 10: V בולט כמו X, אישור בסגול
export const LAYOUT = Object.freeze({ KEY_ROW, FIRST_ROW, FIRST_DATA_COL, REFRESH_ROW: REFRESH.row, REFRESH_COL: REFRESH.col, REFRESH_ON: REFRESH.on });

const SYMBOL = { P: 'V', A: 'X', R: 'ר', '-': '—', p: '—', l: '—', S: 'מושהה', s: 'מושהה', '.': '·', C: 'בוטל', '': '' };
const rgb = hex => ({ red: parseInt(hex.slice(1, 3), 16) / 255, green: parseInt(hex.slice(3, 5), 16) / 255, blue: parseInt(hex.slice(5, 7), 16) / 255 });
const C = { text: rgb('#202124'), note: rgb('#5f6368'), faint: rgb('#9aa0a6'), fainter: rgb('#bdc1c6'), head: rgb('#f1f3f4'), editHead: rgb('#fef3c7'), sep: rgb('#c4c7c5'),
  white: rgb('#ffffff'), band: rgb('#f8f9fa'), green: rgb('#e6f4ea'), greenText: rgb('#188038'), yellow: rgb('#fef7e0'), amberText: rgb('#b06000'),
  red: rgb('#fce8e6'), redText: rgb('#c5221f'), blue: rgb('#e8f0fe'), blueText: rgb('#1967d2'), purple: rgb('#f3e8fd'), purpleText: rgb('#8430ce'), greenStrong: rgb('#ceead6') };

const colName = i => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const hash = v => crypto.createHash('sha1').update(JSON.stringify(v)).digest('base64url').slice(0, 10);
const shortDate = iso => hebrewDate(iso).replace(/ תשפ״\S+$/, '').replace(/ תש\S+$/, '');
const splitCk = ck => { const k = ck.indexOf('|'); return [ck.slice(0, k), ck.slice(k + 1)]; };

/** הערך שנכתב למשבצת יומית. round 22: a late seder with an approval shows both, "ר44" */
export function cellValue(code, minutes, approved = false) {
  if (code === 'L' && approved) return minutes != null ? `ר${minutes}` : 'ר איחור';
  if (code === 'L') return minutes != null ? minutes : 'איחור';
  return SYMBOL[code] ?? '';
}

/** מה שאדם כתב במשבצת: { status } / { approval } / { clear } / null (לא מוכר) */
export function parseEdit(raw) {
  const v = String(raw ?? '').trim();
  if (v === '') return { clear: true };
  if (/^[vV✓ו]$/.test(v)) return { status: 'present' };
  if (/^[xX✗]$/.test(v)) return { status: 'absent' };
  if (/^[aAאר]$/.test(v) || v === 'אישור') return { approval: true };
  if (/^\d{1,3}$/.test(v) && Number(v) <= 600) return { status: 'late', minutes: Number(v) };
  // round 22: "ר44" = late 44 minutes on a seder that has an approval (the approval itself is kept as it is in the system)
  if (/^ר\s?\d{1,3}$/.test(v) && Number(v.replace(/\D/g, '')) <= 600) return { status: 'late', minutes: Number(v.replace(/\D/g, '')) };
  return null;
}
const same = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();

// ===== אימות הקלט במשבצות שאפשר לערוך =====
// מקבל כל ערך שהמערכת עצמה כותבת (V, X, ר, —, ·, מושהה, בוטל, איחור, דקות איחור) וכל מה שמותר להקליד. רק ערך אחר מסומן.
const TYPED = ['V', 'v', '✓', 'ו', 'X', 'x', '✗', 'A', 'a', 'א', 'ר', 'אישור'];
const WRITTEN = [...Object.values(SYMBOL), 'איחור'].filter(Boolean);
const reEscape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const VALID_PATTERN = `^(${[...new Set([...TYPED, ...WRITTEN, 'ר איחור'])].map(reEscape).join('|')}|[0-9]{1,3}|ר ?[0-9]{1,3})$`;
const VALID_RE = new RegExp(VALID_PATTERN);
/** האם הגיליון יקבל את הערך בלי לסמן אותו (אותו כלל כמו הנוסחה שבגיליון) */
export const acceptsValue = v => { const s = String(v ?? '').trim(); return s === '' || VALID_RE.test(s); };
const validationRule = ref => ({
  condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: `=OR(LEN(TRIM(TO_TEXT(${ref})))=0,REGEXMATCH(TRIM(TO_TEXT(${ref})),"${VALID_PATTERN}"))` }] },
  strict: false, showCustomUi: false, inputMessage: 'V נוכח · X נעדר · מספר = דקות איחור · A אישור (הערה על המשבצת) · ריק = ניקוי' });

/**
 * @param {{ db: any, cipher: any, routes: Record<string, Function>, demo?: boolean, api?: Function, tokenOf?: Function, account?: string, baseUrl?: string, now?: () => Date,
 *           debounceMs?: number, maxWaitMs?: number, watchMs?: number, pollMs?: number, deepMs?: number, onReady?: (live: any) => void }} deps
 */
export function liveSheet({ db, cipher, routes, demo = false, api = token => createGoogleApi(token), tokenOf = loadToken, account = 'hanhala', baseUrl = process.env.PUBLIC_URL || 'https://rishum.school.example', now = () => new Date(),
  debounceMs = 2000, maxWaitMs = 5000, watchMs = 2000, pollMs = 5000, deepMs = 10 * 60_000, onReady }) {
  // ההגדרות (איזה גיליון, ימי עריכה, אופן הקליטה) ב־settings; מצב הסנכרון, שנכתב אחרי כל שליחה, בטבלה live_sheet_state (בלי change_log)
  const CONFIG = ['id', 'url', 'gids', 'editDays', 'importMode', 'createdAt', 'createdBy'];
  const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
  const stable = v => (v && typeof v === 'object' && !Array.isArray(v) ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v));
  async function state() {
    const cfg = await getSetting(db, 'live_sheet', null);
    if (!cfg?.id) return cfg ?? null;
    const sync = (await db.query("SELECT value FROM live_sheet_state WHERE key = 'main'")).rows[0]?.value;
    return sync?.id === cfg.id ? { ...cfg, ...sync, ...pick(cfg, CONFIG) } : cfg;       // לפני הסבב הראשון: מה שנשמר ב־settings בגרסה הקודמת
  }
  async function saveState(next) {
    const config = pick(next, CONFIG);
    if (stable(await getSetting(db, 'live_sheet', null)) !== stable(config)) {
      await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', ['live_sheet', JSON.stringify(config)]);
    }
    const sync = Object.fromEntries(Object.entries(next).filter(([k]) => !CONFIG.includes(k)));
    await db.query("INSERT INTO live_sheet_state (key, value, updated_at) VALUES ('main', $1, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [JSON.stringify({ ...sync, id: next.id })]);
  }
  // בזיכרון בלבד: חתימות של כל תקופה בלשונית הסיכומים (כדי לכתוב רק את התקופה שהשתנתה), ומצב הבדיקות
  const mem = { sheet: null, blocks: new Map(), lastDeep: 0, wroteSinceDeep: false, lastCheck: null, lastPush: null, lastSafety: Date.now(), pausedUntil: 0, has: null, hasAt: 0 };

  // כל סבב, וכל שינוי בהגדרות, רץ אחד אחרי השני
  let chain = Promise.resolve();
  const exclusive = fn => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };

  async function client() {
    const token = await tokenOf(account);
    if (!token) throw fail(409, 'חשבון Google של ההנהלה עדיין לא חובר.');
    return api(token);
  }
  const driveMeta = async (call, id) => call('GET', `${DRIVE}/${encodeURIComponent(id)}?fields=modifiedTime&supportsAllDrives=true`);

  // ===== הנתונים =====
  async function model(cfg) {
    const today = localDate(now());
    const from = await getSetting(db, 'report_start', '2026-10-12');
    const report = await attendanceReport(db, SHEET_USER, { from, to: today });
    const names = new Map((await db.query('SELECT id, last_name, first_name, exit_on::text AS exit_on FROM students')).rows.map(r => [r.id, r]));
    // תלמידים נוכחיים: שייכים לישיבה לפחות בחלק מהתקופה, ולא יצאו עד היום
    const students = report.students.filter(s => !(names.get(s.id)?.exit_on && names.get(s.id).exit_on <= today) && s.cells.some(c => c && c !== '.'))
      .sort((a, b) => String(a.yeshiva ?? 'ת').localeCompare(String(b.yeshiva ?? 'ת'), 'he') || String(names.get(a.id)?.last_name ?? '').localeCompare(String(names.get(b.id)?.last_name ?? ''), 'he')
        || String(names.get(a.id)?.first_name ?? '').localeCompare(String(names.get(b.id)?.first_name ?? ''), 'he'));
    const rules = report.rules;
    const buckets = report.buckets;
    const slots = report.slots.map((s, i) => ({ ...s, i, key: `${s.date}|${s.sederId}` }));
    // תקופות: השבוע הקודם (ראשון עד שישי) והחודש העברי הקודם, לפי התאריך של היום
    const weekStart = addDays(today, -weekdayIndex(today));
    const prevWeek = [addDays(weekStart, -7), addDays(weekStart, -1)];
    const thisMonth = hebrewMonth(today);
    const prevMonth = hebrewMonth(thisMonth.prev);
    const monthRange = [prevMonth.days[0], prevMonth.days.at(-1)];
    // שבועות מתחילת השנה (ראשון עד שישי), וסיכום חודש אחרי השבוע שבו החודש נגמר
    const blocks = [];
    for (let w = addDays(from, -weekdayIndex(from)); w <= today; w = addDays(w, 7)) {
      const end = addDays(w, 5);
      const partial = w < from || end > today;
      blocks.push({ kind: 'week', range: [w < from ? from : w, end > today ? today : end], title: `${shortDate(w < from ? from : w)} – ${shortDate(end > today ? today : end)}${partial ? ' · חלקי' : ''}` });
      // round 15: a month that ended inside this week (Sunday to Shabbat). Before, only the month of the week's Friday was looked
      // at, so a month that ended on Sunday to Thursday (Cheshvan 5787) got no summary at all.
      for (const mEnd of [...new Set([w, addDays(w, 6)].map(d => hebrewMonth(d).days.at(-1)))]) {
        if (mEnd < w || mEnd > addDays(w, 6) || mEnd >= today || mEnd < from) continue;
        const mo = hebrewMonth(mEnd);
        blocks.push({ kind: 'month', range: [mo.days[0] < from ? from : mo.days[0], mEnd], title: `חודש ${hebrewParts(mEnd).month}` });
      }
    }
    // round 15: the month so far, after the last week
    if (thisMonth.days[0] <= today) blocks.push({ kind: 'month', range: [thisMonth.days[0] < from ? from : thisMonth.days[0], today], title: `חודש ${hebrewParts(today).month} · חלקי` });
    // מעבר אחד על הסדרים של כל תלמיד (ולא מעבר לכל תקופה ולכל סדר בנפרד)
    const inside = ([a, b], d) => d >= a && d <= b;
    const bucketPos = new Map(buckets.map((x, i) => [x.id, i]));
    const slotInfo = slots.map(sl => ({ week: inside(prevWeek, sl.date), month: inside(monthRange, sl.date), overall: sl.countsInOverall !== false,
      bucket: bucketPos.get(sl.bucket ?? sl.sederId) ?? -1, blocks: blocks.flatMap((b, k) => (inside(b.range, sl.date) ? [k] : [])) }));
    const zero = () => ({ present: 0, late: 0, absent: 0, approved: 0 });
    const rows = students.map(s => {
      const n = names.get(s.id) ?? {};
      const overall = zero(), week = zero(), month = zero();
      const per = blocks.map(() => ({ total: zero(), per: buckets.map(zero) }));
      for (const sl of slots) {
        const code = s.cells[sl.i];
        const kind = code === 'P' ? 'present' : code === 'L' ? (lateCountsAbsent(s.minutes[sl.i], rules) ? (s.approved?.[sl.i] ? 'approved' : 'absent') : 'late') : code === 'A' ? 'absent' : code === 'R' ? 'approved' : null;
        if (!kind) continue;
        const info = slotInfo[sl.i];
        if (info.overall) overall[kind]++;
        if (info.week) week[kind]++;
        if (info.month) month[kind]++;
        for (const k of info.blocks) { per[k].total[kind]++; if (info.bucket >= 0) per[k].per[info.bucket][kind]++; }
      }
      return { id: s.id, yeshiva: s.yeshiva ?? '', last: n.last_name ?? '', first: n.first_name ?? '',
        overall: summaryFromCounts(overall, rules), week: summaryFromCounts(week, rules), month: summaryFromCounts(month, rules),
        daily: slots.map(sl => cellValue(s.cells[sl.i], s.minutes[sl.i], !!s.approved?.[sl.i])),
        periods: per.map(p => ({ per: p.per.map(c => summaryFromCounts(c, rules)), total: summaryFromCounts(p.total, rules) })) };
    });
    const editFrom = addDays(today, -((cfg?.editDays ?? 14) - 1));
    const k = slots.findIndex(sl => sl.date >= editFrom);
    return { today, from, slots, buckets, blocks, rows, prevWeek, prevMonth, editFrom, firstEdit: k < 0 ? slots.length : k, rules };
  }

  // ===== בניית התאים =====
  const FIELDS = 'userEnteredValue,note,userEnteredFormat.numberFormat';
  const str = v => ({ userEnteredValue: { stringValue: String(v ?? '') } });
  const num = v => ({ userEnteredValue: { numberValue: v } });
  const PCT_FMT = { numberFormat: { type: 'PERCENT', pattern: '0%' } };
  const pctCell = sum => (sum.actual == null ? str('—') : { userEnteredValue: { numberValue: Math.round(sum.actual * 1000) / 1000 }, userEnteredFormat: PCT_FMT });
  const quote = s => String(s ?? '').replace(/"/g, '""');
  const link = (url, text) => ({ userEnteredValue: { formulaValue: `=HYPERLINK("${quote(url)}","${quote(text)}")` } });
  const daily = v => (typeof v === 'number' ? num(v) : str(v));
  const typed = v => (/^\s*\d{1,3}\s*$/.test(String(v)) ? num(Number(v)) : str(v));     // ערך שאדם הקליד, כפי שהוא
  const cardUrl = id => `${baseUrl}/student/${encodeURIComponent(id)}/attendance`;
  const fixedCells = r => [str(r.id), str(r.yeshiva), r.last ? link(cardUrl(r.id), r.last) : str(''), str(r.first), pctCell(r.overall), pctCell(r.week), pctCell(r.month)];
  const blockCells = p => [...p.per.map(x => str(x.denominator ? `${x.attended} / ${x.denominator}` : '—')), pctCell(p.total)];
  const update = (sheetId, rowIndex, columnIndex, values, fields = FIELDS) => ({ updateCells: { start: { sheetId, rowIndex, columnIndex }, rows: [{ values }], fields } });
  const stamp = m => `נתונים עד ${hebrewDate(m.today)} · עודכן ${new Intl.DateTimeFormat('he-IL', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).format(now())}`;

  // חתימות לזיהוי שינויים: הסיכומים הקבועים, הימים שכבר לא נערכים, וכל תקופה בלשונית הסיכומים
  const pctSig = s => (s.actual == null ? '-' : `${Math.round(s.actual * 1000)}`);
  const fixedSig = r => hash([r.yeshiva, r.last, r.first, pctSig(r.overall), pctSig(r.week), pctSig(r.month)]);
  const oldSig = (m, r) => hash(r.daily.slice(0, m.firstEdit));
  const blockSig = p => hash([p.per.map(x => `${x.attended}/${x.denominator}`), pctSig(p.total)]);

  function headRows(m, tab, cfg, otherGid) {
    const isDaily = tab === TAB_DAILY;
    const editable = m.firstEdit < m.slots.length;
    const notes = isDaily
      ? ['V נוכח · X נעדר · מספר = דקות איחור · ר אישור · — לא היה רישום לקבוצה · · לא בישיבה באותו יום',
        editable ? `אפשר לתקן ${m.editFrom >= m.today ? 'את היום' : `מ${shortDate(m.editFrom)}`} (העמודות המסומנות בצהוב): V / X / מספר / A = אישור, הערה על המשבצת = הערת האישור / ריק = ניקוי${cfg.importMode === 'manual' ? ' · נקלט במערכת ברענון' : ''}` : 'הגיליון לקריאה בלבד']
      : [`מ${hebrewDate(m.from)} · שבוע קודם: ${shortDate(m.prevWeek[0])} – ${shortDate(m.prevWeek[1])} · חודש קודם: ${m.prevMonth.title}`, calcLine(m.rules, { audience: 'staff' }).line];
    const r0 = [str(''), str(isDaily ? 'רישום יומי · נוכחות לפי סדרים' : 'סיכומי נוכחות לתקופות'), str(''), str(''), str(stamp(m)), str(''), str(''),
      otherGid != null ? link(`#gid=${otherGid}`, isDaily ? 'מעבר לסיכומי תקופות ←' : 'מעבר לרישום יומי ←') : str('')];
    const r1 = [str(''), str(''), str(isDaily ? 'רענון עכשיו' : ''), str(''), str(notes[0])];
    const r2 = [str(''), str(''), str(''), str(''), str(notes[1])];
    const groupHead = [str(''), str('תלמיד'), str(''), str(''), str('נוכחות'), str(''), str('')];
    const colHead = FIXED.map(h => str(h));
    const keys = FIXED.map(() => str(''));
    if (isDaily) {
      let prev = null;
      for (const sl of m.slots) {
        groupHead.push(str(sl.date !== prev ? `${['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'][weekdayIndex(sl.date)]} ${shortDate(sl.date)}` : ''));
        prev = sl.date;
        colHead.push(str(sl.shortName)); keys.push(str(sl.key));
      }
    } else {
      for (const b of m.blocks) {
        m.buckets.forEach((x, i) => { groupHead.push(str(i === 0 ? b.title : '')); colHead.push(str(x.shortName ?? x.name)); keys.push(str(`${b.kind}|${b.range[0]}|${x.id}`)); });
        groupHead.push(str('')); colHead.push(str('סה״כ')); keys.push(str(`${b.kind}|${b.range[0]}|total`));
      }
    }
    return [r0, r1, r2, groupHead, colHead, keys];
  }

  /** שורת תלמיד מלאה. במשבצת עם שינוי מהגיליון שעוד לא נקלט (קליטה ברענון) נשאר מה שהאדם כתב, עם ההערה שלו */
  function studentRow(m, r, tab, keep) {
    if (tab !== TAB_DAILY) return [...fixedCells(r), ...r.periods.flatMap(blockCells)];
    return [...fixedCells(r), ...m.slots.map(sl => {
      const p = keep?.get(`${r.id}|${sl.key}`);
      return p ? { ...typed(p.v), ...(p.note ? { note: p.note } : {}) } : daily(r.daily[sl.i]);
    })];
  }

  /** מבנה הגיליון (מי בכל שורה, ואיזה סדר בכל עמודה): שינוי בו מחייב כתיבה מלאה */
  const layoutOf = (m, cfg) => hash([m.rows.map(r => r.id), m.slots.map(s => s.key), m.blocks.map(b => b.title), m.editFrom, cfg.importMode ?? 'auto', FORMAT_VERSION]);
  const gridOf = m => ({ keyRow: KEY_ROW, firstRow: FIRST_ROW, window: { first: FIRST_DATA_COL + m.firstEdit, count: m.slots.length - m.firstEdit } });

  // ===== עיצוב =====
  /** עיצוב חדש לגיליון קיים (פעם אחת לכל גרסת עיצוב): מוחק את הכללים הישנים וקובע את החדשים */
  async function resetFormat(call, cfg) {
    const info = await call('GET', `${SHEETS}/${cfg.id}?fields=sheets(properties(sheetId),conditionalFormats(ranges(sheetId)),bandedRanges(bandedRangeId))`);
    const req = [];
    const mine = [cfg.gids.summary, cfg.gids.daily];
    for (const s of info.sheets ?? []) {
      const gid = s.properties?.sheetId;
      if (!mine.includes(gid)) continue;
      for (let i = (s.conditionalFormats ?? []).length - 1; i >= 0; i--) req.push({ deleteConditionalFormatRule: { sheetId: gid, index: i } });
      for (const b of s.bandedRanges ?? []) req.push({ deleteBanding: { bandedRangeId: b.bandedRangeId } });
    }
    for (const gid of mine) {
      const isDaily = gid === cfg.gids.daily;
      const area = (r0, c0, c1) => ({ sheetId: gid, startRowIndex: r0, startColumnIndex: c0, ...(c1 != null ? { endColumnIndex: c1 } : {}) });
      const rows = (a, b) => ({ sheetId: gid, dimension: 'ROWS', startIndex: a, ...(b != null ? { endIndex: b } : {}) });
      req.push(
        // הכל מתחיל נקי: גופן 10, אמצע, בלי צבעים וקווים מהעיצוב הקודם
        { repeatCell: { range: { sheetId: gid }, cell: { userEnteredFormat: { verticalAlignment: 'MIDDLE', wrapStrategy: 'CLIP', textFormat: { fontSize: 10, foregroundColor: C.text } } }, fields: 'userEnteredFormat' } },
        { updateDimensionProperties: { range: rows(0), properties: { hiddenByUser: false, pixelSize: 21 }, fields: 'hiddenByUser,pixelSize' } },
        { updateDimensionProperties: { range: { sheetId: gid, dimension: 'COLUMNS', startIndex: 0 }, properties: { hiddenByUser: false }, fields: 'hiddenByUser' } },
        { updateDimensionProperties: { range: rows(0, 1), properties: { pixelSize: 30 }, fields: 'pixelSize' } },
        { updateDimensionProperties: { range: rows(1, 3), properties: { pixelSize: 19 }, fields: 'pixelSize' } },
        { updateDimensionProperties: { range: rows(GROUP_ROW, HEAD_ROW + 1), properties: { pixelSize: 24 }, fields: 'pixelSize' } },
        { addBanding: { bandedRange: { range: area(FIRST_ROW, 1, FIRST_DATA_COL), rowProperties: { firstBandColor: C.white, secondBandColor: C.band } } } });
      // אחוזים: ירוק מעל 70%, צהוב מעל 40%, אדום מתחת (כמו במערכת), בגוונים בהירים
      const ref = `E${FIRST_ROW + 1}`;
      const pctRanges = isDaily ? [area(FIRST_ROW, 4, 7)] : [area(FIRST_ROW, 4, 7), area(FIRST_ROW, FIRST_DATA_COL)];
      const pct = (formula, color) => ({ addConditionalFormatRule: { rule: { ranges: pctRanges, booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: formula }] }, format: { backgroundColor: color } } }, index: 0 } });
      req.push(pct(`=AND(ISNUMBER(${ref}),${ref}>0.7)`, C.green), pct(`=AND(ISNUMBER(${ref}),${ref}>0.4,${ref}<=0.7)`, C.yellow), pct(`=AND(ISNUMBER(${ref}),${ref}<=0.4)`, C.red));
      if (isDaily) {
        // רישום יומי: נוכח בטקסט ירוק בלבד (רוב המשבצות), וצבע רקע רק לחריגים: חיסור, אישור, איחור
        const cells = [area(FIRST_ROW, FIRST_DATA_COL)];
        const eq = (v, format) => ({ addConditionalFormatRule: { rule: { ranges: cells, booleanRule: { condition: { type: 'TEXT_EQ', values: [{ userEnteredValue: v }] }, format } }, index: 0 } });
        const dataRef = `${colName(FIRST_DATA_COL)}${FIRST_ROW + 1}`;
        req.push(eq('V', { backgroundColor: C.green, textFormat: { bold: true, foregroundColor: C.greenText } }), eq('X', { textFormat: { bold: false, foregroundColor: C.redText } }),
          eq('ר', { backgroundColor: C.purple, textFormat: { bold: true, foregroundColor: C.purpleText } }), eq('—', { textFormat: { foregroundColor: C.faint } }), eq('·', { textFormat: { foregroundColor: C.fainter } }),
          eq('מושהה', { textFormat: { foregroundColor: C.faint } }), eq('בוטל', { textFormat: { foregroundColor: C.faint } }),
          { addConditionalFormatRule: { rule: { ranges: cells, booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: `=ISNUMBER(${dataRef})` }] }, format: { backgroundColor: C.yellow, textFormat: { foregroundColor: C.amberText } } } }, index: 0 } });
      }
    }
    return req;
  }

  /** עיצוב שתלוי בנתונים (רוחב עמודות, כותרות, קווי הפרדה בין ימים / תקופות): בכל כתיבה מלאה */
  function layoutFormat(gid, m, isDaily, width, n) {
    const req = [];
    const cols = (a, b, px) => ({ updateDimensionProperties: { range: { sheetId: gid, dimension: 'COLUMNS', startIndex: a, ...(b != null ? { endIndex: b } : {}) }, properties: { pixelSize: px }, fields: 'pixelSize' } });
    const range = (r0, r1, c0, c1) => ({ sheetId: gid, startRowIndex: r0, ...(r1 != null ? { endRowIndex: r1 } : {}), startColumnIndex: c0, ...(c1 != null ? { endColumnIndex: c1 } : {}) });
    const fmt = (rng, f, fields) => ({ repeatCell: { range: rng, cell: { userEnteredFormat: f }, fields } });
    const SEP = { style: 'SOLID', width: 1, color: C.sep };
    const end = FIRST_ROW + n;
    // הכותרת הראשית תופסת את שלוש עמודות התלמיד, כדי שלא תיחתך; כותרות העמודות נשברות לשתי שורות במקום להיחתך
    req.push({ mergeCells: { range: range(0, 1, 1, 4), mergeType: 'MERGE_ALL' } },
      { updateDimensionProperties: { range: { sheetId: gid, dimension: 'ROWS', startIndex: HEAD_ROW, endIndex: HEAD_ROW + 1 }, properties: { pixelSize: 36 }, fields: 'pixelSize' } });
    req.push(cols(1, 2, 72), cols(2, 3, 100), cols(3, 4, 84), cols(4, 7, 72), cols(FIRST_DATA_COL, null, isDaily ? 36 : 56),
      fmt(range(0, 1, 0), { verticalAlignment: 'MIDDLE', wrapStrategy: 'OVERFLOW_CELL', textFormat: { bold: true, fontSize: 12, foregroundColor: C.text } }, 'userEnteredFormat(verticalAlignment,wrapStrategy,textFormat)'),
      fmt(range(0, 1, 4), { textFormat: { bold: false, fontSize: 9, foregroundColor: C.note } }, 'userEnteredFormat.textFormat'),
      fmt(range(1, 3, 0), { verticalAlignment: 'MIDDLE', wrapStrategy: 'OVERFLOW_CELL', textFormat: { fontSize: 9, foregroundColor: C.note } }, 'userEnteredFormat(verticalAlignment,wrapStrategy,textFormat)'),
      fmt(range(GROUP_ROW, HEAD_ROW + 1, 0), { backgroundColor: C.head, horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP', textFormat: { bold: true, fontSize: isDaily ? 9 : 10, foregroundColor: C.text } },
        'userEnteredFormat(backgroundColor,horizontalAlignment,verticalAlignment,wrapStrategy,textFormat)'),
      fmt(range(FIRST_ROW, null, 4), { horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', wrapStrategy: 'CLIP' }, 'userEnteredFormat(horizontalAlignment,verticalAlignment,wrapStrategy)'),
      fmt(range(GROUP_ROW, null, 0), { borders: {} }, 'userEnteredFormat.borders'));
    // קו אפור עדין בין יום ליום (או בין תקופה לתקופה), ובין שמות התלמידים לסיכומים
    const groups = [[1, 4], [4, 7]];
    let c = FIRST_DATA_COL;
    const sizes = isDaily ? [...m.slots.reduce((acc, sl) => acc.set(sl.date, (acc.get(sl.date) ?? 0) + 1), new Map()).values()] : m.blocks.map(() => m.buckets.length + 1);
    for (const k of sizes) { groups.push([c, c + k]); c += k; }
    for (const [a, b] of groups) req.push({ updateBorders: { range: range(GROUP_ROW, end, a, b), left: SEP, right: SEP } });
    // ימים שאפשר לתקן בהם: כותרת בצהוב בהיר
    if (isDaily && m.firstEdit < m.slots.length) req.push(fmt(range(GROUP_ROW, HEAD_ROW + 1, FIRST_DATA_COL + m.firstEdit, width), { backgroundColor: C.editHead }, 'userEnteredFormat.backgroundColor'));
    return req;
  }

  // ===== כתיבה מלאה =====
  /** כותב את שתי הלשוניות מחדש. בקשות גדולות נשלחות בכמה חלקים, כדי לא להחזיק את כל הגיליון בזיכרון בבת אחת */
  async function writeAll(call, cfg, m, keep) {
    const gids = cfg.gids;
    let batch = [], size = 0;
    const flush = async () => { if (batch.length) await call('POST', `${SHEETS}/${cfg.id}:batchUpdate`, { requests: batch }); batch = []; size = 0; };
    const add = async (req, cells = 0) => { batch.push(req); size += cells; if (size > 40_000) await flush(); };
    if (cfg.formatVersion !== FORMAT_VERSION) for (const r of await resetFormat(call, cfg)) await add(r);
    for (const [tab, gid, other] of [[TAB_SUMMARY, gids.summary, gids.daily], [TAB_DAILY, gids.daily, gids.summary]]) {
      const isDaily = tab === TAB_DAILY;
      const head = headRows(m, tab, cfg, other);
      const width = Math.max(FIRST_DATA_COL + (isDaily ? m.slots.length : m.blocks.length * (m.buckets.length + 1)), ...head.map(r => r.length));
      const n = m.rows.length;
      await add({ updateSheetProperties: { properties: { sheetId: gid, gridProperties: { rowCount: FIRST_ROW + n + 20, columnCount: Math.max(width, 12) + 4, frozenRowCount: FIRST_ROW, frozenColumnCount: 4 } }, fields: 'gridProperties(rowCount,columnCount,frozenRowCount,frozenColumnCount)' } });
      await add({ unmergeCells: { range: { sheetId: gid, startRowIndex: 0, endRowIndex: FIRST_ROW } } });
      await add({ updateCells: { range: { sheetId: gid }, fields: 'userEnteredValue,note' } });            // ניקוי מלא לפני הכתיבה מחדש
      await add({ setDataValidation: { range: { sheetId: gid } } });
      for (const r of layoutFormat(gid, m, isDaily, width, n)) await add(r);
      await add({ updateCells: { start: { sheetId: gid, rowIndex: 0, columnIndex: 0 }, rows: head.map(values => ({ values })), fields: FIELDS } }, head.length * width);
      const chunk = Math.max(1, Math.floor(20_000 / width));
      for (let i = 0; i < n; i += chunk) {
        const rows = m.rows.slice(i, i + chunk).map(r => ({ values: studentRow(m, r, tab, keep) }));
        await add({ updateCells: { start: { sheetId: gid, rowIndex: FIRST_ROW + i, columnIndex: 0 }, rows, fields: FIELDS } }, rows.length * width);
      }
      await add({ updateDimensionProperties: { range: { sheetId: gid, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { hiddenByUser: true }, fields: 'hiddenByUser' } });
      await add({ updateDimensionProperties: { range: { sheetId: gid, dimension: 'ROWS', startIndex: KEY_ROW, endIndex: KEY_ROW + 1 }, properties: { hiddenByUser: true }, fields: 'hiddenByUser' } });
      const merge = (c0, c1) => add({ mergeCells: { range: { sheetId: gid, startRowIndex: GROUP_ROW, endRowIndex: GROUP_ROW + 1, startColumnIndex: c0, endColumnIndex: c1 }, mergeType: 'MERGE_ALL' } });
      await merge(1, 4); await merge(4, 7);
      // כותרת של כל יום / תקופה מעל העמודות שלה
      let c = FIRST_DATA_COL;
      const groups = isDaily ? [...m.slots.reduce((acc, sl) => acc.set(sl.date, (acc.get(sl.date) ?? 0) + 1), new Map()).values()] : m.blocks.map(() => m.buckets.length + 1);
      for (const k of groups) { if (k > 1) await merge(c, c + k); c += k; }
      if (isDaily) {
        if (m.firstEdit < m.slots.length) {
          const c0 = FIRST_DATA_COL + m.firstEdit;
          await add({ setDataValidation: { range: { sheetId: gid, startRowIndex: FIRST_ROW, endRowIndex: FIRST_ROW + n, startColumnIndex: c0, endColumnIndex: FIRST_DATA_COL + m.slots.length }, rule: validationRule(`${colName(c0)}${FIRST_ROW + 1}`) } });
        }
        await add({ setDataValidation: { range: { sheetId: gid, startRowIndex: REFRESH.row, endRowIndex: REFRESH.row + 1, startColumnIndex: REFRESH.col, endColumnIndex: REFRESH.col + 1 },
          rule: { condition: { type: 'BOOLEAN', values: [{ userEnteredValue: REFRESH.on }] }, strict: true, showCustomUi: true, inputMessage: 'סימון כאן: המערכת קולטת את השינויים מהגיליון וכותבת אותו מחדש (תוך פחות מדקה)' } } });
      }
    }
    await flush();
    const rowSig = {};
    mem.blocks.clear();
    for (const r of m.rows) {
      const bs = r.periods.map(blockSig);
      mem.blocks.set(r.id, bs);
      rowSig[r.id] = `${fixedSig(r)}.${oldSig(m, r)}.${hash(bs)}`;
    }
    return rowSig;
  }

  // ===== כתיבה חלקית: רק מה שהשתנה =====
  /**
   * @param {Map<string,string>} shown מה שהגיליון מראה בכל משבצת שאפשר לערוך (מה שנקרא עכשיו, או מה שנכתב בפעם הקודמת)
   * @param {Map<string,any>} keep משבצות עם שינוי מהגיליון שעוד לא נקלט: לא נוגעים בהן
   */
  function partial(cfg, m, shown, keep) {
    const req = [];
    const gids = cfg.gids;
    const rowSig = { ...(cfg.rowSig ?? {}) };
    const blocks = new Map();
    const per = m.buckets.length + 1;
    m.rows.forEach((r, i) => {
      const rowIndex = FIRST_ROW + i;
      const [pf, po, pb] = String(rowSig[r.id] ?? '').split('.');
      const f = fixedSig(r), o = oldSig(m, r);
      const bs = r.periods.map(blockSig), b = hash(bs);
      if (f !== pf) { const cells = fixedCells(r).slice(1); req.push(update(gids.summary, rowIndex, 1, cells), update(gids.daily, rowIndex, 1, cells)); }
      if (o !== po && m.firstEdit > 0) req.push(update(gids.daily, rowIndex, FIRST_DATA_COL, r.daily.slice(0, m.firstEdit).map(daily)));
      if (b !== pb) {
        const was = mem.blocks.get(r.id);
        bs.forEach((h, k) => { if (!was || was[k] !== h) req.push(update(gids.summary, rowIndex, FIRST_DATA_COL + k * per, blockCells(r.periods[k]))); });
      }
      blocks.set(r.id, bs);
      rowSig[r.id] = `${f}.${o}.${b}`;
      // המשבצות שאפשר לערוך: רק אלה שבהן הגיליון מראה משהו אחר ממה שבמערכת (בלי ההערה, שנשארת)
      let run = null;
      const flush = () => { if (run) req.push(update(gids.daily, rowIndex, FIRST_DATA_COL + run.start, run.values, 'userEnteredValue')); run = null; };
      for (let j = m.firstEdit; j < m.slots.length; j++) {
        const ck = `${r.id}|${m.slots[j].key}`;
        const want = r.daily[m.slots[j].i];
        const there = shown.get(ck);
        if (keep.has(ck) || (there !== undefined && same(there, want))) { flush(); continue; }
        run ??= { start: j, values: [] };
        run.values.push(daily(want));
      }
      flush();
    });
    if (req.length) for (const gid of [gids.summary, gids.daily]) req.push(update(gid, 0, 4, [str(stamp(m))], 'userEnteredValue'));
    return { req, rowSig, blocks };
  }

  // ===== מה שהמערכת כתבה בפעם הקודמת במשבצות שאפשר לערוך =====
  function unpack(cfg) {
    const map = new Map();
    if (cfg.cells) {
      const { keys = [], ids = [], values = [] } = cfg.cells;
      ids.forEach((id, i) => { const vs = String(values[i] ?? '').split('\t'); keys.forEach((k, j) => map.set(`${id}|${k}`, vs[j] ?? '')); });
      return { keys, ids, map };
    }
    // הפורמט שלפני סבב 9: { 'id|date|seder': value }
    const keys = [], ids = [], seenK = new Set(), seenI = new Set();
    for (const [ck, v] of Object.entries(cfg.snapshot ?? {})) {
      const [id, key] = splitCk(ck);
      map.set(ck, String(v ?? ''));
      if (!seenI.has(id)) { seenI.add(id); ids.push(id); }
      if (!seenK.has(key)) { seenK.add(key); keys.push(key); }
    }
    return { keys, ids, map };
  }
  const pack = m => {
    const editable = m.slots.slice(m.firstEdit);
    return { keys: editable.map(s => s.key), ids: m.rows.map(r => r.id), values: m.rows.map(r => editable.map(s => String(r.daily[s.i] ?? '')).join('\t')) };
  };
  const shownOf = (snap, pending) => { const out = new Map(snap.map); for (const [ck, p] of Object.entries(pending)) out.set(ck, p.v); return out; };

  // ===== קריאת העריכות מהגיליון =====
  /** קורא רק את מה שצריך: עמודת המזהים, המשבצות שאפשר לערוך, ותיבת הרענון */
  async function readSheet(call, cfg, snap) {
    const grid = cfg.grid ?? LEGACY;
    const last = grid.firstRow + Math.max(snap.ids.length + 50, 100);
    const q = a1 => `'${TAB_DAILY}'!${a1}`;
    const win = cfg.grid?.window;
    const ranges = cfg.grid
      ? [q(`A${grid.firstRow + 1}:A${last}`), ...(win?.count ? [q(`${colName(win.first)}${grid.keyRow + 1}:${colName(win.first + win.count - 1)}${last}`)] : []), q(REFRESH.a1)]
      : [q(`A${grid.keyRow + 1}:${colName(LEGACY.firstCol + 400)}${last}`)];
    const got = await call('GET', `${SHEETS}/${cfg.id}?${ranges.map(r => `ranges=${encodeURIComponent(r)}`).join('&')}&fields=sheets(data(startRow,startColumn,rowData(values(formattedValue,note))))`);
    const data = got.sheets?.[0]?.data ?? [];
    const text = v => v?.formattedValue ?? '';
    const values = new Map();
    let ids = [], keys = [];
    const take = (rows, idOf, keyCols) => rows.forEach((r, i) => {
      const id = idOf(r, i);
      if (id) keyCols.forEach(([key, j]) => values.set(`${id}|${key}`, { value: text(r.values?.[j]), note: r.values?.[j]?.note ?? '' }));
    });
    if (cfg.grid) {
      ids = (data[0]?.rowData ?? []).map(r => text(r.values?.[0]));
      if (win?.count) {
        const rows = data[1]?.rowData ?? [];
        keys = (rows[0]?.values ?? []).map(text);
        take(rows.slice(1), (r, i) => ids[i], keys.map((k, j) => [k, j]).filter(([k]) => k));
      }
    } else {
      const rows = data[0]?.rowData ?? [];
      const all = (rows[0]?.values ?? []).map(text);
      ids = rows.slice(1).map(r => text(r.values?.[0]));
      const cols = all.map((k, j) => [k, j]).filter(([k]) => snap.keys.includes(k));
      keys = cols.map(([k]) => k);
      take(rows.slice(1), r => text(r.values?.[0]), cols);
    }
    const refresh = cfg.grid ? same(text(data.at(-1)?.rowData?.[0]?.values?.[0]), REFRESH.on) : false;
    // מישהו מיין, הוסיף או מחק שורות או עמודות: אחרי הקליטה כותבים הכל מחדש, כדי ששום משבצת לא תיכתב על תלמיד או סדר אחר
    const reordered = ids.filter(Boolean).join('|') !== snap.ids.join('|') || keys.join('|') !== snap.keys.join('|');
    return { values, refresh, reordered };
  }

  /**
   * מתי השתנתה המשבצת במערכת: שעת הרישום או האישור (וביטולו) האחרונים של התלמיד לסדר הזה, אם הם אחרי הסבב הקודם.
   * null = השינוי לא נעשה לתלמיד עצמו (למשל הסדר נחשב עכשיו כמתקיים כי אחרים נרשמו): השינוי שאדם עשה בגיליון קובע.
   */
  async function systemTime(id, sl, cfg) {
    const t = (await db.query(`SELECT GREATEST(
        (SELECT max(marked_at) FROM attendance_marks WHERE student_id = $1 AND seder_id = $2 AND on_date = $3),
        (SELECT max(GREATEST(a.created_at, COALESCE(a.updated_at, a.created_at), COALESCE(a.cancelled_at, a.created_at)))
           FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE x.student_id = $1 AND a.starts_on <= $3 AND a.ends_on >= $3)) AS t`, [id, sl.sederId, sl.date])).rows[0]?.t;
    const at = t ? new Date(t) : null;
    return at && at.getTime() > (cfg.syncedAt ? Date.parse(cfg.syncedAt) : 0) ? at.toISOString() : null;
  }

  /**
   * משווה את הגיליון למה שהמערכת כתבה, ומכריע כל משבצת ששונתה.
   * importing: להחיל את השינויים עכשיו (קליטה אוטומטית או רענון). אחרת הם נשמרים כ"ממתינים לרענון" ונשארים בגיליון.
   */
  async function reconcile(cfg, m, snap, sheet, pending, { importing, sheetTime }) {
    const res = { applied: 0, rejected: 0, conflicts: 0, kept: 0 };
    const current = new Map(m.rows.map(r => [r.id, r]));
    const slotOf = new Map(m.slots.map(s => [s.key, s]));
    const todo = [];
    const decide = async (ck, value, note) => {
      const before = snap.map.get(ck);
      if (before === undefined) { delete pending[ck]; return; }          // לא משבצת שאפשר לערוך
      const [id, key] = splitCk(ck);
      const sl = slotOf.get(key), mine = current.get(id);
      const sys = sl && mine ? String(mine.daily[sl.i] ?? '') : null;
      const had = pending[ck];
      if (same(value, before) || (sys != null && same(value, sys))) { delete pending[ck]; return; }    // אין שינוי, או שהמערכת כבר מראה אותו ערך
      const edit = parseEdit(value);
      if (!edit || sys == null || before === '·' || sys === '·' || (edit.clear && (before === 'ר' || sys === 'ר'))) { res.rejected++; delete pending[ck]; return; }
      // אישור מנצח תמיד חיסור: X על משבצת עם אישור לא נקלט (גם בלי התנגשות)
      if (edit.status === 'absent' && sys === 'ר') { res.conflicts++; delete pending[ck]; return; }
      const at = had && same(had.v, value) ? had.at : sheetTime;
      // התנגשות: המשבצת השתנתה גם במערכת מאז הכתיבה הקודמת. אישור בגיליון מול חיסור במערכת: האישור קובע. אחרת: השינוי האחרון
      if (!same(sys, before) && !(edit.approval && sys === 'X')) {
        const sysAt = await systemTime(id, sl, cfg);
        if (sysAt && Date.parse(sysAt) > Date.parse(at ?? now().toISOString())) { res.conflicts++; delete pending[ck]; return; }
      }
      if (importing) { todo.push({ studentId: id, slot: sl, edit, note: String(note ?? '').trim().slice(0, 300), before }); delete pending[ck]; return; }
      pending[ck] = { v: String(value), at: at ?? now().toISOString(), ...(String(note ?? '').trim() ? { note: String(note).trim().slice(0, 300) } : {}) };
      res.kept++;
    };
    if (sheet) {
      for (const [ck, cell] of sheet.values) await decide(ck, cell.value, cell.note);
      for (const ck of Object.keys(pending)) if (!sheet.values.has(ck)) delete pending[ck];
    } else {
      for (const [ck, p] of Object.entries(pending)) await decide(ck, p.v, p.note);
    }
    for (const p of todo) {
      try {
        if (p.edit.approval) {
          await createApproval(db, SHEET_USER, { studentIds: [p.studentId], reasons: ['other'], reason: 'other', startsOn: p.slot.date, startSeder: p.slot.sederId, endsOn: p.slot.date, endSeder: p.slot.sederId, noteParents: p.note || undefined }, cipher);
        } else {
          await routes['POST /api/attendance/set']({ me: SHEET_USER, ip: 'google-sheet', url: new URL('http://local/'), req: { headers: {} }, res: null,
            body: { studentId: p.studentId, sederId: p.slot.sederId, date: p.slot.date, status: p.edit.clear ? 'clear' : p.edit.status, lateMinutes: p.edit.minutes ?? null } });
        }
        res.applied++;
        await audit(db, { userId: SHEET_USER.id, action: 'sheet.edit', entity: 'student', entityId: p.studentId, before: { value: p.before }, after: { date: p.slot.date, sederId: p.slot.sederId, edit: p.edit, note: p.note || null } });
      } catch (error) {
        res.rejected++;
        await recordFault(db, { kind: 'attendance', severity: 'warn', summary: `שינוי מהגיליון לא נשמר: ${error.message}`, details: { slot: p.slot.key, edit: p.edit }, studentId: p.studentId }).catch(() => {});
      }
    }
    if (res.conflicts || res.rejected) {
      await recordFault(db, { kind: 'sheet', severity: 'info', summary: `גיליון Google: ${res.conflicts} שינויים לא נקלטו כי במערכת קבע שינוי מאוחר יותר או אישור, ${res.rejected} ערכים לא מוכרים. המשבצות חזרו לערך שבמערכת.`, details: { ...res } }).catch(() => {});
    }
    return res;
  }

  // ===== סבב =====
  /**
   * reason: 'change' = שינוי במערכת (נשלח לגיליון רק אם יש מה לכתוב) · 'poll' = בדיקה תקופתית של הגיליון · 'sync' = מהמסך · 'nightly' / 'create'
   * force: כתיבה מלאה · refresh: גם קליטת השינויים מהגיליון כשהקליטה ידנית
   */
  async function runTick({ force = false, refresh = false, reason = 'sync' } = {}) {
    const cfg = await state();
    mem.has = !!cfg?.id; mem.hasAt = Date.now();
    if (!cfg?.id) return { skipped: 'no sheet' };
    if (mem.sheet !== cfg.id) { mem.sheet = cfg.id; mem.blocks.clear(); mem.lastDeep = 0; }
    const started = Date.now();
    const changedSince = mt => !cfg.ownModified || Date.parse(mt) > Date.parse(cfg.ownModified);
    const deepDue = () => mem.wroteSinceDeep && Date.now() - mem.lastDeep > deepMs;
    try {
      const call = await client();
      let meta = null;
      // בדיקה תקופתית: קודם רק שעת השינוי של הקובץ (קריאה זולה). אם לא השתנה ואין סיבה אחרת, זהו.
      if (reason === 'poll') {
        meta = await driveMeta(call, cfg.id);
        mem.lastCheck = now().toISOString();
        const safety = Date.now() - mem.lastSafety > 15 * 60_000;
        if (!changedSince(meta.modifiedTime) && !deepDue() && !safety && cfg.layout && cfg.day === localDate(now())) return { quiet: true };
        if (safety) mem.lastSafety = Date.now();
      }
      const syncedAt = now().toISOString();
      let m = await model(cfg);
      const snap = unpack(cfg);
      const pending = { ...(cfg.pending ?? {}) };
      let full = force || refresh || !cfg.layout || layoutOf(m, cfg) !== cfg.layout;
      // שינוי במערכת: אם אין מה לכתוב (וגם אין שינוי ממתין שהמערכת נגעה בו), אין שום קריאה ל־Google
      if (reason === 'change' && !full) {
        const dry = partial(cfg, m, shownOf(snap, pending), new Map(Object.entries(pending)));
        const touched = Object.keys(pending).some(ck => { const [id, key] = splitCk(ck); const sl = m.slots.find(s => s.key === key); const r = m.rows.find(x => x.id === id); return !sl || !r || !same(r.daily[sl.i], snap.map.get(ck)); });
        if (!dry.req.length && !touched) return { quiet: true };
      }
      meta ??= await driveMeta(call, cfg.id);
      mem.lastCheck = now().toISOString();
      let sheet = null;
      if (cfg.layout && (changedSince(meta.modifiedTime) || force || refresh || deepDue())) {
        sheet = await readSheet(call, cfg, snap);
        mem.lastDeep = Date.now(); mem.wroteSinceDeep = false;
      }
      if (sheet?.refresh) { refresh = true; full = true; }
      if (sheet?.reordered) full = true;
      const res = await reconcile(cfg, m, snap, sheet, pending, { importing: refresh || cfg.importMode !== 'manual', sheetTime: meta.modifiedTime });
      if (res.applied) { cacheFor(db).noteWrite(); m = await model(cfg); }
      const layout = layoutOf(m, cfg);
      full ||= layout !== cfg.layout;
      const keep = new Map(Object.entries(pending));
      let rowSig = cfg.rowSig ?? {};
      let wrote = false;
      if (full) { rowSig = await writeAll(call, cfg, m, keep); wrote = true; }
      else {
        // what the sheet shows now: what was just read, or what we wrote plus the edits that were waiting before this round
        const shown = sheet ? new Map([...shownOf(snap, {}), ...[...sheet.values].map(([ck, v]) => [ck, v.value])]) : shownOf(snap, cfg.pending ?? {});
        const inc = partial(cfg, m, shown, keep);
        if (inc.req.length) { await call('POST', `${SHEETS}/${cfg.id}:batchUpdate`, { requests: inc.req }); wrote = true; }
        for (const [id, bs] of inc.blocks) mem.blocks.set(id, bs);
        rowSig = inc.rowSig;
      }
      let ownModified = cfg.ownModified ?? null;
      if (wrote) { ownModified = (await driveMeta(call, cfg.id)).modifiedTime; mem.wroteSinceDeep = true; mem.lastPush = now().toISOString(); }
      else if (sheet) ownModified = meta.modifiedTime;
      const { snapshot, rowHashes, intervalMinutes, ...rest } = cfg;      // שדות של הגרסה הקודמת
      const next = { ...rest, layout, day: m.today, rowSig, cells: pack(m), pending, ownModified, syncedAt, students: m.rows.length, lastError: null,
        grid: full ? gridOf(m) : cfg.grid, formatVersion: full ? FORMAT_VERSION : cfg.formatVersion, edits: (cfg.edits ?? 0) + res.applied,
        ...(sheet || res.applied ? { lastResult: res } : {}), ...(wrote || res.applied ? { lastSync: now().toISOString(), lastMs: Date.now() - started } : {}) };
      const changed = wrote || res.applied || sheet || ownModified !== cfg.ownModified || JSON.stringify(pending) !== JSON.stringify(cfg.pending ?? {}) || cfg.lastError || snapshot || layout !== cfg.layout;
      if (changed) await saveState(next);
      if (full) await db.query("INSERT INTO shared_sheets (id, title, url, kind, created_by) VALUES ($1,$2,$3,'live',$4) ON CONFLICT (id) DO NOTHING", [cfg.id, 'נוכחות תשפ״ז מתעדכן (מערכת הרישום)', cfg.url, cfg.createdBy ?? null]).catch(() => {});
      return { ok: true, full, wrote, refreshed: refresh, reordered: !!sheet?.reordered, pending: Object.keys(pending).length, ...res };
    } catch (error) {
      mem.pausedUntil = Date.now() + 2 * 60_000;           // תקלה (למשל החיבור ל־Google פג): הסבבים ברקע ממתינים שתי דקות
      if (cfg.lastError !== error.message || Date.now() - (cfg.lastErrorAt ? Date.parse(cfg.lastErrorAt) : 0) > 10 * 60_000) await saveState({ ...cfg, lastError: error.message, lastErrorAt: now().toISOString() }).catch(() => {});
      throw error;
    }
  }
  const tick = (opts = {}) => exclusive(() => runTick(opts));

  // ===== זיהוי שינויים במערכת ושליחה מיידית =====
  let seq = null, timer = null, firstAt = 0;
  /** שינוי במערכת: הכתיבה לגיליון יוצאת כמה שניות אחרי השינוי האחרון (ולכל היותר maxWaitMs אחרי הראשון) */
  function noteChange() {
    const t = Date.now();
    if (!firstAt) firstAt = t;
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; firstAt = 0; tick({ reason: 'change' }).catch(error => console.error('live sheet', error.message)); }, Math.max(0, Math.min(debounceMs, firstAt + maxWaitMs - t)));
    timer.unref?.();
  }
  /** בדיקה אחת של יומן השינויים (שאילתה זולה): האם משהו השתנה מאז הבדיקה הקודמת */
  async function watchOnce() {
    const cur = Number((await db.query('SELECT COALESCE(max(seq), 0) AS m FROM change_log')).rows[0].m);
    if (seq == null) { seq = cur; return false; }
    if (cur === seq) return false;
    seq = cur;
    noteChange();
    return true;
  }
  const hasSheet = async () => { if (mem.has == null || Date.now() - mem.hasAt > 60_000) { mem.has = !!(await state())?.id; mem.hasAt = Date.now(); } return mem.has; };
  /** מחכה שהשליחה שבהמתנה (אם יש) תסתיים */
  async function idle() { while (timer) await new Promise(r => setTimeout(r, 5)); await chain; }

  async function create(title) {
    const call = await client();
    const created = await call('POST', SHEETS, { properties: { title, locale: 'iw_IL', timeZone: 'America/New_York' },
      sheets: [TAB_SUMMARY, TAB_DAILY].map((t, i) => ({ properties: { title: t, index: i, rightToLeft: true, tabColor: i ? C.blueText : C.greenText, gridProperties: { rowCount: 100, columnCount: 30, frozenRowCount: FIRST_ROW, frozenColumnCount: 4 } } })) });
    const gidOf = t => created.sheets.find(s => s.properties.title === t).properties.sheetId;
    // העיצוב נקבע בכתיבה המלאה הראשונה
    return { id: created.spreadsheetId, url: created.spreadsheetUrl ?? `https://docs.google.com/spreadsheets/d/${created.spreadsheetId}/edit`, gids: { summary: gidOf(TAB_SUMMARY), daily: gidOf(TAB_DAILY) } };
  }

  const routesOut = {
    'GET /api/live-sheet': async ({ me }) => {
      need(me, 'settings.manage');
      const cfg = await state();
      return cfg ? { id: cfg.id, url: cfg.url, lastSync: cfg.lastSync ?? null, lastError: cfg.lastError ?? null, lastErrorAt: cfg.lastErrorAt ?? null, editDays: cfg.editDays ?? 14,
        importMode: cfg.importMode === 'manual' ? 'manual' : 'auto', pending: Object.keys(cfg.pending ?? {}).length, lastCheck: mem.lastCheck, lastPush: mem.lastPush,
        edits: cfg.edits ?? 0, lastResult: cfg.lastResult ?? null, students: cfg.students ?? null, lastMs: cfg.lastMs ?? null } : { id: null };
    },
    'POST /api/live-sheet/create': async ({ me, body }) => {
      need(me, 'settings.manage');
      if (demo) throw fail(409, 'בהדגמה אין חיבור ל־Google.');
      const cur = await state();
      if (cur?.id && body.replace !== true) throw fail(409, 'כבר קיים גיליון חי. אפשר ליצור חדש רק במקומו (replace).');
      const made = await create(String(body.title ?? 'נוכחות תשפ״ז מתעדכן').slice(0, 120));
      const cfg = { ...made, editDays: cur?.editDays ?? 14, importMode: cur?.importMode === 'manual' ? 'manual' : 'auto', createdAt: now().toISOString(), createdBy: me.id };
      await exclusive(() => saveState(cfg));
      await db.query(`INSERT INTO shared_sheets (id, title, url, kind, created_by) VALUES ($1,$2,$3,'live',$4) ON CONFLICT (id) DO NOTHING`, [made.id, String(body.title ?? 'נוכחות תשפ״ז מתעדכן'), made.url, me.id]);
      await audit(db, { userId: me.id, action: 'sheet.live.create', entity: 'sheet', entityId: made.id });
      await tick({ force: true, reason: 'create' });
      return { ok: true, id: made.id, url: made.url };
    },
    // "רענון עכשיו" (refresh): קליטת השינויים מהגיליון גם כשהקליטה ידנית, וכתיבה מלאה מחדש
    'POST /api/live-sheet/sync': async ({ me, body }) => {
      need(me, 'settings.manage');
      return tick({ force: body?.full === true || body?.refresh === true, refresh: body?.refresh === true, reason: 'sync' });
    },
    'POST /api/live-sheet/settings': async ({ me, body }) => {
      need(me, 'settings.manage');
      return exclusive(async () => {
        const cfg = await state();
        if (!cfg?.id) throw fail(404, 'עדיין אין גיליון חי');
        const editDays = Number(body.editDays ?? cfg.editDays ?? 14);
        if (!Number.isInteger(editDays) || editDays < 0 || editDays > 60) throw fail(400, 'מספר ימי העריכה צריך להיות בין 0 ל־60');
        const mode = body.importMode ?? cfg.importMode ?? 'auto';
        if (!['auto', 'manual'].includes(mode)) throw fail(400, 'קליטת השינויים: אוטומטית או ברענון ידני');
        await saveState({ ...cfg, editDays, importMode: mode, layout: null });
        return { ok: true, editDays, importMode: mode };
      });
    },
  };

  /** הפעלה ברקע: יומן השינויים כל כמה שניות (שליחה מיידית), הגיליון עצמו כל pollMs, ובלילה כתיבה מלאה */
  function start() {
    let lastFull = '';
    const loops = [];
    const every = (ms, fn) => { const t = setInterval(() => { fn().catch(error => console.error('live sheet', error.message)); }, ms); t.unref?.(); loops.push(t); };
    every(watchMs, async () => { if (Date.now() >= mem.pausedUntil && await hasSheet()) await watchOnce(); });
    every(pollMs, async () => {
      if (Date.now() < mem.pausedUntil || !(await hasSheet())) return;
      const day = localDate(now());
      if (day !== lastFull && new Date(now()).getHours() >= 1) { await tick({ force: true, reason: 'nightly' }); lastFull = day; return; }
      await tick({ reason: 'poll' });
    });
    return () => { loops.forEach(clearInterval); clearTimeout(timer); };
  }

  const self = { routes: routesOut, tick, start, model, create, parseEdit, watchOnce, noteChange, idle, poll: () => tick({ reason: 'poll' }) };
  onReady?.(self);
  return self;
}
