// ההגדרות של הבוט (settings.bot2): קריאה, מעבר מההגדרה הישנה (settings.bot, ערוץ אחד) ושמירה עם יומן.
import { defaultStaffGuide } from './staff-guide.mjs';
import { audit, getSetting } from './store.mjs';
import { cleanBotConfig, CHANNELS } from '../public/bot-shared.mjs';
import { DEFAULT_STUDENT_GUIDE } from '../public/bot-student-guide.mjs';

/**
 * ההגדרה הישנה (סבב 6–9) הייתה ערוץ אחד לכולם. כשאין עדיין bot2, הערכים שלה עוברים לשני הערוצים:
 * מספרי הבדיקה, החסומים, ההנחיות (לתלמידים), משפטי העידוד ומי מאנשי הצוות פעיל. (סבב 22: "בקשות למשגיח" כבר לא קיימות.)
 */
export function fromOldSetting(old) {
  if (!old || typeof old !== 'object') return {};
  const ch = old.channels ?? {};
  const enc = old.encourage ?? {};
  return {
    testPhones: old.autoReplyPhones ?? [], blockedPhones: old.blockedPhones ?? [],
    students: { enabled: old.enabled === true && ch.students !== false, live: old.autoSendAll === true, model: old.model, instructions: old.instructions ?? '', parents: old.enabled === true && ch.parents === true,
      texts: enc.late ? { night: enc.late } : {},
      encourage: { low: enc.low ? { text: enc.low } : undefined, mid: enc.mid ? { text: enc.mid } : undefined, high: enc.high ? { text: enc.high } : undefined } },
    staff: { enabled: old.enabled === true && ch.staff !== false, live: old.autoSendAll === true,
      users: Object.fromEntries(Object.entries(old.staff ?? {}).map(([id, v]) => [id, { enabled: v?.enabled !== false }])) },
  };
}

/**
 * Round 22: the settings of the removed requests through the bot (the students' topic "requests", the text "forwarded", the
 * audit's "requestDays" and its text "requestsOld", the staff text "studentRequests"). No code reads them and cleanBotConfig
 * leaves them out; a save that sends one is refused (400), and a save of anything else keeps them as they were stored (the code
 * goes, the data stays).
 */
const KEPT_REMOVED = [['students', 'topics', 'requests'], ['students', 'texts', 'forwarded'], ['audit', 'limits', 'requestDays'], ['audit', 'texts', 'requestsOld'],
  ['admin', 'texts', 'studentRequests']];
const hasPath = (obj, path) => { let v = obj; for (const k of path) { if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.hasOwn(v, k)) return false; v = v[k]; } return true; };
/** next, with the value of each path that raw (what was stored) holds */
function keepStored(next, raw, paths) {
  const out = structuredClone(next);
  for (const path of paths) {
    let from = raw;
    for (const k of path) from = from && typeof from === 'object' && !Array.isArray(from) ? from[k] : undefined;
    if (from === undefined) continue;
    let to = out;
    for (const k of path.slice(0, -1)) { if (!to[k] || typeof to[k] !== 'object' || Array.isArray(to[k])) to[k] = {}; to = to[k]; }
    to[path.at(-1)] = from;
  }
  return out;
}

export async function botConfig(db) {
  const raw = await getSetting(db, 'bot2', null);
  if (raw && typeof raw === 'object') {
    const cfg = cleanBotConfig(raw);
    return CHANNELS.some(c => (cfg[c].instructions ?? '').trim()) ? foldInstructions(db, cfg, raw) : cfg;
  }
  return cleanBotConfig(fromOldSetting(await getSetting(db, 'bot', null)));
}

/**
 * round 21 (the user: "למה יש כפילות בהגדרות הנחיות לבוט והנחיות מותאמות אישית"): the old "additional instructions" field, from
 * before the instructions themselves could be edited, is moved once to the end of the instructions of its channel, under the
 * heading "הנחיות נוספות", and emptied. The screen then has one box. Written in the log.
 */
async function foldInstructions(db, cfg, raw) {
  const next = structuredClone(cfg);
  const folded = [];
  for (const c of CHANNELS) {
    const extra = (next[c].instructions ?? '').trim();
    if (!extra) continue;
    const base = (next[c].guide || (c === 'staff' ? defaultStaffGuide() : DEFAULT_STUDENT_GUIDE)).trimEnd();
    next[c].guide = `${base}\n\n## הנחיות נוספות\n${extra}`;
    next[c].instructions = '';
    folded.push(c);
  }
  await db.tx(async q => {
    await q.query("INSERT INTO settings (key, value) VALUES ('bot2', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(keepStored(next, raw, KEPT_REMOVED))]);
    await audit(q, { userId: null, action: 'settings.bot', entity: 'settings', entityId: 'bot2', after: { foldedInstructions: folded } });
  });
  return cleanBotConfig(next);
}

/** מיזוג עמוק של שינוי חלקי (רק מה שנשלח משתנה) */
function merge(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch === undefined ? base : patch;
  const out = { ...(base && typeof base === 'object' && !Array.isArray(base) ? base : {}) };
  for (const [k, v] of Object.entries(patch)) {
    // מסננים, רשימות ומפות משתמשים מוחלפים בשלמותם (כדי שאפשר יהיה גם להסיר)
    out[k] = ['filter', 'users', 'languages', 'testPhones', 'blockedPhones'].includes(k) ? v : merge(out[k], v);
  }
  return out;
}

/**
 * שמירת שינוי חלקי. עלייה לאוויר של ערוץ דורשת confirmLive (המסך שואל לפני). מחזיר את ההגדרות החדשות.
 * @returns {Promise<ReturnType<typeof cleanBotConfig>>}
 */
export async function saveBotConfig(db, me, patch, { confirmLive = false } = {}) {
  const removed = KEPT_REMOVED.find(path => hasPath(patch, path));
  if (removed) throw Object.assign(new Error(`ההגדרה ${removed.join('.')} הוסרה (אין בקשות אישור דרך הבוט), ואי אפשר לשנות אותה. הערך השמור נשאר כמו שהוא. לא נשמר דבר.`), { status: 400 });
  const prev = await botConfig(db);
  const next = cleanBotConfig(merge(prev, patch ?? {}));
  // the staff guide saved as the default text is stored empty, so later improvements of the default reach it
  if (next.staff.guide && next.staff.guide.trim() === defaultStaffGuide().trim()) next.staff.guide = '';
  const goingLive = CHANNELS.filter(c => next[c].live && !prev[c].live);
  // round 22: what was stored of the removed requests is written back as it was (KEPT_REMOVED); the answer does not carry it
  const written = keepStored(next, await getSetting(db, 'bot2', null), KEPT_REMOVED);
  if (goingLive.length && !confirmLive) throw Object.assign(new Error('עלייה לאוויר (הבוט שולח בעצמו לכל מי שיש לו גישה) דורשת אישור מפורש'), { status: 400, needConfirm: goingLive });
  await db.tx(async q => {
    await q.query("INSERT INTO settings (key, value) VALUES ('bot2', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(written)]);
    const brief = c => ({ enabled: next[c].enabled, live: next[c].live, model: next[c].model, topics: Object.entries(next[c].topics).filter(([, v]) => v).map(([k]) => k) });
    await audit(q, { userId: me?.id ?? null, action: 'settings.bot', entity: 'settings', entityId: 'bot2',
      after: { students: { ...brief('students'), access: next.students.access.mode }, staff: brief('staff'), testPhones: next.testPhones.length, blocked: next.blockedPhones.length, changed: Object.keys(patch ?? {}) } });
  });
  return next;
}
