// חומר לימוד לכל סדר (סבב 11): תצוגה ועריכה. משמש את עורך החברותות (public/chavruta-ui.mjs), את מסך החברותות ואת כרטיס התלמיד.
// כל רשומה: שם אחיד, פירוט רשות, ושל מי: אישי / עם החברותא לשניהם / עם החברותא רק אצלו. כל שינוי נשמר מיד.
import { el, api, icon, button, input, select, toast } from './ui.mjs';
import { studyOf, entryText, SOURCE_LABEL } from './study-core.mjs';

let seq = 0;
const nameIn = (data, id) => data.people?.find(p => p.id === id)?.name ?? '';

/** הסבר קצר על רשומה: משותפת לזוג, אישית עם החברותא, או אישית (ומאיפה הגיעה, אם לא מהצוות) */
export function studyTitle(data, { item, shared, partnerId }) {
  const who = partnerId ? nameIn(data, partnerId) : '';
  const base = shared ? `משותף עם ${who}` : partnerId ? `עם ${who}, רק אצלו` : 'אישי';
  return `${base}${item.source && item.source !== 'staff' ? ` · ${SOURCE_LABEL[item.source] ?? item.source}` : ''}`;
}

const chip = (data, e) => el('span', { class: `st-chip${e.shared ? ' st-shared' : ''}`, title: studyTitle(data, e) }, icon('list', { size: 14 }), el('span', {}, entryText(e.item)));

/** חומר הלימוד של תלמיד בסדר, לתצוגה (תא בטבלה, שורה בכרטיס) */
export const studyChips = (data, studentId, sederId) => studyOf(data, studentId, sederId).map(e => chip(data, e));

/**
 * עריכת חומר הלימוד של תלמיד בסדר. partners: [{ pair, partner }] (partnersOf).
 * השמות הנפוצים מוצעים בהקלדה (datalist); השרת שומר את הכתיב הקיים כשיש כבר שם זהה בכתיב אחר.
 * after(): אחרי כל שינוי (טוען מחדש ומצייר). fail(error): הצגת שגיאה בתוך העורך.
 */
export function studySection({ data, studentId, sederId, partners, fail, after }) {
  const entries = studyOf(data, studentId, sederId);
  const listId = `stm${++seq}`;
  const datalist = el('datalist', { id: listId }, (data.materials ?? []).map(m => el('option', { value: m.name })));
  const ownerOptions = () => [['own', 'אישי (בלי חברותא)'],
    ...partners.flatMap(({ pair, partner }) => [[`pair:${pair.id}`, `לשניהם: עם ${partner.name}`], [`with:${pair.id}`, `רק אצלו: עם ${partner.name}`]])];
  const ownerOf = item => (!item.chavrutaId || !partners.some(x => x.pair.id === item.chavrutaId) ? 'own' : item.studentId ? `with:${item.chavrutaId}` : `pair:${item.chavrutaId}`);
  const bodyFor = owner => (owner === 'own' ? { chavrutaId: null, onlyForStudent: false } : { chavrutaId: Number(owner.split(':')[1]), onlyForStudent: owner.startsWith('with:') });
  const save = async (payload, message) => {
    try { const r = await api('POST', '/api/study/save', { sederId, studentId, ...payload }); toast(message(r)); await after(); }
    catch (err) { fail(err); }
  };
  const enterBlurs = box => box.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); box.blur(); } });

  const rows = entries.map(e => {
    const { item } = e;
    if (!data.canEdit) return el('li', { class: 'st-row st-row-ro' }, chip(data, e));
    const mat = input({ value: item.material, maxlength: 80, list: listId, autocomplete: 'off', 'aria-label': 'חומר לימוד', class: 'input st-material' });
    const det = input({ value: item.detail ?? '', maxlength: 160, placeholder: 'פירוט (רשות)', 'aria-label': `פירוט: ${item.material}`, class: 'input st-detail' });
    const own = select(ownerOptions(), { value: ownerOf(item), 'aria-label': `של מי: ${item.material}`, class: 'input st-owner' });
    const commit = () => {
      const m = mat.value.trim();
      if (!m) { mat.value = item.material; return; }
      if (m === item.material && (det.value.trim() || null) === (item.detail ?? null) && own.value === ownerOf(item)) return;
      save({ id: item.id, material: m, detail: det.value, ...bodyFor(own.value) }, () => (e.shared && own.value === ownerOf(item) ? 'נשמר, גם אצל החברותא' : 'נשמר'));
    };
    mat.addEventListener('change', commit); det.addEventListener('change', commit); own.addEventListener('change', commit);
    enterBlurs(mat); enterBlurs(det);
    return el('li', { class: `st-row${e.shared ? ' st-shared' : ''}` }, mat, det, own,
      button('', async () => {
        try { await api('POST', '/api/study/remove', { id: item.id }); toast(e.shared ? 'החומר הוסר, גם אצל החברותא' : 'החומר הוסר'); await after(); }
        catch (err) { fail(err); }
      }, { variant: 'quiet', size: 'sm', iconName: 'x', ariaLabel: `הסרת ${item.material}`, title: e.shared ? 'הסרה, גם אצל החברותא (נשמר בהיסטוריה)' : 'הסרה (נשמר בהיסטוריה)' }));
  });

  const parts = [el('h3', { class: 'st-sub' }, 'חומר לימוד'), datalist,
    entries.length ? el('ul', { class: 'st-rows' }, rows) : el('p', { class: 'muted cv-none' }, 'לא נרשם חומר לימוד בסדר הזה.')];
  if (data.canEdit) {
    const mat = input({ maxlength: 80, list: listId, autocomplete: 'off', placeholder: 'למשל גמרא פסחים', 'aria-label': 'חומר לימוד חדש', class: 'input st-material' });
    const det = input({ maxlength: 160, placeholder: 'פירוט (רשות)', 'aria-label': 'פירוט לחומר החדש', class: 'input st-detail' });
    const own = select(ownerOptions(), { value: partners.length === 1 ? `pair:${partners[0].pair.id}` : 'own', 'aria-label': 'של מי החומר החדש', class: 'input st-owner' });
    const add = button('הוספה', async () => {
      if (!mat.value.trim()) { fail(new Error('כתוב את חומר הלימוד')); mat.focus(); return; }
      await save({ material: mat.value, detail: det.value, ...bodyFor(own.value) }, r => (r.existed ? 'החומר כבר היה רשום' : own.value.startsWith('pair:') ? 'החומר נוסף לשניהם' : 'החומר נוסף'));
    }, { size: 'sm', iconName: 'plus', busyLabel: 'שומר…' });
    for (const box of [mat, det]) box.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); add.click(); } });
    parts.push(el('div', { class: 'st-add' }, mat, det, own, add));
  }
  return el('div', { class: 'st-section' }, parts);
}
