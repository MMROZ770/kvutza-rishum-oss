// Round 22: the Google Play reviewer account, in the users screen (ניהול והגדרות ← משתמשים והרשאות), for the admin only.
// On / off, which user is the account (a dedicated user with the role "read-only"), its test group, its username, and its password
// (16 characters and more). The server keeps only a hash of the password, and the password is set here only: no AI tool sets it.
// Turning the account off ends all its sessions. See src/play-reviewer.mjs and src/play-reviewer-routes.mjs.
import { el, api, icon, button, field, input, select, toast, confirmDialog, hebrewDateTime } from '../ui.mjs';

export function reviewerPanel() {
  const body = el('div', { style: { display: 'grid', gap: '12px' } }, el('p', { class: 'muted', style: { margin: 0 } }, 'טוען…'));
  const card = el('section', { class: 'card app-update reviewer-panel', 'aria-labelledby': 'reviewer-panel-title' },
    el('div', { class: 'app-update-head' }, el('div', {},
      el('h3', { id: 'reviewer-panel-title', style: { margin: 0 } }, 'חשבון הבודקים של Google Play'),
      el('p', { class: 'muted', style: { margin: '2px 0 0' } }, 'חשבון אחד לבודקים של Google, כדי שיוכלו לבדוק את האפליקציה. הוא נכנס בשם משתמש וסיסמה דרך הקישור "',
        el('bdi', {}, 'כניסת בודקים · Reviewer sign-in'), '" במסך הכניסה, ורואה רק את קבוצת הבדיקה, בקריאה בלבד: בלי שינוי של שום נתון, בלי הערות, בלי הודעות, בלי AI ובלי ניהול. מדליקים לפני ששולחים גרסה לבדיקה, ומכבים כשהבדיקה של Google מסתיימת.'))),
    body);

  const draw = async () => {
    let r;
    try { r = await api('GET', '/api/play-reviewer'); } catch (err) { body.replaceChildren(el('p', { class: 'field-error' }, err.message)); return; }
    const error = el('p', { class: 'field-error', role: 'alert', hidden: true });
    const fail = err => { error.textContent = err.message; error.hidden = false; };
    const user = select([['', r.candidates.length ? 'בחירת משתמש…' : 'אין משתמשים בתפקיד "קריאה בלבד"'], ...r.candidates.map(u => [u.id, u.username ? `${u.name} (${u.username})` : u.name])], { value: r.userId ?? '' });
    if (r.userId && !r.candidates.some(u => u.id === r.userId)) user.append(el('option', { value: r.userId, selected: true }, `${r.userName ?? r.userId} (לא זמין)`));
    const group = select([['', 'בחירת קבוצה…'], ...r.groups.map(g => [g.id, `${g.name} (${g.students} תלמידים)`])], { value: r.groupId ?? '' });
    const username = input({ type: 'text', dir: 'ltr', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', value: r.username ?? '', maxlength: 40 });
    const pw = input({ type: 'password', dir: 'ltr', autocomplete: 'new-password', minlength: r.minPassword });
    const pw2 = input({ type: 'password', dir: 'ltr', autocomplete: 'new-password', minlength: r.minPassword });

    const save = button('שמירה', async () => {
      error.hidden = true;
      try {
        const out = await api('POST', '/api/play-reviewer', { userId: user.value || null, groupId: group.value || null, ...(username.value.trim() ? { username: username.value.trim() } : {}) });
        toast(out.sessionsEnded ? `נשמר. ${out.sessionsEnded} חיבורים הסתיימו.` : 'נשמר');
        draw();
      } catch (err) { fail(err); }
    }, { variant: 'secondary', size: 'sm' });

    const setPassword = button('קביעת סיסמה', async () => {
      error.hidden = true;
      if ([...pw.value].length < r.minPassword) { fail(new Error(`הסיסמה צריכה לכלול לפחות ${r.minPassword} תווים`)); return; }
      if (pw.value !== pw2.value) { fail(new Error('שתי הסיסמאות לא זהות')); return; }
      try {
        const out = await api('POST', '/api/play-reviewer/password', { password: pw.value });
        pw.value = ''; pw2.value = '';
        toast(out.sessionsEnded ? `הסיסמה נקבעה. ${out.sessionsEnded} חיבורים של החשבון הסתיימו.` : 'הסיסמה נקבעה');
        draw();
      } catch (err) { fail(err); }
    }, { variant: 'secondary', size: 'sm', iconName: 'key' });

    const toggle = r.enabled
      ? button('כיבוי', async () => {
        if (!(await confirmDialog({ title: 'כיבוי חשבון הבודקים', message: `הבודקים של Google לא יוכלו להיכנס, וכל החיבורים של החשבון יסתיימו עכשיו${r.activeSessions ? ` (${r.activeSessions} פעילים)` : ''}. אפשר להדליק שוב בכל עת.`, confirmLabel: 'כיבוי', danger: true }))) return;
        try { const out = await api('POST', '/api/play-reviewer', { enabled: false }); toast(out.sessionsEnded ? `כובה. ${out.sessionsEnded} חיבורים הסתיימו.` : 'כובה'); draw(); } catch (err) { fail(err); }
      }, { variant: 'secondary', size: 'sm', iconName: 'x' })
      : button('הדלקה', async () => {
        error.hidden = true;
        try { await api('POST', '/api/play-reviewer', { enabled: true }); toast('הודלק. הקישור "כניסת בודקים" מופיע במסך הכניסה.'); draw(); } catch (err) { fail(err); }
      }, { variant: 'primary', size: 'sm', iconName: 'check' });

    body.replaceChildren(
      el('div', { class: 'reviewer-state', role: 'status' },
        r.enabled ? el('span', { class: 'pill pill-present' }, 'דלוק') : el('span', { class: 'pill pill-none' }, 'כבוי'),
        el('span', { class: 'muted' }, r.passwordSet ? `סיסמה נקבעה: ${hebrewDateTime(r.passwordAt)}` : 'עוד לא נקבעה סיסמה'),
        el('span', { class: 'muted' }, r.lastLogin ? `כניסה אחרונה: ${hebrewDateTime(r.lastLogin)}` : 'עוד לא נכנס'),
        r.activeSessions ? el('span', { class: 'tag' }, `${r.activeSessions} ${r.activeSessions === 1 ? 'חיבור פעיל' : 'חיבורים פעילים'}`) : null,
        toggle),
      el('div', { class: 'reviewer-grid' },
        field('המשתמש של החשבון', user, { hint: 'משתמש ייעודי בתפקיד "קריאה בלבד", לא חשבון של איש צוות. אם אין: "משתמש חדש" ברשימה למעלה.' }),
        field('קבוצת הבדיקה', group, { hint: 'החשבון רואה רק את התלמידים בקבוצה הזו. רק קבוצה עם תלמידי בדיקה.' }),
        field('שם משתמש לכניסה', username, { hint: 'באנגלית, בלי @. את שם המשתמש כותבים ב־Play Console.' })),
      el('div', { class: 'form-actions' }, save),
      el('div', { class: 'reviewer-grid' },
        field(`סיסמה חדשה (לפחות ${r.minPassword} תווים)`, pw, { hint: 'את הסיסמה מקלידים רק כאן, ומדביקים ב־Play Console. היא לא מוצגת שוב, ולא נקבעת דרך העוזר או חיבורי AI.' }),
        field('שוב, לאימות', pw2)),
      el('div', { class: 'form-actions' }, setPassword),
      error,
      el('p', { class: 'notice', style: { margin: 0 } }, icon('info'), 'החלפת המשתמש מכבה את החשבון ומבטלת את הסיסמה שנקבעה לו. המשתמש הקודם חוזר להרשאות שנשמרו לו, ומומלץ להשבית אותו.'));
  };
  draw();
  return card;
}
