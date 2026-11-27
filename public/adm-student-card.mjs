// קבלת תלמידים, חלק D: "תיק הקבלה" בכרטיס התלמיד. תלמיד שנפתח מתיק קבלה מקושר אליו, וכאן רואים בקצרה מה היה בתיק,
// עם קישור אליו (שם נמצאים השאלון, ההמלצה, ההחלטה והתכתובת). מוצג רק למי שרשאי לראות את הקבלה, ורק לתלמיד שיש לו תיק.
// שימוש (public/screens/student.mjs): slot.replaceWith(admissionSection(studentId))
import { el, api, icon, hebrewDateTime } from './ui.mjs';
import { ctx } from './ctx.mjs';
import { href } from './nav.mjs';
import { stageLabel, decisionLabel } from './adm-shared.mjs';

/**
 * @param {string} studentId
 * @returns {HTMLElement} אלמנט שממלא את עצמו ברקע. נשאר מוסתר כשאין תיק קבלה או אין הרשאה.
 */
export function admissionSection(studentId) {
  const root = el('section', { class: 'card admd-student', hidden: true });
  if (!studentId || !(ctx.can('admissions.view') || ctx.can('admissions.manage'))) return root;
  api('GET', `/api/admissions/by-student?id=${encodeURIComponent(studentId)}`).then(({ applicant: a }) => {
    if (!a) return;
    const fact = (label, value) => (value ? [el('dt', {}, label), el('dd', {}, value)] : null);
    const forms = [a.questionnaires ? (a.questionnaires > 1 ? `${a.questionnaires} שאלונים` : 'שאלון') : null, a.recommendations ? (a.recommendations > 1 ? `${a.recommendations} המלצות` : 'המלצה') : null,
      a.hasIntro ? 'טופס היכרות סרוק' : null].filter(Boolean).join(' · ');
    const link = href(`/admissions/a/${encodeURIComponent(a.id)}`);
    root.replaceChildren(
      el('header', { class: 'card-head' }, el('h2', {}, 'תיק הקבלה'),
        el('div', { class: 'card-actions' }, el('a', { class: 'btn btn-quiet btn-sm', href: link }, icon('external', { size: 16 }), el('span', { class: 'btn-label' }, 'פתיחת התיק')))),
      el('div', { class: 'card-body' }, el('dl', { class: 'facts admd-student-facts' }, [
        fact('מספר פנייה', el('a', { href: link }, `${a.no}`)),
        fact('מחזור', a.seasonTitle),
        fact('השלב', el('span', { class: 'tag' }, stageLabel(a.stage))),
        fact('ההחלטה', a.decision ? `${decisionLabel(a.decision)}${a.decidedAt ? ` · ${hebrewDateTime(a.decidedAt)}` : ''}` : null),
        fact('דרגה', a.grade),
        fact('ישיבת המוצא בטופס', a.yeshiva),
        fact('הגיע', a.arrivedAt ? hebrewDateTime(a.arrivedAt) : null),
        fact('אסיפת ההיכרות', a.assemblyAt ? hebrewDateTime(a.assemblyAt) : null),
        fact('מאושר לשיבוץ', a.approvedAt ? hebrewDateTime(a.approvedAt) : null),
        fact('תנאים פתוחים', a.openConditions ? String(a.openConditions) : null),
        fact('בתיק', forms),
      ].flat().filter(Boolean))));
    root.hidden = false;
  }).catch(() => { /* אין הרשאה או אין חיבור: החלק נשאר מוסתר */ });
  return root;
}
