// הקוד האישי (סבב 16; עד אז "קוד רושם", סבב 11): 4 עד 12 ספרות. מי שמותרת לו כניסה באמצעות קוד אישי ויש לו קוד מופיע בכל
// הטאבלטים המנוהלים של הישיבה, ונכנס בהם בבחירת השם והקוד, גם בלי אינטרנט. באתר עצמו לא נכנסים בקוד הזה.
// הסעיף מופיע ב"החשבון שלי" (לעצמו), ברשימת המשתמשים ובחלון "חיבורים ואבטחה" של משתמש (למי שמנהל אותו).
import { el, api, button, input, toast, hebrewDateTime, confirmDialog } from './ui.mjs';

const CODE_MAX = 12;

/** user: { id, name } of whose code; self: the signed-in user's own section */
export function tabletCodeSection({ user, self = false }) {
  const status = el('p', { class: 'muted', style: { margin: 0 } }, 'טוען…');
  const code = input({ type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: CODE_MAX, dir: 'ltr', style: { width: '160px' }, 'aria-label': 'קוד אישי חדש', placeholder: 'קוד חדש' });
  // round 12: changing or deleting his own code needs the current one (someone who finds a tablet open cannot take over his name)
  const current = input({ type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: CODE_MAX, dir: 'ltr', style: { width: '160px' }, 'aria-label': 'הקוד הנוכחי', placeholder: 'הקוד הנוכחי', hidden: true });
  const withCurrent = body => (self && !current.hidden ? { ...body, current: current.value.trim() } : body);
  const error = el('p', { class: 'field-error', role: 'alert', hidden: true });
  const show = message => { error.textContent = message; error.hidden = !message; };
  // round 16: "אפשר כניסה באמצעות קוד אישי": offline sign-in on the managed tablets, and the name listed on their code screen
  const allowed = el('input', { type: 'checkbox' });
  const allowRow = el('label', { class: 'check-row', hidden: true }, allowed,
    el('span', {}, 'אפשר כניסה באמצעות קוד אישי (כניסה בלי רשת בטאבלטים של הישיבה, והשם מוצג במסך הכניסה שלהם)'));
  allowed.addEventListener('change', async () => {
    show('');
    try {
      await api('POST', '/api/personal-code/allowed', { id: user.id, allowed: allowed.checked });
      toast(allowed.checked ? 'הכניסה באמצעות קוד אישי מותרת.' : 'הכניסה באמצעות קוד אישי בוטלה. הוא ייצא מהטאבלטים בדיווח הבא שלהם.');
      await load();
    } catch (err) { allowed.checked = !allowed.checked; show(err.message); }
  });
  const remove = button('מחיקת הקוד', async () => {
    const msg = self ? 'לא תופיע יותר בטאבלטים, ותצא מהם בדיווח הבא שלהם.' : `${user.name} לא יופיע יותר בטאבלטים, ויצא מהם בדיווח הבא שלהם.`;
    if (!(await confirmDialog({ title: 'מחיקת הקוד האישי', message: msg, confirmLabel: 'מחיקה', danger: true }))) return;
    try { await api('POST', '/api/tablet-code', withCurrent({ id: user.id, code: null })); current.value = ''; toast('הקוד נמחק'); await load(); } catch (err) { show(err.message); }
  }, { variant: 'quiet', size: 'sm' });
  const save = button('שמירה', async () => {
    show('');
    try {
      await api('POST', '/api/tablet-code', withCurrent({ id: user.id, code: code.value.trim() }));
      code.value = ''; current.value = '';
      toast(self ? 'הקוד נשמר. הוא עובד בכל הטאבלטים תוך דקות.' : 'הקוד נשמר. הוא עובד בכל הטאבלטים תוך דקות. מסרו אותו למשתמש.');
      await load();
    } catch (err) { show(err.message); }
  }, { variant: 'secondary', size: 'sm' });
  code.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save.click(); } });
  const controls = el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginTop: '6px' } }, current, code, save, remove);
  async function load() {
    try {
      const r = await api('GET', `/api/tablet-code?id=${encodeURIComponent(user.id)}`);
      allowRow.hidden = !(r.all && r.canAllow);
      allowed.checked = r.allowed !== false;
      current.hidden = !(self && r.set);
      const may = r.eligible !== false;
      controls.hidden = !may && !r.set;
      status.textContent = !may ? (r.all ? 'הכניסה באמצעות קוד אישי לא מותרת למשתמש הזה.' : 'הכניסה באמצעות קוד אישי עדיין לא הופעלה לכל התפקידים (ניהול והגדרות ← טאבלטים). בינתיים היא פתוחה לרושמים.')
        : r.set ? `מוגדר (מאז ${hebrewDateTime(r.at)}). ${self ? 'כדי להחליף או למחוק: הקוד הנוכחי, ואז החדש. שכחת? מנהל יקבע לך קוד חדש.' : 'אפשר לקבוע קוד חדש או למחוק.'}`
          : (self ? 'לא מוגדר: עדיין אינך מופיע בטאבלטים.' : 'לא מוגדר: הוא לא מופיע בטאבלטים.');
      remove.hidden = !r.set;
    } catch (err) { status.textContent = ''; show(err.message); }
  }
  load();
  return el('section', { class: 'sec-block' },
    el('h3', {}, 'קוד אישי לטאבלטים'),
    el('p', { class: 'field-hint', style: { margin: '0 0 6px' } }, '4 עד 12 ספרות (לא קוד פשוט כמו 1234). בכל טאבלט של הישיבה בוחרים את השם ומקלידים את הקוד, גם בלי אינטרנט. באתר עצמו נכנסים בקוד חד־פעמי או במפתח גישה, לא בקוד הזה.',
      self ? '' : ' "ניתוק מכל המכשירים" מחליף את החיבורים שלו בטאבלטים בחדשים; כדי להוציא אותו מהטאבלטים מוחקים את הקוד או מבטלים את הכניסה באמצעות קוד אישי.'),
    allowRow, status, controls, error);
}
