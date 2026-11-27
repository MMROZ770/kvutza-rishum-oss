// "בוואטסאפ · נבדק א׳ כסלו 17:44": המספר קיבל הודעת וואטסאפ (נמסרה או נקראה), או כתב אלינו בוואטסאפ.
// p = { on, at } מהשרת (src/wa-presence.mjs). כישלון "המספר לא בוואטסאפ" מבטל את הסימון (on=false).
import { el, hebrewDateTime } from './ui.mjs';
import { ctx } from './ctx.mjs';

const when = at => String(hebrewDateTime(at) ?? '').replace(/,\s*/, ' ');

/** התווית. compact: בלי המועד (המועד בריחוף). off: גם "לא בוואטסאפ" (כשהמספר נבדק ונכשל) */
export function waBadge(p, { compact = false, off = false } = {}) {
  if (!p || ctx.feature?.('wa_presence') === false) return null;          // מתג: src/features.mjs
  if (!p.on) return off ? el('span', { class: 'wa-off', title: `הודעת וואטסאפ למספר הזה לא נמסרה: לא בוואטסאפ (נבדק ${when(p.at)})` }, `לא בוואטסאפ · נבדק ${when(p.at)}`) : null;
  return el('span', { class: 'wa-on', title: `הודעת וואטסאפ למספר הזה נמסרה. נבדק ${when(p.at)}` }, 'בוואטסאפ', compact ? null : el('span', { class: 'wa-when' }, ` · נבדק ${when(p.at)}`));
}

/** טקסט בלבד (לייצוא ולתאי טבלה ממוינים) */
export const waText = p => (p?.on ? `בוואטסאפ · נבדק ${when(p.at)}` : p ? `לא בוואטסאפ · נבדק ${when(p.at)}` : '');
