// קבלת תלמידים, חלק E בתיק המועמד: המקורות שמשויכים לתיק (שאלונים, המלצות, רשומות מהמשרד) — איך כל אחד שויך ואיך מנתקים,
// והתיקים שחושדים שהם אותו תלמיד, עם כפתור מיזוג. התיקים שכבר מוזגו לכאן מוצגים עם אפשרות לבטל את המיזוג.
import { el, api, icon, button, toast, confirmDialog, hebrewDateTime } from './ui.mjs';
import { href } from './nav.mjs';
import { applicantName } from './adm-shared.mjs';
import { applicantLine } from './adm-ui.mjs';
import { reasonList, openMergeDialog } from './screens/adm-match.mjs';

const HOW = {
  auto: s => `שויך אוטומטית${s.nameOnly ? ' לפי שם וישיבה בלבד' : ''}`,
  staff: s => `שויך ידנית${s.byName ? ` · ${s.byName}` : ''}`,
  confirm: s => `אושר ידנית${s.byName ? ` · ${s.byName}` : ''}`,
  invite: () => 'הגיע דרך הזמנה אישית',
  typed: () => 'הוקלד ידנית על ידי הצוות',
  opened: () => 'התיק נפתח עם הטופס הזה',
  given: () => 'התקבל יחד עם הרשומה',
};
const scorePct = s => (s == null ? null : el('span', { class: 'admm-src-score', title: 'ציון ההתאמה' }, `${Math.round(s * 100)}%`));
const kindLabel = s => (s.formKind === 'recommendation' ? 'המלצה' : s.formKind === 'applicant' ? 'שאלון' : (s.formTitle || 'טופס'));

/**
 * החלק הזה בתיק המועמד. מחזיר אלמנט להצגה, או null כשאין מה להציג.
 * @param {{ applicant: object, adm: object, reload: () => Promise<void> }} context reload: טוען מחדש את כל התיק אחרי שינוי
 * @returns {Promise<HTMLElement | null>}
 */
export async function cardSection({ applicant, adm, reload }) {
  const root = el('section', { class: 'card admm-src-card' });
  const err = el('p', { class: 'field-error', role: 'alert' });

  async function draw() {
    let data;
    try { data = await api('GET', `/api/admissions/match/sources?applicant=${encodeURIComponent(applicant.id)}`); }
    catch (error) { root.replaceChildren(el('div', { class: 'card-body' }, el('p', { class: 'field-error', role: 'alert' }, error.message))); return; }
    const manage = !!data.canManage;
    const total = (data.submissions?.length ?? 0) + (data.office?.length ?? 0);
    const bits = [
      sourcesPart(data, manage),
      data.duplicates?.length ? duplicatesPart(data, applicant, manage) : null,
      data.waiting?.length ? waitingPart(data) : null,
      data.merged?.length ? mergedPart(data, manage) : null,
    ].filter(Boolean);
    root.replaceChildren(
      el('header', { class: 'card-head' }, el('h2', {}, 'מקורות והתאמות'),
        el('div', { class: 'card-actions' }, el('a', { class: 'btn btn-quiet btn-sm', href: href('/admissions/match') }, icon('maximize', { size: 16 }), el('span', { class: 'btn-label' }, 'מסך ההתאמות')))),
      el('div', { class: 'card-body admm-src-body' }, total || bits.length ? bits : el('p', { class: 'muted' }, 'עוד לא שויך לתיק שום טופס או רשומה.'), err));
  }

  const act = async fn => { err.textContent = ''; try { await fn(); } catch (error) { err.textContent = error.message; toast(error.message, { kind: 'error', duration: 7000 }); } };

  function sourceRow(kind, s, manage) {
    const howFn = HOW[s.how?.by] ?? (() => 'שויך');
    const meta = [kindLabel(s), s.submittedAt || s.at ? hebrewDateTime(s.submittedAt || s.at) : null].filter(Boolean).join(' · ');
    const recNote = s.recommender ? el('span', { class: `admm-src-rec${s.recommender.known ? '' : ' is-unknown'}` }, s.recommender.name || 'ממליץ', s.recommender.known ? '' : ' (לא ברשימה)') : null;
    const unlink = manage ? button('נתק', () => act(async () => {
      const ok = await confirmDialog({ title: 'ניתוק מהתיק', message: `לנתק ${kindLabel(s)} מהתיק? מה שהטופס הזה הביא לתיק (טלפון/מייל) יוסר, והוא יחזור לתור ההתאמות.`, confirmLabel: 'נתק', danger: true });
      if (!ok) return;
      const r = await api('POST', '/api/admissions/match/unlink', { kind, sourceId: s.id });
      toast(r.orphan ? 'נותק. בתיק לא נשאר אף טופס.' : 'נותק מהתיק');
      await reload();
    }), { size: 'sm', variant: 'quiet', iconName: 'x' }) : null;
    return el('div', { class: 'admm-src-row' },
      el('div', { class: 'admm-src-main' },
        el('span', { class: 'admm-src-title' }, el('strong', {}, kindLabel(s)), s.name ? el('span', { class: 'muted' }, ` · ${s.name}`) : null, recNote),
        el('span', { class: 'admm-src-how muted small' }, howFn(s.how ?? {}), scorePct(s.how?.score)),
        s.how?.reasons?.length ? el('details', { class: 'admm-src-why' }, el('summary', {}, 'למה שויך'), reasonList(s.how.reasons)) : null),
      unlink);
  }

  function sourcesPart(data, manage) {
    const rows = [...(data.submissions ?? []).map(s => sourceRow('submission', s, manage)), ...(data.office ?? []).map(s => sourceRow('office', s, manage))];
    return el('div', { class: 'admm-src-group' }, el('h3', { class: 'admm-src-h' }, 'מה שויך לתיק'),
      rows.length ? el('div', { class: 'admm-src-list' }, rows) : el('p', { class: 'muted small' }, 'אין טופס או רשומה משויכים.'));
  }

  function duplicatesPart(data, applicant, manage) {
    return el('div', { class: 'admm-src-group' }, el('h3', { class: 'admm-src-h' }, 'חשד לכפילות'),
      el('div', { class: 'admm-src-list' }, data.duplicates.map(d => el('div', { class: 'admm-src-row admm-dup-row' },
        el('div', { class: 'admm-src-main' }, applicantLine(d.other, { stage: true, extra: scorePct(d.score) }),
          d.reasons?.length ? el('details', { class: 'admm-src-why' }, el('summary', {}, 'למה חושדים'), reasonList(d.reasons)) : null),
        manage ? button('מיזוג', () => openMergeDialog({ a: applicant, b: d.other, reasons: d.reasons, onDone: async () => { toast('התיקים מוזגו'); await reload(); } }), { size: 'sm', variant: 'secondary', iconName: 'users' }) : null))));
  }

  function waitingPart(data) {
    return el('div', { class: 'admm-src-group' }, el('h3', { class: 'admm-src-h' }, 'הצעות שממתינות'),
      el('p', { class: 'muted small' }, `יש ${data.waiting.length} טפסים או רשומות שהמערכת מציעה לשייך לתיק הזה. `,
        el('a', { href: href('/admissions/match') }, 'אפשר להחליט עליהם במסך ההתאמות.')));
  }

  function mergedPart(data, manage) {
    return el('div', { class: 'admm-src-group' }, el('h3', { class: 'admm-src-h' }, 'תיקים שמוזגו לכאן'),
      el('div', { class: 'admm-src-list' }, data.merged.map(m => el('div', { class: 'admm-src-row' },
        el('div', { class: 'admm-src-main' }, el('span', { class: 'admm-src-title' }, el('strong', {}, m.name), el('span', { class: 'muted small' }, ` · מס׳ ${m.no}`)),
          el('span', { class: 'muted small' }, [m.at ? hebrewDateTime(m.at) : null, m.byName].filter(Boolean).join(' · '))),
        manage ? button('ביטול מיזוג', () => act(async () => {
          const ok = await confirmDialog({ title: 'ביטול מיזוג', message: `להפריד שוב את התיק של ${m.name}? כל מה שהגיע ממנו יחזור אליו.`, confirmLabel: 'בטל מיזוג' });
          if (!ok) return;
          await api('POST', '/api/admissions/match/unmerge', { id: m.id });
          toast('המיזוג בוטל'); await reload();
        }), { size: 'sm', variant: 'quiet', iconName: 'refresh' }) : null))));
  }

  await draw();
  return root;
}
