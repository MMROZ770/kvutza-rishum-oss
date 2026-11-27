// סבב 10, תוספות לאישורים:
// - תבניות: שורת קיצורים בראש חלונית האישור. לחיצה אחת ממלאת סיבה, סדרים, משך והערה; הדרך המפורטת נשארת כמו שהיא.
// - "צור אישור" מתוך שיחת סמס, וואטסאפ או מייל: השולח מזוהה, וה־AI ממלא את התאריכים, הסדרים והסיבה. האישור נשמר רק בלחיצה על "שמירה".
import { el, api, load, icon, button, field, input, select, dialog, toast, confirmDialog, REASONS, hebrewDate, addDays } from './ui.mjs';
import { ctx } from './ctx.mjs';

const dayDiff = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
export const templatesOn = () => ctx.can('approvals.create') && ctx.feature('approval_templates');

/** תיאור קצר של תבנית, למשל "רפואי · יום אחד · חסידות בוקר עד נגלה בוקר" */
export function templateText(t, sedarim = []) {
  const name = id => sedarim.find(s => s.id === id)?.name;
  const span = t.startSeder || t.endSeder ? `${name(t.startSeder) ?? 'מתחילת היום'} עד ${name(t.endSeder) ?? 'סוף היום'}` : 'כל היום';
  return [(t.reasons ?? []).map(r => REASONS[r] ?? r).join(' · ') || 'בלי סיבה', t.days === 1 ? 'יום אחד' : `${t.days} ימים`, t.startOffset ? `מתחיל אחרי ${t.startOffset === 1 ? 'יום' : `${t.startOffset} ימים`}` : null, span].filter(Boolean).join(' · ');
}

/**
 * שורת התבניות. apply(t) ממלא את החלונית; current() מחזיר את מה שבחלונית עכשיו (לשמירה כתבנית).
 * @returns {HTMLElement & { usedId: () => number|null }}
 */
export function templateBar({ apply, current, sedarim }) {
  const host = el('div', { class: 'tpl-bar', role: 'group', 'aria-label': 'תבניות אישור' });
  let list = [], canShare = false, chosen = null;
  const draw = () => {
    host.replaceChildren(...[el('span', { class: 'tpl-bar-label' }, icon('list', { size: 15 }), 'תבניות:'),
      ...list.map(t => el('button', { type: 'button', class: 'chip chip-sm tpl-chip', 'aria-pressed': String(chosen === t.id), title: templateText(t, sedarim),
        onclick: () => { chosen = t.id; apply(t); draw(); } }, t.shared ? icon('users', { size: 13 }) : null, t.name)),
      el('button', { type: 'button', class: 'chip chip-sm tpl-add', title: 'שמירת מה שבחלונית עכשיו כתבנית, לפעם הבאה', onclick: () => saveDialog() }, icon('plus', { size: 13 }), list.length ? 'תבנית' : 'שמירה כתבנית'),
      list.some(t => t.canEdit) ? el('button', { type: 'button', class: 'icon-btn tpl-manage', 'aria-label': 'ניהול התבניות', title: 'ניהול התבניות', onclick: () => manage() }, icon('settings', { size: 16 })) : null].filter(Boolean));
  };
  const refresh = async fresh => {
    try { const r = fresh ? await api('GET', '/api/approval-templates') : await load('/api/approval-templates', { onFresh: v => { list = v.templates; canShare = v.canShare; draw(); } }); list = r.templates; canShare = r.canShare; }
    catch { list = []; }
    draw();
  };

  function saveDialog(edit = null) {
    const cur = edit ?? current();
    const name = input({ maxlength: 60, value: edit?.name ?? cur.suggestedName ?? '', placeholder: 'למשל: רופא בבוקר' });
    const days = input({ type: 'number', min: 1, max: 60, inputmode: 'numeric', value: String(cur.days ?? 1) });
    const offset = select([[0, 'מהתאריך שנבחר'], [1, 'יום אחרי'], [2, 'יומיים אחרי'], [7, 'שבוע אחרי']], { value: String([0, 1, 2, 7].includes(cur.startOffset) ? cur.startOffset : 0) });
    const note = input({ maxlength: 300, value: cur.note ?? '' });
    const shared = el('input', { type: 'checkbox', checked: !!edit?.shared });
    const err = el('p', { class: 'field-error', role: 'alert' });
    const d = dialog({ title: edit ? 'עריכת תבנית' : 'שמירה כתבנית', size: 'sm', body: el('div', { style: { display: 'grid', gap: '10px' } },
      el('p', { class: 'muted', style: { margin: 0 } }, `${(cur.reasons ?? []).map(r => REASONS[r]).join(' · ') || 'בלי סיבה'}${cur.startSeder ? ` · ${sedarim.find(s => s.id === cur.startSeder)?.name ?? ''} עד ${sedarim.find(s => s.id === cur.endSeder)?.name ?? ''}` : ''}`),
      field('שם (על הכפתור)', name), el('div', { class: 'form-grid' }, field('כמה ימים', days), field('מתחיל', offset)), field('הערה (לצוות בלבד)', note),
      canShare ? el('label', { class: 'check' }, shared, 'משותפת לכל הצוות') : null, err),
    actions: [button('שמירה', async () => {
      if (!name.value.trim()) { err.textContent = 'צריך שם לתבנית'; name.focus(); return; }
      try {
        await api('POST', '/api/approval-templates/save', { id: edit?.id, name: name.value, reasons: cur.reasons ?? [], startSeder: cur.startSeder ?? null, endSeder: cur.endSeder ?? null,
          days: Number(days.value) || 1, startOffset: Number(offset.value) || 0, note: note.value, shared: shared.checked });
        d.close(); toast(edit ? 'התבנית עודכנה' : 'התבנית נשמרה. היא תופיע כאן בפעם הבאה.'); refresh(true);
      } catch (e) { err.textContent = e.message; }
    }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }

  function manage() {
    const body = el('ul', { class: 'tpl-manage-list' });
    const drawList = () => body.replaceChildren(...list.map(t => el('li', { class: 'tpl-manage-item' },
      el('div', {}, el('strong', {}, t.name), t.shared ? el('span', { class: 'tag' }, 'משותפת') : null, el('div', { class: 'muted' }, templateText(t, sedarim))),
      t.canEdit ? el('span', { class: 'row-actions' },
        button('עריכה', () => { d.close(); saveDialog(t); }, { variant: 'quiet', size: 'sm', iconName: 'edit' }),
        button('מחיקה', async () => {
          if (!(await confirmDialog({ title: 'מחיקת תבנית', message: `התבנית "${t.name}" תימחק${t.shared ? ' לכל הצוות' : ''}. אישורים שכבר נשמרו לא משתנים.`, confirmLabel: 'מחיקה', danger: true }))) return;
          try { await api('POST', '/api/approval-templates/delete', { id: t.id }); list = list.filter(x => x.id !== t.id); drawList(); draw(); toast('התבנית נמחקה'); } catch (e) { toast(e.message, { kind: 'error' }); }
        }, { variant: 'quiet', size: 'sm', iconName: 'trash' })) : null)));
    drawList();
    const d = dialog({ title: 'תבניות אישור', size: 'md', body: el('div', { style: { display: 'grid', gap: '10px' } },
      el('p', { class: 'muted', style: { margin: 0 } }, 'הנפוצות מופיעות ראשונות. תבנית משותפת רואים כל אנשי הצוות.'), body), actions: [button('סגירה', () => d.close(), { variant: 'primary' })] });
  }

  refresh(false);
  host.usedId = () => chosen;
  return host;
}

/** הערכים של תבנית, לפי התאריך שממנו החלונית נפתחה */
export function templateRange(t, base) {
  const from = addDays(base, t.startOffset ?? 0);
  return { from, to: addDays(from, Math.max(1, t.days ?? 1) - 1) };
}
/** מה שבחלונית, כתבנית: משך והתחלה יחסית לתאריך שממנו נפתחה */
export function asTemplate({ reasons, from, to, base, startSeder, endSeder, note }) {
  return { reasons, startSeder, endSeder, note, days: Math.min(60, Math.max(1, dayDiff(from, to) + 1)), startOffset: Math.min(30, Math.max(0, dayDiff(base, from))),
    suggestedName: (reasons ?? []).map(r => REASONS[r]).join(' · ') };
}

// ===== אישור מתוך הודעה =====
export const fromMessageOn = () => ctx.can('approvals.create') && ctx.feature('approval_from_message');

/**
 * כפתור "צור אישור". message() מחזיר { text, phone?, email?, at?, studentIds?, channel, from? } של ההודעה האחרונה שהתקבלה.
 */
export function createApprovalButton(message, { size = 'sm', variant = 'quiet' } = {}) {
  if (!fromMessageOn()) return null;
  return button('צור אישור', async () => {
    const m = message();
    if (!m?.text?.trim()) { toast('אין הודעה נכנסת שאפשר להבין ממנה אישור', { kind: 'error' }); return; }
    try { await openFromMessage(m); } catch (e) { toast(e.message, { kind: 'error', duration: 9000 }); }
  }, { size, variant, iconName: 'file', busyLabel: 'קורא את ההודעה…', title: 'אישור היעדרות לפי ההודעה: התלמיד, התאריכים, הסדרים והסיבה ממולאים, ואתה בודק ושומר' });
}

export async function openFromMessage(m) {
  const r = await api('POST', '/api/approvals/from-message', { text: m.text, phone: m.phone, email: m.email, at: m.at, studentIds: m.studentIds ?? [], channel: m.channel });
  const a = r.approval;
  const { openApprovalForm } = await import('./screens/approvals.mjs');
  const notice = r.aiUnavailable ? 'ה־AI לא זמין כרגע: מולאו רק התלמיד וברירות המחדל. בדוק את התאריכים והסיבה.'
    : !r.studentIds.length ? 'השולח לא זוהה במערכת: בחר את התלמיד. שאר הפרטים מולאו מההודעה; בדוק אותם לפני השמירה.'
      : r.unclear ? 'לא בטוח שההודעה מבקשת אישור. מולאה ההצעה הסבירה ביותר; בדוק לפני השמירה.'
        : r.studentIds.length > 1 ? 'ההודעה מהורים של כמה תלמידים: הסר את מי שהאישור לא עבורו. שאר הפרטים מולאו מההודעה.'
          : 'מולא מתוך ההודעה. בדוק את הפרטים ולחץ "שמירת אישור".';
  return openApprovalForm({ preselected: r.studentIds, start: { date: a.startsOn, sederId: a.startSeder }, end: { date: a.endsOn, sederId: a.endSeder },
    prefill: { reasons: a.reasons, noteParents: a.noteParents }, notice, source: { text: m.text, from: m.from ?? null }, onSaved: m.onSaved });
}

export { hebrewDate };
