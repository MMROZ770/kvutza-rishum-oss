// The site's screens, in one place: the side menu, the routing and the general search (Ctrl+K) read them from here, with one rule
// for who may open each. So a screen the user may not open is nowhere: not in the menu, not in the search (25.11: "what is not
// allowed is not shown at all"), and a new screen in the menu is in the search by itself.
// Stage 1 of the screens-and-settings search (the proposal of 25.11, chapter 8.1). Stage 2 adds the tabs and the settings cards.
import { ctx } from './ctx.mjs';

// The order is the staff's order of work. Each: [key, label, icon, permission, search words].
// permission: one, a list (any of them), 'role:<role>', 'admin' (any of ADMIN_PERMS), or null (everyone).
// search words: other names people use for the screen (Hebrew, English, a common spelling), so the search finds it by them too.
export const NAV = [
  ['dashboard', 'לוח בקרה', 'home', 'students.view_full', ['בית', 'ראשי', 'דשבורד', 'היום', 'dashboard', 'home']],
  ['students', 'מסד תלמידים', 'users', 'students.view_full', ['תלמידים', 'בחורים', 'רשימת תלמידים', 'students']],
  ['register', 'רישום נוכחות', 'checkCircle', 'attendance.mark', ['רישום', 'סימון', 'נוכחות', 'register']],
  ['attendance', 'טבלת נוכחות', 'table', 'students.view_full', ['נוכחות', 'אחוזים', 'דוח נוכחות', 'attendance', 'report']],
  ['approvals', 'אישורים', 'file', 'students.view_full', ['אישור', 'היעדרות', 'חופשה', 'approvals']],
  ['events', 'אסיפות ומבחנים', 'calendar', ['events.manage', 'attendance.mark'], ['אסיפה', 'מבחן', 'ציונים', 'events', 'exams']],
  ['chavrutas', 'חברותות', 'users', 'students.view_full', ['חברותא', 'חברותות', 'שיעורים', 'לימוד', 'chavruta']],
  ['smart', 'מכשירים חכמים', 'smartphone', 'smart.view', ['סמארטפון', 'טלפון חכם', 'מכשיר', 'smartphone']],
  ['mail', 'מייל', 'mail', 'mail.view', ['דואר', 'אימייל', 'מיילים', 'gmail', 'mail', 'email']],
  ['sms', 'הודעות', 'message', 'messages.send', ['סמס', 'הודעה', 'וואטסאפ', 'ווטסאפ', 'sms', 'whatsapp', 'messages']],
  ['bot', 'הבוט', 'chat', 'settings.manage', ['בוט', 'רובוט', 'bot']],            // round 11: the SMS / WhatsApp bot, two channels
  ['calendar', 'יומן ומשימות', 'calendar', 'students.view_full', ['יומן', 'תזכורות', 'תזכורת', 'משימה', 'משימות', 'calendar', 'reminders', 'tasks']],
  ['tracking', 'רשימות מעקב', 'eye', 'students.view_full', ['מעקב', 'רשימה', 'tracking']],
  ['admissions', 'קבלת תלמידים', 'inbox', ['admissions.view', 'admissions.manage', 'admissions.grade'], ['מועמדים', 'מועמד', 'קבלה', 'הרשמה', 'admissions']],   // round 12
  ['portal', 'האזור האישי', 'users', ['settings.manage', 'messages.send'], ['אזור אישי', 'הורים', 'פורטל', 'parents', 'portal']],     // round 12: the parents' portal
  ['registrars', 'רושמים', 'edit', 'declaration.manage', ['רושם', 'הצהרה', 'חתימות', 'שכר', 'registrars']],
  ['my-registrations', 'הרישומים והשכר שלי', 'list', 'role:registrar', ['שכר', 'הרישומים שלי']],   // round 16: a registrar's own registrations and pay
  ['admin', 'ניהול והגדרות', 'settings', 'admin', ['הגדרות', 'ניהול', 'settings', 'admin']],
  ['help', 'הדרכה', 'info', null, ['עזרה', 'חוברת', 'מדריך', 'help']],
];
const BY_KEY = new Map(NAV.map(item => [item[0], item]));
export const ADMIN_PERMS = ['users.manage', 'devices.manage', 'settings.manage', 'audit.view', 'lists.manage', 'groups.settings'];   // groups.settings: a mashgiach's "סדרים ולוח שנה" (#56)
/** may the user open a screen that asks for this permission */
export const canNav = perm => perm == null ? true : Array.isArray(perm) ? perm.some(p => ctx.can(p)) : String(perm).startsWith('role:') ? ctx.me?.role === perm.slice(5) && ctx.can('attendance.mark') : perm === 'admin' ? ADMIN_PERMS.some(p => ctx.can(p)) : ctx.can(perm);
// round 22: the Google Play reviewer account opens only these screens (the server refuses it everything else: src/play-reviewer.mjs)
export const REVIEWER_NAV = new Set(['dashboard', 'students', 'attendance', 'help']);
export const navShown = key => !ctx.me?.reviewer || REVIEWER_NAV.has(key);
export const inNav = key => BY_KEY.has(key);
/** the one rule for a screen of the menu: the user may open it, and it is not switched off */
export function navOpen(key) {
  const item = BY_KEY.get(key);
  return !!item && canNav(item[3]) && navShown(key) && (key !== 'chavrutas' || ctx.feature('chavrutas'));
}
/** the screens this user has, in the menu's order */
export const navItems = () => NAV.filter(([key]) => navOpen(key));
export const navPath = key => (key === 'dashboard' ? '/' : `/${key}`);

// ===== The search's part =====
// Forgiving: no niqqud, any geresh / gershayim (or none), final letters as the others, English in any case.
const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
export const searchNorm = text => String(text ?? '').toLowerCase().replace(/[֑-ׇ]/g, '').replace(/["'`״׳]/g, '')
  .replace(/[ךםןףץ]/g, c => FINALS[c]).replace(/[\s\-־,·]+/g, ' ').trim();

/**
 * The screens of the menu (only those this user has) that the search shows for what was typed: all of them for an empty search;
 * otherwise each word typed is in the screen's name or in one of its search words.
 * @returns {{ key: string, label: string, icon: string, path: string }[]}
 */
export function searchScreens(query) {
  const words = searchNorm(query).split(' ').filter(Boolean);
  return navItems().filter(([, label, , , extra]) => {
    if (!words.length) return true;
    const hay = [label, ...(extra ?? [])].map(searchNorm).join(' | ');
    return words.every(w => hay.includes(w));
  }).map(([key, label, ic]) => ({ key, label, icon: ic, path: navPath(key) }));
}
