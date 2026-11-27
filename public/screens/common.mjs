// עזר משותף למסכים: טעינה עם שלד, שגיאה עם "נסה שוב", והגנה ממסך ישן שמסיים להיטען אחרי שעברו למסך אחר.
// המסך מוצג מיד מהנתונים השמורים (ראה load ב־ui.mjs). כשמגיעים מהשרת נתונים שונים, המסך מתעדכן:
// בשקט אם המשתמש עוד לא נגע בו, ואחרת מוצג כפתור קטן "יש נתונים מעודכנים", כדי לא להזיז את המסך מתחת לידיים.
import { el, skeleton, errorState, pageHeader, beginScreenLoads } from '../ui.mjs';
import { ctx } from '../ctx.mjs';

let noteTouch = null;
for (const type of ['pointerdown', 'keydown', 'input']) document.addEventListener(type, e => { if (ctx.main?.contains(e.target)) noteTouch?.(); }, { capture: true, passive: true });

export async function screen(title, build, { subtitle, placeholder } = {}) {
  ctx.setTitle(title);
  const alive = ctx.begin();
  let shown = false;
  let pending = false;
  let lastTouch = 0;
  let applyTimer = null;
  noteTouch = () => { lastTouch = Date.now(); };

  // Inner scroll positions (tables, panes) survive the redraw, so fresh data never moves the screen under the user's hands.
  const scrollKey = node => `${node.tagName}.${node.className}`;
  const snapshotScroll = () => {
    const seen = new Map();
    const out = [];
    for (const node of ctx.main.querySelectorAll('*')) {
      const key = scrollKey(node);
      const index = seen.get(key) ?? 0;
      seen.set(key, index + 1);
      if (node.scrollTop || node.scrollLeft) out.push({ key, index, top: node.scrollTop, left: node.scrollLeft });
    }
    return out;
  };
  const restoreScroll = saved => {
    if (!saved.length) return;
    const seen = new Map();
    const want = new Map(saved.map(x => [`${x.key}#${x.index}`, x]));
    for (const node of ctx.main.querySelectorAll('*')) {
      const key = scrollKey(node);
      const index = seen.get(key) ?? 0;
      seen.set(key, index + 1);
      const hit = want.get(`${key}#${index}`);
      if (hit) { node.scrollTop = hit.top; node.scrollLeft = hit.left; }
    }
  };

  // The same screen drawn again (after a save, a cancel, "more rows"): the user stays exactly where they were.
  const samePlace = ctx.screenPath === location.pathname && ctx.main?.childElementCount > 0;
  const keepY = samePlace ? scrollY : null;
  const keepInner = samePlace ? snapshotScroll() : [];
  ctx.screenPath = location.pathname;

  const redraw = async () => {
    if (!alive()) return;
    const y = scrollY;
    const inner = snapshotScroll();
    ctx.refreshing = true;                       // screens that open a dialog from the address must not open it again
    try {
      const node = await build(alive);
      if (alive() && node) {
        ctx.main.replaceChildren(node);
        scrollTo(0, y);
        restoreScroll(inner);
        requestAnimationFrame(() => restoreScroll(inner));
      }
    } catch (error) { console.error(error); } finally { ctx.refreshing = false; }
  };
  // Fresh data appears by itself. It only waits while the user is in the middle of something:
  // an open dialog, text being typed, or a touch in the last second and a half.
  const busy = () => {
    if (document.querySelector('dialog[open]')) return true;
    const active = document.activeElement;
    if (active && ctx.main.contains(active)) {
      if (active.isContentEditable) return true;
      if (active.matches('textarea, input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit])') && active.value) return true;
    }
    return Date.now() - lastTouch < 1500;
  };
  const applyWhenFree = () => {
    clearTimeout(applyTimer);
    if (!alive()) return;
    if (busy()) { applyTimer = setTimeout(applyWhenFree, 700); return; }
    redraw();
  };
  beginScreenLoads(() => {
    if (!alive()) return;
    if (!shown) { pending = true; return; }
    if (ctx.feature && !ctx.feature('auto_refresh')) return;      // כבוי: המסך מתעדכן במעבר בין מסכים
    applyWhenFree();
  });
  ctx.softReload = redraw;

  // שלד טעינה רק אם הנתונים לא מגיעים מיד (כשיש עותק שמור המסך מוצג בלי הבהוב)
  const waiting = setTimeout(() => {
    if (alive() && !shown && !samePlace) ctx.main.replaceChildren(placeholder?.() ?? el('div', { class: 'page' }, pageHeader(title, { subtitle }), el('div', { class: 'card' }, skeleton(7))));
  }, placeholder ? 40 : 120);
  try {
    const node = await build(alive);
    clearTimeout(waiting);
    if (alive() && node) {
      ctx.main.replaceChildren(node);
      shown = true;
      if (samePlace) { scrollTo(0, keepY); restoreScroll(keepInner); requestAnimationFrame(() => { scrollTo(0, keepY); restoreScroll(keepInner); }); }
      if (pending) { pending = false; redraw(); }
    }
  } catch (error) {
    clearTimeout(waiting);
    console.error(error);
    if (alive()) ctx.main.replaceChildren(el('div', { class: 'page' }, pageHeader(title), el('div', { class: 'card' }, errorState(error, () => screen(title, build, { subtitle })))));
  }
}
