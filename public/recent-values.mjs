// ערכים אחרונים לכל שדה (מקום, סיבה, הערה, תיאור סינון): כשנכנסים לשדה מוצעים הערכים שהמשתמש כתב לאחרונה,
// ובהקלדה רק אלה שמתאימים. נשמר בהעדפות של המשתמש (עובר איתו בין מכשירים). כשההשלמה החכמה כבויה: שדה רגיל.
import { el, loadPref, savePref, nextId } from './ui.mjs';
import { ctx } from './ctx.mjs';

const MAX = 8;
const prefKey = key => `recent:${key}`;
const on = () => ctx.feature?.('smart_autocomplete') !== false;

export const recentValues = key => (Array.isArray(loadPref(prefKey(key), [])) ? loadPref(prefKey(key), []) : []).filter(v => typeof v === 'string');

/** שומר ערך שנשלח בהצלחה, בראש הרשימה של השדה */
export function rememberRecent(key, value) {
  const v = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!v || v.length > 300 || !on()) return;
  savePref(prefKey(key), [v, ...recentValues(key).filter(x => x !== v)].slice(0, MAX));
}

/**
 * מחזיר עטיפה לשדה (input או textarea) עם רשימת הצעות מתחתיו. את העטיפה מעבירים ל־field(); השדה עצמו נשאר אותו אלמנט.
 * @param {HTMLInputElement|HTMLTextAreaElement} control
 * @param {string} key
 */
export function withRecent(control, key) {
  if (!on()) return control;
  const listId = nextId('rv');
  const list = el('ul', { class: 'recent-list', id: listId, role: 'listbox', hidden: true, 'aria-label': 'ערכים אחרונים' });
  const wrap = el('div', { class: 'recent-wrap' }, control, list);
  control.setAttribute('aria-controls', listId);
  control.setAttribute('aria-autocomplete', 'list');
  control.setAttribute('autocomplete', 'off');
  // field() קובע מזהה ותיאור: הם הולכים לשדה עצמו, כדי שהתווית תתמקד בו
  Object.defineProperty(wrap, 'id', { get: () => control.id, set: v => { control.id = v; } });
  wrap.setAttribute = (orig => function (name, v) { if (name.startsWith('aria-')) control.setAttribute(name, v); else orig.call(wrap, name, v); })(wrap.setAttribute);
  wrap.toggleAttribute = (orig => function (name, force) { return name.startsWith('aria-') ? control.toggleAttribute(name, force) : orig.call(wrap, name, force); })(wrap.toggleAttribute);
  let items = [], pos = -1;
  const close = () => { list.hidden = true; pos = -1; control.setAttribute('aria-expanded', 'false'); };
  const pick = v => { control.value = v; control.dispatchEvent(new Event('input', { bubbles: true })); control.dispatchEvent(new Event('change', { bubbles: true })); close(); control.focus(); };
  const draw = () => {
    const q = control.value.trim();
    items = recentValues(key).filter(v => v !== q && (!q || v.includes(q))).slice(0, 6);
    if (!items.length) { close(); return; }
    pos = Math.min(pos, items.length - 1);
    list.replaceChildren(...items.map((v, i) => el('li', { role: 'option', class: `recent-item${i === pos ? ' on' : ''}`, 'aria-selected': String(i === pos), title: v,
      // pointerdown ולא click: אחרת השדה מאבד מיקוד והרשימה נסגרת לפני הבחירה
      onpointerdown: e => { e.preventDefault(); pick(v); } }, v)));
    list.hidden = false;
    control.setAttribute('aria-expanded', 'true');
  };
  control.addEventListener('focus', draw);
  control.addEventListener('input', draw);
  control.addEventListener('blur', () => setTimeout(close, 120));
  control.addEventListener('keydown', e => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); pos = (pos + 1) % items.length; draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); pos = (pos - 1 + items.length) % items.length; draw(); }
    else if (e.key === 'Enter' && pos >= 0 && control.tagName !== 'TEXTAREA') { e.preventDefault(); pick(items[pos]); }
    else if (e.key === 'Enter' && pos >= 0 && control.tagName === 'TEXTAREA' && !e.shiftKey) { e.preventDefault(); pick(items[pos]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }      // רק סוגר את הרשימה, לא את החלונית
  });
  return wrap;
}
