// הצהרת הרושם בסיום הרישום: נוסח ההצהרה, שם הרושם (בחירה מרשימה או הקלדה) וחתימה באצבע.
// בלי חיבור ההצהרה נשמרת במכשיר ונשלחת לבד כשהחיבור חוזר.
import { el, api, icon, button, toast, dialog, hebrewDate } from './ui.mjs';
import { ctx } from './ctx.mjs';
import { allQueued } from './offline.mjs';

const PENDING = 'rishum:pendingDeclarations';
const readPending = () => { try { return JSON.parse(localStorage.getItem(PENDING) ?? '[]'); } catch { return []; } };
const writePending = list => { try { localStorage.setItem(PENDING, JSON.stringify(list.slice(-20))); } catch { /* אין מקום: ההצהרה תידרש שוב */ } };

/** הצהרות שנחתמו במכשיר ועוד לא הגיעו לשרת */
export const pendingDeclarations = () => readPending();

/** round 23: does this device still hold marks of the signed-in user for the seder that the server may not have yet */
async function marksOnTheWay(slot) {
  try {
    return (await allQueued()).some(e => e.userId === ctx.me?.id && e.sederId === slot.sederId && e.date === slot.date && (e.state === 'pending' || e.state === 'sent'));
  } catch { return false; }
}

/** שליחת ההצהרות שממתינות. מחזיר כמה נשלחו. */
export async function flushDeclarations() {
  let list = readPending();
  let sent = 0;
  for (const item of [...list]) {
    try {
      // round 23: a declaration waiting on the device is always "signed on the device" (also one saved by an older version without
      // the flag), so the server keeps it even when its marks arrive after it
      await api('POST', '/api/declaration', { ...item, queued: true });
      sent += 1;
      list = list.filter(x => x.clientKey !== item.clientKey);
      writePending(list);
    } catch (err) {
      // נדחתה (למשל הסדר ישן מדי): לא מנסים שוב. תקלת רשת: מנסים בפעם הבאה.
      if (err.status && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 408 && err.status !== 429) { list = list.filter(x => x.clientKey !== item.clientKey); writePending(list); }
      else break;
    }
  }
  return sent;
}

/** שדה חתימה: משרבטים באצבע, בעט או בעכבר */
export function signaturePad() {
  const canvas = el('canvas', { class: 'sign-pad', width: 900, height: 300, role: 'img', 'aria-label': 'שדה חתימה. חתום כאן באצבע.' });
  const g = canvas.getContext('2d');
  let drawing = false;
  let strokes = 0;
  let last = null;
  const point = e => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * (canvas.width / r.width), y: (e.clientY - r.top) * (canvas.height / r.height) }; };
  const reset = () => { g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height); strokes = 0; canvas.dispatchEvent(new Event('change')); };
  g.lineWidth = 4; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#1b2a44';
  reset();
  canvas.addEventListener('pointerdown', e => { e.preventDefault(); canvas.setPointerCapture(e.pointerId); drawing = true; last = point(e); g.beginPath(); g.arc(last.x, last.y, 2, 0, Math.PI * 2); g.fillStyle = '#1b2a44'; g.fill(); });
  canvas.addEventListener('pointermove', e => {
    if (!drawing) return;
    e.preventDefault();
    const p = point(e);
    g.beginPath(); g.moveTo(last.x, last.y); g.lineTo(p.x, p.y); g.stroke();
    strokes += Math.hypot(p.x - last.x, p.y - last.y);
    last = p;
  });
  const stop = () => { if (drawing) { drawing = false; canvas.dispatchEvent(new Event('change')); } };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
  return {
    node: canvas,
    clear: reset,
    /** חתימה של ממש, לא נקודה בודדת */
    isEmpty: () => strokes < 120,
    /** תמונה קטנה (450 על 150), כדי שהחתימה תישמר בכמה קילובייט */
    toDataUrl: () => { const small = document.createElement('canvas'); small.width = 450; small.height = 150; small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height); return small.toDataURL('image/png'); },
  };
}

/**
 * חלונית ההצהרה.
 * @param {{ slot: {sederId: string, date: string, name: string}, config: {mode: string, text: string, names: string[], threshold: number|null}, marked: number, lastName?: string, onSigned?: (d: object) => void }} options
 */
export function openDeclaration({ slot, config, marked, lastName = '', onSigned, groups = [], defaultGroup = null }) {
  const pad = signaturePad();
  // על איזו קבוצת רישום ההצהרה (ברירת המחדל: הקבוצה שרשם בה). טאבלט אחד יכול לשמש רושמים של כמה קבוצות, וכל אחד מצהיר על שלו.
  let groupId = groups.some(g => g.id === defaultGroup) ? defaultGroup : groups[0]?.id ?? null;
  const groupChips = el('div', { class: 'chips', role: 'group', 'aria-label': 'קבוצת הרישום' });
  const drawGroups = () => groupChips.replaceChildren(...groups.map(g => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(g.id === groupId),
    title: g.threshold ? `נרשמו ${g.marked} מתוך סף של ${g.threshold}` : `נרשמו ${g.marked}`,
    onclick: () => { groupId = g.id; error.textContent = ''; drawGroups(); } }, `${g.name} (${g.marked})`)));
  // round 13: by default the name is the account's own name and cannot be changed (every registrar has his own account and code)
  const locked = config.nameEditable !== true;
  const name = el('input', { class: 'input', type: 'text', maxlength: 60, autocomplete: 'off', placeholder: 'בחר מהרשימה או הקלד', 'aria-label': 'שם הרושם', value: locked ? (ctx.me?.name ?? lastName) : lastName, readOnly: locked });
  const error = el('p', { class: 'field-error', role: 'alert' });
  // הערה (לא חובה): מה שהמשגיח צריך לדעת על הסדר הזה
  const note = el('textarea', { class: 'input', rows: 2, maxlength: 400, placeholder: 'למשל: עזרת נשים בקינגסטון הייתה סגורה', 'aria-label': 'הערה לסדר (לא חובה)' });
  const names = el('div', { class: 'chips sign-names', role: 'group', 'aria-label': 'שמות לבחירה' });
  const drawNames = () => {
    const q = name.value.trim();
    const all = locked ? [] : config.names ?? [];
    const list = all.includes(q) ? all : all.filter(n => !q || n.includes(q));      // a chosen name keeps the whole list visible, so it is easy to switch
    names.replaceChildren(...list.slice(0, 24).map(n => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(n === name.value.trim()), onclick: () => { name.value = n; error.textContent = ''; drawNames(); } }, n)));
  };
  name.addEventListener('input', () => { error.textContent = ''; drawNames(); });
  drawNames();
  drawGroups();
  const body = el('div', { class: 'sign-form' },
    el('p', { class: 'muted', style: { margin: 0 } }, `${slot.name} · ${hebrewDate(slot.date, { weekday: true })} · נרשמו ${marked} תלמידים`),
    el('blockquote', { class: 'sign-statement' }, config.text),
    groups.length ? el('div', { class: 'sign-field' }, el('span', { class: 'field-label' }, 'רשמתי בקבוצה'), groupChips) : null,
    el('div', { class: 'sign-field' }, el('label', { class: 'field-label' }, 'שם הרושם'), name, names),
    el('div', { class: 'sign-field' }, el('div', { class: 'sign-head' }, el('span', { class: 'field-label' }, 'חתימה'),
      el('button', { type: 'button', class: 'link-btn', onclick: () => pad.clear() }, 'ניקוי החתימה')), pad.node,
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'חותמים באצבע בתוך המסגרת. אפשר להמשיך לרשום גם אחרי השמירה.')),
    el('div', { class: 'sign-field' }, el('label', { class: 'field-label' }, 'הערה (לא חובה)'), note),
    error);
  const d = dialog({ title: 'סיימתי לרשום', size: 'lg', body, actions: [
    button('שמירה', async () => {
      const registrar = name.value.replace(/\s+/g, ' ').trim();
      if (registrar.length < 2) { error.textContent = 'צריך לבחור או להקליד את שם הרושם.'; name.focus(); return; }
      if (pad.isEmpty()) { error.textContent = 'חסרה חתימה. חתום באצבע בתוך המסגרת.'; return; }
      const g = groups.find(x => x.id === groupId);
      if (g?.threshold && g.marked < g.threshold) { error.textContent = `ב${g.name} נרשמו עד עכשיו ${g.marked}. אפשר להצהיר אחרי שנרשמו לפחות ${g.threshold}.`; return; }
      const payload = { sederId: slot.sederId, date: slot.date, registrar, signature: pad.toDataUrl(), clientKey: crypto.randomUUID(), groupId, note: note.value.replace(/\s+/g, ' ').trim() || null };
      try {
        // round 23: marks of his still on their way to the server: the server keeps the declaration and counts it once they arrive
        await api('POST', '/api/declaration', (await marksOnTheWay(slot)) ? { ...payload, queued: true } : payload);
        d.close(); toast('ההצהרה נשמרה. תודה!');
        onSigned?.({ ...payload, signedAt: new Date().toISOString(), saved: true });
      } catch (err) {
        if (err.status && err.status < 500 && err.status !== 408) { error.textContent = err.message; return; }
        // בלי חיבור: נשמר במכשיר ונשלח כשהחיבור חוזר (queued: the server keeps it even if this device's marks arrive after it)
        writePending([...readPending(), { ...payload, queued: true }]);
        d.close(); toast('אין חיבור כרגע. ההצהרה נשמרה במכשיר ותישלח לבד כשהחיבור יחזור.', { duration: 9000 });
        onSigned?.({ ...payload, signedAt: new Date().toISOString(), saved: false });
      }
    }, { variant: 'primary', iconName: 'check', busyLabel: 'שומר…' }),
    button('חזרה לרישום', () => d.close(), { variant: 'quiet' })] });
  return d;
}

/** כפתור "סיימתי לרשום" לסרגל העליון של מסך הרישום. מחזיר את הכפתור ופונקציה שמעדכנת את מצבו. */
export function doneButton({ onClick }) {
  const label = el('span', { class: 'btn-label' }, 'סיימתי לרשום');
  const b = el('button', { type: 'button', class: 'btn btn-primary btn-sm done-btn', onclick: () => onClick() }, icon('check'), label);
  // own: the user marked in this seder (round 23). Without marks of his own the button waits, with no reason given.
  return { node: b, set({ signedBy, canSign, threshold, marked, own = true }) {
    b.classList.toggle('done', !!signedBy);
    b.disabled = !canSign && !signedBy;
    label.textContent = signedBy ? `הוצהר: ${signedBy}` : 'סיימתי לרשום';
    b.title = signedBy ? 'ההצהרה נשמרה. לחיצה נוספת: הצהרה של רושם נוסף.' : canSign || !own ? 'בסיום הרישום: הצהרה וחתימה' : `אפשר להצהיר אחרי שנרשמו לפחות ${threshold} תלמידים (עד עכשיו ${marked})`;
  } };
}
