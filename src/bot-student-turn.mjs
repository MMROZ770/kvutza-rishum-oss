// ערוץ התלמידים: מה קורה בהודעה אחת אחרי שהשערים עברו (גישה, שבת, שעות שקט, רצף), כמו בבוט הישן:
// - ברכה או שם פרטי בלבד: השאלה הקבועה, בלי מודל. שם מלא של התלמיד עצמו לבד: כמו "מה הנוכחות שלי?".
// - בקשה מפורשת לעבור שפה נשמרת לתלמיד (טבלת bot_prefs) ונשארת גם בשיחות הבאות; הנוסחים הקבועים יוצאים בשפה שלו.
// - שתי מכסות ליום: פניות למודל (כל הודעה שהגיעה למודל, גם לא קשורה) ושאלות חדשות (שאלות המשך חופשיות).
//   מכסת השאלות החדשות נבדקת אחרי שהמודל אמר אם זו שאלת המשך, כמו בבוט הישן.
// - פתיחה בשם ומשפט עידוד: רק בתשובה על נוכחות או אישורים, בכל שאלה חדשה (או פעם אחת בשיחה, לפי ההגדרה);
//   לא בברכה, לא בהפניה למשגיח ולא במשפט הפרטיות. משפט הפרטיות פעם אחת לתלמיד (ההגדרה privacyOnce).
// - השהיה ("לענות אחר כך"): ההודעות נשמרות ביומן (outcome paused) ונענות כשמחדשים, אם הגיעו בתוך pauseHours.
import { localDate, zonedTime } from './schedule.mjs';
import { cleanStudentText, isGreeting, ownNameRequest, greetingLanguage, knownInput, languageRequest } from './bot-students.mjs';

const DATA = ['attendance', 'approvals'];
const ANSWERED = ['answered', 'draft', 'held'];
const fail = (status, message) => Object.assign(new Error(message), { status });

/**
 * @param {{ db: any, cipher: any, ai: any, students: ReturnType<typeof import('./bot-students.mjs').studentsChannel>, encouragementFor: Function, now: () => Date }} deps
 */
export function studentTurns({ db, cipher, ai, students, encouragementFor, now }) {
  async function prefOf(studentId) {
    return (await db.query('SELECT language FROM bot_prefs WHERE student_id = $1', [studentId])).rows[0]?.language ?? null;
  }
  async function setPref(studentId, language) {
    await db.query(`INSERT INTO bot_prefs (student_id, language, updated_at) VALUES ($1, $2, now())
      ON CONFLICT (student_id) DO UPDATE SET language = EXCLUDED.language, updated_at = now()`, [studentId, language === 'he' ? null : language]);
  }
  /** היום (שעון ניו יורק), מאותו מספר: פניות למודל, שאלות חדשות, והאם כבר נשלחה הודעת מכסה */
  async function counts(phone) {
    const dayStart = zonedTime(localDate(now()), '00:00');
    return (await db.query(`SELECT count(*) FILTER (WHERE ai)::int AS ai,
        count(*) FILTER (WHERE kind = ANY($3::text[]) AND followup IS NOT TRUE AND outcome = ANY($4::text[]))::int AS fresh,
        count(*) FILTER (WHERE reason = 'limit-ai-notice')::int AS ai_notice, count(*) FILTER (WHERE reason = 'limit-new-notice')::int AS new_notice
      FROM bot_log WHERE phone = $1 AND channel = 'students' AND via <> 'sim' AND at >= $2`, [phone, dayStart, DATA, ANSWERED])).rows[0];
  }
  /** האם כבר נענתה בשיחה הזו שאלה על נוכחות או אישורים (שאלת המשך נחשבת רק אחריה, כמו בבוט הישן) */
  async function dataBefore(phone, studentId, minutes) {
    const since = new Date(now().getTime() - minutes * 60_000);
    return (await db.query(`SELECT 1 FROM bot_log WHERE phone = $1 AND channel = 'students' AND via <> 'sim' AND at > $2 AND student_id IS NOT DISTINCT FROM $3
      AND kind = ANY($4::text[]) AND outcome = ANY($5::text[]) LIMIT 1`, [phone, since, studentId, DATA, ANSWERED])).rows.length > 0;
  }
  async function privacyShown(studentId) {
    return (await db.query("SELECT 1 FROM bot_log WHERE student_id = $1 AND channel = 'students' AND kind = 'privacy' AND outcome IN ('answered', 'held') AND via <> 'sim' LIMIT 1", [studentId])).rows.length > 0;
  }

  /**
   * הודעה אחת של תלמיד (או הורה) אחרי השערים. מחזיר את התוצאה ל־handle (שליחה, טיוטה, יומן).
   * @param {{ cfg: any, student: any, text: string, phone: string, sender: any, via: string, at: any, history: any[], first: boolean, when: any, sim: any, style: string, live: boolean }} p
   */
  async function turn({ cfg, student, text, phone, sender, via, at, history, first, when, sim, style, live }) {
    const ch = cfg.students;
    const channel = 'students';
    const clean = cleanStudentText(text);
    if (!clean) return { channel, outcome: 'ignored', reason: 'empty' };
    if (clean.length > ch.limits.maxIn) return { channel, outcome: 'ignored', reason: 'too-long' };   // old bot: over 1200 characters, no answer
    const local = async (list, lang) => (await students.localize(list, lang, ch.model)).texts;
    let pref = await prefOf(student.id);
    const fullName = ownNameRequest(clean, student);
    const own = ch.ownNameAsSummary && fullName;
    if (!own && (isGreeting(clean, student) || fullName)) {
      const lang = greetingLanguage(clean) ?? pref ?? 'he';
      const [welcome, night] = await local([ch.texts.welcome, first && when.note ? ch.texts.night : null], lang);
      return { channel, outcome: 'greeting', reply: [welcome, night].filter(Boolean).join('\n\n'), lang };
    }
    // an explicit language switch is remembered for this student, also in later conversations (old: SELF_REPLY_LANGUAGE_<id>)
    const asked = languageRequest(clean);
    if (asked && (asked === 'other' || !ch.languages.includes(asked))) return { channel, outcome: 'language', reason: 'language-request' };
    let switched = false;
    if (asked) { if (!sim) await setPref(student.id, asked); pref = asked === 'he' ? null : asked; switched = true; }
    // model calls a day, unrelated messages included (old: 30). The notice only for a Hebrew message (or hi / hello), as the old bot did.
    if (!sim) {
      const q = await counts(phone);
      if (q.ai >= ch.limits.aiPerDay) {
        const notice = knownInput(clean) && (ch.limits.repeatNotice || !q.ai_notice);
        return { channel, outcome: 'limited', reason: notice ? 'limit-ai-notice' : 'limit-ai', reply: notice ? (await local([ch.texts.limit], pref))[0] : '', lang: pref };
      }
    }
    if (!ai?.configured) throw fail(503, 'עוזר ה־AI לא מחובר');
    let r;
    try { r = await students.answer({ student, text: own ? 'מה הנוכחות שלי?' : clean, history, cfg, style, first, lang: pref, switched }); }
    catch (error) { error.aiCalled = true; throw error; }
    const base = { channel, model: r.model, cost: r.cost, ai: true, kind: r.kind, lang: r.lang ?? pref ?? null };
    if (r.setlang && !asked && ch.languages.includes(r.setlang) && !sim) await setPref(student.id, r.setlang);
    if (r.ignored) return { ...base, outcome: 'ignored' };
    if (r.tooLong) [r.reply] = await local([r.reply], base.lang);
    // round 22 (docs/decisions.md): no requests for approval through the bot; a student who asks is referred to the mashgiach
    // (a fixed rule, src/bot-students.mjs fixedCore), so a turn never makes a request
    // the privacy sentence once per student, then silence (old: SELF_PRIVACY_NOTICE_<id>)
    if (r.kind === 'privacy' && ch.privacyOnce && !sim && await privacyShown(student.id)) return { ...base, outcome: 'ignored', reason: 'privacy-repeat' };
    const isData = DATA.includes(r.kind);
    const earlier = isData ? (sim ? (sim.history ?? []).length > 0 : await dataBefore(phone, student.id, ch.session)) : false;
    const followup = isData && earlier && (r.tagged ? r.followup : true);
    // new questions a day, follow-ups free (old: 6). Checked after the model said whether it is a follow-up, as the old bot did.
    if (isData && !followup && !sim) {
      const q = await counts(phone);
      if (q.fresh >= ch.limits.newPerDay) {
        const notice = ch.limits.repeatNotice || !q.new_notice;
        return { ...base, followup: false, outcome: 'limited', reason: notice ? 'limit-new-notice' : 'limit-new', reply: notice ? (await local([ch.texts.limitNew], base.lang))[0].replace(/\{n\}/g, String(ch.limits.newPerDay)) : '' };
      }
    }
    // the opening and the encouragement: only on an answer about attendance or approvals (never a greeting, a referral or the privacy sentence)
    const extras = isData && (ch.extrasEvery === 'session' ? !earlier : !followup);
    const encouragement = extras ? (await encouragementFor(cfg, student, r.data?.overall)) ?? [] : [];   // in the list's order (one or all)
    const night = first && when.note && r.kind !== 'privacy' && !followup ? ch.texts.night : null;
    const localized = await local([...encouragement, night], base.lang);
    const enc = localized.slice(0, encouragement.length).filter(Boolean).join('\n') || null;
    const nightText = localized[encouragement.length];
    const parts = [extras && ch.header && r.data?.header ? r.data.header : null, r.reply, enc, nightText];
    return { ...base, followup: isData ? followup : null, outcome: 'answered', reply: parts.filter(Boolean).join('\n\n') };
  }

  let resuming = false;
  /**
   * אחרי השהיה: עונים על ההודעות שהגיעו בזמן ההשהיה (בתוך pauseHours), לפי הסדר. כל הודעה נלקחת פעם אחת.
   * handle = המסלול הרגיל (עם replay: בלי מגבלת רצף); after = עדכון הטיוטה ליד ההודעה במסך ההודעות.
   */
  async function resumePaused(cfg, handle, after = async () => {}) {
    if (resuming || cfg.students.paused) return 0;
    resuming = true;
    let done = 0;
    try {
      const since = new Date(now().getTime() - cfg.students.pauseHours * 3_600_000);
      const week = new Date(since.getTime() - 7 * 86_400_000);   // the index on "at" keeps this cheap (it runs every minute)
      if (!(await db.query("SELECT 1 FROM bot_log WHERE at > $1 AND outcome = 'paused' AND channel = 'students' LIMIT 1", [week])).rows.length) return 0;
      await db.query("UPDATE bot_log SET reason = 'pause-expired' WHERE at > $2 AND at <= $1 AND outcome = 'paused' AND channel = 'students' AND reason IS NULL", [since, week]);
      // only what waited until now: a message paused again meanwhile (switched back to pause) is not taken in this round
      const last = Number((await db.query('SELECT COALESCE(max(id), 0) AS m FROM bot_log')).rows[0].m);
      for (;;) {
        const row = (await db.query(`UPDATE bot_log SET outcome = 'resumed' WHERE id = (SELECT id FROM bot_log WHERE outcome = 'paused' AND channel = 'students' AND via <> 'sim' AND at > $1 AND id <= $2
          ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) AND outcome = 'paused' RETURNING id, via, phone, in_enc, sms_id, at`, [since, last])).rows[0];
        if (!row) break;
        const text = String(row.in_enc ? cipher.decrypt(row.in_enc) ?? '' : '');
        try {
          const r = await handle({ via: row.via, phone: row.phone, text, smsId: row.sms_id ?? null, at: row.at, replay: true });
          if (row.sms_id) await after({ id: Number(row.sms_id) }, r);
          done++;
        } catch (error) { console.error('bot resume', String(error.message).slice(0, 120)); }
      }
    } finally { resuming = false; }
    return done;
  }

  return { turn, resumePaused, prefOf, setPref };
}
