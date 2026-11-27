// שליחת הודעות: בחירת נמענים (סינון + ידני), ערוצים לכל תלמיד, שדות אישיים, שליחה וקריאה למשגיח.
import { blockedOf } from './mail-bounces.mjs';
import { sentMessageId, toE164, contactOf } from './integrations/evant.mjs';
import { newId } from './security.mjs';
import { recordFault } from './faults.mjs';
import { audit, displayNames, loadPrincipal } from './store.mjs';
import { intlPhone } from './phones.mjs';
import { can } from './permissions.mjs';
import { attendanceReport, studentsInScope } from './staff.mjs';
import { addDays, localDate } from './schedule.mjs';
import { getSetting } from './store.mjs';
import { matchStudents } from './filters.mjs';
import { normalizeFilter, resolvePeriod, YEAR_START_DEFAULT } from '../public/filter-core.mjs';
import { waPresenceMap } from './wa-presence.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, p) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, p)) throw fail(403, 'אין הרשאה'); };
const usOnly = p => { const d = String(p ?? '').replace(/\D/g, ''); return d.length === 10 || (d.length === 11 && d.startsWith('1')) ? d.slice(-10) : null; };
const israeli = p => { const d = String(p ?? '').replace(/\D/g, ''); const local = d.startsWith('972') ? `0${d.slice(3)}` : d; return /^05\d{8}$/.test(local) && (d.startsWith('972') || d.startsWith('0')) ? `+972${local.slice(1)}` : null; };
const emailOk = e => (typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim()) ? e.trim().toLowerCase() : null);

export const PLACEHOLDERS = { '{שם}': 'השם המלא', '{שם פרטי}': 'שם פרטי', '{שם משפחה}': 'שם משפחה', '{שם האב}': 'שם האב', '{שם האם}': 'שם האם',
  '{קבוצה}': 'קבוצה', '{ישיבה}': 'ישיבה', '{אחוז נוכחות}': 'נוכחות מתחילת השנה', '{חתימה}': 'החתימה (Tomchei Tmimim Lubavitch)' };
export function fillTemplate(body, s) {
  return String(body ?? '').replaceAll('{שם}', s.name ?? '').replaceAll('{שם פרטי}', s.firstName ?? '').replaceAll('{שם משפחה}', s.lastName ?? '')
    .replaceAll('{שם האב}', s.fatherName ?? '').replaceAll('{שם האם}', s.motherName ?? '').replaceAll('{ישיבה}', s.yeshiva ?? '')
    .replaceAll('{קבוצה}', s.group ?? '').replaceAll('{אחוז נוכחות}', s.overall ?? '—').replaceAll('{חתימה}', 'Tomchei Tmimim Lubavitch');
}
const hasPlaceholder = text => Object.keys(PLACEHOLDERS).some(ph => String(text ?? '').includes(ph));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** מספר הודעות SMS: 70 תווים בעברית בהודעה אחת, 67 לכל חלק בהודעה מחולקת */
export const smsSegments = text => (text.length <= 70 ? 1 : Math.ceil(text.length / 67));

/**
 * @param {{ db: any, transports: { sms: (phone: string, text: string) => Promise<any>, email: (to: string, subject: string, text: string) => Promise<any> },
 *           shutdown?: { stopping: boolean } }} deps
 * shutdown.stopping: the server is stopping (SIGTERM): no new recipient is taken; the next server goes on from it.
 * smsContact(phone): the Evant contact of a US number (opted out / blocked), checked just before an SMS of a scheduled message.
 */
export function messageRoutes({ db, transports, whatsapp = () => null, shutdown = { stopping: false }, smsContact = null }) {
  // מספר אמריקאי תמיד; מספר ישראלי רק כשספק הסמס הישראלי מחובר
  const phoneOk = p => usOnly(p) ?? (transports?.smsIsrael ? israeli(p) : null);
  // וואטסאפ: כל מספר בינלאומי תקין (גם ישראלי)
  const waOk = p => intlPhone(p) ?? null;
  const phoneProblem = p => {
    const d = String(p ?? '').replace(/\D/g, '');
    if (!d) return 'אין פרטי קשר';
    const il = d.startsWith('972') ? `0${d.slice(3)}` : d.startsWith('0') ? d : null;
    if (il && /^0[2-4689]\d{7}$/.test(il)) return 'מספר נייח: אי אפשר לשלוח אליו סמס';
    if (il && /^05\d{8}$/.test(il)) return transports?.smsIsrael ? null : 'מספר ישראלי, וספק הסמס הישראלי לא מחובר';
    return 'המספר לא נתמך: סמס נשלח רק למספר ישראלי נייד או אמריקאי';
  };
  // מספר ישראלי נייח: אין בו סמס ואין בו וואטסאפ
  const ilLandline = p => { const d = String(p ?? '').replace(/\D/g, ''); const il = d.startsWith('972') ? `0${d.slice(3)}` : d.startsWith('0') ? d : null; return !!il && /^0[2-4689]\d{7}$/.test(il); };
  const waMobile = p => (ilLandline(p) ? null : waOk(p));
  const waProblem = p => (!String(p ?? '').replace(/\D/g, '') ? 'אין פרטי קשר' : ilLandline(p) ? 'מספר נייח: אין בו וואטסאפ' : waOk(p) ? null : 'המספר לא תקין לוואטסאפ (צריך קידומת מדינה)');
  /**
   * כל היעדים האפשריים של תלמיד לכל ערוץ, עם מה שמסומן כברירת מחדל: { address, raw, who, ok, on, reason, wa? }.
   * ברירת המחדל: כל הניידים של ההורים, בלי נייח ישראלי; מספר נוסף של התלמיד מוצג ולא מסומן. מספר לא נתמך מוצג באפור עם הסיבה.
   * wa: המספר "בוואטסאפ" (הודעת וואטסאפ אליו נמסרה), עם מועד הבדיקה.
   */
  function destinationsOf(s, presence) {
    const list = (pairs, norm, problem) => {
      const out = [];
      for (const [raw, who, on = true] of pairs) {
        if (!String(raw ?? '').trim()) continue;
        const address = norm(raw);
        const key = address ?? String(raw).trim();
        const same = out.find(d => d.address === key);
        if (same) { if (!same.who.split(', ').includes(who)) same.who += `, ${who}`; if (on && same.ok) same.on = true; continue; }
        out.push({ address: key, raw: String(raw).trim(), who, ok: !!address, on: !!address && on, reason: address ? null : problem(raw) });
      }
      return out;
    };
    const wa = d => { const p = d.ok ? presence?.get(d.address) : null; return p?.on ? { ...d, wa: { at: p.at } } : d; };
    const parents = [[s.father_phone, 'אב'], [s.mother_phone, 'אם'], [s.parents_phone_alt, 'הורים']];
    const own = [[s.phone, 'תלמיד'], [s.phone_alt, 'תלמיד (נוסף)', false]];
    const badMail = () => 'כתובת מייל לא תקינה';
    return {
      smsStudent: list(own, phoneOk, phoneProblem), smsParents: list(parents, phoneOk, phoneProblem),
      emailStudent: list([[s.email, 'תלמיד']], emailOk, badMail), emailParents: list([[s.father_email, 'אב'], [s.mother_email, 'אם']], emailOk, badMail),
      waStudent: list(own, waMobile, waProblem).map(wa), waParents: list(parents, waMobile, waProblem).map(wa),
    };
  }

  /** הסינון הרגיל של מסך השליחה כעץ של הסינון המתקדם (public/filter-core.mjs): קבוצות, ישיבות, נוכחות בתקופה ובסדרים, רצף חיסורים */
  function basicTree(filters) {
    const rules = [];
    if (filters.groups?.length) rules.push({ field: 'group', values: filters.groups });
    if (filters.yeshivot?.length) rules.push({ field: 'yeshiva', values: filters.yeshivot });
    if (filters.statuses?.length) rules.push({ field: 'status', values: filters.statuses });
    const a = filters.attendance ?? {};
    if (a.min != null || a.max != null) {
      const period = a.period ?? (a.days ? { kind: 'days', days: Number(a.days) } : a.from ? { kind: 'ranges', ranges: [{ from: a.from, to: a.to ?? localDate() }] } : { kind: 'year' });
      rules.push({ field: 'attendance', cmp: a.min != null && a.max != null ? 'between' : a.max != null ? 'lte' : 'gte', value: a.min ?? a.max, value2: a.max, period, sederIds: a.sederIds ?? [] });
    }
    if (filters.absentStreak) rules.push({ field: 'absentStreak', cmp: 'gte', value: Number(filters.absentStreak) });
    return rules.length ? { op: 'and', rules } : null;
  }

  /** round 22: the students a saved view brought to the send screen ({ students: [ids] }), as a set */
  const viewIds = v => new Set((Array.isArray(v?.students) ? v.students : []).slice(0, 2000).map(String));

  /** תלמידים עם פרטי קשר ונוכחות, לפי הסינונים */
  async function resolve(me, { filters = {}, manualIds = [], excludeIds = [], fromView = null }) {
    // round 22 (the user's decision): a test group's student is a recipient only when picked by hand (his id in manualIds, not one a
    // saved view brought: fromView.students) or when the group chips pick his test group, and only while there is no advanced filter
    // (the screen says the plain filter does not apply then). Never through "everyone", the advanced filter or a saved view (the
    // screen unpresses a view's test-group chips). src/test-groups.mjs.
    const fromViewIds = viewIds(fromView);
    const picked = new Set(normalizeFilter(filters.advanced) ? [] : (Array.isArray(filters.groups) ? filters.groups : []).map(String));
    const byHand = new Set(manualIds.map(String).filter(id => !fromViewIds.has(id)));
    const all = (await studentsInScope(db, me, { tests: true })).filter(s => !s.group_is_test || picked.has(s.group_id) || byHand.has(s.id));
    const names = displayNames(all);
    const yearStart = await getSetting(db, 'report_start', '2026-10-12');
    const needsAttendance = filters.attendance && (filters.attendance.min != null || filters.attendance.max != null) || filters.absentStreak;
    const periodStart = filters.attendance?.period ? resolvePeriod(filters.attendance.period, localDate(), yearStart ?? YEAR_START_DEFAULT)[0][0] : null;
    const from = periodStart ?? filters.attendance?.from ?? (filters.attendance?.days ? addDays(localDate(), -Number(filters.attendance.days) + 1) : yearStart);
    const report = await attendanceReport(db, me, { from: needsAttendance ? from : yearStart, to: localDate(), tests: picked });
    const byId = new Map(report.students.map(s => [s.id, s]));
    const sederSet = filters.attendance?.sederIds?.length ? new Set(filters.attendance.sederIds) : null;
    const pctFor = s => {
      const r = byId.get(s.id);
      if (!r) return null;
      if (!sederSet) return r.overall.actual;
      let a = 0; let d = 0;
      for (const id of sederSet) { const b = r.byBucket[id]; if (b) { a += b.attended; d += b.denominator; } }
      return d ? a / d : null;
    };
    const streak = s => {
      const r = byId.get(s.id); if (!r) return 0;
      let n = 0; for (let i = r.cells.length - 1; i >= 0; i--) { const c = r.cells[i]; if (c === 'A') n++; else if (c === 'P' || c === 'L' || c === 'R') break; }
      return n;
    };
    // סטטוס לבדו אינו סינון: כדי לא לשלוח בטעות לכל הישיבה, צריך לבחור קבוצה, ישיבה, נוכחות או רצף
    const hasFilter = !!(filters.groups?.length || filters.yeshivot?.length || filters.absentStreak || normalizeFilter(filters.advanced)
      || (filters.attendance && (filters.attendance.min != null || filters.attendance.max != null)));
    // הסינון המתקדם (וגם / או, טווחים, תקופות) גובר על הסינון הרגיל; בלעדיו, הסינון הרגיל מחושב באותה דרך
    const tree = normalizeFilter(filters.advanced) ?? basicTree(filters);
    const matched = tree ? await matchStudents(db, me, tree, { students: all, tests: picked }) : null;
    const wantsLeft = filters.statuses?.includes('left') || JSON.stringify(filters.advanced ?? '').includes('"left"');
    const selected = matched ? all.filter(s => matched.has(s.id) && ((s.status ?? 'active') !== 'left' || wantsLeft)).map(s => s.id) : [];
    const legacySelected = () => all.filter(s => {
      if ((s.status ?? 'active') === 'left' && !filters.statuses?.includes('left')) return false;
      if (!hasFilter) return false;
      if (filters.groups?.length && !filters.groups.includes(s.group_id)) return false;
      if (filters.yeshivot?.length && !filters.yeshivot.includes(s.yeshiva_id)) return false;
      if (filters.statuses?.length && !filters.statuses.includes(s.status ?? 'active')) return false;
      if (filters.attendance && (filters.attendance.min != null || filters.attendance.max != null)) {
        const p = pctFor(s);
        if (p == null) return false;
        if (filters.attendance.min != null && p * 100 < Number(filters.attendance.min)) return false;
        if (filters.attendance.max != null && p * 100 > Number(filters.attendance.max)) return false;
      }
      if (filters.absentStreak && streak(s) < Number(filters.absentStreak)) return false;
      return true;
    }).map(s => s.id);
    void legacySelected;
    const ids = [...new Set([...selected, ...manualIds.map(String)])].filter(id => !excludeIds.includes(id));
    const overallYear = await attendanceReport(db, me, { from: yearStart, to: localDate(), studentIds: ids });
    const yearById = new Map(overallYear.students.map(s => [s.id, s]));
    const presence = await waPresenceMap(db).catch(() => new Map());
    return ids.map(id => all.find(s => s.id === id)).filter(Boolean).map(s => {
      const parentsPhones = [...new Set([s.father_phone, s.mother_phone, s.parents_phone_alt].map(phoneOk).filter(Boolean))];
      // מה קורה לכל מספר בסמס: מתאים, או למה לא (מספר נייח, מספר שאינו ישראלי או אמריקאי, ספק ישראלי לא מחובר)
      const why = p => (phoneOk(p) ? null : phoneProblem(p));
      const phoneNotes = { student: s.phone ? why(s.phone) : 'אין פרטי קשר',
        parents: [s.father_phone, s.mother_phone, s.parents_phone_alt].filter(Boolean).map(p => ({ number: p, problem: why(p) })) };
      const parentsEmails = [...new Set([s.father_email, s.mother_email].map(emailOk).filter(Boolean))];
      const y = yearById.get(s.id);
      return {
        id: s.id, name: names.get(s.id), firstName: s.first_name, lastName: s.last_name, group: s.group_name, groupId: s.group_id, yeshiva: s.yeshiva_name,
        fatherName: s.f_father ?? s.father_name ?? '', motherName: s.f_mother ?? '', waPhones: [...new Set([s.father_phone, s.mother_phone, s.parents_phone_alt].map(waMobile).filter(Boolean))], waPhone: waMobile(s.phone),
        phone: phoneOk(s.phone), email: emailOk(s.email), parentsPhones, parentsEmails, phoneNotes, destinations: destinationsOf(s, presence),
        overall: y?.overall.primary ?? '—', overallColor: y?.overall.color ?? 'none', streak: streak(s), pct: pctFor(s),
        manual: manualIds.includes(s.id) && !selected.includes(s.id),
      };
    });
  }

  /** הודעה גלויה רק למי ששלח אותה, לאדמין ולמנהל, או למי שמורשה לכל הנמענים שלה (גוף ההודעה עלול להזכיר כל אחד מהם). */
  async function visibleMessageIds(me) {
    const all = (await db.query('SELECT id, created_by FROM messages')).rows;
    if (me.role === 'admin' || me.role === 'manager') return new Set(all.map(m => m.id));
    const scope = new Set((await studentsInScope(db, me)).map(s => s.id));
    const recips = (await db.query('SELECT DISTINCT message_id, student_id FROM message_recipients')).rows;
    const outside = new Set(recips.filter(r => !scope.has(r.student_id)).map(r => r.message_id));
    return new Set(all.filter(m => m.created_by === me.id || !outside.has(m.id)).map(m => m.id));
  }

  /** שולח את כל הנמענים של הודעה ומעדכן את המצב של כל אחד. */
  /** תבנית וואטסאפ מאושרת בשם הזה? (null = אין חיבור / אין תבנית) */
  async function approvedTemplate(name, language) {
    const client = whatsapp();
    if (!client || !name) return null;
    try { const all = await (client.allTemplates ?? client.templates)(); return all.find(t => t.name === name && (!language || t.language === language) && (t.status ?? 'APPROVED') === 'APPROVED') ?? null; }
    catch { return null; }
  }
  // מייל: ניסיון חוזר כשהשרת של Google מבקש להאט (429 / 5xx), כדי שגם שליחה לאלף נמענים תעבור
  async function sendEmail(to, subject, text, opts) {
    for (let attempt = 0; ; attempt++) {
      try { return await transports.email(to, subject, text, opts); }
      catch (e) { if (attempt >= 3 || !/429|rate|quota|5\d\d/i.test(String(e.message ?? e))) throw e; await new Promise(r => setTimeout(r, 1500 * 2 ** attempt)); }
    }
  }

  async function deliver(id, subject, students) {
    const msg = (await db.query('SELECT email_mode, email_cc, wa, send_opts, scheduled_send_id FROM messages WHERE id = $1', [id])).rows[0] ?? {};
    const smsOpts = smsSignature(msg.send_opts);          // round 11 P1: "בלי חתימה" / the bot's signature for this message
    const rows = (await db.query("SELECT * FROM message_recipients WHERE message_id = $1 AND status IN ('queued','waiting') ORDER BY id", [id])).rows;
    const stats = { sent: 0, failed: 0, uncertain: 0, waiting: 0, skipped: 0 };
    const skippedNow = [];
    // round 16: an SMS that Evant took gets its message id, and its delivery is followed from then on (startDeliveryWatch)
    const mark = async (r, status, error = null, ref = null) => {
      stats[status]++;
      await db.query(`UPDATE message_recipients SET status = $2, error = $3, sent_at = now(), provider_ref = $4,
        delivery = CASE WHEN $4::text IS NULL THEN NULL ELSE 'queued' END, delivery_next_at = CASE WHEN $4::text IS NULL THEN NULL ELSE now() + interval '5 seconds' END WHERE id = $1`, [r.id, status, error, ref]);
    };
    // the plan's question 9 (the user, 25.11.2026): a recipient is "sending" from the moment just before it is sent, taken in one
    // statement (two servers never both send it). After a restart only that one is "uncertain"; the others go on (resumeInterrupted).
    const take = async list => new Set((await db.query("UPDATE message_recipients SET status = 'sending' WHERE id = ANY($1::bigint[]) AND status IN ('queued','waiting') RETURNING id",
      [list.map(r => r.id)])).rows.map(r => String(r.id)));
    // a recipient's subject and WhatsApp fields as they were filled in (kept since 058); an older one is filled in from the student
    const studentOf = r => students.find(s => s.id === r.student_id) ?? {};
    // a scheduled message (the exception of the plan's question 2): who asked Evant to stop getting SMS by now (or is blocked there) is
    // skipped, written on his line, and not tried at all. A lookup that fails does not stop the send (Evant refuses such a number anyway).
    const smsStopped = async address => {
      if (!msg.scheduled_send_id || !smsContact) return null;
      const us = toE164(address);
      if (!us) return null;
      try { const c = contactOf(await smsContact(us)); return c && (c.deleted || c.blocked || c.optedOut) ? 'ביקש להפסיק לקבל הודעות בסמס (או חסום באיבנט) עד המועד' : null; } catch { return null; }
    };
    const fail = e => [e.uncertain ? 'uncertain' : 'failed', String(e.message ?? e).slice(0, 300)];
    const cc = msg.email_cc ?? [];
    // round 13: an address marked unreliable (a previous mail bounced, mailbox full) is skipped, with the reason on its line
    const blocked = await blockedOf(db, rows.filter(r => r.channel === 'email').map(r => r.address));
    for (const r of rows) if (r.channel === 'email' && blocked.has(String(r.address).toLowerCase())) { if ((await take([r])).size) await mark(r, 'failed', 'כתובת לא אמינה: מייל קודם חזר כי התיבה מלאה'); r.skip = true; }
    // מייל אחד לכולם בעותק מוסתר (בקבוצות של עד 90 כתובות): אותו נוסח בדיוק לכל הנמענים
    if (msg.email_mode === 'bcc') {
      const mails = rows.filter(r => r.channel === 'email' && !r.skip);
      for (let i = 0; i < mails.length; i += 90) {
        if (shutdown.stopping) break;
        const got = await take(mails.slice(i, i + 90));
        const chunk = mails.slice(i, i + 90).filter(r => got.has(String(r.id)));
        if (!chunk.length) continue;
        try { await sendEmail('', subject, chunk[0].body, { bcc: [...new Set(chunk.map(r => r.address))], cc }); for (const r of chunk) await mark(r, 'sent'); }
        catch (e) { const [st, er] = fail(e); for (const r of chunk) await mark(r, st, er); }
      }
    }
    // וואטסאפ לרבים: רק בתבנית מאושרת. בלי תבנית מאושרת ההודעה ממתינה, ונשלחת לבד כשהתבנית מאושרת (בדיקה כל כמה דקות)
    const tpl = msg.wa?.template ? await approvedTemplate(msg.wa.template, msg.wa.language) : null;
    for (const r of rows) {
      if (shutdown.stopping) break;                       // the server is stopping: the next one goes on from here
      if (r.channel === 'email' && (msg.email_mode === 'bcc' || r.skip)) continue;
      const client = r.channel === 'whatsapp' ? whatsapp() : null;
      if (r.channel === 'whatsapp' && (!client || !tpl)) { if (r.status !== 'waiting') await mark(r, 'waiting', client ? 'ממתין לאישור תבנית הוואטסאפ' : 'וואטסאפ לא מחובר'); continue; }
      if (!(await take([r])).size) continue;              // another server took it
      try {
        if (r.channel === 'sms') {
          const stopped = await smsStopped(r.address);
          if (stopped) { await mark(r, 'skipped', stopped); skippedNow.push({ studentId: r.student_id, channel: 'sms', address: r.address, reason: stopped }); continue; }
          const res = await (smsOpts ? transports.sms(r.address, r.body, smsOpts) : transports.sms(r.address, r.body));
          await mark(r, 'sent', null, transports.smsStatus ? sentMessageId(res) : null);
          continue;
        }
        else if (r.channel === 'whatsapp') {
          const params = Array.isArray(r.params) ? r.params : (msg.wa.params ?? []).map(p => fillTemplate(p, studentOf(r)).slice(0, 900));
          await client.sendTemplate(r.address, tpl.name, tpl.language ?? msg.wa.language ?? 'he', params);
        } else await sendEmail(r.address, r.subject ?? fillTemplate(subject, studentOf(r)), r.body, { cc: [...new Set([...(r.cc ?? []), ...cc])] });
        await mark(r, 'sent');
      } catch (e) { const [st, er] = fail(e); await mark(r, st, er); }
    }
    // done when nothing is left to send (נמענים שממתינים לתבנית מסומנים בשורה שלהם); a stopped server leaves it for the next one
    await db.query("UPDATE messages SET status = 'done' WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM message_recipients WHERE message_id = $1 AND status IN ('queued','sending'))", [id]);
    if (stats.failed || stats.uncertain) {
      await recordFault(db, { kind: 'sms', severity: 'warn', summary: `הודעה לרבים: ${stats.failed} נכשלו, ${stats.uncertain} לא ודאיים, מתוך ${rows.length}.`, details: { messageId: id, ...stats } });
    }
    return skippedNow.length ? { ...stats, skippedNow } : stats;
  }

  async function retryWaiting() {
    const ids = (await db.query("SELECT DISTINCT message_id FROM message_recipients WHERE status = 'waiting'")).rows.map(r => r.message_id);
    let n = 0;
    for (const id of ids) {
      const msg = (await db.query('SELECT subject, created_by FROM messages WHERE id = $1', [id])).rows[0];
      if (!msg) continue;
      const sids = (await db.query("SELECT DISTINCT student_id FROM message_recipients WHERE message_id = $1 AND status = 'waiting'", [id])).rows.map(r => r.student_id);
      const owner = await loadPrincipal(db, msg.created_by).catch(() => null);
      if (!owner) continue;
      const students = await resolve(owner, { manualIds: sids });
      const r = await deliver(id, msg.subject ?? '', students);
      n += r.sent;
    }
    return n;
  }
  messageRoutes.retryWaiting = retryWaiting;

  /**
   * After a restart (the plan's question 9): a bulk message that was cut in the middle goes on from the next recipient, by itself.
   * Only the recipient that was being sent is "uncertain" (reconcileInterruptedSends). Its sender's permission is checked again.
   */
  async function resumeInterrupted() {
    const list = (await db.query(`SELECT m.id, m.subject, m.created_by FROM messages m WHERE m.status = 'sending' AND m.resumable
      AND EXISTS (SELECT 1 FROM message_recipients r WHERE r.message_id = m.id AND r.status = 'queued') ORDER BY m.created_at`)).rows;
    let n = 0;
    for (const m of list) {
      if (shutdown.stopping) break;
      const owner = await loadPrincipal(db, m.created_by).catch(() => null);
      if (!owner || !can(owner, 'messages.send')) {
        await db.query("UPDATE message_recipients SET status = 'failed', error = 'השליחה נקטעה (השרת הופעל מחדש), ולמי ששלח כבר אין הרשאה לשלוח. לא נשלח.' WHERE message_id = $1 AND status = 'queued'", [m.id]);
        await db.query("UPDATE messages SET status = 'done' WHERE id = $1", [m.id]);
        continue;
      }
      // the subject and the WhatsApp fields of each recipient were kept; a message from before that is filled in again from its students
      const older = (await db.query("SELECT 1 FROM message_recipients WHERE message_id = $1 AND status = 'queued' AND ((channel = 'email' AND subject IS NULL) OR (channel = 'whatsapp' AND params IS NULL)) LIMIT 1", [m.id])).rows.length > 0;
      const students = older ? await resolve(owner, { manualIds: (await db.query("SELECT DISTINCT student_id FROM message_recipients WHERE message_id = $1 AND status = 'queued'", [m.id])).rows.map(r => r.student_id) }) : [];
      n += (await deliver(m.id, m.subject ?? '', students)).sent;
    }
    return n;
  }
  messageRoutes.resumeInterrupted = resumeInterrupted;

  /**
   * Round 16 (the user): how is each SMS Evant took doing: delivered, not delivered, or still in its delivery queue. Only those not
   * final are asked about: every few seconds in the first two minutes, every half minute up to a quarter of an hour, then every
   * five minutes, and not at all after 48 hours. The state is kept in the database, so a restart of the server continues it.
   */
  let watching = false;
  async function watchDelivery(at = new Date()) {
    if (!transports?.smsStatus || watching) return 0;
    watching = true;
    try {
      const rows = (await db.query("SELECT id, provider_ref, sent_at FROM message_recipients WHERE delivery = 'queued' AND delivery_next_at <= $1 ORDER BY delivery_next_at LIMIT 25", [at])).rows;
      let n = 0;
      for (const r of rows) {
        let state = null;
        try { state = await transports.smsStatus(r.provider_ref); } catch { state = null; }
        if (state === 'delivered' || state === 'failed') {
          await db.query('UPDATE message_recipients SET delivery = $2, delivery_at = $3, delivery_next_at = NULL WHERE id = $1', [r.id, state, at]);
          n++;
          continue;
        }
        const age = at.getTime() - new Date(r.sent_at ?? at).getTime();
        const wait = age < 2 * 60_000 ? 5_000 : age < 15 * 60_000 ? 30_000 : age < 48 * 3_600_000 ? 5 * 60_000 : null;
        await db.query('UPDATE message_recipients SET delivery_next_at = $2 WHERE id = $1', [r.id, wait == null ? null : new Date(at.getTime() + wait)]);
      }
      return n;
    } finally { watching = false; }
  }
  messageRoutes.watchDelivery = watchDelivery;

  const parentSmsOn = async () => (await getSetting(db, 'parent_sms_enabled', false)) === true;

  /**
   * כתובות שנערכו ידנית לפני השליחה (addresses[studentId][channel] = רשימה): מחליפות את ברירת המחדל של אותו ערוץ.
   * כל כתובת נבדקת: טלפון לסמס כמו תמיד (אמריקאי, או ישראלי נייד כשהספק מחובר), מספר בינלאומי לוואטסאפ, מייל תקין.
   */
  const cleanList = (key, list) => {
    const arr = (Array.isArray(list) ? list : []).map(x => String(x ?? '').trim()).filter(Boolean).slice(0, 10);
    if (key.startsWith('sms')) return arr.map(phoneOk).filter(Boolean);
    if (key.startsWith('wa')) return arr.map(waMobile).filter(Boolean);
    return arr.map(e => e.toLowerCase()).filter(e => EMAIL_RE.test(e));
  };
  function buildRecipients(students, choices, body, subject, parentSms = false, opts = {}) {
    const out = [];
    for (const s of students) {
      const c = choices[s.id];
      if (!c) continue;
      const text = fillTemplate(body, s);
      const own = opts.addresses?.[s.id] ?? {};
      const pick = (key, fallback) => (Array.isArray(own[key]) ? cleanList(key, own[key]) : fallback);
      const add = (channel, audience, address) => out.push({ studentId: s.id, channel, audience, address, body: text, subject: subject ? fillTemplate(subject, s) : null });
      if (c.smsStudent) for (const p of pick('smsStudent', s.phone ? [s.phone] : [])) add('sms', 'student', p);
      if (c.smsParents && parentSms) for (const p of pick('smsParents', s.parentsPhones)) add('sms', 'parents', p);   // סמס להורים: רק כשההגדרה פעילה
      if (c.emailStudent) for (const e of pick('emailStudent', s.email ? [s.email] : [])) add('email', 'student', e);
      if (c.emailParents) for (const e of pick('emailParents', s.parentsEmails)) { add('email', 'parents', e); if (opts.ccStudent && s.email) out.at(-1).cc = [s.email]; }
      if (c.waStudent) for (const p of pick('waStudent', s.waPhone ? [s.waPhone] : [])) add('whatsapp', 'student', p);
      if (c.waParents) for (const p of pick('waParents', s.waPhones)) add('whatsapp', 'parents', p);
    }
    // אותה כתובת לא מקבלת אותה הודעה פעמיים (למשל הורים של שני אחים)
    // יחידת השליחה: תלמיד + כתובת. אותה כתובת לאותו תלמיד פעם אחת בלבד (למשל אב ואם עם אותו מספר).
    // הורה של שני אחים מקבל הודעה נפרדת לכל אחד, כי כל הודעה אישית לתלמיד אחר.
    const seen = new Set();
    return out.filter(r => { const k = `${r.channel}|${r.address}|${r.studentId}`; if (seen.has(k)) return false; seen.add(k); return true; });
  }

  /**
   * The full check of one request of "שליחה לרבים", and its recipients as they would go out now: each one's address, text, subject
   * and WhatsApp fields filled in. A scheduled message keeps this plan (scheduled_sends.plan, src/send-queue.mjs): the user's
   * decision (25.11.2026) is that everything is fixed at the moment it is scheduled.
   */
  async function prepare(me, body) {
    const text = String(body.body ?? '').trim();
    if (!text) throw fail(400, 'ההודעה ריקה');
    if (text.length > 1500) throw fail(400, 'ההודעה ארוכה מדי');
    const students = await resolve(me, { manualIds: Object.keys(body.choices ?? {}) });
    const emailMode = body.emailMode === 'bcc' ? 'bcc' : 'personal';
    const cc = [...new Set((Array.isArray(body.cc) ? body.cc : []).map(e => String(e).trim().toLowerCase()).filter(Boolean))];
    if (cc.some(e => !EMAIL_RE.test(e))) throw fail(400, 'אחת מכתובות העותק אינה תקינה');
    if (emailMode === 'bcc' && (hasPlaceholder(text) || hasPlaceholder(body.subject))) throw fail(400, 'במייל אחד לכולם (עותק מוסתר) כולם מקבלים אותו נוסח, ולכן אי אפשר שדות אישיים. אפשר לבחור "מייל נפרד לכל אחד".');
    const addresses = body.addresses && typeof body.addresses === 'object' ? body.addresses : null;
    const recipients = buildRecipients(students, body.choices ?? {}, text, body.subject, await parentSmsOn(), { ccStudent: body.ccStudent === true && emailMode === 'personal', addresses });
    if (!recipients.length) throw fail(400, 'אין נמענים עם פרטי קשר בערוצים שנבחרו');
    const wa = recipients.some(r => r.channel === 'whatsapp') ? { template: String(body.whatsapp?.template ?? '').trim() || null, language: String(body.whatsapp?.language ?? 'he').slice(0, 10),
      params: (Array.isArray(body.whatsapp?.params) ? body.whatsapp.params : []).map(x => String(x ?? '').slice(0, 900)).slice(0, 20) } : null;
    if (recipients.length > 2000) throw fail(400, 'יותר מדי נמענים בהודעה אחת');
    if (recipients.some(r => r.channel === 'email') && !body.subject?.trim()) throw fail(400, 'צריך נושא למייל');
    const sendOpts = signatureChoice(body);          // round 11 P1
    const byId = new Map(students.map(s => [s.id, s]));
    for (const r of recipients) if (r.channel === 'whatsapp') r.params = (wa.params ?? []).map(p => fillTemplate(p, byId.get(r.studentId) ?? {}).slice(0, 900));
    const used = new Set(recipients.map(r => r.studentId));
    return {
      students,
      plan: { text, subject: body.subject ?? null, emailMode, cc, wa, sendOpts, filters: body.filters ?? null, editedAddresses: addresses ? Object.keys(addresses).length : 0,
        kind: body.summons ? 'summons' : 'message', summons: body.summons ? { title: String(body.summons.title ?? 'נקראו לגשת למשגיח').slice(0, 120), columns: body.summons.columns ?? [] } : null,
        recipients, names: Object.fromEntries(students.filter(s => used.has(s.id)).map(s => [s.id, s.name])) },
    };
  }

  /**
   * A scheduled message at the moment it is sent: the recipients stay as they were, except whoever is no longer the sender's (his
   * scope now), asked to stop getting WhatsApp messages ("הסר"), has an e-mail address known to be unreliable, or SMS to parents
   * that was switched off since. Each one is skipped with its reason (index of the recipient → reason).
   */
  async function skipsAt(me, recipients) {
    const out = new Map();
    const scope = new Set((await studentsInScope(db, me, { tests: true })).map(s => s.id));
    const phones = [...new Set(recipients.filter(r => r.channel === 'whatsapp').map(r => r.address))];
    const optouts = phones.length ? new Set((await db.query('SELECT phone FROM wa_optouts WHERE phone = ANY($1::text[])', [phones])).rows.map(r => r.phone)) : new Set();
    const blocked = await blockedOf(db, recipients.filter(r => r.channel === 'email').map(r => r.address));
    const parentSms = await parentSmsOn();
    recipients.forEach((r, i) => {
      const why = !scope.has(r.studentId) ? 'התלמיד כבר אינו בהרשאות של מי שתזמן'
        : r.channel === 'whatsapp' && optouts.has(r.address) ? 'ביקש להפסיק לקבל הודעות בוואטסאפ ("הסר") עד המועד'
          : r.channel === 'email' && blocked.has(String(r.address).toLowerCase()) ? 'הכתובת סומנה כלא אמינה (מייל קודם חזר) עד המועד'
            : r.channel === 'sms' && r.audience === 'parents' && !parentSms ? 'סמס להורים כובה בהגדרות המערכת עד המועד' : null;
      if (why) out.set(i, why);
    });
    return out;
  }

  return {
    /** רשימת התלמידים של הודעה קודמת, לשליחה חוזרת לאותה רשימה */
    'GET /api/messages/list-of': async ({ me, url }) => {
      need(me, 'messages.send');
      const id = url.searchParams.get('id');
      if (!(await visibleMessageIds(me)).has(id)) throw fail(404, 'ההודעה לא נמצאה');
      return { studentIds: (await db.query('SELECT DISTINCT student_id FROM message_recipients WHERE message_id = $1', [id])).rows.map(r => r.student_id) };
    },

    /** הודעות וואטסאפ שממתינות לאישור תבנית: נשלחות כשהתבנית אושרה (נקרא ברקע) */
    'POST /api/messages/retry-waiting': async ({ me }) => {
      need(me, 'messages.send');
      return { retried: await retryWaiting() };
    },

    'POST /api/messages/recipients': async ({ me, body }) => {
      need(me, 'messages.send');
      // round 22: the test students a saved view named (fromView), so the screen drops them from its selection and its address
      const named = viewIds(body?.fromView);
      const blockedTest = named.size ? (await studentsInScope(db, me, { tests: true })).filter(s => s.group_is_test && named.has(s.id)).map(s => s.id) : [];
      return { students: await resolve(me, body ?? {}), parentSmsEnabled: await parentSmsOn(), smsIsrael: !!transports?.smsIsrael, ...(blockedTest.length ? { blockedTest } : {}) };
    },

    'POST /api/messages/preview': async ({ me, body }) => {
      need(me, 'messages.send');
      const text = String(body.body ?? '');
      const students = await resolve(me, { manualIds: Object.keys(body.choices ?? {}) });
      const recipients = buildRecipients(students, body.choices ?? {}, text, body.subject, await parentSmsOn(), { addresses: body.addresses ?? null });
      const sms = recipients.filter(r => r.channel === 'sms');
      return {
        counts: { sms: sms.length, email: recipients.filter(r => r.channel === 'email').length, whatsapp: recipients.filter(r => r.channel === 'whatsapp').length, smsSegments: sms.reduce((n, r) => n + smsSegments(r.body), 0), students: new Set(recipients.map(r => r.studentId)).size },
        samples: students.slice(0, 3).map(s => ({ name: s.name, text: fillTemplate(text, s) })),
      };
    },

    /**
     * ctx.dryRun ({ at }): the full check without sending, with the plan of recipients (scheduling, src/send-queue.mjs).
     * ctx.schedule ({ id, plan, onDone }): a scheduled message at its time: the plan as it was scheduled (an older one without a
     * plan is computed now), with the skips of skipsAt; onDone(stats) when a message sent in the background has finished.
     */
    'POST /api/messages/send': async ({ me, body, dryRun, schedule }) => {
      need(me, 'messages.send');
      const fresh = schedule?.plan ? null : await prepare(me, body);
      const plan = schedule?.plan ?? fresh.plan;
      const studentIds = [...new Set(plan.recipients.map(r => r.studentId))];
      if (dryRun) {
        const warnings = [];
        if (plan.wa && !plan.wa.template) warnings.push('לא נבחרה תבנית וואטסאפ: הנמענים בוואטסאפ ימתינו עד שתיבחר תבנית מאושרת.');
        else if (plan.wa && !(await approvedTemplate(plan.wa.template, plan.wa.language))) warnings.push(`תבנית הוואטסאפ "${plan.wa.template}" עוד לא אושרה. אם לא תאושר עד המועד, הנמענים בוואטסאפ ימתינו לאישור ויישלחו כשתאושר.`);
        const count = ch => plan.recipients.filter(r => r.channel === ch).length;
        return { ok: true, dryRun: true, channel: 'bulk', plan, recipients: plan.recipients.length, studentIds, preview: plan.text.slice(0, 160),
          summary: `הודעה ל${studentIds.length === 1 ? (plan.names?.[studentIds[0]] ?? 'תלמיד אחד') : `־${studentIds.length} תלמידים`} (${plan.recipients.length} נמענים)`,
          counts: { sms: count('sms'), email: count('email'), whatsapp: count('whatsapp') }, warnings };
      }
      const key = typeof body.idempotencyKey === 'string' && /^[0-9a-f-]{36}$/i.test(body.idempotencyKey) ? body.idempotencyKey : null;
      if (key) {
        const prior = (await db.query('SELECT id FROM messages WHERE idempotency_key = $1', [key])).rows[0];
        if (prior) {
          const c = (await db.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status = 'failed')::int AS failed,
            count(*) FILTER (WHERE status = 'uncertain')::int AS uncertain FROM message_recipients WHERE message_id = $1`, [prior.id])).rows[0];
          return { id: prior.id, repeated: true, ...c };
        }
      }
      const skips = schedule ? await skipsAt(me, plan.recipients) : new Map();
      const id = newId(10);
      const { recipients, wa, sendOpts, kind } = plan;
      await db.tx(async q => {
        await q.query('INSERT INTO messages (id, body, subject, kind, filters, created_by, status, idempotency_key, email_mode, email_cc, wa, send_opts, scheduled_send_id, resumable) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true)',
          [id, plan.text, plan.subject ?? null, kind, JSON.stringify(plan.filters ?? null), me.id, 'sending', key, plan.emailMode, plan.cc?.length ? plan.cc : null, wa ? JSON.stringify(wa) : null, sendOpts ? JSON.stringify(sendOpts) : null, schedule?.id ?? null]);
        for (const [i, r] of recipients.entries()) {
          const why = skips.get(i) ?? null;
          await q.query(`INSERT INTO message_recipients (message_id, student_id, channel, audience, address, body, cc, subject, params, status, error) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
            [id, r.studentId, r.channel, r.audience, r.address, r.body, r.cc ?? null, r.subject ?? null, Array.isArray(r.params) ? JSON.stringify(r.params) : null, why ? 'skipped' : 'queued', why]);
        }
        if (plan.summons) {
          const sid = newId(10);
          await q.query('INSERT INTO summons (id, message_id, title, columns, created_by) VALUES ($1,$2,$3,$4,$5)', [sid, id, plan.summons.title, JSON.stringify(plan.summons.columns ?? []), me.id]);
          for (const sidStudent of new Set(recipients.map(r => r.studentId))) await q.query('INSERT INTO summons_students (summons_id, student_id) VALUES ($1,$2)', [sid, sidStudent]);
        }
        await audit(q, { userId: me.id, action: 'message.send', entity: 'message', entityId: id, after: { kind, recipients: recipients.length, editedAddresses: plan.editedAddresses ?? 0, ...(schedule ? { scheduledSendId: schedule.id, skipped: skips.size } : {}) } });
      });
      const skipped = [...skips].map(([i, reason]) => { const r = recipients[i]; return { studentId: r.studentId, name: plan.names?.[r.studentId] ?? null, channel: r.channel, address: r.address, reason }; });
      // שליחה בפועל, אחת אחרי השנייה. כשל באחת לא עוצר את השאר, ותוצאה לא ודאית לא נשלחת שוב אוטומטית.
      // הודעה למעטים נשלחת מיד והתשובה כוללת את התוצאה. הודעה לרבים נשלחת ברקע, והמסך מציג התקדמות,
      // כדי שהבקשה לא תיחתך באמצע (השרת מגביל בקשה אחת ל־30 שניות).
      const total = (await db.query("SELECT count(*)::int AS n FROM message_recipients WHERE message_id = $1 AND status <> 'skipped'", [id])).rows[0].n;
      if (!total) {
        await db.query("UPDATE messages SET status = 'done' WHERE id = $1", [id]);
        return { id, total: 0, sent: 0, failed: 0, uncertain: 0, waiting: 0, skipped, allSkipped: true };
      }
      const job = deliver(id, plan.subject ?? '', fresh?.students ?? []);
      if (total <= 5) {
        const { skippedNow = [], ...stats } = await job;
        const all = [...skipped, ...skippedNow.map(x => ({ ...x, name: plan.names?.[x.studentId] ?? null }))];
        return { id, total, ...stats, ...(all.length ? { skipped: all } : {}) };
      }
      job.then(stats => schedule?.onDone?.(stats)).catch(error => console.error('delivery failed', id, error.message));
      return { id, total, sending: true, ...(skipped.length ? { skipped } : {}) };
    },

    'GET /api/messages': async ({ me }) => {
      need(me, 'messages.send');
      const visible = await visibleMessageIds(me);
      const rows = (await db.query(`SELECT m.id, m.body, m.subject, m.kind, m.created_at, m.status, m.scheduled_send_id, u.display_name AS by_name,
          count(r.*)::int AS total, count(r.*) FILTER (WHERE r.status = 'sent')::int AS sent,
          count(r.*) FILTER (WHERE r.status IN ('failed','uncertain'))::int AS problems
        FROM messages m LEFT JOIN message_recipients r ON r.message_id = m.id LEFT JOIN users u ON u.id = m.created_by
        GROUP BY m.id, u.display_name ORDER BY m.created_at DESC LIMIT 200`)).rows;
      return { messages: rows.filter(m => visible.has(m.id)) };
    },

    'GET /api/message': async ({ me, url }) => {
      need(me, 'messages.send');
      const id = url.searchParams.get('id');
      const m = (await db.query('SELECT * FROM messages WHERE id = $1', [id])).rows[0];
      if (!m || !(await visibleMessageIds(me)).has(m.id)) throw fail(404, 'ההודעה לא נמצאה');
      const all = await studentsInScope(db, me);
      const names = displayNames(all);
      const recipients = (await db.query('SELECT student_id, channel, audience, address, status, error, sent_at, delivery, delivery_at FROM message_recipients WHERE message_id = $1 ORDER BY id', [id])).rows
        .filter(r => all.some(s => s.id === r.student_id)).map(r => ({ ...r, name: names.get(r.student_id) }));
      const summons = (await db.query('SELECT * FROM summons WHERE message_id = $1', [id])).rows[0] ?? null;
      const summonsStudents = summons ? (await db.query('SELECT * FROM summons_students WHERE summons_id = $1', [summons.id])).rows : [];
      return { message: m, recipients, summons, summonsStudents: summonsStudents.map(x => ({ ...x, name: names.get(x.student_id) })) };
    },

    'POST /api/summons/update': async ({ me, body }) => {
      need(me, 'messages.send');
      const r = await db.query(`UPDATE summons_students SET appeared = $3, recommendation = $4, updated_at = now(), updated_by = $5
        WHERE summons_id = $1 AND student_id = $2 RETURNING student_id`, [String(body.summonsId), String(body.studentId),
        typeof body.appeared === 'boolean' ? body.appeared : null, body.recommendation ? String(body.recommendation).slice(0, 1000) : null, me.id]);
      if (!r.rows.length) throw fail(404, 'לא נמצא');
      await audit(db, { userId: me.id, action: 'summons.update', entity: 'summons', entityId: String(body.summonsId), after: { studentId: body.studentId, appeared: body.appeared } });
      return { ok: true };
    },

    'GET /api/message-templates': async ({ me }) => {
      need(me, 'messages.send');
      return { templates: (await db.query('SELECT id, name, body FROM message_templates ORDER BY name')).rows, placeholders: PLACEHOLDERS };
    },
    'POST /api/message-templates': async ({ me, body }) => {
      need(me, 'messages.send');
      const name = String(body.name ?? '').trim().slice(0, 80); const text = String(body.body ?? '').trim().slice(0, 1500);
      if (!name || !text) throw fail(400, 'צריך שם ונוסח');
      const id = newId(8);
      await db.query('INSERT INTO message_templates (id, name, body, created_by) VALUES ($1,$2,$3,$4)', [id, name, text, me.id]);
      return { id };
    },
  };
}

// ===== round 11 P1: the signature of one message's SMS (the Evant connector adds the yeshiva's signature unless told otherwise) =====
/** body.signature 'omit' | 'custom' with signatureReason (the explicit request) and customSignature → stored in messages.send_opts */
function signatureChoice(body) {
  const mode = ['omit', 'custom'].includes(body?.signature) ? body.signature : null;
  if (!mode) return null;
  const reason = String(body.signatureReason ?? '').trim().slice(0, 500);
  if (!reason) throw fail(400, 'חריגה מהחתימה צריכה סיבה (הבקשה המפורשת)');
  const custom = String(body.customSignature ?? '').trim().slice(0, 200);
  if (mode === 'custom' && !custom) throw fail(400, 'חסרה החתימה המבוקשת');
  return { signatureMode: mode, signatureReason: reason, ...(mode === 'custom' ? { customSignature: custom } : {}) };
}
/** the stored choice → the options of transports.sms(phone, text, opts) (null = the default signature) */
const smsSignature = o => (o && ['omit', 'custom'].includes(o.signatureMode) && o.signatureReason ? o : null);

/**
 * אחרי נפילה באמצע שליחה (השאלה 9 בתוכנית, 25.11.2026): כל נמען, בכל נתיב, מסומן "בשליחה" רגע לפני הקריאה לספק. מה שנשאר "בשליחה"
 * (באמצע הקריאה) נהיה "לא ודאי" (אולי נשלח), ולא נשלח שוב אוטומטית: נמען של הודעה לרבים או של מענה בסמס, הודעת וואטסאפ, מייל,
 * וסמס של הבוט. הודעה לרבים שסומנה resumable ממשיכה מהנמען הבא (resumeInterrupted, כשהשרת עולה). הודעה מלפני כן, או מענה בסמס:
 * מה שלא סומן נשאר "לא ודאי", כמו קודם. הודעה בלי נמענים שנשארו מסתיימת.
 */
export async function reconcileInterruptedSends(db) {
  const cut = 'השליחה נקטעה באמצע (השרת הופעל מחדש). לא ברור אם יצאה: בדוק לפני שליחה חוזרת.';
  await db.query("UPDATE message_recipients SET status = 'uncertain', error = $1 WHERE status = 'sending'", [cut]);
  await db.query(`UPDATE message_recipients SET status = 'uncertain', error = $1 WHERE status = 'queued'
    AND message_id IN (SELECT id FROM messages WHERE status = 'sending' AND NOT resumable)`, [cut]);
  await db.query(`UPDATE messages m SET status = 'done' WHERE m.status = 'sending'
    AND NOT EXISTS (SELECT 1 FROM message_recipients r WHERE r.message_id = m.id AND r.status = 'queued')`);
  await db.query("UPDATE wa_messages SET status = 'uncertain', error = $1 WHERE direction = 'out' AND status = 'sending'", [cut]);
  await db.query("UPDATE mail_outbox SET status = 'uncertain', error = $1 WHERE status = 'sending'", [cut]);
  await db.query("UPDATE staff_sends SET status = 'uncertain', error = $1 WHERE status = 'sending'", [cut]);
}
