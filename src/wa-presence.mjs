// "בוואטסאפ": מספר שהודעת וואטסאפ אליו נמסרה (delivered / read לפי Meta) או שכתב אלינו בוואטסאפ.
// כישלון שאומר שהמספר לא בוואטסאפ (131026) מבטל את הסימון. עדכון ישן שהגיע באיחור לא דורס עדכון חדש יותר.
// משמש את מעקב המכשירים החכמים, כרטיס התלמיד, מסד התלמידים, הסינון המשותף, מסך השליחה והמחברים.
import { intlPhone } from './phones.mjs';

/** קוד השגיאה של Meta שאומר: המספר לא רשום בוואטסאפ (או חסם הודעות מעסקים) */
export const NOT_ON_WHATSAPP = new Set([131026]);

/**
 * עדכון הסימון למספר אחד. on=true: נמסר / נקרא / כתב אלינו. on=false: Meta אמרה שהמספר לא בוואטסאפ.
 * @returns {Promise<boolean>} האם השתנה משהו
 */
export async function markWaPresence(db, { phone, on, at = new Date(), source = 'status', waId = null }) {
  const key = intlPhone(phone);
  if (!key) return false;
  const when = at instanceof Date && !Number.isNaN(at.getTime()) ? at : new Date();
  const r = await db.query(`INSERT INTO wa_presence (phone, on_whatsapp, checked_at, source, wa_id) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (phone) DO UPDATE SET on_whatsapp = EXCLUDED.on_whatsapp, checked_at = EXCLUDED.checked_at, source = EXCLUDED.source, wa_id = EXCLUDED.wa_id, updated_at = now()
    WHERE wa_presence.checked_at <= EXCLUDED.checked_at RETURNING phone`, [key, !!on, when, String(source).slice(0, 20), waId ? String(waId).slice(0, 200) : null]);
  return r.rows.length > 0;
}

/** כל הסימונים: מספר -> { on, at, source } */
export async function waPresenceMap(db) {
  const rows = (await db.query('SELECT phone, on_whatsapp, checked_at, source FROM wa_presence')).rows;
  return new Map(rows.map(r => [r.phone, { on: !!r.on_whatsapp, at: new Date(r.checked_at).toISOString(), source: r.source }]));
}

/**
 * הסימון של תלמיד: לכל מספר שלו ושל הוריו. { student: {on, at}|null, numbers: [{ phone, who, on, at }] }
 * student = המספר של התלמיד עצמו (או המספר הנוסף שלו) בוואטסאפ: זה מה שחשוב במעקב המכשירים החכמים.
 */
export function studentPresence(s, map) {
  const numbers = [];
  for (const [raw, who] of [[s.phone, 'תלמיד'], [s.phone_alt, 'תלמיד'], [s.father_phone, 'אב'], [s.mother_phone, 'אם'], [s.parents_phone_alt, 'הורים']]) {
    const phone = intlPhone(raw);
    const p = phone ? map.get(phone) : null;
    if (p && !numbers.some(n => n.phone === phone)) numbers.push({ phone, who, on: p.on, at: p.at });
  }
  const own = numbers.filter(n => n.who === 'תלמיד');
  const on = own.filter(n => n.on).sort((a, b) => b.at.localeCompare(a.at))[0];
  const off = own.filter(n => !n.on).sort((a, b) => b.at.localeCompare(a.at))[0];
  return { student: on ? { on: true, at: on.at, phone: on.phone } : off ? { on: false, at: off.at, phone: off.phone } : null, numbers };
}
