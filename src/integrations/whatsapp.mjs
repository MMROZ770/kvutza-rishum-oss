// חיבור רשמי לוואטסאפ (WhatsApp Cloud API של Meta).
// שליחה: בקשה ל־Graph API עם מפתח הגישה של המספר העסקי. קבלה: Meta שולחת כל הודעה נכנסת לכתובת ה־webhook שלנו,
// חתומה בסוד של האפליקציה; הודעה בלי חתימה תקינה נדחית.
// כלל של וואטסאפ: הודעה חופשית אפשר לשלוח רק עד 24 שעות אחרי ההודעה האחרונה שהנמען שלח אלינו. מחוץ לחלון הזה שולחים תבנית מאושרת.
import { createHmac, timingSafeEqual } from 'node:crypto';

export class WhatsAppError extends Error {
  constructor(message, { status, code, uncertain = false } = {}) { super(message); this.status = status; this.code = code; this.uncertain = uncertain; }
}

/** מספר בפורמט שוואטסאפ מצפה לו: ספרות בלבד, עם קידומת מדינה */
const digits = phone => String(phone ?? '').replace(/\D/g, '');

const FRIENDLY = {
  131047: 'עברו יותר מ־24 שעות מההודעה האחרונה של הנמען. לפי כללי וואטסאפ אפשר לשלוח עכשיו רק תבנית מאושרת.',
  131026: 'ההודעה לא נמסרה: המספר לא רשום בוואטסאפ, או שהנמען חסם הודעות מעסקים.',
  131051: 'סוג ההודעה לא נתמך.',
  131056: 'נשלחו יותר מדי הודעות לאותו נמען בזמן קצר. נסה שוב בעוד כמה דקות.',
  130429: 'וואטסאפ מגביל כרגע את קצב השליחה. נסה שוב בעוד כמה דקות.',
  132000: 'מספר הפרמטרים לא מתאים לתבנית.',
  132001: 'התבנית לא קיימת או לא אושרה בשפה הזו.',
  190: 'מפתח הגישה לוואטסאפ פג או בוטל. צריך להנפיק מפתח חדש ולעדכן אותו בהגדרות השרת.',
  100: 'וואטסאפ דחה את הבקשה (פרמטר לא תקין).',
  // קוד 200 עם 5258005 ("API access blocked"): Meta חסמה את הגישה של האפליקציה, בדרך כלל כי חשבון המפתחים צריך אימות
  5258005: 'Meta חסמה זמנית את הגישה של המערכת לוואטסאפ (API access blocked). בדרך כלל זה קורה כש־Meta מבקשת לאמת את חשבון המפתחים: נכנסים ל־developers.facebook.com ומשלימים את "Account confirmation". אחרי האימות החיבור חוזר לעבוד לבד, ואין צורך לשנות דבר במערכת.',
};

/**
 * @param {{ token: string, phoneId: string, wabaId?: string, appSecret?: string, verifyToken?: string, version?: string, fetchImpl?: typeof fetch }} config
 */
export function createWhatsApp({ token, phoneId, wabaId, appId, appSecret, verifyToken, version = 'v24.0', fetchImpl = fetch }) {
  if (!token || !phoneId) throw new Error('WhatsApp is not configured');
  const base = `https://graph.facebook.com/${version}`;
  async function call(method, path, body, { write = false } = {}) {
    let res;
    try {
      res = await fetchImpl(`${base}/${path}`, { method, signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch {
      throw new WhatsAppError('לא הצלחנו להתחבר לוואטסאפ כרגע.', { uncertain: write });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      const code = data.error?.code ?? null;
      const sub = data.error?.error_subcode ?? null;
      // Meta's own explanation goes with codes we have no wording for, so the cause can be found from the screen
      const why = String(data.error?.error_user_msg || data.error?.message || '').replace(/\s+/g, ' ').trim().slice(0, 220);
      throw new WhatsAppError((code === 100 && why ? `וואטסאפ דחה את הבקשה (קוד 100${sub ? `/${sub}` : ''}): ${why}` : null) ?? FRIENDLY[code] ?? FRIENDLY[sub] ?? `וואטסאפ דחה את הבקשה${code ? ` (קוד ${code}${sub ? `/${sub}` : ''})` : ''}${why ? `: ${why}` : '.'}`, { status: res.status, code, uncertain: write && res.status >= 500 });
    }
    return data;
  }
  return {
    configured: true,
    hasSecret: !!appSecret,
    verifyToken,
    /** הודעת טקסט חופשית (בתוך חלון 24 השעות) */
    sendText: async (phone, text) => {
      const r = await call('POST', `${phoneId}/messages`, { messaging_product: 'whatsapp', recipient_type: 'individual', to: digits(phone), type: 'text', text: { body: String(text).slice(0, 4096), preview_url: false } }, { write: true });
      return { id: r.messages?.[0]?.id ?? null };
    },
    /** הודעה עם כפתורי תשובה (בתוך חלון 24 השעות). buttons: עד 3, { id, title } (כותרת עד 20 תווים). לחיצה מגיעה כהודעה נכנסת עם הכותרת. */
    sendButtons: async (phone, text, buttons) => {
      const r = await call('POST', `${phoneId}/messages`, { messaging_product: 'whatsapp', recipient_type: 'individual', to: digits(phone), type: 'interactive',
        interactive: { type: 'button', body: { text: String(text).slice(0, 1024) }, action: { buttons: buttons.slice(0, 3).map(b => ({ type: 'reply', reply: { id: String(b.id).slice(0, 256), title: String(b.title).slice(0, 20) } })) } } }, { write: true });
      return { id: r.messages?.[0]?.id ?? null };
    },
    /** תבנית מאושרת (מותרת תמיד). params: ערכי המשתנים בגוף התבנית, לפי הסדר. button: ערך לכפתור (בתבנית של קוד אימות). */
    sendTemplate: async (phone, name, language = 'he', params = [], { button } = {}) => {
      const components = [];
      if (params.length) components.push({ type: 'body', parameters: params.map(p => ({ type: 'text', text: String(p) })) });
      if (button != null) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: String(button) }] });
      const r = await call('POST', `${phoneId}/messages`, { messaging_product: 'whatsapp', to: digits(phone), type: 'template', template: { name, language: { code: language }, ...(components.length ? { components } : {}) } }, { write: true });
      return { id: r.messages?.[0]?.id ?? null };
    },
    /** קובץ (למשל סיכום נוכחות ב־PDF), בתוך חלון 24 השעות: הקובץ מועלה ל־Meta ונשלח כמסמך עם כיתוב */
    sendDocument: async (phone, bytes, { filename = 'document.pdf', caption = '', mime = 'application/pdf' } = {}) => {
      const form = new FormData();
      form.append('messaging_product', 'whatsapp');
      form.append('type', mime);
      form.append('file', new Blob([bytes], { type: mime }), filename);
      let res;
      try { res = await fetchImpl(`${base}/${phoneId}/media`, { method: 'POST', signal: AbortSignal.timeout(60_000), headers: { Authorization: `Bearer ${token}` }, body: form }); }
      catch { throw new WhatsAppError('העלאת הקובץ לוואטסאפ נכשלה.', { uncertain: false }); }
      const up = await res.json().catch(() => ({}));
      if (!res.ok || !up.id) throw new WhatsAppError(`וואטסאפ דחה את הקובץ${up.error?.message ? `: ${String(up.error.message).slice(0, 160)}` : '.'}`, { status: res.status, code: up.error?.code ?? null });
      const r = await call('POST', `${phoneId}/messages`, { messaging_product: 'whatsapp', recipient_type: 'individual', to: digits(phone), type: 'document',
        document: { id: up.id, filename: String(filename).slice(0, 240), ...(caption ? { caption: String(caption).slice(0, 1024) } : {}) } }, { write: true });
      return { id: r.messages?.[0]?.id ?? null };
    },
    /** סימון הודעה נכנסת כנקראה (שני וי כחולים אצל השולח) */
    markRead: waId => call('POST', `${phoneId}/messages`, { messaging_product: 'whatsapp', status: 'read', message_id: waId }).catch(() => null),
    /** התבניות המאושרות בחשבון העסקי */
    templates: async () => {
      if (!wabaId) return [];
      const r = await call('GET', `${wabaId}/message_templates?fields=name,language,status,category,components&limit=100`);
      return (r.data ?? []).filter(t => t.status === 'APPROVED').map(t => ({ name: t.name, language: t.language, category: t.category,
        body: (t.components ?? []).find(c => c.type === 'BODY')?.text ?? '', params: ((t.components ?? []).find(c => c.type === 'BODY')?.text ?? '').match(/\{\{\d+\}\}/g)?.length ?? 0 }));
    },
    /** כל התבניות שבחשבון, בכל מצב (ממתינה, אושרה, נדחתה), עם סיבת הדחייה */
    allTemplates: async () => {
      if (!wabaId) return [];
      const r = await call('GET', `${wabaId}/message_templates?fields=id,name,language,status,category,components,rejected_reason&limit=200`);
      const list = (r.data ?? []).map(t => {
        const body = (t.components ?? []).find(c => c.type === 'BODY')?.text ?? '';
        return { id: t.id, name: t.name, language: t.language, status: t.status, category: t.category, body, params: body.match(/\{\{\d+\}\}/g)?.length ?? 0,
          reason: t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : null };
      });
      // complete: Meta החזירה את כל התבניות (אין עמוד נוסף). רק אז מותר להסיק ש"תבנית לא קיימת אצל Meta"
      return Object.assign(list, { complete: !r.paging?.next });
    },
    /** הגשת תבנית לאישור. examples: ערך לדוגמה לכל משתנה, לפי הסדר. */
    createTemplate: async ({ name, language, category, body, examples = [] }) => {
      if (!wabaId) throw new WhatsAppError('חסר מזהה חשבון הוואטסאפ העסקי');
      // round 15: a sign-in code template: Meta's own text, the security line, the expiry (30 minutes, as our codes) and a copy button
      const components = category === 'AUTHENTICATION'
        ? [{ type: 'BODY', add_security_recommendation: true }, { type: 'FOOTER', code_expiration_minutes: 30 }, { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'העתקת הקוד' }] }]
        : [{ type: 'BODY', text: body, ...(examples.length ? { example: { body_text: [examples] } } : {}) }];
      const r = await call('POST', `${wabaId}/message_templates`, { name, language, category, components });
      return { id: r.id ?? null, status: r.status ?? 'PENDING', category: r.category ?? category };
    },
    /** פרופיל העסק כפי שהנמענים רואים אותו: תמונה, "אודות", תיאור, כתובת, מייל, אתרים וסוג העסק */
    businessProfile: async () => {
      const r = await call('GET', `${phoneId}/whatsapp_business_profile?fields=about,address,description,email,profile_picture_url,websites,vertical`);
      return r.data?.[0] ?? {};
    },
    updateBusinessProfile: async fields => {
      await call('POST', `${phoneId}/whatsapp_business_profile`, { messaging_product: 'whatsapp', ...fields });
      return true;
    },
    /** העלאת תמונת פרופיל: העלאה נמשכת (Resumable Upload) לאפליקציה, ואז קישור הקובץ לפרופיל */
    uploadProfilePicture: async (bytes, mime) => {
      if (!appId) throw new WhatsAppError('כדי להחליף תמונת פרופיל צריך לחבר את וואטסאפ מחדש דרך אשף החיבור במערכת (חסר מזהה האפליקציה).');
      const session = await call('POST', `${appId}/uploads?file_length=${bytes.length}&file_type=${encodeURIComponent(mime)}`);
      let res;
      try {
        res = await fetchImpl(`${base}/${session.id}`, { method: 'POST', signal: AbortSignal.timeout(60_000), headers: { Authorization: `OAuth ${token}`, file_offset: '0' }, body: bytes });
      } catch { throw new WhatsAppError('העלאת התמונה ל־Meta נכשלה. נסה שוב.'); }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.h) throw new WhatsAppError(`Meta דחתה את התמונה${data.error?.message ? `: ${String(data.error.message).slice(0, 160)}` : '.'}`);
      await call('POST', `${phoneId}/whatsapp_business_profile`, { messaging_product: 'whatsapp', profile_picture_handle: data.h });
      return true;
    },
    /** פרטי המספר העסקי (לבדיקת החיבור) */
    profile: () => call('GET', `${phoneId}?fields=display_phone_number,verified_name,quality_rating`),
    /** אימות החתימה של Meta על גוף ה־webhook (X-Hub-Signature-256) */
    validSignature: (rawBody, header) => {
      if (!appSecret) return false;
      const expected = `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
      const given = String(header ?? '');
      return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    },
  };
}

/** פירוק גוף ה־webhook: הודעות נכנסות ועדכוני סטטוס של הודעות יוצאות */
export function parseWebhook(payload) {
  const incoming = [], statuses = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      const names = new Map((v.contacts ?? []).map(c => [c.wa_id, c.profile?.name ?? null]));
      for (const m of v.messages ?? []) {
        const kind = ['text', 'image', 'document', 'audio', 'video', 'sticker', 'location', 'button', 'interactive', 'reaction'].includes(m.type) ? m.type : 'other';
        const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m[m.type]?.caption
          ?? ({ image: '(תמונה)', document: `(מסמך${m.document?.filename ? `: ${m.document.filename}` : ''})`, audio: '(הודעה קולית)', video: '(סרטון)', sticker: '(מדבקה)', location: '(מיקום)', reaction: m.reaction?.emoji ? `(תגובה: ${m.reaction.emoji})` : '(תגובה)' })[m.type] ?? '(הודעה מסוג לא נתמך)';
        incoming.push({ waId: m.id, phone: `+${digits(m.from)}`, kind: kind === 'text' || kind === 'button' || kind === 'interactive' ? 'text' : kind, text: String(text).slice(0, 4096),
          at: new Date(Number(m.timestamp) * 1000 || Date.now()), profile: names.get(m.from) ?? null });
      }
      for (const s of v.statuses ?? []) {
        // recipient_id: המספר שאליו נשלחה ההודעה (בלי +). timestamp: מתי זה קרה. code: קוד הכישלון (131026 = לא בוואטסאפ)
        statuses.push({ waId: s.id, status: s.status, error: s.errors?.[0] ? (FRIENDLY[s.errors[0].code] ?? s.errors[0].title ?? String(s.errors[0].code)) : null,
          code: s.errors?.[0]?.code != null ? Number(s.errors[0].code) : null, phone: s.recipient_id ? `+${digits(s.recipient_id)}` : null,
          at: Number(s.timestamp) > 0 ? new Date(Number(s.timestamp) * 1000) : new Date() });
      }
    }
  }
  return { incoming, statuses };
}
