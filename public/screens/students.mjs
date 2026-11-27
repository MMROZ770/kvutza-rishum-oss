// מסד התלמידים. כמה תצוגות (כמו בסייר הקבצים): אריחים גדולים, אריחים, רשימה ופרטים (טבלה).
// כל סינון, מיון ותצוגה נשמרים בכתובת, כך שאפשר לשמור או לשלוח קישור לתצוגה מדויקת.
import { el, api, load, peek, warm, icon, button, input, select, toast, dialog, emptyState, skeleton, pctBlock, loadPref, savePref, savePrefAsDefault, canSetPrefDefaults, invalidateData, preparePhoto, photoUrl,
  avatar, phoneLink, emailLink, formatPhone, selectionBar, menuButton, STATUSES, gregorianLong, hebrewDate, fitViewport, todayIso, addDays, weekRange, monthRange, hebrewMonth, hebrewDatePicker, field, foldButton } from '../ui.mjs';
import { waBadge, waText } from '../wa-badge.mjs';
import { testGroupLabel } from '../ui-labels.mjs';
import { exportTable } from '../export.mjs';
import { ctx } from '../ctx.mjs';
import { clearTableSort } from '../tables.mjs';
import { openFilterDialog, filterSummary, matchFilter, filterLookups } from '../filter-builder.mjs';
import { normalizeFilter } from '../filter-core.mjs';
import { parentSameAsStudent } from '../contact-checks.mjs';
import { studyIndex, studyText } from '../study-core.mjs';
import { screen } from './common.mjs';
import { setParams, param, paramList, href, go } from '../nav.mjs';
import { hebrewBirthText } from './forms.mjs';
import { searchKey, nameHit } from '../names.mjs';
import { isRecordPage, renderPage, deleteStudents } from './student-records.mjs';
import { STUDENT_FIELDS, VIEW_DEFAULTS, prefKeyFor, fieldDef, fieldsFor, cleanFields, needsGrades, gradeIndex, examField } from '../student-fields.mjs';

const VIEWS = [['large', 'אריחים גדולים', 'image'], ['tiles', 'אריחים', 'grid'], ['list', 'רשימה', 'list'], ['details', 'פרטים', 'table']];
const SORTS = [['last', 'שם משפחה'], ['first', 'שם פרטי'], ['group', 'קבוצה'], ['yeshiva', 'ישיבה'], ['attLow', 'נוכחות: מהנמוכה'], ['attHigh', 'נוכחות: מהגבוהה'], ['streak', 'רצף חיסורים']];
// בחירת השדות בכל תצוגה: השם של הכפתור ושל החלונית
const FIELD_BTN = { details: 'עמודות', list: 'פרטים בשורה', tiles: 'פרטים באריח', large: 'פרטים באריח' };
const VIEW_IN = { details: 'בטבלה', list: 'ברשימה', tiles: 'באריחים', large: 'באריחים הגדולים' };

/** replaceChildren that skips null and false (replaceChildren itself would print them as text) */
const put = (node, ...kids) => node.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false));
const ATT_FILTERS = [['', 'כל האחוזים'], ['50', 'נוכחות עד 50%'], ['65', 'נוכחות עד 65%'], ['80', 'נוכחות עד 80%'], ['90+', 'נוכחות מעל 90%']];
// task 6.10: also a parent's e-mail or phone that is the student's own (public/contact-checks.mjs), the place where the staff
// finds the cards to fix; the same check is the advanced filter's "parentSameContact" (public/filter-core.mjs)
const MISSING = [['', 'הכל'], ['photo', 'בלי תמונה'], ['phone', 'בלי פלאפון'], ['email', 'בלי מייל'], ['dorm', 'בלי שיבוץ פנימייה'], ['birth', 'בלי תאריך לידה'], ['same', 'פרטי הורה זהים לשל התלמיד']];
const sameContact = s => parentSameAsStudent(s, s).length > 0;

export function render(sub = []) {
  // תלמיד חדש, ייבוא, העלאת מסמכים וסל המחזור: מסכים שתחת מסד התלמידים (student-records.mjs)
  if (isRecordPage(sub[0])) return renderPage(sub);
  const st = {
    view: param('view') ?? loadPref('studentsView', 'tiles'), q: param('q') ?? '', group: param('group') ?? '', yeshiva: param('yeshiva') ?? '',
    status: param('status') ?? 'current', att: param('att') ?? '', streak: param('streak') === '1', missing: param('missing') ?? '', dorm: param('dorm') ?? '',
    sort: param('sort') ?? loadPref('studentsSort', 'last'), size: Math.min(5, Math.max(0, Number(param('size') ?? loadPref('studentsSize', 3)))),
    match: param('match') === 'any' ? 'any' : 'all',
    selected: new Set(paramList('sel')),
    adv: loadPref('studentsAdvFilter', null), advIds: null,   // סינון מתקדם (וגם / או, טווחים, תקופות)
  };
  if (!VIEWS.some(v => v[0] === st.view)) st.view = 'tiles';
  // השדות של כל תצוגה (אילו ובאיזה סדר). cols בכתובת = השדות של התצוגה שבכתובת (קישור או תצוגה שמורה).
  const fieldsBy = Object.fromEntries(VIEWS.map(([k]) => [k, fieldsFor(k, loadPref)]));
  if (paramList('cols').length) fieldsBy[st.view] = cleanFields(paramList('cols'), VIEW_DEFAULTS[st.view]);

  return screen('מסד תלמידים', async () => {
    // round 22: a test group's students are not in the list. They come only when the group is picked in the group filter (&tests=).
    // One load: a group in the address goes with &tests= unless an answer we already have says it is not a test group.
    const plain = '/api/students?att=1', withTests = `${plain}&tests=${encodeURIComponent(st.group)}`;
    const known = peek(plain);
    const asTest = !!st.group && (known ? (known.testGroups ?? []).some(g => g.id === st.group) : true);
    let data = await load(asTest ? withTests : plain);
    const testGroups = data.testGroups ?? [];
    const testIds = new Set(testGroups.map(g => g.id));
    if (!asTest && testIds.has(st.group)) data = await load(withTests);   // only when the answer we had did not know it yet
    if (normalizeFilter(st.adv)) st.advIds = await matchFilter(st.adv).catch(() => null);
    const all = data.students;
    // ציונים: נטענים רק כשמוצג שדה של ציונים (ציון אחרון, ממוצע או מבחן מסוים)
    const canGrades = ctx.can('students.view_full') || ctx.can('grades.manage');
    let gradeData = null;
    const loadGrades = async () => {
      if (!canGrades) return null;
      // round 22: a picked test group's grades come only with &tests= (the server leaves them out otherwise)
      try { gradeData = gradeIndex(await load(testIds.has(st.group) ? `/api/grades/summary?tests=${encodeURIComponent(st.group)}` : '/api/grades/summary')); } catch { gradeData = gradeData ?? gradeIndex(null); }
      h.grades = gradeData;
      return gradeData;
    };
    const h = { el, phoneLink, emailLink, pctBlock, birthText: hebrewBirthText, grades: null, statusTag: (s, o) => statusTag(s, o), waBadge, waText };
    if (needsGrades(fieldsBy[st.view])) await loadGrades();
    // חברותות: "ח״ב: X (גירסא); נ״ב: Y" מרשימת החברותות, נטענות רק כשהשדה מוצג באחת התצוגות
    let chavrutasLoaded = false;
    const wantsChavrutas = () => Object.values(fieldsBy).some(list => Array.isArray(list) && ((ctx.feature('chavrutas') && list.includes('chavrutas')) || (ctx.feature('study') && list.includes('study'))));
    const loadChavrutas = async () => {
      if (chavrutasLoaded || !wantsChavrutas()) return;
      chavrutasLoaded = true;
      try {
        const cv = await load('/api/chavrutas');
        const names = new Map(cv.people.map(p => [p.id, p.name]));
        const text = new Map();
        for (const sd of cv.sedarim) for (const p of cv.pairs) {
          if (p.sederId !== sd.id) continue;
          for (const [me, other] of [[p.a, p.b], [p.b, p.a]]) {
            const part = `${names.get(other) ?? ''}${p.label ? ` (${p.label})` : ''}`;
            const cur = text.get(me) ?? new Map();
            cur.set(sd.id, [...(cur.get(sd.id) ?? []), part]);
            text.set(me, cur);
          }
        }
        const short = new Map(cv.sedarim.map(sd => [sd.id, sd.shortName || sd.name]));
        for (const st2 of all) { const m2 = text.get(st2.id); st2.chavrutas = m2 ? [...m2].map(([sid, list]) => `${short.get(sid)}: ${list.join(', ')}`).join('; ') : ''; }
        // סבב 11: חומר לימוד, "ח״ב: המשך תרס״ו מסלול א; נ״ב: גמרא פסחים"
        const si = studyIndex(cv, all.map(s2 => s2.id));
        for (const st2 of all) st2.study = studyText(si.get(st2.id), cv.sedarim);
      } catch { /* the field stays empty */ }
    };
    await loadChavrutas();
    const uniq = (key, label) => [...new Map(all.filter(s => s[key]).map(s => [s[key], s[label]])).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1]), 'he'));
    const groups = [...uniq('groupId', 'group').filter(([id]) => !testIds.has(id)), ...testGroups.map(g => [g.id, testGroupLabel(g.name)])];
    const yeshivot = uniq('yeshivaId', 'yeshiva'); const dorms = uniq('dormId', 'dormName');
    const host = el('div', {});
    const chipsHost = el('div', { class: 'active-filters' });
    const selHost = el('div', {});
    const countEl = el('span', { class: 'muted', 'aria-live': 'polite' });

    const syncUrl = () => setParams({ view: st.view, q: st.q, group: st.group, yeshiva: st.yeshiva, status: st.status === 'current' ? null : st.status, att: st.att, streak: st.streak ? 1 : null,
      missing: st.missing, dorm: st.dorm, sort: st.sort === 'last' ? null : st.sort, size: st.size === 3 ? null : st.size, sel: [...st.selected].slice(0, 80), match: st.match === 'any' ? 'any' : null });

    function filtered() {
      const q = st.q.trim().toLowerCase();
      const qDigits = q.replace(/\D/g, '');
      // הסינונים הפעילים מצטרפים ב"וגם" (כל התנאים) או ב"או" (אחד מהם), לפי בחירת המשתמש. הסטטוס והחיפוש חלים תמיד.
      const tests = [];
      if (st.group) tests.push(s => s.groupId === st.group);
      if (st.yeshiva) tests.push(s => s.yeshivaId === st.yeshiva);
      if (st.dorm) tests.push(s => s.dormId === st.dorm);
      if (st.att) tests.push(s => { const p = s.att?.overall.actual; return p != null && (st.att === '90+' ? p >= 0.9 : p <= Number(st.att) / 100); });
      if (st.streak) tests.push(s => !!s.att?.absentToday);
      if (st.missing) tests.push(s => (st.missing === 'photo' ? !s.photoV : st.missing === 'phone' ? !s.phone : st.missing === 'email' ? !s.email : st.missing === 'dorm' ? !s.dormId
        : st.missing === 'same' ? sameContact(s) : !(s.birthDate || s.birthHebrewManual)));
      const list = all.filter(s => {
        if (testIds.has(s.groupId) && s.groupId !== st.group) return false;    // round 22: a test group only while it is picked
        if (st.advIds && !st.advIds.has(s.id)) return false;
        if (st.status === 'current' ? s.status === 'left' : st.status !== 'all' && s.status !== st.status) return false;
        if (tests.length && !(st.match === 'any' ? tests.some(t => t(s)) : tests.every(t => t(s)))) return false;
        if (!q) return true;
        const hay = (s.searchKey ??= searchKey(s.name, s.fullName, s.firstName, s.lastName, s.firstNameEn, s.lastNameEn, s.email, s.father, s.studentNo));
        return nameHit(hay, q) || (qDigits.length >= 4 && [s.phone, s.phoneAlt, s.fatherPhone, s.motherPhone].some(p => String(p ?? '').replace(/\D/g, '').includes(qDigits)));
      });
      const pct = s => s.att?.overall.actual ?? null;
      const by = {
        last: (a, b) => a.name.localeCompare(b.name, 'he'), first: (a, b) => a.firstName.localeCompare(b.firstName, 'he') || a.name.localeCompare(b.name, 'he'),
        group: (a, b) => (a.group ?? '').localeCompare(b.group ?? '', 'he') || a.name.localeCompare(b.name, 'he'),
        yeshiva: (a, b) => (a.yeshiva ?? '').localeCompare(b.yeshiva ?? '', 'he') || a.name.localeCompare(b.name, 'he'),
        attLow: (a, b) => (pct(a) ?? 2) - (pct(b) ?? 2) || a.name.localeCompare(b.name, 'he'), attHigh: (a, b) => (pct(b) ?? -1) - (pct(a) ?? -1) || a.name.localeCompare(b.name, 'he'),
        streak: (a, b) => (b.att?.streak ?? 0) - (a.att?.streak ?? 0) || a.name.localeCompare(b.name, 'he'),
      };
      return list.sort(by[st.sort] ?? by.last);
    }

    // ===== פסי הסינון הפעילים =====
    function drawChips() {
      const chips = [];
      const chip = (label, clear) => chips.push(el('button', { class: 'filter-chip', type: 'button', 'aria-label': `הסרת הסינון: ${label}`, onclick: () => { clear(); refreshControls(); draw(); } }, label, icon('x', { size: 14 })));
      if (st.group) chip(groups.find(g => g[0] === st.group)?.[1] ?? 'קבוצה', () => { st.group = ''; });
      if (st.yeshiva) chip(yeshivot.find(g => g[0] === st.yeshiva)?.[1] ?? 'ישיבה', () => { st.yeshiva = ''; });
      if (st.dorm) chip(dorms.find(g => g[0] === st.dorm)?.[1] ?? 'פנימייה', () => { st.dorm = ''; });
      if (st.status !== 'current') chip(st.status === 'all' ? 'כולל מי שעזבו' : STATUSES[st.status], () => { st.status = 'current'; });
      if (st.att) chip(ATT_FILTERS.find(a => a[0] === st.att)[1], () => { st.att = ''; });
      if (st.streak) chip('לא נכחו היום באף סדר', () => { st.streak = false; });
      if (st.missing) chip(MISSING.find(m => m[0] === st.missing)[1], () => { st.missing = ''; });
      if (chips.length > 1) chips.unshift(matchSeg);
      if (chips.length > 1) chips.push(button('נקה הכל', () => { Object.assign(st, { group: '', yeshiva: '', dorm: '', status: 'current', att: '', streak: false, missing: '' }); refreshControls(); draw(); }, { variant: 'quiet', size: 'sm' }));
      chipsHost.replaceChildren(...chips);
      chipsHost.hidden = !chips.length;
    }

    const matchSeg = el('div', { class: 'segmented match-seg', role: 'group', 'aria-label': 'איך לצרף את הסינונים' }, [['all', 'כל התנאים (וגם)'], ['any', 'אחד מהתנאים (או)']].map(([value, label]) =>
      el('button', { type: 'button', 'aria-pressed': String(st.match === value), onclick: e => { st.match = value; for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); draw(); } }, label)));

    // ===== בחירה מרובה =====
    const toggle = (id, on) => { if (on) st.selected.add(id); else st.selected.delete(id); drawSelection(); syncUrl(); };
    function drawSelection() {
      const list = filtered();
      const ids = [...st.selected];
      const picked = all.filter(s => st.selected.has(s.id));
      const actions = !ids.length ? [] : [
        ctx.can('approvals.create') ? button('אישור', async () => { const m = await import('./approvals.mjs'); m.openApprovalForm({ preselected: ids, students: all }); }, { iconName: 'file', size: 'sm' }) : null,
        ctx.can('messages.send') ? button('הודעת סמס', () => go('/sms', { tab: 'send', students: ids }), { iconName: 'message', size: 'sm' }) : null,
        ctx.can('mail.send') ? button('מייל', () => go('/mail', { compose: 1, to: [...new Set(picked.map(s => s.email).filter(Boolean))] }), { iconName: 'mail', size: 'sm' }) : null,
        ctx.can('ai.use') ? menuButton('AI', [
          ['סיכום נוכחות', () => askAi(ids, 'סכם את הנוכחות של התלמידים שנבחרו: אחוז כללי ולפי סדר, דפוסים בולטים (ימים או סדרים חלשים), ומה השתנה בשבועיים האחרונים.'), 'table'],
          ['סיכום מלא של התיק', () => askAi(ids, 'כתוב סיכום מלא על כל אחד מהתלמידים שנבחרו: פרטים עיקריים, נוכחות, אישורים, הערות, מסמכים בתיק והתכתבות. ציין מה דורש טיפול.'), 'file'],
          ['סבירות למכשיר חכם', () => askAi(ids, 'מה ידוע על מכשיר חכם אצל התלמידים שנבחרו? הצג מה הצהירו, אישור הורים, חסימה, והדירוגים, והסבר על מה ההערכה מבוססת.'), 'smartphone'],
          ['ניסוח הודעה להורים', () => askAi(ids, 'נסח הודעה קצרה ומכבדת להורים של התלמידים שנבחרו על מצב הנוכחות, מבוססת על הנתונים. הצג טיוטה אחת לכל תלמיד.'), 'edit'],
        ], { iconName: 'sparkles', variant: 'secondary', className: 'btn-sm' }) : null,
        ctx.can('export') ? button('ייצוא', () => exportCsv(picked), { iconName: 'download', size: 'sm' }) : null,
        ctx.can('students.delete') ? button('מחיקה', () => deleteStudents(picked, { onDone: () => { st.selected.clear(); ctx.softReload?.(); } }), { iconName: 'trash', size: 'sm', variant: 'quiet' }) : null,
        ctx.trackingSelection?.(ids),
      ].filter(Boolean);
      selHost.replaceChildren(selectionBar({ count: ids.length, total: list.length, extra: actions,
        onAll: on => { if (on) for (const s of list) st.selected.add(s.id); else st.selected.clear(); draw(); } }));
    }
    const askAi = (ids, prompt) => ctx.openAssistant({ context: { screen: 'מסד תלמידים', studentIds: ids }, prompt, autoSend: true });
    const exportCsv = async list => {
      if (needsGrades(fieldsBy[st.view]) && !gradeData) await loadGrades();
      openExport(list, { all, buckets: data.buckets ?? [], screenCols: fieldsBy[st.view], screenDef: k => fieldDef(k, gradeData?.exams ?? []), h });
    };
    // לחיצה על תמונה: התמונה מוגדלת עם השם המלא, וממנה אפשר להחליף אותה (כמו מתוך הכרטיס)
    const canEdit = ctx.can('students.edit');
    const photoInput = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true, 'aria-label': 'בחירת תמונה' });
    let photoFor = null;
    photoInput.addEventListener('change', async e => {
      const file = e.target.files?.[0]; photoInput.value = '';
      if (!file || !photoFor) return;
      try { const img = await preparePhoto(file); await api('POST', '/api/student/photo', { id: photoFor.id, ...img }); photoFor.photoV = Date.now(); toast('התמונה עודכנה'); invalidateData(); draw(); }
      catch (err) { toast(err.message, { kind: 'error' }); }
    });
    const face = (s, size) => avatar({ ...s, name: s.fullName ?? s.name }, { size, zoom: true, onReplace: canEdit ? () => { photoFor = s; photoInput.click(); } : null });
    const pencil = s => (canEdit ? el('a', { class: 'icon-btn stile-edit', href: href(`/student/${encodeURIComponent(s.id)}/details`), 'aria-label': `עריכת הפרטים של ${s.name}`, title: 'עריכת פרטים' }, icon('edit', { size: 16 })) : null);

    // ===== ציור =====
    const check = s => el('input', { type: 'checkbox', class: 'row-check', checked: st.selected.has(s.id), 'aria-label': `בחירת ${s.name}`, onchange: e => toggle(s.id, e.target.checked), onclick: e => e.stopPropagation() });
    const link = s => href(`/student/${encodeURIComponent(s.id)}`);
    // כשהעכבר או האצבע מגיעים לתלמיד, הכרטיס שלו כבר מתחיל להיטען: הפתיחה מרגישה מיידית
    let hoverTimer = null;
    const prefetch = (e, wait) => {
      const a = e.target.closest?.('a[href^="/student/"]');
      clearTimeout(hoverTimer);
      if (a) hoverTimer = setTimeout(() => warm(`/api/student?id=${a.getAttribute('href').split('/')[2].split('?')[0]}`), wait);
    };
    host.addEventListener('pointerover', e => { if (e.pointerType === 'mouse') prefetch(e, 90); }, { passive: true });
    host.addEventListener('touchstart', e => prefetch(e, 0), { passive: true });
    function statusTag(s, { always = false } = {}) {
      if (s.status === 'active' || !s.status) return always ? (s.statusLabel ?? '') : null;
      return el('span', { class: `pill ${s.status === 'trial' ? 'pill-late' : s.status === 'suspended' ? 'pill-suspended' : 'pill-none'}` }, s.statusLabel);
    }
    // ===== השדות שנבחרו לתצוגה, והציור שלהם =====
    const defsOf = view => fieldsBy[view].map(k => fieldDef(k, gradeData?.exams ?? [])).filter(Boolean);
    const blank = v => v == null || v === '' || v === false;
    const cellOf = (f, s) => { try { return f.cell ? f.cell(s, h) : f.get(s, h); } catch { return ''; } };
    const cardOf = (f, s) => { try { return f.card ? f.card(s, h) : cellOf(f, s); } catch { return ''; } };
    /**
     * השדות של אריח או שורת רשימה, לפי הסדר שבחר המשתמש: שדות "meta" רצופים מתאחדים לשורה אחת (קבוצה · ישיבה),
     * תגיות רצופות (נוכחות, סטטוס) לשורה אחת, וכל שדה אחר בשורה משלו עם הכותרת שלו. שדה ריק לא מוצג.
     */
    function cardParts(s, defs, { mini = false, plain = false } = {}) {
      const out = [];
      let meta = null, badges = null;
      for (const f of defs) {
        if (mini && f.kind !== 'badge') continue;
        if (f.kind === 'meta') {
          const v = f.get(s, h);
          if (blank(v)) continue;
          if (!meta) { meta = []; out.push({ meta }); badges = null; }
          meta.push(v);
        } else if (f.kind === 'badge') {
          const v = cardOf(f, s);
          if (blank(v)) continue;
          if (!badges) { badges = []; out.push({ badges }); meta = null; }
          badges.push(v);
        } else {
          // inside the tile's link (plain) a field is text only: a phone or mail link may not sit inside another link
          const raw = plain ? f.get(s, h) : cardOf(f, s);
          if (blank(raw)) continue;
          const v = plain ? el('bdi', {}, raw) : raw;           // a phone number keeps its + on the left inside Hebrew text
          out.push({ line: el('span', { class: 'sf-line' }, f.bare ? null : el('span', { class: 'sf-k' }, f.label), v) });
          meta = null; badges = null;
        }
      }
      return out.map(p => (p.meta ? el('span', { class: 'stile-meta' }, p.meta.join(' · ')) : p.badges ? el('span', { class: 'stile-foot' }, p.badges) : p.line));
    }
    function tile(s, large, defs) {
      const size = large ? [64, 84, 104, 128, 156, 190][st.size] : [30, 44, 52, 62, 76, 92][st.size];
      // הגודל הקטן ביותר: השם והתגיות בלבד (נוכחות, סטטוס), כדי לראות כמה שיותר תלמידים במסך אחד
      const mini = st.size === 0;
      return el('article', { class: `stile${large ? ' stile-large' : ''}${st.selected.has(s.id) ? ' selected' : ''}${mini ? ' stile-mini' : ''}`, 'data-id': s.id, title: s.fullName ?? s.name },
        check(s), face(s, size),
        el('a', { class: 'stile-main', href: link(s) }, el('strong', { class: 'stile-name' }, s.name, ctx.trackBadge?.(s.id)), cardParts(s, defs, { mini, plain: true })),
        pencil(s));
    }
    function row(s, defs) {
      const metaKeys = [];
      for (const f of defs) { if (f.kind !== 'meta') break; metaKeys.push(f); }       // השדות הראשונים מסוג meta: מתחת לשם
      const rest = defs.slice(metaKeys.length);
      const sub = metaKeys.map(f => f.get(s, h)).filter(v => !blank(v)).join(' · ');
      // שאר השדות: תא לכל שדה, גם כשהוא ריק, כדי שהעמודות יישרו בין השורות (כותרת קטנה מעל הערך, חוץ מתגיות וטלפון)
      const cells = rest.map(f => {
        const v = cardOf(f, s);
        return el('span', { class: `slf${f.kind === 'badge' ? ' slf-badge' : ''}`, title: f.label },
          f.kind === 'badge' || f.bare || blank(v) ? null : el('small', { class: 'slf-k' }, f.label), blank(v) ? null : el('span', { class: 'slf-v' }, v));
      });
      return el('li', { class: st.selected.has(s.id) ? 'selected' : '' }, check(s), face(s, 36),
        el('a', { class: 'slist-main', href: link(s) }, el('strong', {}, s.name, ' ', ctx.trackBadge?.(s.id)), sub ? el('span', { class: 'muted' }, sub) : null),
        el('span', { class: 'slist-fields' }, cells), pencil(s));
    }
    function draw() {
      syncUrl(); drawChips(); drawSelection();
      const list = filtered();
      countEl.textContent = `${list.length} תלמידים`;
      if (!list.length) { host.replaceChildren(el('div', { class: 'card' }, emptyState('search', 'אין תלמידים שמתאימים לסינון', 'נסה להסיר אחד מהסינונים או לנקות את החיפוש.'))); return; }
      const defs = defsOf(st.view);
      if (st.view === 'large' || st.view === 'tiles') {
        host.replaceChildren(el('div', { class: `stiles ${st.view === 'large' ? 'stiles-large' : ''} size-${st.size}` }, list.map(s => tile(s, st.view === 'large', defs))), photoInput);
      } else if (st.view === 'list') {
        host.replaceChildren(el('div', { class: 'card' }, el('ul', { class: 'slist' }, list.map(s => row(s, defs)))), photoInput);
      } else {
        // the column chooser of this screen replaces the generic one of tables.mjs (data-own-cols), so there is one place to choose
        const table = el('table', { class: 'data', 'data-own-cols': '' },
          el('thead', {}, el('tr', {}, el('th', { scope: 'col', class: 'check-col' }, el('span', { class: 'sr-only' }, 'בחירה')), el('th', { scope: 'col', class: 'sticky-col' }, 'שם'), defs.map(f => el('th', { scope: 'col', 'data-field': f.key }, f.label)))),
          el('tbody', {}, list.map(s => el('tr', { class: st.selected.has(s.id) ? 'selected' : '' }, el('td', { class: 'check-col' }, check(s)),
            el('th', { scope: 'row', class: 'sticky-col' }, el('span', { class: 'name-cell' }, face(s, 30), el('a', { href: link(s) }, s.name), ctx.trackBadge?.(s.id), pencil(s))),
            defs.map(f => { const v = f.sort ? f.sort(s, h) : null; return el('td', v == null || v === '' ? {} : { 'data-sort': String(v) }, cellOf(f, s)); })))));
        table.addEventListener('table-columns', () => openFields());
        table.addEventListener('table-column-move', e => moveField(e.detail?.from, e.detail?.to));
        host.replaceChildren(el('div', { class: 'table-wrap' }, table), photoInput);
        const wrap = host.querySelector('.table-wrap');
        if (wrap) fitViewport(wrap, { min: 280 })();
      }
    }

    // ===== בחירת השדות של התצוגה (בכל תצוגה: טבלה, רשימה, אריחים) =====
    const setFields = (view, keys) => {
      fieldsBy[view] = keys; savePref(prefKeyFor(view), keys);
      const t = host.querySelector('table.data'); if (t) clearTableSort(t);
    };
    /** גרירה של כותרת בטבלה אל כותרת אחרת: מזיזה את העמודה (לפי השם שלה) */
    function moveField(fromLabel, toLabel) {
      const defs = defsOf('details');
      const from = defs.findIndex(f => f.label === fromLabel), to = defs.findIndex(f => f.label === toLabel);
      if (from < 0 || to < 0 || from === to) return;
      const keys = defs.map(f => f.key);
      const [k] = keys.splice(from, 1); keys.splice(to, 0, k);
      setFields('details', keys); draw();
    }
    async function openFields() {
      const view = st.view;
      let chosen = [...fieldsBy[view]];
      const exams = canGrades ? (await loadGrades())?.exams ?? [] : [];
      // המבחנים האחרונים (עד 15) מוצגים לבחירה; מבחן שכבר נבחר מוצג תמיד
      const recent = [...exams].sort((a, b) => String(b.date).localeCompare(String(a.date)));
      const examDefs = recent.filter((e, i) => i < 15 || chosen.includes(`exam:${e.id}`)).map(examField);
      const pool = [...STUDENT_FIELDS.filter(f => canGrades || f.needs !== 'grades'), ...examDefs];
      const host2 = el('div', { class: 'sf-chooser' });
      const apply = () => { setFields(view, [...chosen]); if (needsGrades(chosen) && !gradeData) loadGrades().then(draw); else if ([...chosen].includes('chavrutas') || [...chosen].includes('study')) loadChavrutas().then(draw); else draw(); };
      const drawList = () => {
        const on = chosen.map(k => pool.find(f => f.key === k)).filter(Boolean);
        const off = pool.filter(f => !chosen.includes(f.key));
        const groups = [...new Set(['פרטים', 'נוכחות', 'משפחה', 'ציונים', ...off.map(f => f.group ?? 'פרטים')])].filter(g => off.some(f => (f.group ?? 'פרטים') === g));
        const move = (i, d) => { const j = i + d; if (j < 0 || j >= chosen.length) return; [chosen[i], chosen[j]] = [chosen[j], chosen[i]]; drawList(); apply(); };
        put(host2, 
          el('h3', { class: 'mini-title' }, on.length ? `מוצגים (${on.length}), לפי הסדר` : 'לא נבחר אף שדה'),
          on.length ? el('ul', { class: 'col-chooser', role: 'list' }, on.map((f, i) => el('li', { class: 'col-chooser-item' },
            el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: true, onchange: () => { chosen = chosen.filter(k => k !== f.key); drawList(); apply(); } }), f.label),
            el('span', { class: 'col-chooser-move' },
              el('button', { type: 'button', class: 'icon-btn flip-v', 'aria-label': `הזזת ${f.label} למעלה`, disabled: i === 0, onclick: () => move(i, -1) }, icon('chevronDown', { size: 16 })),
              el('button', { type: 'button', class: 'icon-btn', 'aria-label': `הזזת ${f.label} למטה`, disabled: i === on.length - 1, onclick: () => move(i, 1) }, icon('chevronDown', { size: 16 })))))) : null,
          ...groups.map(g => el('div', { class: 'sf-group' }, el('h3', { class: 'mini-title' }, g),
            el('div', { class: 'cols-grid' }, off.filter(f => (f.group ?? 'פרטים') === g).map(f => el('label', { class: 'check' },
              el('input', { type: 'checkbox', checked: false, onchange: () => { chosen.push(f.key); drawList(); apply(); } }), f.label))))),
          !canGrades || exams.length ? null : el('p', { class: 'field-hint' }, 'שדה לכל מבחן יופיע כאן אחרי שיירשמו ציונים במבחן.'));
      };
      drawList();
      const d = dialog({ title: `מה מוצג ${VIEW_IN[view]}`, size: 'md', body: el('div', { style: { display: 'grid', gap: '10px' } },
        el('p', { class: 'muted', style: { margin: 0 } }, view === 'details' ? 'סימון = עמודה בטבלה. החצים קובעים את הסדר. אפשר גם לגרור כותרת בטבלה אל מקום אחר.' : 'סימון = מוצג בכל תלמיד. החצים קובעים את הסדר. לכל תצוגה בחירה משלה.'),
        el('div', { class: 'toolbar' },
          button('בחר הכל', () => { chosen = [...chosen, ...pool.map(f => f.key).filter(k => !chosen.includes(k) && !k.startsWith('exam:'))]; drawList(); apply(); }, { variant: 'quiet', size: 'sm' }),
          button('נקה', () => { chosen = []; drawList(); apply(); }, { variant: 'quiet', size: 'sm' }),
          button('ברירת המחדל', () => { chosen = [...VIEW_DEFAULTS[view]]; drawList(); apply(); }, { variant: 'quiet', size: 'sm', iconName: 'undo' })),
        host2),
      actions: [
        button('סגירה', () => d.close(), { variant: 'primary' }),
        canSetPrefDefaults() ? button('ברירת מחדל לכולם', async () => {
          try { await savePrefAsDefault(prefKeyFor(view), [...chosen]); toast(`השדות ${VIEW_IN[view]} נקבעו כברירת מחדל לכל המשתמשים`); }
          catch (err) { toast(err.message, { kind: 'error' }); }
        }, { variant: 'quiet', iconName: 'users' }) : null].filter(Boolean) });
    }

    // ===== סרגל הכלים =====
    const mk = (options, value, label, onChange) => select(options, { value, 'aria-label': label, onchange: e => { onChange(e.target.value); draw(); } });
    let controls = {};
    const refreshControls = () => { for (const [key, c] of Object.entries(controls)) c.value = st[key]; streakBtn.setAttribute('aria-pressed', String(st.streak)); };
    controls = {
      // round 22: picking a test group loads its students (they are not in the list until then)
      group: select([['', 'כל הקבוצות'], ...groups], { value: st.group, 'aria-label': 'קבוצה', onchange: e => {
        st.group = e.target.value;
        if (testIds.has(st.group) && !all.some(s => s.groupId === st.group)) {
          syncUrl();
          host.replaceChildren(el('div', { class: 'card' }, skeleton(6)));
          ctx.softReload?.();
          return;
        }
        draw();
      } }),
      yeshiva: mk([['', 'כל הישיבות'], ...yeshivot], st.yeshiva, 'ישיבה', v => { st.yeshiva = v; }),
      status: mk([['current', 'תלמידים נוכחיים'], ...Object.entries(STATUSES), ['all', 'הכל, כולל מי שעזבו']], st.status, 'סטטוס', v => { st.status = v; }),
      att: mk(ATT_FILTERS, st.att, 'אחוז נוכחות', v => { st.att = v; }),
      dorm: mk([['', 'כל הפנימיות'], ...dorms], st.dorm, 'פנימייה', v => { st.dorm = v; }),
      missing: mk(MISSING.map(([v, t]) => [v, v ? t : 'פרטים חסרים: הכל']), st.missing, 'פרטים חסרים', v => { st.missing = v; }),
    };
    const streakBtn = el('button', { class: 'chip', type: 'button', 'aria-pressed': String(st.streak), onclick: () => { st.streak = !st.streak; streakBtn.setAttribute('aria-pressed', String(st.streak)); draw(); } }, 'לא נכחו היום באף סדר');
    const search = el('div', { class: 'search search-wide' }, icon('search'), input({ type: 'search', value: st.q, placeholder: 'חיפוש לפי שם, טלפון או מייל…', 'aria-label': 'חיפוש תלמיד', oninput: e => { st.q = e.target.value; draw(); } }));
    const viewSeg = el('div', { class: 'segmented view-switch', role: 'group', 'aria-label': 'תצוגה' }, VIEWS.map(([k, label, ic]) =>
      el('button', { type: 'button', title: label, 'aria-label': label, 'aria-pressed': String(st.view === k), onclick: e => {
        st.view = k; savePref('studentsView', k);
        for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
        sizeSeg.hidden = !(k === 'large' || k === 'tiles'); colsLabel.textContent = FIELD_BTN[k];
        if (needsGrades(fieldsBy[k]) && !gradeData) loadGrades().then(draw); else draw();
      } }, icon(ic, { size: 18 }))));
    const sortSel = select(SORTS, { value: st.sort, 'aria-label': 'מיון', onchange: e => { st.sort = e.target.value; savePref('studentsSort', st.sort); clearTableSort(host.querySelector('table.data')); draw(); } });
    const setSize = d => { st.size = Math.min(5, Math.max(0, st.size + d)); savePref('studentsSize', st.size); draw(); };
    const sizeSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'גודל האריחים', hidden: !(st.view === 'large' || st.view === 'tiles') },
      el('button', { type: 'button', 'aria-label': 'אריחים קטנים יותר', onclick: () => setSize(-1) }, icon('minus', { size: 18 })),
      el('button', { type: 'button', 'aria-label': 'אריחים גדולים יותר', onclick: () => setSize(1) }, icon('plus', { size: 18 })));
    // בחירת השדות: בכל תצוגה (בטבלה = עמודות, ברשימה ובאריחים = הפרטים שמוצגים בכל תלמיד)
    const colsBtn = button(FIELD_BTN[st.view], () => openFields(), { iconName: 'sliders', title: 'אילו פרטים מוצגים ובאיזה סדר' });
    colsBtn.classList.add('sf-btn');
    const colsLabel = colsBtn.querySelector('.btn-label');
    const more = menuButton('עוד', [
      ctx.can('students.edit') && (ctx.can('documents.external') || ctx.can('documents.internal')) ? ['העלאת מסמכים לפי מספר מזהה', () => go('/students/documents'), 'paperclip'] : null,
      ctx.me.role === 'admin' ? ['סל המחזור', () => go('/students/bin'), 'trash'] : null,
      ['העתקת קישור לתצוגה הזו', async () => { try { await navigator.clipboard.writeText(location.href); toast('הקישור הועתק'); } catch { toast('לא הצלחנו להעתיק. אפשר להעתיק משורת הכתובת.', { kind: 'error' }); } }, 'link'],
      ctx.can('export') ? ['ייצוא לקובץ…', () => exportCsv(filtered()), 'download'] : null,
      canSetPrefDefaults() ? ['קביעת התצוגה כברירת מחדל לכולם', async () => {
        try {
          await savePrefAsDefault('studentsView', st.view); await savePrefAsDefault('studentsSize', st.size); await savePrefAsDefault('studentsSort', st.sort);
          for (const [k] of VIEWS) await savePrefAsDefault(prefKeyFor(k), fieldsBy[k]);       // השדות של כל התצוגות
          toast('נקבע כברירת מחדל לכל המשתמשים');
        }
        catch (err) { toast(err.message, { kind: 'error' }); }
      }, 'users'] : null,
    ].filter(Boolean), { iconName: 'settings', variant: 'quiet' });

    const advHost = el('div', {});
    const drawAdv = async () => {
      const lk = normalizeFilter(st.adv) ? await filterLookups().catch(() => ({})) : {};
      advHost.replaceChildren(filterSummary(st.adv, lk, { count: st.advIds?.size ?? null, onEdit: editAdv, onClear: () => { st.adv = null; st.advIds = null; savePref('studentsAdvFilter', null); drawAdv(); draw(); } }));
      advBtn.classList.toggle('chip-on', !!normalizeFilter(st.adv));
    };
    const editAdv = () => openFilterDialog({ value: st.adv, onApply: async f => { st.adv = f; savePref('studentsAdvFilter', f); st.advIds = f ? await matchFilter(f) : null; drawAdv(); draw(); } });
    const advBtn = el('button', { class: 'chip', type: 'button', title: 'כמה כללים עם "וגם" / "או", טווחים (למשל נוכחות בין 30% ל־45%) ותקופות', onclick: editAdv }, icon('sliders', { size: 16 }), 'סינון מתקדם');
    const foldHost = el('span', { class: 'fold-host' });
    const page = el('div', { class: 'page' },
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'מסד תלמידים'), countEl),
        el('div', { class: 'page-actions' },
          ctx.can('students.create') ? el('a', { class: 'btn btn-primary', href: href('/students/new', st.group ? { group: st.group } : {}) }, icon('plus'), el('span', { class: 'btn-label' }, 'תלמיד חדש')) : null,
          ctx.can('students.create') || ctx.can('students.edit') ? el('a', { class: 'btn btn-secondary', href: href('/students/import') }, icon('upload'), el('span', { class: 'btn-label' }, 'ייבוא')) : null,
          viewSeg, sizeSeg, colsBtn, ctx.savedViews?.({ screen: 'students', filter: () => normalizeFilter(st.adv), extra: () => ({ cols: fieldsBy.details, fields: Object.fromEntries(VIEWS.map(([k]) => [k, fieldsBy[k]])) }),
            apply: v => {
              savePref('studentsAdvFilter', v.filter ?? null);
              // תצוגה שמורה כוללת את השדות של כל התצוגות (תצוגה ישנה: רק עמודות הטבלה)
              if (Array.isArray(v.extra?.cols)) savePref(prefKeyFor('details'), cleanFields(v.extra.cols, VIEW_DEFAULTS.details));
              for (const [k] of VIEWS) if (Array.isArray(v.extra?.fields?.[k])) savePref(prefKeyFor(k), cleanFields(v.extra.fields[k], VIEW_DEFAULTS[k]));
            } }), more, foldHost)),
      el('div', { class: 'card filters-card foldable' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
        el('div', { class: 'toolbar' }, search, el('label', { class: 'inline-label' }, el('span', {}, 'מיון:'), sortSel), advBtn),
        el('details', { class: 'filters', open: !!(st.group || st.yeshiva || st.dorm || st.att || st.streak || st.missing || st.status !== 'current') },
          el('summary', {}, icon('filter', { size: 16 }), 'סינון'),
          el('div', { class: 'toolbar', style: { marginTop: '10px' } }, Object.values(controls), streakBtn)),
        chipsHost, advHost)),
      selHost, host);
    foldHost.append(foldButton('studentsFolded', page));
    draw();
    drawAdv();
    return page;
  });
}
// ===== ייצוא לקובץ =====
// בוחרים אילו פרטים לכלול ("כמו במסך הזה" או בחירה חופשית), ומוסיפים עמודות נוכחות ככל שרוצים:
// לכל עמודה סדר (או כללי), תקופה, ומה למדוד. הבחירה נשמרת לפעם הבאה.
const EXPORT_FIELDS = [
  ['studentNo', 'מספר מזהה', s => s.studentNo], ['lastName', 'שם משפחה', s => s.lastName], ['firstNameFull', 'שם פרטי', s => (s.fullName ?? '').slice((s.lastName ?? '').length).trim() || s.firstName], ['firstName', 'שם פרטי לתצוגה', s => s.firstName],
  ['status', 'סטטוס', s => s.statusLabel], ['group', 'קבוצה', s => s.group], ['yeshiva', 'ישיבה', s => s.yeshiva], ['kvutzaYear', 'שנת קבוצה', s => s.kvutzaYear],
  ['phone', 'פלאפון', s => (s.phone ? formatPhone(s.phone) : '')], ['phoneAlt', 'פלאפון נוסף', s => (s.phoneAlt ? formatPhone(s.phoneAlt) : '')], ['email', 'מייל', s => s.email],
  ['dorm', 'פנימייה', s => s.dormName], ['room', 'חדר', s => s.dormRoom],
  ['birthHebrew', 'לידה (עברי)', s => hebrewBirthText(s.birthHebrewManual)], ['birthDate', 'לידה (לועזי)', s => (s.birthDate ? gregorianLong(s.birthDate) : '')], ['enrolledOn', 'תאריך כניסה', s => (s.enrolledOn ? hebrewDate(s.enrolledOn) : '')],
  ['father', 'שם האב', s => s.father], ['fatherPhone', 'טלפון האב', s => (s.fatherPhone ? formatPhone(s.fatherPhone) : '')], ['fatherEmail', 'מייל האב', s => s.fatherEmail],
  ['mother', 'שם האם', s => s.mother], ['motherPhone', 'טלפון האם', s => (s.motherPhone ? formatPhone(s.motherPhone) : '')], ['motherEmail', 'מייל האם', s => s.motherEmail], ['city', 'עיר', s => s.city],
  ['whatsapp', 'בוואטסאפ', s => waText(s.whatsapp)],
];
const ALWAYS = ['lastName', 'firstNameFull', 'firstName', 'status'];
// one percentage only (calc-line round: no "אחוז כולל אישורים"; a saved choice of it is read as the percentage)
const MEASURES = [['pct', 'אחוז נוכחות'], ['present', 'נכח (מספר סדרים)'], ['late', 'איחורים'], ['absent', 'חיסורים'], ['approved', 'אישורים'], ['held', 'סדרים שנספרו'], ['streak', 'רצף חיסורים נוכחי']];

function openExport(list, { buckets, screenCols, screenDef = () => null, h = {} }) {
  const t = todayIso();
  const [ws, we] = weekRange(t); const [ms] = monthRange(t); const prevMonth = monthRange(addDays(ms, -1));
  const PERIODS = [['year', 'מתחילת השנה', null], ['month', `חודש ${hebrewMonth(t).title.split(' ')[0]}`, [ms, t]], ['lastmonth', `חודש ${hebrewMonth(prevMonth[0]).title.split(' ')[0]}`, prevMonth],
    ['week', 'השבוע', [ws, t]], ['lastweek', 'שבוע שעבר', [addDays(ws, -7), addDays(we, -7)]], ['30', '30 הימים האחרונים', [addDays(t, -29), t]], ['custom', 'טווח אחר…', null]];
  const saved = loadPref('exportChoice', null) ?? {};
  let mode = saved.mode === 'pick' ? 'pick' : 'screen';
  // "כמו במסך": השדות של התצוגה הנוכחית. שדה שאין לו עמודה ברשימת הייצוא (מספר תלמיד, ציונים, שדה שנוסף) נלקח מהגדרת השדה במסך.
  const SKIP = new Set(['att', 'streak', 'fullName', 'absentToday', 'status']);
  const fromScreen = () => [...ALWAYS, ...screenCols.filter(c => !SKIP.has(c)).map(c => (EXPORT_FIELDS.some(f => f[0] === c) ? c : screenDef(c) ? `f:${c}` : null)).filter(Boolean)];
  const fieldOf = k => (k.startsWith('f:') ? (d => [k, d.label, s => d.get(s, h)])(screenDef(k.slice(2))) : EXPORT_FIELDS.find(f => f[0] === k));
  const boxes = EXPORT_FIELDS.map(([key, label]) => el('label', { class: 'check' }, el('input', { type: 'checkbox', value: key, checked: (saved.fields ?? [...ALWAYS, 'group', 'yeshiva', 'phone', 'email', 'dorm', 'room']).includes(key) }), label));
  const pickBox = el('div', { hidden: mode !== 'pick', style: { display: 'grid', gap: '8px' } },
    el('div', { class: 'toolbar' }, button('בחר הכל', () => { for (const b of boxes) b.querySelector('input').checked = true; }, { variant: 'quiet', size: 'sm' }),
      button('נקה', () => { for (const b of boxes) b.querySelector('input').checked = ALWAYS.includes(b.querySelector('input').value); }, { variant: 'quiet', size: 'sm' })),
    el('div', { class: 'cols-grid' }, boxes));
  const modeSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'אילו פרטים לכלול' }, [['screen', 'כמו במסך הזה'], ['pick', 'בחירת פרטים']].map(([value, label]) =>
    el('button', { type: 'button', 'aria-pressed': String(mode === value), onclick: e => { mode = value; pickBox.hidden = mode !== 'pick'; for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); } }, label)));

  // עמודות נוכחות
  const attHost = el('div', { style: { display: 'grid', gap: '8px' } });
  const attRows = [];
  function addAtt(init = {}) {
    const seder = select([['', 'כללי'], ...buckets.map(b => [b.id, b.name])], { value: init.seder ?? '', 'aria-label': 'סדר' });
    const period = select(PERIODS.map(([k, label]) => [k, label]), { value: init.period ?? 'year', 'aria-label': 'תקופה' });
    const measure = select(MEASURES, { value: MEASURES.some(m => m[0] === init.measure) ? init.measure : 'pct', 'aria-label': 'מה למדוד' });
    const from = hebrewDatePicker({ label: 'מתאריך', value: init.from ?? addDays(t, -29) }); const to = hebrewDatePicker({ label: 'עד תאריך', value: init.to ?? t });
    const custom = el('span', { class: 'inline-row', hidden: period.value !== 'custom' }, from, to);
    period.addEventListener('change', () => { custom.hidden = period.value !== 'custom'; });
    const entry = { get: () => ({ seder: seder.value, period: period.value, measure: measure.value, from: from.value, to: to.value }) };
    const line = el('div', { class: 'toolbar export-att' }, seder, period, measure, custom, el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'הסרת העמודה', title: 'הסרת העמודה', onclick: () => { attRows.splice(attRows.indexOf(entry), 1); line.remove(); } }, icon('x', { size: 16 })));
    attRows.push(entry); attHost.append(line);
  }
  for (const a of saved.att ?? [{ seder: '', period: 'year', measure: 'pct' }]) addAtt(a);

  const d = dialog({ title: `ייצוא לקובץ (${list.length} תלמידים)`, size: 'lg', body: el('div', { style: { display: 'grid', gap: '16px' } },
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'פרטי התלמיד'), modeSeg, pickBox,
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'שם משפחה, שם פרטי, שם פרטי לתצוגה וסטטוס נכללים תמיד. פנימייה וחדר בעמודות נפרדות, ומספרי טלפון נשמרים כטקסט.')),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'עמודות נוכחות'), attHost,
      el('div', {}, button('הוספת עמודת נוכחות', () => addAtt(), { iconName: 'plus', size: 'sm' })))),
  actions: [button('הורדת הקובץ', async () => {
    const fields = mode === 'screen' ? fromScreen() : boxes.map(b => b.querySelector('input')).filter(i => i.checked || ALWAYS.includes(i.value)).map(i => i.value);
    const att = attRows.map(r => r.get());
    savePref('exportChoice', { mode, fields: boxes.map(b => b.querySelector('input')).filter(i => i.checked).map(i => i.value), att });
    try {
      // נתוני הנוכחות לכל תקופה שנבחרה (בקשה אחת לכל תקופה)
      const rangeOf = a => (a.period === 'custom' ? [a.from, a.to].sort() : a.period === 'year' ? ['year', 'year'] : PERIODS.find(p => p[0] === a.period)[2]);
      const reports = new Map();
      for (const a of att) {
        const [from, to] = rangeOf(a);
        const key = `${from}|${to}`;
        if (!reports.has(key)) reports.set(key, from === 'year' ? null : await api('GET', `/api/attendance?from=${from}&to=${to}`));
      }
      const valueOf = (s, a) => {
        const [from, to] = rangeOf(a);
        const report = reports.get(`${from}|${to}`);
        const row = report ? report.students.find(x => x.id === s.id) : null;
        const sum = report ? (row ? (a.seder ? row.byBucket[a.seder] : row.overall) : null) : (a.seder ? s.att?.byBucket?.[a.seder] : s.att?.overall);
        if (a.measure === 'pct') return sum?.actual ?? null;
        if (a.measure === 'streak') return s.att?.streak ?? 0;
        if (a.measure === 'held') return sum?.denominator ?? null;
        if (a.measure === 'present' && !report) return sum?.attended ?? null;
        if (!report || !row) return null;
        const want = { present: 'PL', late: 'L', absent: 'A', approved: 'R' }[a.measure];
        let n = 0;
        report.slots.forEach((sl, i) => { if ((!a.seder || (sl.bucket ?? sl.sederId) === a.seder) && want.includes(row.cells[i]) && row.cells[i] !== ' ') n++; });
        return n;
      };
      const periodLabel = a => (a.period === 'custom' ? `${hebrewDate(a.from, { style: 'short' })}–${hebrewDate(a.to, { style: 'short' })}` : PERIODS.find(p => p[0] === a.period)[1]);
      const columns = [...fields.map(k => ({ header: fieldOf(k)[1] })),
        ...att.map(a => ({ header: `${MEASURES.find(m => m[0] === a.measure)[1]} · ${a.seder ? buckets.find(b => b.id === a.seder)?.name ?? '' : 'כללי'} · ${periodLabel(a)}`, type: a.measure.startsWith('pct') ? 'percent' : 'number', width: 16 }))];
      const rows = list.map(s => [...fields.map(k => fieldOf(k)[2](s) ?? ''), ...att.map(a => valueOf(s, a))]);
      // with attendance columns: the staff's calculation line under the table (src/attendance.mjs, calcLine, from the server)
      const note = att.length ? [...reports.values()].find(Boolean)?.calcLine ?? (await api('GET', '/api/settings')).calcLine : '';
      exportTable(`תלמידים ${hebrewDate(t, { style: 'short' })}`, { sheetName: 'תלמידים', columns, rows, note });
      d.close(); toast('הקובץ ירד');
    } catch (err) { toast(err.message, { kind: 'error' }); }
  }, { variant: 'primary', iconName: 'download', busyLabel: 'מכין…' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
}
