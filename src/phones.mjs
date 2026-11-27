// מספרי טלפון: נשמרים בפורמט בינלאומי (E.164, למשל +19295550123) ומוצגים עם מקפים (+1-929-555-0123).

/** מספר אמריקאי בלבד. מחזיר +1XXXXXXXXXX או null. */
export function usPhone(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(ten) ? `+1${ten}` : null;
}

/**
 * מספר מכל מדינה. בלי קידומת מדינה: 10 ספרות = ארה"ב, מספר שמתחיל ב־0 = ישראל.
 * מחזיר E.164 או null.
 */
export function intlPhone(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const digits = text.replace(/\D/g, '');
  if (text.startsWith('+') || text.startsWith('00')) {
    const d = text.startsWith('00') ? digits.slice(2) : digits;
    return /^[1-9]\d{7,14}$/.test(d) ? `+${d}` : null;
  }
  const us = usPhone(digits);
  if (us) return us;
  if (/^0\d{8,9}$/.test(digits)) return `+972${digits.slice(1)}`;
  if (/^972\d{8,9}$/.test(digits)) return `+${digits}`;
  return null;
}

/**
 * Whether an SMS reaches this number: Israel (+972, GlobalSMS) or the US (+1, Evant), by the prefix after normalizing, as
 * the server's sendSms decides. Round 22: with "קודי אימות גם בוואטסאפ" on, any other number gets its code by WhatsApp only.
 */
export const smsReach = value => /^\+(972|1)\d/.test(intlPhone(value) ?? '');

/** תצוגה: +1-929-555-0123 · +972-58-123-4501 · מדינה אחרת: +39-3281829221 */
export function formatPhone(value) {
  const e164 = intlPhone(value);
  if (!e164) return String(value ?? '');
  if (e164.startsWith('+1') && e164.length === 12) return `+1-${e164.slice(2, 5)}-${e164.slice(5, 8)}-${e164.slice(8)}`;
  if (e164.startsWith('+972')) {
    const n = e164.slice(4);
    return n.length === 9 ? `+972-${n.slice(0, 2)}-${n.slice(2, 5)}-${n.slice(5)}` : `+972-${n.slice(0, 1)}-${n.slice(1, 4)}-${n.slice(4)}`;
  }
  const cc = e164.slice(1, e164.length > 11 ? 3 : 2);
  return `+${cc}-${e164.slice(1 + cc.length)}`;
}

export const validEmail = v => /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(String(v ?? '')) && String(v).length <= 254;

/**
 * מספר הטלפון של השולח מתוך התראה במייל על הודעת סמס נכנסת (השורה "- Phone: +1..."), או null.
 * לפי המספר הזה ההודעה משויכת לתלמיד או להוריו, גם כשאין להם כתובת מייל.
 * round 22: the white space before "Phone:" is read within its own line, with one way to match it. The old /(?:^|\n)\s*-?\s*Phone:/
 * tried every split of every run of blank lines (cubic: 5,000 newlines in a mail took 27 seconds). It finds the same line.
 */
export const smsNoticePhone = text => intlPhone(/(?:^|\n)[^\S\n]*(?:-[^\S\n]*)?Phone:\s*(\+?[\d\s().-]{7,20})/i.exec(String(text ?? ''))?.[1] ?? '');
