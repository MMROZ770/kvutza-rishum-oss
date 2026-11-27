// מסך האישור לחיבור של עוזר AI חיצוני (Claude, ChatGPT) לחשבון במערכת.
// התוכנה החיצונית שולחת את המשתמש לכאן (‎/oauth/authorize). רק אחרי שהמשתמש, שמחובר למערכת, מאשר כאן במפורש,
// התוכנה מקבלת גישה: בשמו, ועם ההרשאות שלו בלבד. אפשר לנתק בכל רגע מ"ניהול ← חיבורים".
import { el, api, icon, button, emptyState } from '../ui.mjs';
import { ctx } from '../ctx.mjs';

export async function render(segments) {
  ctx.setTitle('חיבור עוזר AI');
  const q = new URLSearchParams(location.search);
  const params = Object.fromEntries(['client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'resource', 'scope', 'response_type'].map(k => [k, q.get(k)]));
  const problem = text => ctx.main.replaceChildren(el('div', { class: 'page', style: { maxWidth: '620px' } }, el('div', { class: 'card' }, emptyState('alert', 'אי אפשר להשלים את החיבור', text))));
  if (segments[0] !== 'authorize' || !params.client_id || !params.redirect_uri) return problem('הקישור שהגעת ממנו לא תקין. נסה להתחיל את החיבור מחדש מתוך Claude או ChatGPT.');
  if (params.response_type && params.response_type !== 'code') return problem('סוג החיבור שהתבקש לא נתמך.');
  let info;
  try { info = await api('GET', `/api/oauth/request?client_id=${encodeURIComponent(params.client_id)}&redirect_uri=${encodeURIComponent(params.redirect_uri)}`); }
  catch (err) { return problem(err.message); }
  if (!info.allowed) return problem('לחשבון שלך אין הרשאה לחבר עוזרי AI חיצוניים. מנהל המערכת יכול להוסיף את ההרשאה בניהול ← משתמשים.');

  const error = el('p', { class: 'field-error', role: 'alert' });
  const back = extra => { const u = new URL(params.redirect_uri); for (const [k, v] of Object.entries(extra)) if (v != null) u.searchParams.set(k, v); location.href = u.toString(); };
  const list = items => el('ul', { class: 'connect-list' }, items.map(t => el('li', {}, t)));
  ctx.main.replaceChildren(el('div', { class: 'page', style: { maxWidth: '680px' } },
    el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'חיבור עוזר AI למערכת'),
      el('p', { class: 'page-sub' }, `${info.clientName} מבקש להתחבר למערכת הרישום בשם ${info.user}`))),
    el('div', { class: 'card' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '14px' } },
      el('p', { class: 'notice notice-info', style: { margin: 0 } }, icon('shield'),
        el('span', {}, `אחרי האישור, ${info.clientName} יוכל לפעול במערכת בשמך, עם ההרשאות של החשבון שלך בלבד. כל פעולה נרשמת ביומן על שמך. בסיום תוחזר אל `, el('strong', { dir: 'ltr' }, info.redirectHost), '.')),
      el('div', { class: 'grid-2' },
        el('div', {}, el('h2', { class: 'connect-h' }, `קריאה (${info.read.length})`), list(info.read)),
        el('div', {}, el('h2', { class: 'connect-h' }, `פעולות שמשנות נתונים או שולחות הודעות (${info.write.length})`), info.write.length ? list(info.write) : el('p', { class: 'muted' }, 'אין'))),
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'בהגדרות החיבור ב־Claude או ב־ChatGPT אפשר לקבוע לכל פעולה: תמיד מותר, דורש אישור בכל פעם, או חסום. מומלץ להשאיר את פעולות הכתיבה על "דורש אישור". המידע כולל פרטים אישיים של תלמידים והורים, והוא נשלח לשירות החיצוני כשהעוזר קורא אותו.'),
      error,
      el('div', { class: 'form-actions' },
        button('אישור החיבור', async () => {
          error.textContent = '';
          try { const r = await api('POST', '/api/oauth/approve', params); location.href = r.redirect; }
          catch (err) { error.textContent = err.message; }
        }, { variant: 'primary', size: 'lg', iconName: 'check' }),
        button('ביטול', () => back({ error: 'access_denied', state: params.state }), { variant: 'quiet' })))),
    el('p', { class: 'muted' }, 'אפשר לנתק את החיבור בכל רגע: ניהול והגדרות ← חיבורים ו־AI.')));
}
