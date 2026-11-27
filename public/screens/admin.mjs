// ניהול: משתמשים, מכשירים, סדרים ולוח שנה, הגדרות רישום. מפרט: סעיף 4.9.
import { el, api, icon, button, field, input, textarea, select, tabs, dialog, toast, confirmDialog, emptyState, hebrewDatePicker,
  hebrewDate, hebrewDateTime, ROLES, PERMISSION_LABELS, fileToDataUrl, fileSize } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';

import { go } from '../nav.mjs';
import { overview, lists, connections, logs } from './admin-extra.mjs';
import { phoneIdleOptions, screenOffOptions } from '../idle-text.mjs';
import { sederRulesCard } from './seder-rules.mjs';             // round 23: the seder time rules, under the weekly table
import { SEDER_SEASON_WORDS } from '../seder-rules-text.mjs';

// כל לשונית היא כתובת: /admin/users, /admin/logs?type=faults וכדומה. הלשונית מוצגת רק למי שיש לו את אחת ההרשאות שלה.
// "סדרים ולוח שנה": גם למשגיח (groups.settings, 2026-11-25), לקריאה בלבד: עריכה רק עם settings.manage (canEdit מהשרת)
const TABS = [['overview', 'סקירה', ['audit.view']], ['users', 'משתמשים והרשאות', ['users.manage', 'users.create']], ['devices', 'טאבלטים', ['devices.manage']], ['sedarim', 'סדרים ולוח שנה', ['settings.manage', 'groups.settings']],
  ['registration', 'הגדרות רישום כלליות', ['settings.manage']], ['lists', 'רשימות ותצוגה', ['lists.manage', 'settings.manage', 'ui.defaults']], ['connections', 'חיבורים ו־AI', ['settings.manage']], ['logs', 'יומנים ותקלות', ['audit.view']]];
const DAY_NAMES = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'מוצ״ש'];

export function render([sub]) {
  const available = TABS.filter(t => t[2].some(p => ctx.can(p)));
  const tab = available.find(t => t[0] === sub)?.[0] ?? available[0][0];
  return screen('ניהול והגדרות', async () => {
    const body = el('div', { class: 'page', role: 'tabpanel' });
    await ({ overview, users, devices, sedarim, registration, lists, connections, logs })[tab](body);
    return el('div', { class: 'page' },
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'ניהול והגדרות'))),
      tabs(available.map(t => [t[0], t[1]]), tab, k => go(`/admin/${k}`)), body);
  });
}

// ===== משתמשים =====
const PERMISSION_GROUPS = [
  ['תלמידים', ['students.view_full', 'students.edit', 'students.create', 'students.delete', 'notes.add', 'notes.view_internal', 'notes.view_external', 'documents.external', 'documents.internal', 'grades.manage', 'classification.change', 'export', 'tracking.manage']],
  ['נוכחות ואישורים', ['attendance.mark', 'attendance.fix_past', 'approvals.create']],
  ['הודעות ומייל', ['messages.send', 'correspondence.view', 'mail.view', 'mail.send', 'sms.inbox']],
  ['מכשירים חכמים ו־AI', ['smart.view', 'smart.manage', 'ai.use', 'ai.connect', 'ai.history_all']],
  ['ניהול', ['users.create', 'users.manage', 'settings.manage', 'devices.manage', 'audit.view', 'lists.manage', 'ui.defaults']],
  ['קבלת תלמידים', ['admissions.view', 'admissions.grade', 'admissions.manage']],
];

/** חלון קטן לקוד האישי של משתמש: קביעה, מחיקה, ו"אפשר כניסה באמצעות קוד אישי" (אותו סעיף שמופיע ב"החשבון שלי" וב"חיבורים") */
async function codeDialog(u, again) {
  const { tabletCodeSection } = await import('../tablet-code.mjs');
  const d = dialog({ title: `קוד אישי: ${u.display_name}`, body: tabletCodeSection({ user: { id: u.id, name: u.display_name } }),
    actions: [button('סגירה', () => { d.close(); again(); }, { variant: 'primary' })] });
}

/**
 * רשימת המשתמשים. again: ציור מחדש אחרי שינוי. onlyRole: רק תפקיד אחד (הלשונית "הרושמים" במסך רושמים).
 * מי שיש לו רק "הוספת משתמשים" (משגיח) מקבל מהשרת רק את המשתמשים שלו, והתפקידים שהוא רשאי להוסיף.
 */
export async function users(body, { again = () => render(['users']), onlyRole = null } = {}) {
  const data = await api('GET', '/api/users');
  if (onlyRole && !data.limited) data.users = data.users.filter(u => u.role === onlyRole);
  // round 16: a personal code for every user allowed one (after the admin's switch); before it, only a plain registrar (as codeEligible on the server)
  const userHas = (u, p) => (u.overrides[p] ?? data.roles[u.role]?.includes(p)) === true;
  const marks = u => (data.allCodes ? true : u.role === 'registrar' && userHas(u, 'attendance.mark') && !['users.manage', 'devices.manage', 'settings.manage'].some(p => userHas(u, p)));
  const mayAdd = ctx.can('users.create') && data.addableRoles.length > 0;
  const onlyRegistrars = data.addableRoles.length === 1 && data.addableRoles[0] === 'registrar';
  const scopeName = s => (data.groups.find(g => g.id === s.id) ?? data.classes.find(c => c.id === s.id))?.name ?? data.scopeNames?.[s.id] ?? s.id;
  const ltr = list => (list.length ? el('div', { dir: 'ltr', style: { textAlign: 'right' } }, list.map(v => el('div', {}, v))) : el('span', { class: 'muted' }, '—'));
  const canEditUser = u => u.canManage || (u.id === ctx.me.id && !data.limited);
  // הסבר קצר מעל הרשימה: למשגיח (רק הרושמים שלו), ובלשונית "הרושמים" גם למנהל
  const intro = data.limited ? (onlyRegistrars
    ? 'כאן מוסיפים רושמים לקבוצות שלך וקובעים לכל אחד קוד אישי לטאבלטים. רושם חדש מקבל את ההרשאות הרגילות של רושם: רישום נוכחות בקבוצות שנבחרו לו, ולא יותר.'
    : 'כאן מוסיפים ומנהלים את המשתמשים שלך, בתפקידים שהורשית להוסיף.')
    : onlyRole === 'registrar' ? 'הרושמים והקוד האישי של כל אחד: הקוד שהרושם מקליד בטאבלטים של הישיבה. שאר המשתמשים וההרשאות: ניהול והגדרות ← משתמשים והרשאות.' : null;
  if (intro) body.append(el('p', { class: 'notice' }, icon('info'), intro));
  body.append(
    el('div', { class: 'toolbar' }, mayAdd ? button(onlyRole === 'registrar' || onlyRegistrars ? 'רושם חדש' : 'משתמש חדש', () => userForm(null, data, again, onlyRole), { variant: 'primary', iconName: 'plus' }) : null),
    el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ['שם', 'תפקיד', 'מייל', 'טלפון', 'גישה לתלמידים', 'קוד אישי', 'מצב', 'כניסה אחרונה', 'מחובר', ''].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, data.users.map(u => el('tr', { class: u.is_active ? '' : 'row-muted' },
        // עיפרון קטן ליד השם: שינוי שם לתצוגה ושם משתמש, בלי לפתוח את כל טופס העריכה
        el('th', { scope: 'row' }, el('span', { class: 'user-name-cell' }, u.display_name,
          canEditUser(u) && !data.limited ? el('button', { type: 'button', class: 'icon-btn icon-btn-sm', title: 'שינוי שם', 'aria-label': `שינוי השם של ${u.display_name}`,
            onclick: async () => (await import('../security.mjs')).openRename(u, { onSaved: again }) }, icon('edit', { size: 15 })) : null)),
        el('td', {}, ROLES[u.role] ?? u.role), el('td', {}, u.username ? el('div', { class: 'muted' }, `שם משתמש: ${u.username}`) : null, ltr(u.emails)), el('td', {}, ltr(u.phones)),
        el('td', {}, u.scopeAll ? 'כל התלמידים' : u.scopes.map(scopeName).join(', ') || el('span', { class: 'muted' }, 'לא נבחרו קבוצות')),
        // הקוד האישי לטאבלטים: גלוי בכל שורה, כדי שלא יצטרכו לחפש אותו. "לא מותר": הכניסה באמצעות קוד אישי כבויה למשתמש הזה.
        el('td', {}, !marks(u) ? el('span', { class: 'muted' }, '—') : el('div', { class: 'user-code-cell' },
          data.allCodes && !u.personalCodeAllowed ? el('span', { class: 'pill pill-none' }, 'לא מותר')
            : u.hasTabletCode ? el('span', { class: 'pill pill-present' }, 'מוגדר') : el('span', { class: 'pill pill-none' }, 'אין קוד'),
          canEditUser(u) ? button(data.allCodes && !u.personalCodeAllowed ? 'הגדרה' : u.hasTabletCode ? 'החלפה' : 'קביעת קוד', () => codeDialog(u, again), { variant: u.hasTabletCode ? 'quiet' : 'secondary', size: 'sm', iconName: 'key',
            title: 'קוד של 4 עד 12 ספרות שבו נכנסים בכל טאבלט של הישיבה, גם בלי רשת' }) : null)),
        el('td', {}, u.is_active ? el('span', { class: 'pill pill-present' }, 'פעיל') : el('span', { class: 'pill pill-none' }, 'מושבת'),
          u.mustChangePassword ? el('div', { class: 'muted', style: { fontSize: '.8rem' } }, 'יחליף סיסמה בכניסה הבאה') : null),
        el('td', {}, u.lastLogin ? hebrewDateTime(u.lastLogin) : el('span', { class: 'muted' }, 'עוד לא נכנס')),
        el('td', {}, el('div', { class: 'user-sec-cell' }, u.activeSessions ? `${u.activeSessions} ${u.activeSessions === 1 ? 'מכשיר' : 'מכשירים'}` : el('span', { class: 'muted' }, '—'),
          u.passkeys ? el('span', { class: 'tag', title: 'מפתחות גישה (טביעת אצבע / זיהוי פנים / מפתח במחשב)' }, icon('fingerprint', { size: 13 }), ` ${u.passkeys}`) : null)),
        el('td', {}, canEditUser(u) ? el('div', { class: 'row-actions' },
          button('עריכה', () => userForm(u, data, again, onlyRole), { variant: 'quiet', size: 'sm', iconName: 'edit' }),
          data.limited ? null : button('חיבורים', async () => (await import('../security.mjs')).openUserSecurity(u, { onChanged: again }), { variant: 'quiet', size: 'sm', iconName: 'shield', title: 'איפה מחובר, ניתוק מכל המכשירים ומפתחות גישה' }),
          u.id !== ctx.me.id ? button('מחיקה', async () => {
            if (!(await confirmDialog({ title: 'מחיקת משתמש', message: `"${u.display_name}" יימחק מרשימת המשתמשים ולא יוכל להיכנס. הפעולות שעשה נשארות ביומן. המייל והטלפון שלו יתפנו לשימוש חוזר.`, confirmLabel: 'מחיקה', danger: true }))) return;
            try { await api('POST', '/api/users/delete', { id: u.id }); toast('המשתמש נמחק'); again(); } catch (err) { toast(err.message, { kind: 'error' }); }
          }, { variant: 'quiet', size: 'sm', iconName: 'trash' }) : null) : null)))))));
  // round 22: the Google Play reviewer account, for the admin only (public/screens/play-reviewer.mjs)
  if (!onlyRole && !data.limited && ctx.me.role === 'admin') body.append((await import('./play-reviewer.mjs')).reviewerPanel());
}

/** רשימת שדות שאפשר להוסיף לה שורות (כמה כתובות מייל או כמה מספרי טלפון). הראשון ברשימה הוא הראשי. */
function multiInput(values, { type, placeholder, addLabel, label }) {
  const list = el('div', { style: { display: 'grid', gap: '6px' } });
  const row = value => {
    const box = input({ type, dir: 'ltr', value: value ?? '', placeholder, 'aria-label': label, autocomplete: 'off' });
    const line = el('div', { class: 'multi-row' }, box,
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': `הסרת ${label}`, title: 'הסרה', onclick: () => { if (list.children.length > 1) line.remove(); else box.value = ''; } }, icon('x', { size: 16 })));
    return line;
  };
  for (const v of values.length ? values : ['']) list.append(row(v));
  const wrap = el('div', { style: { display: 'grid', gap: '6px' } }, list,
    el('div', {}, button(addLabel, () => { const r = row(''); list.append(r); r.querySelector('input').focus(); }, { variant: 'quiet', size: 'sm', iconName: 'plus' })));
  Object.defineProperty(wrap, 'values', { get: () => [...list.querySelectorAll('input')].map(i => i.value.trim()).filter(Boolean) });
  return wrap;
}

function userForm(user, data, again = () => render(['users']), onlyRole = null) {
  const isNew = !user;
  const name = input({ value: user?.display_name ?? '', maxlength: 80 });
  const username = input({ value: user?.username ?? '', maxlength: 40, autocomplete: 'off', placeholder: 'למשל moshe או משה כהן' });
  const emails = multiInput(user?.emails ?? [], { type: 'email', placeholder: 'name@example.com', addLabel: 'מייל נוסף', label: 'מייל' });
  const phones = multiInput(user?.phones ?? [], { type: 'tel', placeholder: '929-555-0123', addLabel: 'טלפון נוסף', label: 'טלפון' });
  // רק התפקידים שהמשתמש המחובר רשאי להוסיף (משגיח: רושם בלבד), ובעריכה גם התפקיד הנוכחי
  const roleChoices = Object.entries(ROLES).filter(([k]) => data.addableRoles.includes(k) || k === user?.role);
  const role = select(roleChoices, { value: user?.role ?? (onlyRole && data.addableRoles.includes(onlyRole) ? onlyRole : data.addableRoles.includes('registrar') ? 'registrar' : data.addableRoles[0]) });
  // הקוד האישי לטאבלטים: נקבע כאן יחד עם המשתמש (או אחר כך, בכפתור "קוד אישי" ברשימה)
  const tabletCode = input({ type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: 12, dir: 'ltr', style: { width: '160px' } });
  const active = el('input', { type: 'checkbox', checked: user ? user.is_active : true });
  const password = input({ type: 'password', autocomplete: 'new-password', minlength: 8, dir: 'ltr' });
  const mustChange = el('input', { type: 'checkbox', checked: false });
  const canChange = el('input', { type: 'checkbox', checked: user ? user.canChangePassword : true });
  const error = el('p', { class: 'notice notice-error dialog-error', role: 'alert', hidden: true });
  const showError = message => { error.replaceChildren(icon('alert'), message); error.hidden = false; error.scrollIntoView({ block: 'nearest' }); };

  // היקף: כל התלמידים, או רק קבוצות וכיתות שנבחרו. אפשר לקבוע לכל תפקיד.
  const limitedByDefault = r => data.scopedRoles.includes(r);
  let scopeTouched = !isNew;
  // מי שמוגבל לקבוצות שלו נותן רק אותן (data.scopeLimited): בלי "כל התלמידים"
  const scopeAllRadio = el('input', { type: 'radio', name: 'scope-mode', value: 'all', checked: !data.scopeLimited && (user ? user.scopeAll : !limitedByDefault(role.value)) });
  const scopeSomeRadio = el('input', { type: 'radio', name: 'scope-mode', value: 'some', checked: data.scopeLimited || (user ? !user.scopeAll : limitedByDefault(role.value)) });
  const scopeBoxes = [...data.groups.map(g => ['group', g]), ...data.classes.map(c => ['class', c])].map(([kind, x]) =>
    el('label', { class: 'check' }, el('input', { type: 'checkbox', 'data-kind': kind, value: x.id, checked: !!user?.scopes.some(s => s.kind === kind && s.id === x.id) }), `${kind === 'group' ? 'קבוצה' : 'כיתה'}: ${x.name}`));
  const setAllScopes = on => { for (const l of scopeBoxes) l.querySelector('input').checked = on; };
  const scopeList = el('div', { style: { display: 'grid', gap: '8px' } },
    el('div', { class: 'inline-row' }, button('בחר הכל', () => setAllScopes(true), { variant: 'quiet', size: 'sm' }), button('נקה בחירה', () => setAllScopes(false), { variant: 'quiet', size: 'sm' })),
    el('div', { class: 'form-grid' }, scopeBoxes));
  // הקבוצות נשמרות תמיד: גם למי שרואה את כל התלמידים, הן "הקבוצות שלו" (משגיח קובע להן הגדרות ומקבל בקשות אישור מהתלמידים שלהן)
  const scopeNote = el('p', { class: 'field-hint', style: { margin: 0 } });
  const syncScope = () => { scopeNote.textContent = scopeSomeRadio.checked ? 'המשתמש יראה רק את התלמידים בקבוצות ובכיתות שסומנו.' : 'המשתמש רואה את כל התלמידים. הקבוצות שמסומנות הן "הקבוצות שלו": משגיח קובע להן הגדרות (הצהרה, חלון רישום, איחור) ומקבל בקשות אישור מהתלמידים שלהן.'; };
  for (const r of [scopeAllRadio, scopeSomeRadio]) r.addEventListener('change', () => { scopeTouched = true; syncScope(); });

  // הרשאות: תיבת סימון לכל הרשאה. מסומן = מותר. ברירת המחדל לפי התפקיד, וכל שינוי נשמר כחריג למשתמש הזה.
  const overridden = new Map(Object.entries(user?.overrides ?? {}));
  const permBoxes = new Map();
  const permHost = el('div', { class: 'perm-groups' });
  const hasPerm = p => (overridden.has(p) ? overridden.get(p) : data.roles[role.value].includes(p));
  // "מוסמך לתת": אילו הרשאות המשתמש רשאי לתת למשתמשים שהוא מוסיף. null = לפי התפקיד (מנהל: כל מה שיש לו; אחרים: כלום).
  // אי אפשר להסמיך לתת הרשאה שלא סומנה למשתמש עצמו. מוצג רק למי שמנהל משתמשים, וכשהמשתמש הנערך רשאי להוסיף משתמשים.
  let grants = Array.isArray(user?.grantPermissions) ? new Set(user.grantPermissions) : null;
  const grantDefault = p => role.value === 'manager' && hasPerm(p);
  const grantOn = p => hasPerm(p) && (grants ? grants.has(p) : grantDefault(p));
  const addsUsers = () => role.value !== 'admin' && (hasPerm('users.create') || hasPerm('users.manage'));
  // "רשאי להוסיף": אילו תפקידים. null = לפי התפקיד.
  let addRoles = Array.isArray(user?.addRoles) ? new Set(user.addRoles) : null;
  const addRoleOn = r => (addRoles ? addRoles.has(r) : (data.addRoleDefaults[role.value] ?? []).includes(r));
  const addHost = el('div');
  const drawPerms = () => {
    const base = new Set(data.roles[role.value]);
    // מי שאינו אדמין לא משנה הרשאות של מנהל, של אדמין או של עצמו (השרת שומר על כך)
    const lockedAll = ctx.me.role !== 'admin' && (['admin', 'manager'].includes(role.value) || user?.id === ctx.me.id);
    const delegating = !data.limited && addsUsers();
    permBoxes.clear();
    permHost.replaceChildren(...PERMISSION_GROUPS.map(([title, perms]) => el('fieldset', { class: 'perm-group' }, el('legend', {}, title),
      perms.filter(p => data.permissions.includes(p)).map(p => {
        // אף אחד לא נותן הרשאה שאין לו, או שלא הוסמך לתת אותה (data.grantable מהשרת)
        const locked = lockedAll || !data.grantable.includes(p);
        const box = el('input', { type: 'checkbox', checked: overridden.has(p) ? overridden.get(p) : base.has(p), disabled: locked });
        const tag = el('span', { class: 'perm-tag', hidden: !overridden.has(p) || overridden.get(p) === base.has(p) }, 'חריג');
        const grantBox = delegating ? el('input', { type: 'checkbox', checked: grantOn(p), disabled: locked || !hasPerm(p), 'aria-label': `מוסמך לתת: ${PERMISSION_LABELS[p] ?? p}` }) : null;
        grantBox?.addEventListener('change', () => {
          grants ??= new Set(data.permissions.filter(grantDefault));
          if (grantBox.checked) grants.add(p); else grants.delete(p);
        });
        box.addEventListener('change', () => {
          if (box.checked === base.has(p)) overridden.delete(p); else overridden.set(p, box.checked);
          tag.hidden = !overridden.has(p);
          // הרשאה שירדה: גם ההסמכה לתת אותה יורדת. הרשאת הוספת משתמשים שהשתנתה: הסימונים "מוסמך לתת" מופיעים או נעלמים.
          if (!box.checked) grants?.delete(p);
          if (p === 'users.create' || p === 'users.manage') { drawPerms(); return; }
          if (grantBox) { grantBox.disabled = locked || !box.checked; grantBox.checked = grantOn(p); }
        });
        permBoxes.set(p, box);
        return el('div', { class: 'perm-row' }, el('label', { class: 'check' }, box, PERMISSION_LABELS[p] ?? p, tag),
          grantBox ? el('label', { class: 'check perm-grant', title: 'רשאי לתת את ההרשאה הזו למשתמשים שהוא מוסיף. אפשר לסמן רק אחרי שההרשאה עצמה מסומנת לו.' }, grantBox, 'מוסמך לתת') : null);
      }))));
    // אילו תפקידים הוא רשאי להוסיף ולנהל
    const choices = Object.entries(ROLES).filter(([k]) => k !== 'admin' && (data.addableRoles.includes(k) || addRoles?.has(k)));
    addHost.replaceChildren(delegating ? el('fieldset', { class: 'form-section' }, el('legend', {}, 'משתמשים שהוא רשאי להוסיף'),
      el('p', { class: 'field-hint', style: { marginTop: 0 } }, 'אילו תפקידים המשתמש הזה רשאי להוסיף ולנהל. משתמש חדש מקבל את הרשאות ברירת המחדל של התפקיד; הרשאה נוספת אפשר לתת רק אם סומן לידה "מוסמך לתת" למעלה.'),
      el('div', { class: 'inline-row' }, choices.map(([k, label]) => {
        // תפקיד שיש בו הרשאה שאין למשתמש הזה: הוא לא יכול להוסיף אותו (מי שאין לו "ניהול משתמשים" לא נותן מה שאין לו)
        const fits = hasPerm('users.manage') || data.roles[k].every(hasPerm);
        const b = el('input', { type: 'checkbox', checked: fits && addRoleOn(k), disabled: lockedAll || !fits });
        b.addEventListener('change', () => { addRoles ??= new Set(data.addRoleDefaults[role.value] ?? []); if (b.checked) addRoles.add(k); else addRoles.delete(k); });
        return el('label', { class: 'check', title: fits ? '' : 'יש בתפקיד הזה הרשאות שאין למשתמש עצמו, ולכן הוא לא יכול להוסיף אותו' }, b, label);
      }))) : '');
  };
  const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));
  // "קריאה בלבד": הסבר קצר ליד התפקיד, כי כל סימון של הרשאת כתיבה למשתמש כזה הוא היתר מפורש
  const roleNote = el('p', { class: 'field-hint readonly-note', hidden: true }, 'קריאה בלבד: רואה ולא משנה שום נתון. מותר כברירת מחדל: הוספת הערה לתיק וקריאת הערות פנימיות וחיצוניות, ותזכורות, משימות ותצוגות לעצמו בלבד. כל הרשאה אפשר לשלול, וכל הרשאת כתיבה שתסומן כאן היא היתר מפורש.');
  let codeSection = null;   // הקוד האישי: לכל תפקיד אחרי המתג של המנהל (סבב 16), לפניו רק לרושם
  const codeFor = r => data.allCodes || r === 'registrar';
  const syncRoleNote = () => { roleNote.hidden = role.value !== 'readonly'; if (codeSection) codeSection.hidden = !codeFor(role.value); };
  role.addEventListener('change', () => {
    if (!scopeTouched) { scopeAllRadio.checked = !limitedByDefault(role.value); scopeSomeRadio.checked = limitedByDefault(role.value); syncScope(); }
    // תפקיד אחר: ברירות המחדל של "מוסמך לתת" ושל "רשאי להוסיף" הן של התפקיד החדש
    grants = null; addRoles = null;
    drawPerms(); syncRoleNote();
  });
  drawPerms(); syncScope(); syncRoleNote();

  const form = el('div', { style: { display: 'grid', gap: '14px' } },
    el('div', { class: 'form-grid' }, field('שם', name, { required: true }), field('תפקיד', role, { hint: data.grantable.length ? 'התפקיד קובע את ההרשאות ההתחלתיות. אפשר לשנות כל הרשאה למטה.' : 'התפקיד קובע את ההרשאות.' })), roleNote,
    field('שם משתמש', username, { hint: 'לא חובה. לכניסה עם שם משתמש וסיסמה, בלי מייל. בעברית או באנגלית.' }),
    el('div', { class: 'form-grid' },
      el('div', { class: 'field' }, el('label', {}, 'מייל'), emails, el('p', { class: 'field-hint' }, 'לכניסה בסיסמה או בקוד במייל. אפשר כמה כתובות.')),
      el('div', { class: 'field' }, el('label', {}, 'טלפון'), phones, el('p', { class: 'field-hint' }, 'לכניסה בקוד ב־SMS. אפשר כמה מספרים, גם ישראליים (‎+972).'))),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'סיסמה'),
      field(isNew ? 'סיסמה ראשונית' : 'סיסמה חדשה', password, { hint: isNew ? 'לא חובה. לפחות 8 תווים. בלי סיסמה נכנסים בקוד במייל או ב־SMS.' : `להשאיר ריק כדי לא לשנות.${user.hasPassword ? '' : ' כרגע אין למשתמש סיסמה.'}` }),
      el('label', { class: 'check' }, mustChange, 'המשתמש יידרש לבחור סיסמה חדשה בכניסה הראשונה (כשקובעים לו סיסמה כאן)'),
      el('label', { class: 'check' }, canChange, 'המשתמש רשאי להחליף את הסיסמה שלו בעצמו')),
    el('label', { class: 'check' }, active, 'חשבון פעיל'),
    codeSection = el('fieldset', { class: 'form-section', hidden: !codeFor(role.value) }, el('legend', {}, 'קוד אישי לטאבלטים'),
      field(user?.hasTabletCode ? 'קוד חדש' : 'קוד אישי', tabletCode, { hint: `${user?.hasTabletCode ? 'כבר מוגדר קוד. להשאיר ריק כדי לא לשנות. ' : 'לא חובה. '}4 עד 12 ספרות (לא קוד פשוט כמו 1234). בכל טאבלט של הישיבה בוחרים את השם ומקלידים את הקוד, גם בלי אינטרנט.` })),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'גישה לתלמידים'),
      data.scopeLimited ? null : el('label', { class: 'check' }, scopeAllRadio, 'כל התלמידים'),
      el('label', { class: 'check' }, scopeSomeRadio, 'רק הקבוצות והכיתות שנבחרו (למשל רושם של קבוצה אחת, או משגיח של קבוצה אחת)'),
      scopeNote, scopeList),
    // מי שלא הוסמך לתת אף הרשאה (משגיח שמוסיף רושם): בלי רשימת ההרשאות, רק הסבר
    !data.grantable.length ? el('p', { class: 'field-hint', style: { margin: 0 } }, 'המשתמש מקבל את ההרשאות הרגילות של התפקיד שלו. הרשאות נוספות נותן רק מנהל.') : el('fieldset', { class: 'form-section' }, el('legend', {}, 'הרשאות'),
      el('p', { class: 'field-hint', style: { marginTop: 0 } }, 'מסומן = מותר. הסימון ההתחלתי הוא לפי התפקיד. שינוי כאן חל רק על המשתמש הזה ומסומן "חריג". "מוסמך לתת" מופיע ליד כל הרשאה כשהמשתמש רשאי להוסיף משתמשים.'),
      permHost, addHost,
      el('div', {}, button('איפוס לפי התפקיד', () => { overridden.clear(); drawPerms(); }, { variant: 'quiet', size: 'sm', iconName: 'undo' }))),
    error);
  const d = dialog({ title: user ? `עריכת ${user.display_name}` : roleChoices.length === 1 && roleChoices[0][0] === 'registrar' || onlyRole === 'registrar' ? 'רושם חדש' : 'משתמש חדש', size: 'lg', body: form, actions: [
    button('שמירה', async () => {
      error.hidden = true;
      if (!name.value.trim()) { showError('צריך למלא שם.'); name.focus(); return; }
      if (password.value && password.value.length < 8) { showError('הסיסמה צריכה לכלול לפחות 8 תווים (או להשאיר את השדה ריק).'); password.focus(); return; }
      const scopeAll = scopeAllRadio.checked;
      const scopes = scopeBoxes.map(l => l.querySelector('input')).filter(i => i.checked).map(i => ({ kind: i.dataset.kind, id: i.value }));
      if (username.value.trim() && !password.value && !user?.hasPassword) { showError('לכניסה עם שם משתמש צריך גם סיסמה.'); password.focus(); return; }
      if (!scopeAll && !scopes.length) { showError('נבחרה גישה מוגבלת, אבל לא סומנה אף קבוצה או כיתה.'); return; }
      const code = codeFor(role.value) ? tabletCode.value.trim() : '';
      if (code && !/^[0-9]{4,12}$/.test(code)) { showError('הקוד האישי צריך להיות 4 עד 12 ספרות.'); tabletCode.focus(); return; }
      // ההסמכות נשלחות רק ממי שמנהל משתמשים. זהה לברירת המחדל של התפקיד = null ("לפי התפקיד").
      const delegation = {};
      if (!data.limited && role.value !== 'admin') {
        const grantList = grants ? [...grants].filter(hasPerm) : null;
        delegation.grantPermissions = grantList && !sameSet(grantList, data.permissions.filter(grantDefault)) ? grantList : null;
        const addList = addRoles ? [...addRoles].filter(k => hasPerm('users.manage') || data.roles[k].every(hasPerm)) : null;
        delegation.addRoles = addList && !sameSet(addList, data.addRoleDefaults[role.value] ?? []) ? addList : null;
      }
      try {
        const saved = await api('POST', '/api/users/save', { ...delegation, id: user?.id, displayName: name.value, username: username.value.trim() || null, emails: emails.values, phones: phones.values, role: role.value, isActive: active.checked,
          password: password.value || undefined, mustChangePassword: mustChange.checked, canChangePassword: canChange.checked, scopeAll, scopes, overrides: Object.fromEntries(overridden) });
        if (code) {
          try { await api('POST', '/api/tablet-code', { id: saved.id, code }); }
          catch (err) { d.close(); toast(`המשתמש נשמר, אבל הקוד האישי לא נקבע: ${err.message}`, { kind: 'error' }); again(); return; }
        }
        d.close(); toast(isNew ? 'המשתמש נוסף' : 'המשתמש נשמר'); again();
      } catch (err) { showError(err.message); }
    }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
}

// ===== מכשירים =====
/** The version a tablet should run: the newest published upload meant for it, or the baseline from the server's files */
function latestForDevice(android, deviceId) {
  const fromUploads = (android?.releases ?? []).filter(r => !r.withdrawnAt && (!r.targetDevices || r.targetDevices.includes(deviceId))).map(r => r.versionCode);
  return Math.max(android?.file?.versionCode ?? 0, ...fromUploads) || null;
}

/** "failed 3: checksum" -> Hebrew, for the devices table */
function updateText(u) {
  if (!u) return null;
  const m = /^(\w+) (\d+)(?::\s*(.*))?$/.exec(u);
  if (!m) return u;
  const [, state, code, why] = m;
  if (state === 'downloading') return `מוריד את גרסה ${code}…`;
  if (state === 'installing') return `מתקין את גרסה ${code}…`;
  if (state === 'waiting') return `גרסה ${code} תותקן ${why === 'marks' ? 'אחרי שהרישומים יישלחו' : why === 'touch' ? 'כשאף אחד לא ישתמש בטאבלט' : 'בקרוב'}`;
  if (state === 'failed' && /Play Protect/.test(why ?? '')) return `Google Play Protect עצר את התקנת גרסה ${code}. כדי שעדכונים יגיעו בלי מגע: לשחרר את הטאבלט, ובהגדרות לכבות את "סריקת אפליקציות באמצעות Play Protect" (פעם אחת בכל טאבלט; פרטים בעזרה).`;
  if (state === 'failed') return `התקנת גרסה ${code} נכשלה${why ? ` (${why})` : ''}. ניסיון נוסף בעוד שעה.`;
  return u;
}

async function devices(body) {
  const [{ devices: list }, android] = await Promise.all([api('GET', '/api/devices'), api('GET', '/api/devices/android').catch(() => null)]);
  const released = dv => !!dv.kiosk_released_until && new Date(dv.kiosk_released_until) > new Date();
  const nameOfVersion = code => (android?.releases ?? []).find(r => r.versionCode === code)?.versionName ?? (android?.file?.versionCode === code ? android.file.versionName : null) ?? String(code);
  // the Android app's last report: version (and whether an update is on its way), kiosk lock, network, what is waiting on the tablet
  const appCell = dv => {
    const n = dv.native_info;
    if (!n) return el('span', { class: 'muted' }, '—');
    const target = !dv.revoked_at && n.versionCode ? latestForDevice(android, dv.id) : null;
    const behind = target && n.versionCode < target;
    return el('div', { style: { display: 'grid', gap: '2px' } },
      el('span', {}, 'גרסה ', el('bdi', { dir: 'ltr' }, n.app ?? '?'), n.model ? ' · ' : null, n.model ? el('bdi', { dir: 'ltr' }, n.model) : null),
      behind ? el('span', { class: /^failed/.test(n.update ?? '') ? 'field-error' : 'muted', style: { margin: 0 } }, updateText(n.update) ?? `ממתין לעדכון לגרסה ${nameOfVersion(target)}`) : null,
      n.kiosk ? el('span', {}, el('span', { class: `pill ${released(dv) ? 'pill-late' : 'pill-present'}` }, released(dv) ? `משוחרר עד ${hebrewDateTime(dv.kiosk_released_until)}` : 'נעול באפליקציה'))
        : dv.kind === 'phone' ? null : el('span', { class: 'muted' }, 'לא נעול (טלפון או טאבלט רגיל)'),
      // round 22: the battery and charging (reported since round 9, shown now)
      n.battery != null ? el('span', { class: n.battery <= 15 && !n.charging ? 'field-error' : 'muted', style: { margin: 0 } }, `סוללה ${n.battery}%${n.charging ? ' · בטעינה' : ''}`) : null,
      n.wifi ? el('span', { class: 'muted' }, 'Wi‑Fi: ', el('bdi', {}, n.wifi)) : null,
      n.pending ? el('span', { class: 'muted' }, `${n.pending} רישומים ממתינים במכשיר`) : null,
      meshLines(dv),
      dv.kind === 'phone' ? phoneCodeLines(dv) : null,
      dv.native_seen_at ? el('span', { class: 'muted' }, `דיווח אחרון: ${hebrewDateTime(dv.native_seen_at)}`, dv.native_key_bound ? ' · חתום' : '') : null,
      // round 11: a managed tablet gets the registrars only when a devices manager enrolled or approved it
      n.deviceOwner && !dv.revoked_at && !dv.registrars_approved ? el('span', { class: 'field-error', style: { margin: 0 } }, 'לא מאושר לרושמים') : null,
      // round 12: adb left open on a locked tablet (a testing hook) is worth seeing
      n.adb ? el('span', { class: 'field-error', style: { margin: 0 } }, 'ניפוי באגים (adb) פתוח בטאבלט נעול') : null);
  };
  // round 11: approve a managed tablet for the registrars (one enrolled by someone who is not a devices manager)
  // round 12: no tablet is approved by itself, and the approval is for the report key it has now (a new key: approve again)
  const approveButton = dv => (dv.native_info?.deviceOwner && !dv.revoked_at && !dv.registrars_approved ? (!dv.native_key_bound
    ? el('span', { class: 'muted' }, 'ממתין לדיווח חתום (עדכון האפליקציה)')
    : button('אישור לרושמים', async () => {
    const model = dv.native_info?.model ? ` (${dv.native_info.model}, גרסה ${dv.native_info.app ?? '?'})` : '';
    if (!(await confirmDialog({ title: 'אישור הטאבלט לרושמים', danger: true, confirmLabel: 'אישור',
      message: `"${dv.label}"${model}, נרשם על ידי ${dv.enrolled_by_name ?? 'לא ידוע'}. טאבלט מאושר מקבל את החיבורים של כל מי שיש לו קוד אישי. לאשר רק טאבלט נעול של הישיבה שנמצא מולך עכשיו (גם דפדפן רגיל יכול להיראות כאן כמו טאבלט). אחרי התקנה מחדש של האפליקציה צריך לאשר שוב. להמשיך?` }))) return;
    try { await api('POST', '/api/tablet/approve', { deviceId: dv.id, approved: true }); toast('אושר. הרושמים יגיעו לטאבלט תוך כמה דקות.'); render(['devices']); } catch (err) { toast(err.message, { kind: 'error' }); }
  }, { variant: 'secondary', size: 'sm', iconName: 'check' })) : null);
  const kioskButton = dv => {
    if (dv.revoked_at || !dv.native_info?.kiosk) return null;
    if (released(dv)) return button('נעילה מחדש', async () => {
      try { await api('POST', '/api/devices/kiosk', { deviceId: dv.id, minutes: 0 }); toast('הטאבלט יינעל בדקה הקרובה'); render(['devices']); } catch (err) { toast(err.message, { kind: 'error' }); }
    }, { variant: 'secondary', size: 'sm', iconName: 'lock' });
    return button('שחרור הנעילה', () => releaseDialog(dv), { variant: 'quiet', size: 'sm' });
  };
  body.append(...[el('p', { class: 'notice notice-info' }, icon('tablet'), 'מכשיר נרשם כשמנהל נכנס בו ובוחר "רישום המכשיר". ביטול מכשיר חוסם כל רישום שנחתם בו מרגע הביטול.'),
    android ? el('div', { class: 'form-actions', style: { flexWrap: 'wrap', marginBottom: '12px' } },
      button('טאבלט חדש: התקנה בקוד QR', () => qrDialog(android), { iconName: 'tablet', size: 'sm' }),
      button(android.pinSet ? 'קוד שחרור מקומי (מוגדר)' : 'קביעת קוד שחרור מקומי', () => pinDialog(android), { variant: 'quiet', size: 'sm' })) : null,
    android ? appUpdatePanel(android, list) : null,
    ctx.can('settings.manage') ? signinPolicyPanel() : null,
    sharedWifiPanel(),
    list.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ['שם', 'נרשם', 'על ידי', 'נראה לאחרונה', 'רישומים', 'מצב', 'אפליקציה', ''].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, list.map(dv => el('tr', { class: dv.revoked_at ? 'row-muted' : '' },
        el('th', { scope: 'row' }, dv.label, dv.kind === 'phone' ? el('div', {}, el('span', { class: 'pill pill-approved' }, 'טלפון'),
          dv.mesh_user_name ? el('span', { class: 'muted' }, ` של ${dv.mesh_user_name}`) : null) : null),
        el('td', {}, hebrewDateTime(dv.enrolled_at)), el('td', {}, dv.enrolled_by_name ?? ''),
        el('td', {}, dv.last_seen_at ? hebrewDateTime(dv.last_seen_at) : '—'), el('td', { class: 'num' }, String(dv.events)),
        el('td', {}, dv.revoked_at ? el('span', { class: 'pill pill-none' }, 'בוטל') : el('span', { class: 'pill pill-present' }, 'פעיל')),
        el('td', { class: 'app-cell' }, appCell(dv)),
        el('td', {}, el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, kioskButton(dv), approveButton(dv), trustedButton(dv),
          dv.native_info?.deviceOwner && !dv.revoked_at && dv.registrars_approved ? button('רושמים בטאבלט', () => tabletRegistrarsDialog(dv), { variant: 'quiet', size: 'sm', iconName: 'users' }) : null,
          // round 15: the tablet's name (shown at the bottom of its "who registers now?" screen)
          dv.revoked_at ? null : button('שינוי שם', () => renameDeviceDialog(dv), { variant: 'quiet', size: 'sm', iconName: 'edit' }),
          dv.revoked_at ? null : button(dv.kind === 'phone' ? 'ביטול הטלפון' : 'ביטול מכשיר', async () => {
          const phone = dv.kind === 'phone';
          // APK 1.6.2 (the user's decision): the app from 1.6.2 sends what waits first (up to a minute), then deletes; an older app
          // and a browser keep everything (public/revoke-text.mjs, the same wording as the AI card)
          const after = (await import('../revoke-text.mjs')).revokeOneText(dv.native_info);
          if (!(await confirmDialog({ title: phone ? 'ביטול טלפון' : 'ביטול מכשיר', message: `רישומים חדשים מ"${dv.label}" לא יתקבלו יותר${dv.mesh_member ? ', והוא יוצא מרשת הבלוטוס' : ''}${phone ? '. כל החשבונות עם קוד אישי יוצאים ממנו' : ''}. ${after} להמשיך?`, confirmLabel: phone ? 'ביטול הטלפון' : 'ביטול המכשיר', danger: true }))) return;
          try { await api('POST', '/api/devices/revoke', { deviceId: dv.id }); toast(phone ? 'הטלפון בוטל' : 'המכשיר בוטל'); render(['devices']); } catch (err) { toast(err.message, { kind: 'error' }); }
        }, { variant: 'quiet', size: 'sm' })))))))) : emptyState('tablet', 'עדיין לא נרשמו מכשירים', null)].filter(Boolean));
}

/**
 * Round 22: the Bluetooth mesh on the tablets screen: member or not, Bluetooth on or off, the members it saw lately, what it
 * delivered today for others (the server's count), what it holds for others now, and its own marks another device delivered today.
 */
function meshLines(dv) {
  const n = dv.native_info ?? {};
  if (dv.revoked_at || (!dv.mesh_member && n.bluetooth == null && !dv.relayed_today && !dv.via_others_today)) return null;
  const parts = [];
  parts.push(dv.mesh_member ? 'חבר ברשת' : 'לא חבר ברשת');
  if (n.bluetooth != null) parts.push(n.bluetooth ? 'בלוטוס דלוק' : 'בלוטוס כבוי');
  if (dv.mesh_peers?.length) parts.push(`נראו לאחרונה: ${dv.mesh_peers.join(', ')}`);
  else if (n.bluetooth) parts.push('אין מכשירים בקרבת מקום');
  const counts = [];
  if (dv.relayed_today) counts.push(`העביר היום ${dv.relayed_today} בשביל אחרים`);
  if (n.meshHeld) counts.push(`מחזיק ${n.meshHeld} בשביל אחרים`);
  if (dv.via_others_today) counts.push(`${dv.via_others_today} רישומים שלו הגיעו היום דרך מכשיר אחר`);
  return el('div', { class: 'mesh-lines', style: { display: 'grid', gap: '2px' } },
    el('span', { class: n.bluetooth === false ? 'field-error' : 'muted', style: { margin: 0 } }, icon('bluetooth', { size: 14 }), ' רשת הבלוטוס: ', parts.join(' · ')),
    counts.length ? el('span', { class: 'muted' }, counts.join(' · ')) : null);
}

/** Round 22 (the user, 23.11): the personal codes on a phone: open or closed, and why (trusted by a manager, Play Integrity) */
function phoneCodeLines(dv) {
  if (dv.revoked_at) return null;
  const v = dv.integrity_verdict ?? null;
  const integrity = !dv.integrity_at ? 'לא נבדק'
    : dv.integrity_valid ? `תקין (נבדק ${hebrewDateTime(dv.integrity_at)})`
      : dv.integrity_ok && dv.integrity_same_key ? `פג תוקף (נבדק ${hebrewDateTime(dv.integrity_at)})`
        : dv.integrity_ok ? 'נבדק למפתח קודם (התקנה מחדש)' : `לא עבר${v?.problems?.length ? ` (${v.problems.join(', ')})` : ''}`;
  const why = dv.phone_trusted ? 'מכשיר מהימן' : dv.integrity_valid ? 'Play Integrity' : null;
  return el('div', { style: { display: 'grid', gap: '2px' } },
    dv.codes_allowed ? el('span', {}, el('span', { class: 'pill pill-present' }, 'קוד אישי פתוח'), ` (${why})`)
      : el('span', { class: 'muted' }, !dv.mesh_member ? 'קוד אישי סגור: הטלפון עוד לא אושר (אף אחד לא נכנס בו)' : 'קוד אישי סגור: צריך אימות Play Integrity, או סימון "מכשיר מהימן"'),
    el('span', { class: 'muted' }, `Play Integrity: ${integrity}`));
}

/** Round 22 (the user, 23.11): "a trusted device" for a phone: the personal codes on it without Play Integrity (devices.manage) */
function trustedButton(dv) {
  if (dv.revoked_at || dv.kind !== 'phone' || !dv.native_key_bound) return null;
  if (dv.phone_trusted) return button('ביטול "מכשיר מהימן"', async () => {
    if (!(await confirmDialog({ title: 'ביטול "מכשיר מהימן"', danger: true, confirmLabel: 'ביטול הסימון',
      message: `"${dv.label}": ${dv.integrity_valid ? 'הקוד האישי יישאר פתוח בזכות אימות Play Integrity, עד שיפוג.' : 'בדיווח הבא שלו (עד דקה) הטלפון מוחק את רשימת החשבונות, וכל החשבונות יוצאים ממנו.'} להמשיך?` }))) return;
    try { const r = await api('POST', '/api/devices/trusted', { deviceId: dv.id, trusted: false }); toast(`הסימון בוטל${r.removed ? ` · ${r.removed} חשבונות יוצאים מהטלפון` : ''}`); render(['devices']); }
    catch (err) { toast(err.message, { kind: 'error' }); }
  }, { variant: 'quiet', size: 'sm', iconName: 'shield' });
  return button('סימון כמכשיר מהימן', async () => {
    if (!(await confirmDialog({ title: 'מכשיר מהימן', danger: true, confirmLabel: 'סימון כמהימן',
      message: `"${dv.label}"${dv.mesh_user_name ? ` של ${dv.mesh_user_name}` : ''} יקבל את רשימת החשבונות עם קוד אישי (גיבובי הקודים, ולכל אחד חיבור קבוע), כמו טאבלט מנוהל, גם בלי אימות Play Integrity. לסמן רק טלפון שאתה מכיר. אחרי התקנה מחדש של האפליקציה צריך לסמן שוב. להמשיך?` }))) return;
    try { await api('POST', '/api/devices/trusted', { deviceId: dv.id, trusted: true }); toast('סומן. הטלפון יקבל את הרשימה בדיווח הבא שלו.'); render(['devices']); }
    catch (err) { toast(err.message, { kind: 'error' }); }
  }, { variant: 'secondary', size: 'sm', iconName: 'shield' });
}

/** round 15: rename a tablet; it reaches the tablet in its next report (within a minute) */
function renameDeviceDialog(dv) {
  const name = input({ value: dv.label, maxlength: 60, required: true });
  const error = el('p', { class: 'field-error', role: 'alert', hidden: true });
  const d = dialog({ title: 'שם הטאבלט', size: 'sm', body: el('div', { style: { display: 'grid', gap: '10px' } }, field('השם', name, { hint: 'מופיע בתחתית מסך "מי רושם עכשיו?" בטאבלט' }), error),
    actions: [button('שמירה', async () => {
      try { await api('POST', '/api/devices/rename', { deviceId: dv.id, label: name.value }); d.close(); toast('השם נשמר'); render(['devices']); }
      catch (err) { error.textContent = err.message; error.hidden = false; }
    }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
}

/**
 * Updating the Android app remotely: the version every tablet gets, how many already run it, the versions uploaded, and
 * "publish a new version" (upload an APK; tablets install it by themselves within a minute or two, no one touches them).
 */
function appUpdatePanel(android, list) {
  const apps = list.filter(dv => !dv.revoked_at && dv.native_info?.versionCode);
  const upToDate = apps.filter(dv => dv.native_info.versionCode >= (latestForDevice(android, dv.id) ?? 0)).length;
  const releases = android.releases ?? [];
  const nameOf = id => list.find(dv => dv.id === id)?.label ?? id;
  const showAll = el('details', { class: 'app-releases' });
  const releaseRow = r => {
    const installed = apps.filter(dv => dv.native_info.versionCode >= r.versionCode).length;
    const state = async (action, done) => {
      try { await api('POST', '/api/devices/android/release-state', { versionCode: r.versionCode, action }); toast(done); render(['devices']); } catch (err) { toast(err.message, { kind: 'error' }); }
    };
    return el('tr', { class: r.withdrawnAt ? 'row-muted' : '' },
      el('th', { scope: 'row' }, el('bdi', { dir: 'ltr' }, r.versionName), el('span', { class: 'muted' }, ` (${r.versionCode})`)),
      el('td', {}, hebrewDateTime(r.uploadedAt), r.uploadedByName ? el('span', { class: 'muted' }, ` · ${r.uploadedByName}`) : null),
      el('td', {}, r.targetDevices ? `רק ל־${r.targetDevices.map(nameOf).join(', ')}` : 'כל הטאבלטים'),
      el('td', {}, r.withdrawnAt ? el('span', { class: 'pill pill-none' }, 'ההפצה נעצרה') : el('span', { class: 'pill pill-present' }, 'מופצת'),
        el('span', { class: 'muted' }, ` · מותקנת ב־${installed}`)),
      el('td', {}, r.notes ? el('span', { class: 'app-release-notes' }, r.notes) : el('span', { class: 'muted' }, '—')),
      el('td', {}, el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
        !r.withdrawnAt && r.targetDevices ? button('הפצה לכל הטאבלטים', () => state('all', 'הגרסה תגיע לכל הטאבלטים בדקות הקרובות'), { variant: 'secondary', size: 'sm' }) : null,
        r.withdrawnAt ? button('חידוש ההפצה', () => state('resume', 'ההפצה חודשה'), { variant: 'quiet', size: 'sm' })
          : button('עצירת ההפצה', () => state('withdraw', 'ההפצה נעצרה. טאבלטים שכבר התקינו נשארים עם הגרסה.'), { variant: 'quiet', size: 'sm' }),
        r.withdrawnAt ? null : el('a', { class: 'btn btn-quiet btn-sm', href: `/android/rishum.apk?v=${r.versionCode}`, download: `rishum-${r.versionName}.apk` }, icon('download'), el('span', { class: 'btn-label' }, 'הורדה')))));
  };
  const table = rows => el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
    el('thead', {}, el('tr', {}, ['גרסה', 'הועלתה', 'למי', 'מצב', 'מה חדש', ''].map(h => el('th', { scope: 'col' }, h)))), el('tbody', {}, rows.map(releaseRow))));
  if (releases.length > 3) showAll.append(el('summary', {}, `כל הגרסאות (${releases.length})`), table(releases.slice(3)));
  return el('section', { class: 'card app-update' },
    el('div', { class: 'app-update-head' },
      el('div', {},
        el('h3', { style: { margin: 0 } }, 'אפליקציית האנדרואיד'),
        el('p', { class: 'muted', style: { margin: '2px 0 0' } }, android.release ? ['הגרסה שכל הטאבלטים מקבלים: ', el('bdi', { dir: 'ltr' }, android.release.versionName ?? String(android.release.versionCode)),
          apps.length ? ` · ${upToDate} מתוך ${apps.length} מכשירים מעודכנים` : ''] : 'עוד לא פורסמה גרסה')),
      button('פרסום גרסה חדשה', () => publishDialog(android, list), { iconName: 'upload', size: 'sm', variant: 'primary' })),
    releases.length ? table(releases.slice(0, 3)) : null, releases.length > 3 ? showAll : null);
}

/** Upload a new APK: checked by the server first (version, signing key), then published to every tablet or to chosen ones */
function publishDialog(android, list) {
  const tablets = list.filter(dv => !dv.revoked_at && dv.native_info);
  let checked = null;         // the server's answer to the dry run
  let dataUrl = null;
  let mode = 'all';
  const fileInput = input({ type: 'file', accept: '.apk,application/vnd.android.package-archive' });
  const summary = el('div', { class: 'app-publish-summary', 'aria-live': 'polite' });
  const error = el('p', { class: 'field-error', role: 'alert', hidden: true });
  const showError = message => { error.textContent = message; error.hidden = !message; };
  const notes = textarea({ rows: 2, maxlength: 1000, placeholder: 'למשל: כפתור Wi‑Fi בטאבלט נעול' });
  const boxes = tablets.map(dv => el('input', { type: 'checkbox', value: dv.id }));
  const picker = el('div', { class: 'app-publish-picker', hidden: true },
    el('div', { class: 'app-publish-all' }, button('בחירת הכל', () => { for (const b of boxes) b.checked = true; }, { variant: 'quiet', size: 'sm' }),
      button('ניקוי', () => { for (const b of boxes) b.checked = false; }, { variant: 'quiet', size: 'sm' })),
    el('div', { class: 'app-publish-list' }, tablets.map((dv, i) => el('label', { class: 'check-row' }, boxes[i], el('span', {}, dv.label),
      el('span', { class: 'muted' }, ' · ', el('bdi', { dir: 'ltr' }, dv.native_info.app ?? '?'))))));
  const seg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'למי להפיץ' }, [['all', 'כל הטאבלטים'], ['some', 'רק טאבלטים שאבחר']].map(([value, text]) =>
    el('button', { type: 'button', 'aria-pressed': String(value === mode), onclick: e => {
      mode = value;
      for (const b of seg.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
      picker.hidden = mode !== 'some';
    } }, text)));
  const publish = button('פרסום', async () => {
    showError('');
    const target = mode === 'some' ? boxes.filter(b => b.checked).map(b => b.value) : null;
    if (target && !target.length) return showError('צריך לבחור לפחות טאבלט אחד');
    try {
      await api('POST', '/api/devices/android/releases', { dataUrl, notes: notes.value, target });
      d.close();
      toast(target ? `גרסה ${checked.versionName} תגיע ל־${target.length} טאבלטים בדקות הקרובות` : `גרסה ${checked.versionName} תגיע לכל הטאבלטים בדקות הקרובות`);
      render(['devices']);
    } catch (err) { showError(err.message); }
  }, { variant: 'primary', busyLabel: 'מעלה…' });
  publish.disabled = true;
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    checked = null; dataUrl = null; publish.disabled = true; showError(''); summary.replaceChildren();
    if (!file) return;
    summary.append(el('p', { class: 'muted', style: { margin: 0 } }, `בודק את ${file.name}…`));
    try {
      dataUrl = await fileToDataUrl(file);
      checked = await api('POST', '/api/devices/android/releases', { dataUrl, dryRun: true });
      summary.replaceChildren(el('p', { class: 'notice notice-ok', style: { margin: 0 } }, icon('checkCircle'),
        el('span', {}, 'גרסה ', el('bdi', { dir: 'ltr' }, checked.versionName), ` (מספר ${checked.versionCode}) · `, el('bdi', { dir: 'ltr' }, fileSize(checked.sizeBytes)), ' · חתומה במפתח של הישיבה',
          checked.previous ? ` · מחליפה את גרסה ${checked.previous}` : '')));
      publish.disabled = false;
    } catch (err) { summary.replaceChildren(); showError(err.message); }
  });
  const d = dialog({ title: 'פרסום גרסה חדשה של האפליקציה', size: 'md',
    body: el('div', { style: { display: 'grid', gap: '12px' } },
      el('p', { style: { margin: 0 } }, 'הטאבלטים מורידים את הגרסה ומתקינים אותה לבד, בלי לגעת בהם: בדיווח הבא שלהם (עד דקה), כשאין רישומים שממתינים לשליחה ואף אחד לא נוגע במסך. אחרי ההתקנה האפליקציה נפתחת שוב, נעולה כמו קודם.'),
      field('קובץ ההתקנה (app-tablet-release.apk)', fileInput, { hint: 'גרסת release חתומה, עם מספר גרסה גבוה מהנוכחית. ההוראות לבנייה בקובץ android/README.md.' }),
      summary,
      field('מה חדש (לא חובה)', notes),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'למי'), seg, picker),
      error),
    actions: [publish, button('ביטול', () => d.close(), { variant: 'quiet' })] });
}

// ===== round 11: the registrars on the tablets, and how registrars sign in =====
// round 16 (the user): on the site only a one-time code or a passkey; no password and no personal code
const ONLINE_LABEL = { code: 'קוד חד־פעמי (לטלפון או למייל)', passkey: 'מפתח גישה' };

/**
 * round 21: the Wi-Fi networks the managed tablets share through the server (src/shared-wifi.mjs). Only networks typed into the
 * app's own Wi-Fi picker, after a tablet joined them and reached the internet. Names only: a password is never shown.
 */
function sharedWifiPanel() {
  const body = el('div', { style: { display: 'grid', gap: '8px' } }, el('p', { class: 'muted', style: { margin: 0 } }, 'טוען…'));
  const card = el('section', { class: 'card app-update' },
    el('div', { class: 'app-update-head' }, el('div', {},
      el('h3', { style: { margin: 0 } }, 'רשתות Wi‑Fi משותפות'),
      el('p', { class: 'muted', style: { margin: '2px 0 0' } }, 'רשת שהוזנה במסך ה־Wi‑Fi של האפליקציה בטאבלט אחד, והטאבלט התחבר אליה עם אינטרנט, עוברת לבד לכל הטאבלטים המנוהלים. הם מתחברים אליה כשהיא בטווח. רשת שנשמרה בהגדרות של אנדרואיד לא עוברת, כי אנדרואיד לא נותן לאפליקציה לקרוא את הסיסמה. הסיסמאות שמורות מוצפנות ולא מוצגות באתר. בטאבלט רואים אותן ב"פרטים", אחרי קוד אישי, וכל הצגה נרשמת למטה.'))),
    body);
  const draw = async () => {
    try {
      const { networks, reveals = [] } = await api('GET', '/api/devices/wifi');
      // round 22 (app 1.6.1): who saw a network's password on a tablet ("פרטים", after a personal code), never the password itself
      const revealList = reveals.length ? el('div', { class: 'wifi-reveals' }, el('h4', { style: { margin: '8px 0 4px' } }, 'הצגות סיסמה בטאבלטים'),
        el('ul', { class: 'muted', style: { margin: 0, paddingInlineStart: '18px' } }, reveals.slice(0, 10).map(r => el('li', {}, `${hebrewDateTime(r.at)} · `, el('bdi', {}, r.ssid ?? ''), ` · ${r.user ?? 'לא ידוע'} · ${r.device ?? ''}`)))) : null;
      body.replaceChildren(networks.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
        el('thead', {}, el('tr', {}, ['רשת', 'אבטחה', 'נוספה מ', 'עבדה לאחרונה', ''].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, networks.map(n => el('tr', {},
          el('td', {}, el('bdi', {}, n.ssid), n.hidden ? el('span', { class: 'muted small' }, ' (מוסתרת)') : null),
          el('td', {}, { open: 'פתוחה', owe: 'פתוחה מוצפנת', wep: 'WEP', psk: 'WPA', sae: 'WPA3' }[n.security] ?? n.security),
          el('td', {}, n.addedBy ?? '—', el('span', { class: 'muted small' }, n.addedAt ? ` · ${hebrewDateTime(n.addedAt)}` : '')),
          el('td', {}, n.lastOkAt ? `${hebrewDateTime(n.lastOkAt)}${n.lastOkBy ? ` · ${n.lastOkBy}` : ''}` : '—'),
          el('td', {}, button('הסרה', async () => {
            if (!(await confirmDialog({ title: 'הסרת רשת משותפת', message: `"${n.ssid}" תוסר מהרשימה, והטאבלטים שקיבלו אותה מהשרת ימחקו אותה בדיווח הבא שלהם.`, confirmLabel: 'להסיר', danger: true }))) return;
            try { await api('POST', '/api/devices/wifi/delete', { ssid: n.ssid }); toast('הוסרה'); draw(); } catch (err) { toast(err.message, { kind: 'error' }); }
          }, { variant: 'quiet', size: 'sm' }))))))) : el('p', { class: 'muted', style: { margin: 0 } }, 'עוד אין רשתות משותפות.'), ...(revealList ? [revealList] : []));
    } catch (err) { body.replaceChildren(el('p', { class: 'field-error' }, err.message)); }
  };
  draw();
  return card;
}

/**
 * How registrars sign in on the site (password / one-time code / passkey), and when a tablet goes back to "who is
 * registering now?" by itself. On the tablets themselves a registrar signs in with his registrar code (public/tablet-code.mjs).
 * The phone app (24.11): when a phone with the personal codes goes back to its code screen (phoneIdleMinutes, not the role's rule).
 * The user (24.11): every session of the phone app, also a one-time code or a passkey (app 1.7.0), goes by it.
 * Round 22 (the user, 24.11): "קודי אימות גם בוואטסאפ", one switch for the sign-in here, the parents' portal and the admission
 * form (src/wa-codes.mjs). This card is shown only to whoever may change it (settings.manage); the server checks again.
 */
function signinPolicyPanel() {
  const body = el('div', { style: { display: 'grid', gap: '12px' } }, el('p', { class: 'muted', style: { margin: 0 } }, 'טוען…'));
  const card = el('section', { class: 'card app-update' },
    el('div', { class: 'app-update-head' }, el('div', {},
      el('h3', { style: { margin: 0 } }, 'כניסה בטאבלטים ובאתר'),
      el('p', { class: 'muted', style: { margin: '2px 0 0' } }, 'בטאבלטים המנוהלים: כל מי שמותרת לו כניסה באמצעות קוד אישי ויש לו קוד מופיע בכל הטאבלטים, ונכנס בבחירת השם והקוד, גם בלי אינטרנט. את הקוד קובעים ברשימת המשתמשים (או המשתמש עצמו, ב"החשבון שלי").'))),
    body);
  Promise.all([api('GET', '/api/signin-policy'), api('GET', '/api/settings/whatsapp-codes').catch(() => null)]).then(([{ policy, defaults, screenOffMinutes = 15, phoneIdleMinutes = 720, allCodes = false }, wa]) => {
    const rule = policy?.roles?.registrar ?? defaults;
    const online = Object.fromEntries(Object.keys(ONLINE_LABEL).map(m => [m, el('input', { type: 'checkbox', checked: rule.online.includes(m) })]));
    // round 16: the screen goes off after so many minutes without a touch (also while charging), and that returns to the code screen
    // (a value set by the assistant or MCP that is not in the list is shown too, in its place by size, so "save" does not change it)
    const screenOff = select(screenOffOptions(screenOffMinutes), { value: screenOffMinutes });
    // the phone app (24.11): back to the code screen (a phone without the list: the sign-in page) after so long without a touch,
    // for every session of the app (also a one-time code or a passkey, app 1.7.0); not the tablets, not the site; 0 = only on "יציאה"
    const phoneIdle = select(phoneIdleOptions(phoneIdleMinutes), { value: phoneIdleMinutes });
    // round 16: a personal code for every user who is allowed one (until then, plain registrars only)
    const everyone = el('input', { type: 'checkbox', checked: allCodes });
    // round 22: verification codes by WhatsApp too (on: SMS and WhatsApp together, a foreign number WhatsApp only; off: no WhatsApp)
    const waCodes = wa ? el('input', { type: 'checkbox', role: 'switch', class: 'bt-switch', checked: !!wa.on, 'aria-label': 'קודי אימות גם בוואטסאפ' }) : null;
    const waRow = wa ? el('div', { style: { display: 'grid', gap: '4px' } },
      el('label', { class: 'bt-row' }, el('span', { class: 'bt-row-text' }, el('span', { class: 'bt-row-label' }, 'קודי אימות גם בוואטסאפ'),
        el('span', { class: 'bt-row-hint' }, 'בכניסה למערכת הרישום, באזור האישי ובטופס ההרשמה של קבלת התלמידים. דלוק: מי שמקליד מספר נייד מקבל את הקוד גם ב־SMS וגם בוואטסאפ, בלי בחירה, ומספר שאינו ישראלי או אמריקאי מקבל אותו רק בוואטסאפ. כבוי: אין וואטסאפ בכלל. קוד במייל לא משתנה.')), waCodes),
      wa.ready ? null : el('p', { class: 'field-hint', style: { margin: 0 } }, 'תבנית קוד האימות של וואטסאפ עוד לא הוגדרה בשרת, ולכן גם כשהמתג דלוק הכל ממשיך כמו כשהוא כבוי.')) : null;
    const error = el('p', { class: 'field-error', role: 'alert', hidden: true });
    const save = button('שמירה', async () => {
      error.hidden = true;
      const methods = Object.keys(online).filter(m => online[m].checked);
      if (!methods.length) { error.textContent = 'צריך להשאיר לפחות דרך כניסה אחת ברשת'; error.hidden = false; return; }
      try {
        // only what this card shows: the registrars' idleMinutes (the tablets) is not here, so it is not sent and stays as it was
        await api('POST', '/api/signin-policy', { role: 'registrar', rule: { online: methods } });
        await api('POST', '/api/tablet/settings', { screenOffMinutes: Number(screenOff.value), phoneIdleMinutes: Number(phoneIdle.value), allCodes: everyone.checked });
        // the WhatsApp codes switch takes effect at once, in all three places
        if (waCodes && waCodes.checked !== !!wa.on) { await api('POST', '/api/settings/whatsapp-codes', { on: waCodes.checked }); wa.on = waCodes.checked; }
        toast('נשמר. הטאבלטים מקבלים את השינוי בדיווח הבא שלהם (עד דקה), והטלפונים בדרך כלל עד רבע שעה.');
      } catch (err) { error.textContent = err.message; error.hidden = false; }
    }, { variant: 'primary', size: 'sm' });
    body.replaceChildren(
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'כניסה באתר של רושמים (במחשב, בטלפון, וב"כניסה עם קוד חד־פעמי" בטאבלט)'),
        el('div', { class: 'app-publish-list', style: { maxHeight: 'none' } }, Object.entries(ONLINE_LABEL).map(([m, t]) => el('label', { class: 'check-row' }, online[m], el('span', {}, t))))),
      field('כיבוי המסך בטאבלטים בלי נגיעה', screenOff, { hint: 'גם בזמן טעינה. כיבוי המסך מחזיר למסך הכניסה עם הקוד האישי. רישומים שממתינים ממשיכים להישלח ברקע.' }),
      field('חזרה למסך הקוד בטלפון', phoneIdle, { hint: 'כל מי שמחובר באפליקציה בטלפון, גם בקוד חד־פעמי או במפתח גישה, חוזר למסך הקוד (או לדף הכניסה, בטלפון בלי רשימת קודים אישיים) אחרי הזמן הזה בלי נגיעה (מגרסה 1.7.0). לא חל על הטאבלטים ועל האתר בדפדפן.' }),
      el('label', { class: 'check-row' }, everyone, el('span', {}, 'קוד אישי לכל המשתמשים שמותרת להם כניסה באמצעות קוד אישי (לא רק לרושמים). לפני שמדליקים: לבטל את הכניסה באמצעות קוד אישי למי שלא צריך אותה, ברשימת המשתמשים.')),
      ...(waRow ? [waRow] : []), error, el('div', { class: 'form-actions' }, save));
  }).catch(err => body.replaceChildren(el('p', { class: 'field-error' }, err.message)));
  return card;
}

/**
 * The registrars one tablet holds (everyone with a registrar code): since when, last active. The code decides who is there;
 * "cancel the approval" takes every registrar off this tablet (for a tablet that left the yeshiva's hands, prefer "revoke").
 */
async function tabletRegistrarsDialog(dv) {
  const list = el('div', { style: { display: 'grid', gap: '8px' } }, el('p', { class: 'muted' }, 'טוען…'));
  const unapprove = button('ביטול האישור לרושמים', async () => {
    if (!(await confirmDialog({ title: 'ביטול האישור לרושמים', message: `כל הרושמים ייצאו מ"${dv.label}" בדיווח הבא שלו, והוא לא יקבל אותם עד שיאושר שוב. רישומים שכבר נעשו נשארים תקפים. להמשיך?`, confirmLabel: 'ביטול האישור', danger: true }))) return;
    try { const r = await api('POST', '/api/tablet/approve', { deviceId: dv.id, approved: false }); toast(`בוטל${r.removed ? ` · ${r.removed} רושמים יוצאים מהטאבלט` : ''}`); d.close(); render(['devices']); } catch (err) { toast(err.message, { kind: 'error' }); }
  }, { variant: 'quiet', size: 'sm' });
  const d = dialog({ title: `רושמים בטאבלט: ${dv.label}`, size: 'md', body: el('div', { style: { display: 'grid', gap: '12px' } },
    el('p', { style: { margin: 0 } }, 'כל מי שיש לו קוד אישי (ומותרת לו כניסה באמצעותו) מופיע בכל הטאבלטים המאושרים. כדי להוציא מישהו מהטאבלטים מוחקים את הקוד שלו או מבטלים לו את הכניסה באמצעות קוד אישי (רשימת המשתמשים ← "קוד אישי"). רישומים שכבר נעשו נשארים תקפים.'),
    dv.native_key_bound ? null : el('p', { class: 'muted', style: { margin: 0 } }, 'הטאבלט עוד לא שלח דיווח חתום (האפליקציה צריכה להתעדכן לגרסה 1.3.1 ומעלה). עד אז הוא לא מקבל רושמים.'),
    list, el('div', {}, unapprove)) });
  try {
    const { logins } = await api('GET', `/api/tablet/logins?deviceId=${encodeURIComponent(dv.id)}`);
    if (!logins.length) { list.replaceChildren(el('p', { class: 'muted', style: { margin: 0 } }, 'הטאבלט עוד לא קיבל רושמים. הוא מקבל אותם כשהוא מחובר לאינטרנט, תוך כמה דקות.')); return; }
    list.replaceChildren(...logins.map(l => el('div', { class: 'card', style: { padding: '10px 12px', display: 'grid', gap: '2px' } },
      el('strong', {}, l.name),
      el('span', { class: 'muted' }, `בטאבלט מאז ${hebrewDateTime(l.createdAt)}${l.lastSeenAt ? ` · פעיל לאחרונה ${hebrewDateTime(l.lastSeenAt)}` : ''}`))));
  } catch (err) { list.replaceChildren(el('p', { class: 'field-error' }, err.message)); }
  return d;
}

/** שחרור טאבלט נעול לזמן מוגבל: אחרי הזמן הזה הוא ננעל שוב מעצמו */
function releaseDialog(dv) {
  const minutes = select([[15, '15 דקות'], [60, 'שעה'], [240, '4 שעות'], [1440, 'יום'], [10080, 'שבוע']], { value: 60 });
  const d = dialog({ title: `שחרור "${dv.label}"`, size: 'sm',
    body: el('div', { style: { display: 'grid', gap: '12px' } },
      el('p', { style: { margin: 0 } }, 'הטאבלט ישתחרר תוך דקה, אם הוא מחובר לאינטרנט: אפשר יהיה לצאת מהאפליקציה ולפתוח הגדרות. בסוף הזמן הוא יינעל שוב מעצמו. (לחיבור לרשת Wi‑Fi לא צריך לשחרר: בטאבלט נעול יש כפתור Wi‑Fi.)'),
      field('לכמה זמן', minutes)),
    actions: [button('שחרור', async () => {
      try { await api('POST', '/api/devices/kiosk', { deviceId: dv.id, minutes: Number(minutes.value) }); d.close(); toast('הטאבלט ישתחרר בדקה הקרובה'); render(['devices']); } catch (err) { toast(err.message, { kind: 'error' }); }
    }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
}

/** התקנה בטאבלט חדש (או אחרי איפוס): סורקים את הקוד באשף ההגדרה, והטאבלט מתקין את האפליקציה כמנהלת המכשיר */
function qrDialog(android) {
  const d = dialog({ title: 'טאבלט חדש: התקנה בקוד QR', size: 'md',
    body: el('div', { style: { display: 'grid', gap: '12px' } },
      android.qr || android.apk ? el('img', { src: `/android/provision-qr.svg?t=${Date.now()}`, alt: 'קוד QR להתקנת אפליקציית הרישום בטאבלט', style: { width: '280px', maxWidth: '100%', justifySelf: 'center', background: '#fff', padding: '8px' } })
        : el('p', { class: 'notice' }, icon('alert'), 'עוד לא פורסמה גרסה של האפליקציה לשרת (ההוראות בקובץ android/README.md).'),
      el('ol', { style: { margin: 0, paddingInlineStart: '20px', display: 'grid', gap: '6px' } },
        el('li', {}, 'טאבלט חדש, או אחרי איפוס להגדרות היצרן. במסך הפתיחה הראשון מקישים 6 פעמים באותו מקום.'),
        el('li', {}, 'סורקים את הקוד. הטאבלט מבקש להתחבר ל־Wi‑Fi, מוריד את האפליקציה ומתקין אותה כמנהלת המכשיר.'),
        el('li', {}, 'בסוף ההתקנה האפליקציה נפתחת, והטאבלט נרשם לבד ומאושר לרושמים (הקוד הזה כולל קוד התקנה, תקף ליומיים). אין צורך להיכנס או לרשום את המכשיר. מאותו רגע הטאבלט נעול באפליקציה: אין שורת מצב, כפתור בית או מעבר לאפליקציות אחרות, וגם לא מצב בטוח או איפוס.'),
        el('li', {}, 'כדי שגרסאות חדשות יותקנו לבד: פעם אחת משחררים את הטאבלט ("שחרור הנעילה" כאן), ובטאבלט: הגדרות ← אבטחה ופרטיות ← אבטחת אפליקציות ← Google Play Protect ← גלגל השיניים ← מכבים את "סריקת אפליקציות באמצעות Play Protect". אחרת Play Protect שואל על כל עדכון, וטאבלט נעול לא יכול להציג את השאלה.')),
      android.release ? el('p', { class: 'muted', style: { margin: 0 } }, 'גרסה ', el('bdi', { dir: 'ltr' }, android.release.versionName ?? ''), ' · ', el('a', { href: '/android/rishum.apk', download: 'rishum.apk' }, 'קובץ ההתקנה (APK)'),
        ' · בטלפון של איש צוות מספיק להתקין את הקובץ, בלי נעילה.') : null),
    actions: [button('קוד התקנה לרישום אוטומטי', () => installCodeDialog(), { variant: 'secondary' }), button('סגירה', () => d.close(), { variant: 'quiet' })] });
}

/**
 * Round 15: the install code. The installer (adb, after making the app the device owner) gives it to the app, and on its first start
 * the tablet enrolls itself as "טאבלט רושמים N", approved for the registrars: no "רישום המכשיר" and no approval here.
 * Valid for two days, up to 20 tablets; only its hash is kept on the server.
 */
async function installCodeDialog() {
  try {
    const r = await api('POST', '/api/devices/install-code', {});
    const cmd = `adb shell am broadcast -n org.kvutza.rishum/.QaReceiver -a org.kvutza.rishum.ENROLL --es token ${r.code}`;
    const d = dialog({ title: 'קוד התקנה לטאבלטים', size: 'md', body: el('div', { style: { display: 'grid', gap: '10px' } },
      // round 16: the setup tool does all of it in one window (install, device owner, the tablet's name and this code)
      el('div', { class: 'notice notice-info', style: { margin: 0 } }, icon('download'), el('div', {},
        el('strong', {}, 'הדרך הקלה: כלי ההתקנה למחשב (Windows). '),
        'מורידים, פותחים את הקובץ המכווץ, ולוחצים פעמיים על "הכנת-טאבלט". בחלון קובעים שם לטאבלט ומדביקים את הקוד שלמטה. הכלי מתקין את האפליקציה, מגדיר אותה כמנהלת המכשיר ומעביר לטאבלט את השם ואת הקוד. ',
        el('a', { href: '/android/tablet-setup.zip', download: 'הכנת-טאבלט.zip' }, 'הורדת כלי ההתקנה'))),
      el('pre', { dir: 'ltr', style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0, padding: '10px', background: 'var(--paper-2, #f1ede3)', borderRadius: '8px', userSelect: 'all' } }, r.code),
      el('p', { class: 'muted', style: { margin: 0 } }, 'או ידנית, אחרי שהאפליקציה הותקנה כמנהלת המכשיר:'),
      el('p', { style: { margin: 0 } }, 'אחרי שהאפליקציה הותקנה בטאבלט כמנהלת המכשיר, מריצים במחשב שמחובר אליו בכבל את הפקודה הזו. הטאבלט נרשם לבד, מאושר לרושמים, ומקבל את קוד השחרור ואת הרושמים תוך דקה.'),
      el('pre', { dir: 'ltr', style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0, padding: '10px', background: 'var(--paper-2, #f1ede3)', borderRadius: '8px' } }, cmd),
      el('p', { class: 'muted', style: { margin: 0 } }, `תקף ליומיים (עד ${new Date(r.expires).toLocaleString('he-IL')}), לעד 20 טאבלטים. הקוד לא נשמר בשרת, רק טביעה שלו.`)),
    actions: [button('העתקת הקוד', async () => { try { await navigator.clipboard.writeText(r.code); toast('הקוד הועתק'); } catch { toast('לא הצלחתי להעתיק', { kind: 'error' }); } }, { variant: 'primary' }),
      button('העתקת הפקודה', async () => { try { await navigator.clipboard.writeText(cmd); toast('הפקודה הועתקה'); } catch { toast('לא הצלחתי להעתיק', { kind: 'error' }); } }, { variant: 'quiet' }), button('סגירה', () => d.close(), { variant: 'quiet' })] });
  } catch (err) { toast(err.message, { kind: 'error' }); }
}

/** קוד שחרור מקומי: בטאבלט נעול (עם אינטרנט או בלי), 5 לחיצות על מקש הורדת הקול ואז הקוד משחררים אותו ל־30 דקות */
function pinDialog(android) {
  const pin = input({ type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: 8, dir: 'ltr', style: { width: '160px' } });
  const error = el('p', { class: 'field-error', role: 'alert', hidden: true });
  const save = async value => {
    try { await api('POST', '/api/devices/kiosk-pin', { pin: value }); d.close(); toast(value ? 'הקוד נשמר. הטאבלטים יקבלו אותו בדיווח הבא שלהם.' : 'הקוד נמחק'); render(['devices']); }
    catch (err) { error.textContent = err.message; error.hidden = false; }
  };
  const d = dialog({ title: 'קוד שחרור מקומי', size: 'sm',
    body: el('div', { style: { display: 'grid', gap: '12px' } },
      el('p', { style: { margin: 0 } }, 'בטאבלט נעול, עם אינטרנט או בלי: לוחצים 5 פעמים ברצף על מקש הורדת הקול ומקלידים את הקוד. הטאבלט משתחרר ל־30 דקות, והשרת לא מקצר את השחרור הזה. "נעילה עכשיו" בטאבלט נועלת מיד. לחיבור לרשת Wi‑Fi לא צריך את הקוד: בטאבלט נעול יש כפתור Wi‑Fi.'),
      field(android.pinSet ? 'קוד חדש (6 עד 8 ספרות)' : 'הקוד (6 עד 8 ספרות)', pin), error),
    actions: [button('שמירה', () => save(pin.value), { variant: 'primary' }), android.pinSet ? button('מחיקת הקוד', () => save(null), { variant: 'quiet' }) : null,
      button('ביטול', () => d.close(), { variant: 'quiet' })].filter(Boolean) });
}

// ===== סדרים ולוח שנה =====
async function sedarim(body) {
  // round 23: the seder time rules, a card of their own under the weekly table (it saves by itself; public/screens/seder-rules.mjs),
  // loaded together with the settings, not after them
  const rulesCardLoading = sederRulesCard().catch(err => el('p', { class: 'field-error', role: 'alert' }, `כללי זמני הסדרים לא נטענו: ${err.message}`));
  const s = await api('GET', '/api/settings');
  const dis = !s.canEdit;
  const sched = new Map(s.schedules.map(r => [`${r.seder_id}|${r.weekday}`, r]));
  const rows = [];
  const list = s.sedarim.filter(x => !x.is_one_time);
  const table = el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'סדר'), el('th', { scope: 'col' }, 'קיצור'), el('th', { scope: 'col' }, 'נספר בסיכום'), el('th', { scope: 'col' }, 'איחור אוטומטי אחרי'), DAY_NAMES.map(d => el('th', { scope: 'col' }, d)))),
    el('tbody', {}, list.map(sd => {
      const short = input({ value: sd.short_name ?? '', maxlength: 6, disabled: dis, 'aria-label': `קיצור ל${sd.name}`, style: { width: '70px' } });
      const lateOptions = [...new Set([0, 5, 10, 15, 20, 25, 30, 45, 60, 90, 120, sd.late_after_minutes].filter(v => v != null && v >= 0))].sort((x, y) => x - y);
      const late = select([['', `ברירת מחדל (${s.lateAfterMinutes < 0 ? 'אף פעם' : `${s.lateAfterMinutes} דק׳`})`], ['-1', 'אף פעם'], ...lateOptions.map(v => [v, `${v} דק׳`])],
        { value: sd.late_after_minutes ?? '', disabled: dis, 'aria-label': `איחור אוטומטי ב${sd.name}`, style: { width: 'auto', minWidth: '150px' } });
      const times = DAY_NAMES.map((dn, w) => {
        const r = sched.get(`${sd.id}|${w}`);
        const a = input({ type: 'time', value: r?.starts_at ?? '', disabled: dis, 'aria-label': `${sd.name}, ${dn}, התחלה`, style: { minWidth: '96px', padding: '6px' } });
        const b = input({ type: 'time', value: r?.ends_at ?? '', disabled: dis, 'aria-label': `${sd.name}, ${dn}, סיום`, style: { minWidth: '96px', padding: '6px', marginTop: '4px' } });
        rows.push({ seder_id: sd.id, weekday: w, a, b, had: !!r });
        return el('td', {}, a, b);
      });
      // עמודה משלו בטבלאות ובסיכומים, או נספר בתוך סדר אחר (כמו נגלה מוצ״ש בתוך נגלה אחה״צ)
      const countsAs = select([['own', 'עמודה משלו'], ...list.filter(x => x.id !== sd.id && !x.summary_bucket).map(x => [x.id, `בתוך ${x.name}`])],
        { value: sd.summary_bucket ?? 'own', disabled: dis, 'aria-label': `עם איזה סדר נספר ${sd.name}`, style: { width: 'auto', minWidth: '130px' } });
      rows.push({ seder: sd, short, late, countsAs });
      return el('tr', {}, el('th', { scope: 'row' }, sd.name), el('td', {}, short), el('td', {}, countsAs), el('td', {}, late), times);
    }))));
  // round 23: next to the dates, "only in winter time" / "only in summer time" (New York); both must hold.
  // Read only (no settings.manage, e.g. a mashgiach): the date pickers are locked like the other fields (the picker opens from its
  // button), and a screen reader is not told "לחץ לשינוי"
  const locked = picker => {
    const b = dis ? picker.querySelector('button') : null;
    if (b) { b.setAttribute('disabled', ''); b.setAttribute('aria-label', String(b.getAttribute('aria-label') ?? '').replace(/\. לחץ לשינוי$/, '')); }
    return picker;
  };
  const seasonal = list.map(sd => ({ sd, from: locked(hebrewDatePicker({ label: `${sd.name}: מתאריך`, value: sd.active_from, allowEmpty: true })), until: locked(hebrewDatePicker({ label: 'עד תאריך', value: sd.active_until, allowEmpty: true })),
    season: select(Object.entries(SEDER_SEASON_WORDS), { value: sd.active_season ?? 'all', disabled: dis, 'aria-label': `${sd.name}: עונה` }) }));
  const rulesCard = await rulesCardLoading;
  body.append(...[   // null filtered out: body.append would show the word "null" (CLAUDE.md, known traps)
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'זמני הסדרים'), s.canEdit ? el('div', { class: 'card-actions' }, button('סדר חדש', () => openNewSeder(s, list), { iconName: 'plus', size: 'sm' })) : null), el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
      el('p', { class: 'muted', style: { margin: 0 } }, 'שעה ראשונה: התחלה. שעה שנייה: סיום. יום בלי שעות = אין סדר באותו יום. "איחור אוטומטי": כמה דקות אחרי תחילת הסדר לחיצה נרשמת כאיחור. "אף פעם" = לחיצה תמיד רושמת נוכח.'), table)),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'סדרים עונתיים')), el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
      el('p', { class: 'muted', style: { margin: 0 } }, 'למשל נגלה מוצ״ש: מגדירים מאיזה תאריך ועד איזה תאריך הוא פעיל, או "רק בשעון חורף" (לפי שעון ניו יורק). כששניהם נקבעו, שניהם צריכים להתקיים. ריק ו"תמיד" = כל השנה.'),
      seasonal.map(x => el('div', { class: 'form-grid' }, field(`${x.sd.name}: מתאריך`, x.from), field('עד תאריך', x.until), field('פעיל', x.season))))),
    s.canEdit ? el('div', { class: 'form-actions' }, button('שמירת סדרים', async () => {
      const schedules = rows.filter(r => r.a).flatMap(r => (r.a.value && r.b.value ? [{ seder_id: r.seder_id, weekday: r.weekday, starts_at: r.a.value, ends_at: r.b.value }] : r.had ? [{ seder_id: r.seder_id, weekday: r.weekday, remove: true }] : []));
      const sedarimBody = rows.filter(r => r.seder).map(r => {
        const se = seasonal.find(x => x.sd.id === r.seder.id);
        return { id: r.seder.id, short_name: r.short.value, late_after_minutes: r.late.value, active_from: se.from.value, active_until: se.until.value, active_season: se.season.value, is_active: r.seder.is_active,
          ...(r.countsAs.value !== (r.seder.summary_bucket ?? 'own') ? { countsAs: r.countsAs.value } : {}) };
      });
      try { await api('POST', '/api/settings/save', { schedules, sedarim: sedarimBody }); toast('הסדרים נשמרו'); render(['sedarim']); } catch (err) { toast(err.message, { kind: 'error', duration: 9000 }); }
    }, { variant: 'primary' })) : null,   // round 23 (docs/decisions.md, "מה מוצג למשתמש"): no "no permission" line, the fields are read-only
    rulesCard].filter(Boolean));
}

// ===== הגדרות רישום =====
async function registration(body) {
  const s = await api('GET', '/api/settings');
  const dis = !s.canEdit;
  const mode = select([['after_end', 'דקות אחרי סוף הסדר'], ['from_start', 'דקות מתחילת הסדר']], { value: s.registrationWindow.mode, disabled: dis });
  const minutes = input({ type: 'number', min: 0, max: 600, value: s.registrationWindow.minutes, disabled: dis });
  const lateMode = select([['after', 'אחרי מספר דקות מתחילת הסדר'], ['never', 'אף פעם: לחיצה תמיד רושמת "נוכח"']], { value: s.lateAfterMinutes < 0 ? 'never' : 'after', disabled: dis });
  const late = input({ type: 'number', min: 0, max: 600, value: s.lateAfterMinutes < 0 ? 15 : s.lateAfterMinutes, disabled: dis });
  const lateField = field('מספר הדקות', late, { hint: 'מספר הדקות נרשם אוטומטית, ואפשר לשנות בלחיצה ארוכה.' });
  const syncLate = () => { lateField.hidden = lateMode.value === 'never'; };
  lateMode.addEventListener('change', syncLate); syncLate();
  const tKind = select([['count', 'מספר נרשמים'], ['percent', 'אחוז מהקבוצה']], { value: s.defaultThreshold.kind, disabled: dis });
  const tVal = input({ type: 'number', min: 1, max: 1000, value: s.defaultThreshold.value, disabled: dis });
  // כללי חישוב האחוזים (calc-line round): one switch for an approved absence, the same for the staff and the parents
  const rules = s.attendanceRules ?? { lateAbsentAfter: null, approvalMode: 'separate' };   // the server's default (src/attendance.mjs, DEFAULT_RULES)
  const lateRule = select([['all', 'כל איחור נספר כנוכחות'], ['limit', 'איחור ארוך אינו נספר כנוכחות']], { value: rules.lateAbsentAfter == null ? 'all' : 'limit', disabled: dis });
  const lateLimit = input({ type: 'number', min: 0, max: 600, value: rules.lateAbsentAfter ?? 30, disabled: dis });
  const lateLimitField = field('איחור של יותר מ־ (דקות)', lateLimit, { hint: 'במשבצת עדיין מוצג "איחור" עם מספר הדקות; רק באחוזים הוא אינו נספר כנוכחות. הכלל חל רק על הצוות: אצל ההורים ובבוט התלמידים כל איחור הוא נוכחות.' });
  const syncRule = () => { lateLimitField.hidden = lateRule.value !== 'limit'; };
  lateRule.addEventListener('change', syncRule); syncRule();
  const approvalSwitch = el('input', { type: 'checkbox', role: 'switch', class: 'bt-switch', checked: rules.approvalMode === 'separate', disabled: dis, 'aria-label': 'היעדרות באישור אינה נספרת כנוכחות' });
  // the calculation line of each state comes from the server (src/attendance.mjs, calcLine): never copied here
  const calcPreview = el('p', { class: 'field-hint', style: { margin: 0 } });
  const syncCalc = () => { calcPreview.textContent = s.calcLines?.[approvalSwitch.checked ? 'separate' : 'excluded'] ?? ''; calcPreview.hidden = !calcPreview.textContent; };
  approvalSwitch.addEventListener('change', syncCalc); syncCalc();
  const approvalRow = el('label', { class: 'bt-row' }, el('span', { class: 'bt-row-text' }, el('span', { class: 'bt-row-label' }, 'היעדרות באישור אינה נספרת כנוכחות'),
    el('span', { class: 'bt-row-hint' }, 'כבוי: היעדרות באישור אינה נכללת בחישוב כלל. דלוק: היא נכללת בחישוב, ואינה נספרת כנוכחות.')), approvalSwitch);
  const cutoff = input({ type: 'time', value: s.dashboardDayCutoff ?? '21:30', disabled: dis });
  const DEFAULT_TERMS = 'אישור, מאשר, מאשרת, מאשרים, מסכים, מסכימה, מסכימים, רשות, מרשה, מרשים, סמארטפון, סמרטפון, מכשיר חכם, אייפון, approve, approved, approval, permission, permit, consent, allow, agree, smartphone, iphone';
  const terms = textarea({ rows: 3, maxlength: 2500, disabled: dis, value: s.approvalSearchTerms?.length ? s.approvalSearchTerms.join(', ') : DEFAULT_TERMS });
  const archiveNotices = el('input', { type: 'checkbox', checked: s.mailArchiveNotices !== false, disabled: dis });
  // חלון רישום לסדר מסוים, לקבוצה מסוימת, או לשילוב שלהם. הכלל המדויק ביותר קובע; בלי כלל חלה ההגדרה הכללית שלמעלה.
  const sederOpts = [['*', 'כל הסדרים'], ...s.sedarim.filter(x => x.is_active).sort((a, b) => a.sort_order - b.sort_order).map(x => [x.id, x.name])];
  const ruleRows = [];
  const rulesHost = el('div', { style: { display: 'grid', gap: '8px' } });
  const addRule = (r = { sederId: '*', groupId: '*', mode: s.registrationWindow.mode, minutes: s.registrationWindow.minutes }) => {
    const row = { seder: select(sederOpts, { value: r.sederId, disabled: dis, 'aria-label': 'סדר' }),
      mode: select([['after_end', 'דקות אחרי סוף הסדר'], ['from_start', 'דקות מתחילת הסדר']], { value: r.mode, disabled: dis, 'aria-label': 'נסגר' }),
      minutes: input({ type: 'number', min: 0, max: 600, value: r.minutes, disabled: dis, 'aria-label': 'דקות', style: { maxWidth: '90px' } }) };
    row.node = el('div', { class: 'toolbar window-rule' }, row.seder, row.mode, row.minutes,
      dis ? null : button('', () => { ruleRows.splice(ruleRows.indexOf(row), 1); row.node.remove(); }, { iconName: 'trash', variant: 'quiet', ariaLabel: 'הסרת הכלל', size: 'sm' }));
    ruleRows.push(row); rulesHost.append(row.node);
  };
  // כאן רק כללים לכל הקבוצות. כלל לקבוצה מסוימת נקבע ברושמים ← הגדרות לקבוצות, ונשמר כמו שהוא
  const groupRules = (s.registrationWindowRules ?? []).filter(r => r.groupId && r.groupId !== '*');
  for (const r of s.registrationWindowRules ?? []) if (!r.groupId || r.groupId === '*') addRule(r);
  body.append(
    el('div', { class: 'notice' }, icon('info'), el('div', {}, el('strong', {}, 'כאן ההגדרות לכל המערכת. '),
      'הגדרות לקבוצה מסוימת (חובת הצהרה וסף ההצהרה, מתי איחור לכל סדר, חלון הרישום של הקבוצה, מתי סדר נחשב שהתקיים) נקבעות במקום אחד: ',
      el('a', { href: '/registrars?tab=groups' }, 'רושמים ← הגדרות לקבוצות'), '. נוסח ההצהרה ושמות הרושמים: ', el('a', { href: '/registrars?tab=settings' }, 'רושמים ← הגדרות ההצהרה'), '.')),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'חלון הרישום לרושמים')), el('div', { class: 'card-body form-grid' },
      field('הרישום נסגר', mode), field('מספר דקות', minutes, { hint: 'למשל 10 דקות אחרי הסוף, או 60 דקות מההתחלה' }),
      el('div', { style: { gridColumn: '1 / -1', display: 'grid', gap: '8px' } }, el('span', { class: 'field-label' }, 'חלון אחר לסדר מסוים (לכל הקבוצות)'),
        el('p', { class: 'field-hint', style: { margin: 0 } }, groupRules.length ? `בלי כלל חל החלון הכללי שלמעלה. יש עוד ${groupRules.length} כללים לקבוצות מסוימות, ברושמים ← הגדרות לקבוצות.` : 'בלי כלל חל החלון הכללי שלמעלה. חלון לקבוצה מסוימת: ברושמים ← הגדרות לקבוצות.'),
        rulesHost, dis ? null : button('הוספת כלל', () => addRule(), { size: 'sm', iconName: 'plus', variant: 'secondary' })))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'איחור אוטומטי')), el('div', { class: 'card-body form-grid' },
      field('מתי לחיצה נרשמת כאיחור', lateMode, { hint: 'ברירת מחדל לכל הסדרים. אפשר לקבוע לכל סדר בנפרד בלשונית "סדרים ולוח שנה". גם ב"אף פעם" אפשר לרשום איחור ידנית בלחיצה ארוכה.' }), lateField)),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'סף "התקיים רישום"')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('p', { class: 'muted', style: { margin: 0 } }, 'סדר שבו נרשמו פחות נוכחים מהסף, באותה קבוצה, מוצג כ"לא התקיים רישום" ולא נספר באחוזים.'),
      el('div', { class: 'form-grid' }, field('ברירת מחדל', tKind), field('ערך', tVal)),
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'סף אחר לקבוצה מסוימת: ', el('a', { href: '/registrars?tab=groups' }, 'רושמים ← הגדרות לקבוצות'), '.'))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'כללי חישוב האחוזים')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('p', { class: 'muted', style: { margin: 0 } }, 'הכללים חלים בכל מקום שמוצג אחוז נוכחות: כאן, באזור האישי של ההורים, בסיכומים, בגיליון ובבוט. שינוי מחשב מחדש את כל האחוזים מיד, גם לאחור. מתחת לכל אחוז מופיעה שורת החישוב.'),
      approvalRow,
      el('div', { style: { display: 'grid', gap: '4px' } }, el('span', { class: 'field-label' }, 'שורת החישוב (כך היא מופיעה באזור האישי ובסיכומים להורים)'), calcPreview),
      el('div', { class: 'form-grid' }, field('איחור', lateRule), lateLimitField))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'לוח הבקרה')), el('div', { class: 'card-body form-grid' },
      field('משעה זו מוצג "מי לא נכח היום"', cutoff, { hint: 'לפני השעה הזו לוח הבקרה מציג את מי שלא נכח באף סדר אתמול, וממנה והלאה את היום.' }))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'מייל')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      field('מילות החיפוש של "חיפוש אישור הורים במייל"', terms, { hint: 'מופרדות בפסיקים. שרשור שמכיל אחת מהן (גם בגוף ההודעות) עולה לראש הרשימה, והמילה מודגשת.' }),
      el('label', { class: 'check' }, archiveNotices, 'התראות המייל של איבנט על סמס נכנס עוברות לארכיון ומסומנות כנקראו (ההודעות עצמן מופיעות במסך "הודעות")'))),
    s.canEdit ? el('div', { class: 'form-actions' }, button('שמירת הגדרות', async () => {
      try {
        await api('POST', '/api/settings/save', { registrationWindow: { mode: mode.value, minutes: Number(minutes.value) },
          registrationWindowRules: [...ruleRows.map(r => ({ sederId: r.seder.value, groupId: '*', mode: r.mode.value, minutes: Number(r.minutes.value) })), ...groupRules], lateAfterMinutes: lateMode.value === 'never' ? -1 : Number(late.value),
          attendanceRules: { lateAbsentAfter: lateRule.value === 'limit' ? Number(lateLimit.value) : null, approvalMode: approvalSwitch.checked ? 'separate' : 'excluded' }, dashboardDayCutoff: cutoff.value || '21:30',
          approvalSearchTerms: terms.value.split(/[,\n]+/).map(t => t.trim()).filter(Boolean), mailArchiveNotices: archiveNotices.checked,
          defaultThreshold: { kind: tKind.value, value: Number(tVal.value) } });
        toast('ההגדרות נשמרו');
      } catch (err) { toast(err.message, { kind: 'error' }); }
    }, { variant: 'primary' })) : el('p', { class: 'muted' }, 'אין לך הרשאה לשנות הגדרות.'));
}

/** סדר חדש: שם, קיצור, מקום, ימים ושעות, ועם איזה סדר הוא נספר (או עמודה משלו בטבלת הנוכחות, בייצוא ובגיליון) */
function openNewSeder(settings, list) {
  const name = input({ maxlength: 60, placeholder: 'למשל: שיעור ערב' });
  const short = input({ maxlength: 6, placeholder: 'ש״ע', style: { width: '90px' } });
  const after = select(list.map(x => [x.id, `אחרי ${x.name}`]), { value: list.at(-1)?.id ?? '' });
  const countsAs = select([['own', 'עמודה משלו (בטבלאות, בסיכום השבועי והחודשי ובייצוא)'], ...list.filter(x => !x.summary_bucket).map(x => [x.id, `נספר בתוך ${x.name}`])], { value: 'own' });
  const inOverall = el('input', { type: 'checkbox', checked: true });
  const days = DAY_NAMES.map((dn, w) => {
    const on = el('input', { type: 'checkbox', checked: w < 5, 'aria-label': `סדר ב${dn}` });
    const a = input({ type: 'time', value: '20:00', 'aria-label': `${dn}, התחלה`, style: { width: '110px' } });
    const b = input({ type: 'time', value: '21:00', 'aria-label': `${dn}, סיום`, style: { width: '110px' } });
    return { w, on, a, b, row: el('div', { class: 'inline-row', style: { gap: '8px', alignItems: 'center' } }, el('label', { class: 'check', style: { minWidth: '80px', margin: 0 } }, on, dn), a, el('span', {}, 'עד'), b) };
  });
  const from = hebrewDatePicker({ label: 'פעיל מתאריך', allowEmpty: true, value: null });
  const until = hebrewDatePicker({ label: 'עד תאריך', allowEmpty: true, value: null });
  const season = select(Object.entries(SEDER_SEASON_WORDS), { value: 'all' });   // round 23: only in winter / summer time
  const d = dialog({ title: 'סדר חדש', size: 'lg', body: el('div', { style: { display: 'grid', gap: '12px' } },
    el('div', { class: 'form-grid' }, field('שם הסדר', name, { required: true }), field('קיצור (לכותרת הטבלה)', short)),
    el('div', { class: 'form-grid' }, field('מקום בסדר היום', after), field('בסיכומים', countsAs)),
    el('label', { class: 'check' }, inOverall, 'נכלל באחוז הנוכחות הכללי'),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'ימים ושעות'), days.map(x => x.row)),
    el('div', { class: 'form-grid' }, field('פעיל מתאריך (לא חובה)', from), field('עד תאריך (לא חובה)', until), field('פעיל (לפי שעון ניו יורק)', season)),
    el('p', { class: 'muted', style: { margin: 0 } }, 'הסדר יופיע מיד במסך הרישום, בטבלת הנוכחות, באישורים (רק בימים שבהם הוא מתקיים), בייצוא ובגיליון החי.')),
    actions: [button('הוספה', async () => {
      const schedule = days.filter(x => x.on.checked && x.a.value && x.b.value).map(x => ({ weekday: x.w, starts_at: x.a.value, ends_at: x.b.value }));
      try {
        await api('POST', '/api/settings/save', { newSeder: { name: name.value, short_name: short.value, after: after.value, countsAs: countsAs.value, countsInOverall: inOverall.checked, schedule, active_from: from.value, active_until: until.value, active_season: season.value } });
        d.close(); toast('הסדר נוסף'); render(['sedarim']);
      } catch (err) { toast(err.message, { kind: 'error' }); }
    }, { variant: 'primary', iconName: 'plus' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
}
