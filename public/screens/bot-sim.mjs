// מסך הבוט ← סימולטור: לכתוב לבוט בשם תלמיד, איש צוות או כל מספר, ולראות מה היה קורה: הערוץ, מה נעשה ולמה, והתשובה.
// עובר את אותו מסלול בדיוק כמו הודעה אמיתית, בלי לשלוח כלום. פעולה בשם איש צוות אחר מוצגת ולא נשמרת;
// פעולה של איש צוות מוצגת עם ### ולא נשמרת, ותשובה בקוד מוצגת ולא מבוצעת (גם בשמך). ?as=student|staff|phone · ?id=
import { el, api, load, icon, button, input, select, toast } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { setParams, param } from '../nav.mjs';
import { outcomePill } from './bot.mjs';
import { nameMatches } from '../names.mjs';

const SUGGEST = {
  student: ['שלום', 'מה הנוכחות שלי?', 'כמה פעמים הייתי השבוע בחסידות בוקר?', 'באילו סדרים לא נרשמה לי נוכחות השבוע?', 'יש לי אישור למחר?', 'תן לי אישור לנוח עכשיו, אני חולה', 'מה הנוכחות של החבר שלי?', 'תמליץ לי על סרט'],
  staff: ['מי לא נכח היום בחסידות בוקר?', 'מה אחוז הנוכחות של הקבוצה שלי השבוע?', 'מה ממתין', 'מתי מתחיל נגלה אחה"צ?'],
  phone: ['מה הנוכחות שלי?', 'שלום'],
};
const SENT = { 'would-send': 'היה נשלח עכשיו', held: 'היה נשלח בסוף שעות השקט / בצאת השבת', draft: 'טיוטה: לא היה נשלח (הערוץ בבדיקה והמספר אינו מספר בדיקה)' };

export default async function simulatorTab(state) {
  const access = await load('/api/bot/access');
  let as = ['student', 'staff', 'phone'].includes(param('as')) ? param('as') : 'student';
  let id = param('id') ?? '';
  let history = [];
  const chat = el('div', { class: 'bt-chat', 'aria-live': 'polite', 'aria-label': 'השיחה' });
  const who = el('div', { class: 'bt-sim-who' });
  const chips = el('div', { class: 'chips bt-suggest' });
  const box = input({ placeholder: 'כתוב הודעה לבוט…', 'aria-label': 'ההודעה', dir: 'auto', enterkeyhint: 'send' });
  const phoneIn = input({ type: 'tel', dir: 'ltr', placeholder: '+1 929 555 0100', 'aria-label': 'מספר השולח', value: param('phone') ?? '' });

  const students = access.students.filter(s => s.phoneRaw);
  const staff = state.data.staffUsers;
  const studentSearch = input({ type: 'search', placeholder: 'חיפוש תלמיד', 'aria-label': 'חיפוש תלמיד' });
  const studentPick = select([], { 'aria-label': 'תלמיד', size: 1 });
  const fillStudents = () => {
    const q = studentSearch.value.trim();
    const list = students.filter(s => !q || nameMatches(s.name, q)).slice(0, 200);
    studentPick.replaceChildren(...list.map(s => el('option', { value: s.id, selected: s.id === id }, `${s.name}${s.allowed ? '' : s.state === 'blocked' ? ' (חסום)' : ' (בלי גישה)'}`)));
    if (!list.some(s => s.id === id) && list[0]) { id = list[0].id; studentPick.value = id; }
    drawWho();
  };
  studentSearch.addEventListener('input', fillStudents);
  studentPick.addEventListener('change', () => { id = studentPick.value; setParams({ id }); reset(); });
  const staffPick = select(staff.map(u => [u.id, `${u.name}${u.id === ctx.me.id ? ' (אני)' : ''}${u.enabled ? '' : ' (כבוי בבוט)'}`]), { 'aria-label': 'איש צוות', value: staff.some(u => u.id === id) ? id : (staff.find(u => u.id === ctx.me.id) ?? staff[0])?.id ?? '' });
  staffPick.addEventListener('change', () => { id = staffPick.value; setParams({ id }); reset(); });
  phoneIn.addEventListener('change', () => { setParams({ phone: phoneIn.value.trim() || null }); reset(); });

  const pickers = el('div', { class: 'bt-sim-pick' });
  const drawWho = () => {
    if (as === 'student') {
      const s = students.find(x => x.id === id);
      who.replaceChildren(s ? el('span', {}, el('strong', {}, s.name), ` · ${s.group}`, ' · ', el('span', { class: 'ltr', dir: 'ltr' }, s.phone), ' ', s.allowed ? el('span', { class: 'pill pill-present' }, 'יש גישה') : el('span', { class: 'pill pill-none' }, s.state === 'blocked' ? 'חסום' : 'בלי גישה: לא יקבל תשובה')) : el('span', { class: 'muted' }, 'אין תלמידים עם מספר טלפון'));
    } else if (as === 'staff') {
      const u = staff.find(x => x.id === staffPick.value);
      who.replaceChildren(u ? el('span', {}, el('strong', {}, u.name), ' · ', el('span', { class: 'ltr', dir: 'ltr' }, u.phone), el('span', { class: 'muted' }, ' · פעולה מוצגת עם ### ולא נשמרת; קוד לא מבוצע')) : el('span', { class: 'muted' }, 'אין אנשי צוות עם מספר טלפון'));
    } else who.replaceChildren(el('span', { class: 'muted' }, 'כל מספר: למשל מספר שאינו במערכת, או של הורה.'));
  };
  const drawPickers = () => {
    pickers.replaceChildren(...(as === 'student' ? [studentSearch, studentPick] : as === 'staff' ? [staffPick] : [phoneIn]));
    chips.replaceChildren(...SUGGEST[as].map(t => el('button', { type: 'button', class: 'chip chip-sm', onclick: () => send(t) }, t)));
    if (as === 'student') fillStudents(); else drawWho();
  };
  const asSeg = el('div', { class: 'segmented bt-seg', role: 'group', 'aria-label': 'בשם מי' }, [['student', 'תלמיד'], ['staff', 'איש צוות'], ['phone', 'מספר אחר']].map(([k, label]) => {
    const b = el('button', { type: 'button', 'aria-pressed': String(as === k) }, label);
    b.addEventListener('click', () => { as = k; id = ''; setParams({ as: k, id: null }); for (const x of b.parentNode.children) x.setAttribute('aria-pressed', String(x === b)); reset(); drawPickers(); });
    return b;
  }));
  const reset = () => { history = []; chat.replaceChildren(el('p', { class: 'bt-chat-empty muted' }, 'שיחה חדשה. ההודעות לא נשלחות לאף אחד.')); drawWho(); };

  async function send(text) {
    const t = String(text ?? box.value).trim();
    if (!t) return;
    box.value = '';
    chat.querySelector('.bt-chat-empty')?.remove();
    chat.append(el('div', { class: 'bt-msg bt-msg-me' }, el('p', { class: 'bt-bubble bt-bubble-me', dir: 'auto' }, t)));
    const typing = el('div', { class: 'bt-msg bt-msg-bot' }, el('p', { class: 'bt-bubble bt-bubble-bot bt-typing', 'aria-label': 'הבוט כותב' }, el('span'), el('span'), el('span')));
    chat.append(typing);
    chat.scrollTop = chat.scrollHeight;
    const body = { text: t, history, ...(as === 'student' ? { studentId: id } : as === 'staff' ? { userId: staffPick.value } : { phone: phoneIn.value }) };
    try {
      const r = await api('POST', '/api/bot/simulate', body);
      typing.remove();
      history.push({ q: t, a: r.reply });
      const meta = el('div', { class: 'bt-msg-meta' }, outcomePill(r.outcome, r.outcomeLabel), el('span', {}, r.channelLabel), r.reason && r.outcome !== 'decided' ? el('span', { class: 'muted' }, `סיבה: ${r.reason}`) : null,
        r.reply && r.sent ? el('span', { class: 'muted' }, SENT[r.sent] ?? r.sent) : null, r.cost ? el('span', { class: 'muted' }, `$${r.cost.toFixed(4)}`) : null, el('span', { class: 'muted' }, `${(r.ms / 1000).toFixed(1)} שנ׳`));
      chat.append(el('div', { class: 'bt-msg bt-msg-bot' }, r.reply ? el('p', { class: 'bt-bubble bt-bubble-bot', dir: 'auto' }, r.reply) : el('p', { class: 'bt-bubble bt-bubble-silent' }, '(אין תשובה)'), meta));
    } catch (e) {
      typing.remove();
      chat.append(el('div', { class: 'bt-msg bt-msg-bot' }, el('p', { class: 'bt-bubble bt-bubble-error', role: 'alert' }, e.message)));
    }
    chat.scrollTop = chat.scrollHeight;
  }
  box.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  const sendBtn = button('שליחה', () => send(), { variant: 'primary', iconName: 'send', busyLabel: 'שולח…' });

  const node = el('div', { class: 'bt-sim' },
    el('section', { class: 'card bt-sim-side' }, el('div', { class: 'card-body bt-stack-sm' },
      el('h2', { class: 'bt-h' }, 'בשם מי לכתוב'), asSeg, pickers, who,
      el('p', { class: 'field-hint' }, 'אותו מסלול בדיוק כמו הודעה אמיתית (גישה, שעות שקט, נושאים, הנחיות), בלי לשלוח כלום, בלי לשמור פעולות ובלי לספור במגבלות. פעולה של איש צוות מוצגת עם ###.'),
      el('h2', { class: 'bt-h' }, 'הודעות לדוגמה'), chips,
      button('שיחה חדשה', () => reset(), { variant: 'quiet', iconName: 'refresh', size: 'sm' }))),
    el('section', { class: 'bt-phone', 'aria-label': 'הטלפון' }, el('div', { class: 'bt-phone-top' }, icon('chat', { size: 18 }), el('span', {}, 'הבוט של הישיבה')),
      chat, el('div', { class: 'bt-compose' }, box, sendBtn)));
  drawPickers();
  reset();
  void toast;
  return node;
}
