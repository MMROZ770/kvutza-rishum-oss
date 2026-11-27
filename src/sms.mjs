// שיחות סמס: ההודעות הנכנסות מאיבנט, שיחה עם איש קשר אחד, ומענה ישיר. שליחה לרבים נמצאת ב־messages.mjs.
import { audit, displayNames, getSetting } from './store.mjs';
import { sentMessageId } from './integrations/evant.mjs';
import { can } from './permissions.mjs';
import { studentsInScope, studentInScope } from './staff.mjs';
import { intlPhone, usPhone } from './phones.mjs';
import { recordFault } from './faults.mjs';
import { newId } from './security.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const when = v => { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };

/** מפת מספר טלפון -> תלמידים (התלמיד עצמו או הוריו), רק מה שהמשתמש רשאי לראות. */
export async function phoneIndex(db, me) {
  const students = await studentsInScope(db, me);
  const names = displayNames(students);
  const index = new Map();
  const add = (phone, s, who) => {
    const key = intlPhone(phone);
    if (!key) return;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push({ id: s.id, name: names.get(s.id), who });
  };
  for (const s of students) { add(s.phone, s, 'תלמיד'); add(s.phone_alt, s, 'תלמיד'); add(s.father_phone, s, 'אב'); add(s.mother_phone, s, 'אם'); add(s.parents_phone_alt, s, 'הורים'); }
  return index;
}

/**
 * זמני השיחה מתוך רשומה בתיבה של איבנט: _inbox_date הוא זמן ההודעה הנכנסת האחרונה, ו־date / message הם של ההודעה האחרונה בשיחה,
 * שיכולה להיות יוצאת (תשובה מכאן, מהבוט, או הודעה לרבים שנשלחה מאיבנט). כשאין _inbox_date, ההודעה האחרונה נחשבת נכנסת.
 */
export function inboxTimes(item) {
  const lastAt = when(item?.date ?? item?._inbox_date);
  const lastIn = when(item?._inbox_date ?? item?.date);
  const outgoingLast = item?.received === false || (!!lastAt && !!lastIn && Date.parse(lastAt) - Date.parse(lastIn) > 2000);
  return { lastIn, lastAt, outgoingLast };
}

const contactOf = item => {
  const c = item.lookup?.[0]?.[0] ?? {};
  return { id: item.userID ?? c.id ?? null, name: c.name ?? '', phone: intlPhone(c.phone_number ?? item.user_phone_number) ?? c.phone_number ?? null };
};

/** שיחות הדגמה, כדי שאפשר יהיה לנסות את המסך בלי חיבור אמיתי. */
function demoSms(people) {
  const now = Date.now();
  const convs = people.slice(0, 6).map((p, i) => ({ id: 9000 + i, name: p.name, phone: p.phone, items: [
    { id: i * 10 + 1, date: new Date(now - (30 + i * 50) * 60_000).toISOString(), message: 'שלום, רציתי לשאול מתי מתחיל הסדר מחר?', received: true, status: 'received' },
    ...(i % 2 ? [{ id: i * 10 + 2, date: new Date(now - (20 + i * 50) * 60_000).toISOString(), message: 'הסדר מתחיל כרגיל ב־7:30.', received: false, status: 'delivered' }] : []),
  ] }));
  return {
    demo: true,
    // כמו איבנט: _inbox_date = ההודעה הנכנסת האחרונה; date ו־message = ההודעה האחרונה בשיחה (גם יוצאת); is_new דולק כמעט תמיד
    inbox: async () => ({ items: convs.map(c => { const lastIn = [...c.items].reverse().find(m => m.received); const last = c.items.at(-1);
      return { id: lastIn.id, _inbox_date: lastIn.date, date: last.date, is_new: true, message: last.message, userID: c.id, lookup: [[{ id: c.id, name: c.name, phone_number: c.phone }]] }; })
      .sort((a, b) => b._inbox_date.localeCompare(a._inbox_date)), mayHaveMore: false }),
    conversation: async userId => { const c = convs.find(x => x.id === Number(userId)); return { items: (c?.items ?? []).map(m => ({ ...m, userID: c.id, user_phone_number: c.phone, lookup: [[{ id: c.id, name: c.name, phone_number: c.phone }]] })), mayHaveMore: false }; },
    push: (userId, text) => { const c = convs.find(x => x.id === Number(userId)); c?.items.push({ id: Date.now(), date: new Date().toISOString(), message: text, received: false, status: 'delivered' }); },
    byPhone: phone => convs.find(c => intlPhone(c.phone) === intlPhone(phone)),
    findContact: async phone => { const c = convs.find(x => intlPhone(x.phone) === intlPhone(phone)); return c ? { id: c.id, name: c.name, phone_number: c.phone } : null; },
  };
}

export function smsRoutes({ db, sms, transports, demo, israelSms }) {
  let demoService = null;
  async function service(me) {
    if (sms) return sms;
    if (!demo) throw fail(503, 'קריאת הודעות נכנסות לא הוגדרה בשרת');
    if (!demoService) {
      const students = (await studentsInScope(db, me)).filter(s => s.phone).slice(0, 6);
      demoService = demoSms(students.map(s => ({ name: `${s.first_name} ${s.last_name}`, phone: s.phone })));
    }
    return demoService;
  }

  return {
    // בדיקת החיבור לספק הסמס הישראלי: מפתח תקין, כתובת IP מאושרת, ויתרת ההודעות
    'GET /api/sms/israel': async ({ me }) => {
      need(me, 'settings.manage');
      if (!israelSms) return { configured: false };
      try { return { configured: true, sender: israelSms.sender, viaProxy: israelSms.viaProxy, balance: await israelSms.balance() }; }
      catch (error) { return { configured: true, sender: israelSms.sender, viaProxy: israelSms.viaProxy, error: String(error.message).slice(0, 200) }; }
    },
    // הודעת בדיקה למספר ישראלי אחד, כדי לוודא שההודעה מגיעה ומה שם השולח שמוצג
    'POST /api/sms/israel/test': async ({ me, body }) => {
      need(me, 'settings.manage');
      if (!israelSms) throw fail(503, 'ספק הסמס הישראלי עדיין לא הוגדר בשרת');
      const phone = intlPhone(body.phone);
      if (!phone?.startsWith('+972')) throw fail(400, 'צריך מספר ישראלי תקין');
      try { await israelSms.sendSms(phone, `בדיקת שליחה ממערכת הרישום של הישיבה. אם ההודעה הגיעה מהשם ${israelSms.sender}, הכל תקין.`); }
      catch (error) { throw fail(502, String(error.message).slice(0, 200)); }
      await audit(db, { userId: me.id, action: 'sms.israel_test', entity: 'settings', after: { phone } });
      return { ok: true, sender: israelSms.sender };
    },

    'GET /api/sms/inbox': async ({ me, url }) => {
      need(me, 'sms.inbox');
      const search = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
      const svc = await service(me);
      const data = await svc.inbox({ limit: 100, ...(search ? { search } : {}) }).catch(() => { throw fail(502, 'לא הצלחנו לקרוא את ההודעות הנכנסות כרגע. נסה שוב.'); });
      const index = await phoneIndex(db, me);
      // "נקרא" נשמר כאן (איבנט לא מאפשרת לסמן דרך החיבור): שיחה חדשה = הודעה נכנסת שהגיעה אחרי הפעם האחרונה שהשיחה נפתחה
      const baseline = Date.parse(await getSetting(db, 'sms_read_baseline', '') || '') || null;
      const threads = new Map((await db.query('SELECT contact_key, read_at, force_unread FROM sms_threads')).rows.map(r => [r.contact_key, r]));
      const isNew = (key, at, fallback) => {
        const t = threads.get(String(key));
        if (t?.force_unread) return true;
        const seenAt = t?.read_at ? new Date(t.read_at).getTime() : baseline;
        if (seenAt == null) return fallback;
        return !!at && Date.parse(at) > seenAt;
      };
      const seen = new Set();
      const conversations = [];
      for (const item of data.items ?? []) {
        const contact = contactOf(item);
        const key = contact.id ?? contact.phone;
        if (!key || seen.has(key)) continue;                    // ההודעה האחרונה מכל איש קשר
        seen.add(key);
        const { lastIn, lastAt, outgoingLast } = inboxTimes(item);
        // "לא נקרא" רק בגלל הודעה נכנסת: הודעה יוצאת (מכאן, מהבוט, או ישירות מאיבנט) לא הופכת שיחה ללא נקראה
        conversations.push({ contact, at: lastIn ?? lastAt, lastAt, text: String(item.message ?? ''), outgoing: outgoingLast,
          isNew: isNew(key, lastIn, item.is_new === true && !outgoingLast), students: index.get(contact.phone) ?? [] });
      }
      // מהחדש לישן לפי ההודעה הנכנסת האחרונה (הודעה לרבים שנשלחה מאיבנט לא מערבבת את הרשימה)
      conversations.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
      return { conversations, unread: conversations.filter(c => c.isNew).length, mayHaveMore: data.mayHaveMore === true, canReply: can(me, 'messages.send') };
    },

    // סימון שיחה כנקראה או כלא נקראה (all: כל השיחות כנקראו)
    'POST /api/sms/mark': async ({ me, body }) => {
      need(me, 'sms.inbox');
      if (body.all === true) {
        await db.tx(async q => {
          await q.query('UPDATE sms_threads SET force_unread = false, read_at = now(), updated_by = $1, updated_at = now()', [me.id]);
          await q.query("INSERT INTO settings (key, value) VALUES ('sms_read_baseline', to_jsonb($1::text)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [new Date().toISOString()]);
        });
        return { ok: true };
      }
      const user = Number(body.user);
      if (!Number.isInteger(user) || user <= 0) throw fail(400, 'שיחה לא תקינה');
      const read = body.read !== false;
      await db.query(`INSERT INTO sms_threads (contact_key, read_at, force_unread, updated_by) VALUES ($1, ${read ? 'now()' : 'NULL'}, $2, $3)
        ON CONFLICT (contact_key) DO UPDATE SET read_at = ${read ? 'now()' : 'sms_threads.read_at'}, force_unread = EXCLUDED.force_unread, updated_by = EXCLUDED.updated_by, updated_at = now()`, [String(user), !read, me.id]);
      return { ok: true };
    },

    'GET /api/sms/conversation': async ({ me, url }) => {
      need(me, 'sms.inbox');
      const userId = Number(url.searchParams.get('user'));
      if (!Number.isInteger(userId) || userId <= 0) throw fail(400, 'שיחה לא תקינה');
      const svc = await service(me);
      const data = await svc.conversation(userId, 80).catch(() => { throw fail(502, 'לא הצלחנו לקרוא את השיחה כרגע. נסה שוב.'); });
      const items = data.items ?? [];
      const contact = items.length ? contactOf(items[0]) : { id: userId, name: '', phone: null };
      const index = await phoneIndex(db, me);
      return {
        contact, students: index.get(contact.phone) ?? [],
        messages: items.map(m => ({ id: m.id, at: when(m.date), text: String(m.message ?? ''), incoming: m.received === true, status: m.status ?? null, hasMedia: !!m.media_url }))
          .sort((a, b) => String(a.at).localeCompare(String(b.at))),
        mayHaveMore: data.mayHaveMore === true, canReply: can(me, 'messages.send'),
      };
    },

    // ההתכתבות בסמס עם תלמיד אחד והוריו (לכרטיס התלמיד): שיחה נפרדת לכל מספר, כולל הודעות שנשלחו ישירות מאיבנט
    'GET /api/sms/student': async ({ me, url }) => {
      need(me, 'sms.inbox');
      const s = await studentInScope(db, me, url.searchParams.get('id'));
      if (!s) throw fail(404, 'התלמיד לא נמצא');
      const svc = await service(me);
      const phones = new Map();
      for (const [phone, who] of [[s.phone, 'תלמיד'], [s.phone_alt, 'תלמיד'], [s.father_phone, 'אב'], [s.mother_phone, 'אם'], [s.parents_phone_alt, 'הורים']]) {
        const key = intlPhone(phone);
        if (key && !phones.has(key)) phones.set(key, who);
      }
      const threads = await Promise.all([...phones].map(async ([phone, who]) => {
        const base = { phone, who, canSend: !!usPhone(phone) || (!!israelSms && phone.startsWith('+972')), contactId: null, messages: [] };
        if (!usPhone(phone) || !svc.findContact) return base;              // איבנט מחזיק רק מספרים אמריקאיים
        try {
          const contact = await svc.findContact(phone);
          if (!contact?.id) return base;
          const data = await svc.conversation(contact.id, 80);
          return { ...base, contactId: contact.id, mayHaveMore: data.mayHaveMore === true,
            messages: (data.items ?? []).map(m => ({ id: m.id, at: when(m.date), text: String(m.message ?? ''), incoming: m.received === true, status: m.status ?? null, hasMedia: !!m.media_url })) };
        } catch { return { ...base, error: true }; }
      }));
      return { threads, canReply: can(me, 'messages.send') };
    },

    // מענה ישיר למספר אחד. מפתח חד־פעמי מונע שליחה כפולה.
    // dryRun (תזמון, src/send-queue.mjs): כל הבדיקות בלי לשלוח. sendAt בבקשה: ההודעה מתוזמנת (העטיפה ב־send-queue).
    'POST /api/sms/reply': async ({ me, body, dryRun }) => {
      need(me, 'messages.send');
      const intl = intlPhone(body.phone);
      const phone = usPhone(body.phone) ?? (israelSms && intl?.startsWith('+972') ? intl : null);
      if (!phone) throw fail(400, israelSms ? 'אפשר לשלוח סמס רק למספר אמריקאי או ישראלי תקין' : 'אפשר לשלוח סמס רק למספר אמריקאי תקין');
      const text = String(body.text ?? '').trim();
      if (!text) throw fail(400, 'ההודעה ריקה');
      if (text.length > 1500) throw fail(400, 'ההודעה ארוכה מדי');
      if (!UUID.test(String(body.idempotencyKey ?? ''))) throw fail(400, 'חסר מזהה שליחה');
      if (dryRun) {
        const who = ((await phoneIndex(db, me)).get(phone) ?? [])[0] ?? null;
        return { ok: true, dryRun: true, channel: 'sms', to: phone, studentIds: who ? [who.id] : [], recipients: 1, preview: text.slice(0, 160), summary: `סמס ל${who ? `${who.name} (${who.who})` : phone}` };
      }
      const id = newId(10);
      const claimed = await db.query(`INSERT INTO messages (id, body, kind, filters, created_by, status, idempotency_key) VALUES ($1,$2,'message',$3,$4,'sending',$5)
        ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`, [id, text, JSON.stringify({ direct: phone }), me.id, body.idempotencyKey]);
      if (!claimed.rows.length) return { ok: true, repeated: true };
      const index = await phoneIndex(db, me);
      const student = (index.get(phone) ?? [])[0] ?? null;
      // "sending" from just before the provider's call: a restart in the middle leaves it uncertain, never sent again by itself
      // (src/messages.mjs reconcileInterruptedSends). The message itself is not resumable.
      if (student) {
        await db.query(`INSERT INTO message_recipients (message_id, student_id, channel, audience, address, body, status) VALUES ($1,$2,'sms',$3,$4,$5,'sending') ON CONFLICT DO NOTHING`,
          [id, student.id, student.who === 'תלמיד' ? 'student' : 'parents', phone, text]);
      }
      // only the provider's call is the send: a failure there is certain (nothing went out) or uncertain (error.uncertain).
      // What runs after it does not make the send "failed" (a scheduled send would try again and send twice).
      let sent;
      try {
        sent = await transports.sms(phone, text);
      } catch (error) {
        const uncertain = error.uncertain === true;
        await db.query("UPDATE messages SET status = 'done' WHERE id = $1", [id]);
        if (student) await db.query('UPDATE message_recipients SET status = $2, error = $3 WHERE message_id = $1', [id, uncertain ? 'uncertain' : 'failed', String(error.message).slice(0, 200)]);
        await recordFault(db, { kind: 'sms', severity: 'error', summary: uncertain ? 'מענה בסמס: לא ברור אם ההודעה יצאה.' : 'מענה בסמס נכשל.', details: { phone, error: error.message }, userId: me.id, studentId: student?.id ?? null });
        throw Object.assign(fail(502, uncertain ? 'החיבור נותק באמצע השליחה. בדוק בשיחה אם ההודעה יצאה לפני שתשלח שוב.' : 'ההודעה לא נשלחה. נסה שוב.'), { uncertain });
      }
      await db.query("UPDATE messages SET status = 'done' WHERE id = $1", [id]);
      // round 16: Evant's message id, so the delivery state follows (src/messages.mjs watchDelivery)
      const ref = transports.smsStatus ? sentMessageId(sent) : null;
      if (student) await db.query(`UPDATE message_recipients SET status = 'sent', sent_at = now(), provider_ref = $2,
        delivery = CASE WHEN $2::text IS NULL THEN NULL ELSE 'queued' END, delivery_next_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() + interval '5 seconds' END WHERE message_id = $1`, [id, ref]);
      if (demoService && body.userId) demoService.push(body.userId, text);
      // מי שענה קרא את השיחה: היא לא נשארת "לא נקראה"
      if (Number.isInteger(Number(body.userId)) && Number(body.userId) > 0) {
        await db.query(`INSERT INTO sms_threads (contact_key, read_at, force_unread, updated_by) VALUES ($1, now(), false, $2)
          ON CONFLICT (contact_key) DO UPDATE SET read_at = now(), force_unread = false, updated_by = EXCLUDED.updated_by, updated_at = now()`, [String(Number(body.userId)), me.id]).catch(() => {});
      }
      await audit(db, { userId: me.id, action: 'sms.reply', entity: 'message', entityId: id, after: { phone, studentId: student?.id ?? null } });
      return { ok: true, id };
    },
  };
}
