// קבלת תלמידים, חלק G בתיק המועמד: הרישום במשרד הגשמי מול הפרטים שאצלנו (ההבדלים מודגשים), התמונה מהמשרד,
// בורר המסלול (משרד / איגוד / שניהם / בלי לינה), וסטטוס הסימון במשרד והדיווח לאיגוד.
import { el, api, icon, button, toast, hebrewDateTime, hebrewDate, phoneLink } from './ui.mjs';
import { TRACKS, trackLabel, decisionLabel, applicantName } from './adm-shared.mjs';

// הרכיבים המשותפים של המודול: משפטי ההיסטוריה של האירועים שהחלק הזה נוגע בהם
const admUi = await import('./adm-ui.mjs').catch(() => ({}));
admUi.registerEventTexts?.({
  'office.accept-failed': d => `ניסיון לסמן Accepted במשרד נכשל${d.answer?.message ? `: ${d.answer.message}` : ''}`,
  'photo.from-office': () => 'התמונה מהמשרד הגשמי הפכה לתמונת התיק',
});

const dayIso = v => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(v));
const fmtDay = v => (v ? hebrewDate(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : dayIso(v)) : '');
const when = (at, by) => (at ? `${hebrewDateTime(at)}${by ? ` · ${by}` : ''}` : null);
const put = (node, ...kids) => node.replaceChildren(...kids.flat(Infinity).filter(c => c != null && c !== false && c !== ''));

/**
 * החלק הזה בתיק המועמד. מחזיר אלמנט, או null כשאין מה להציג (לא נרשם במשרד, בלי מסלול, ולא התקבל).
 * @param {{ applicant: object, adm: object, reload: () => Promise<void> }} context
 * @returns {Promise<HTMLElement | null>}
 */
export async function cardSection({ applicant, adm, reload }) {
  let data;
  try { data = await api('GET', `/api/admissions/office/record?applicant=${encodeURIComponent(applicant.id)}`); }
  catch { return null; }                                   // אין הרשאה (למשל מדרג בלבד): לא מציגים את החלק
  const a = data.applicant;
  const relevant = (data.records?.length) || a.track || ['accepted', 'conditional'].includes(a.decision) || a.officeAcceptedAt || a.unionReportedAt;
  if (!relevant) return null;

  const root = el('section', { class: 'card admg-card' });
  const refresh = async () => { await draw(); await reload?.(); };
  async function draw() {
    let d;
    try { d = await api('GET', `/api/admissions/office/record?applicant=${encodeURIComponent(applicant.id)}`); }
    catch (error) { put(root, el('p', { class: 'field-error', role: 'alert' }, error.message)); return; }
    put(root,
      el('header', { class: 'card-head' }, el('h2', {}, 'המשרד הגשמי והאיגוד')),
      el('div', { class: 'card-body admg-card-body' },
        trackPart(d, refresh),
        statePart(d, refresh),
        ...(d.records?.length ? d.records.map(rec => recordPart(d, rec, refresh)) : [noRecordPart(d)])));
  }
  await draw();
  return root;
}

// ===== בורר המסלול =====
function trackPart(data, refresh) {
  const a = data.applicant;
  const manage = data.can.manage;
  if (!manage) return el('div', { class: 'admg-track admg-track-ro' }, el('span', { class: 'muted' }, 'מסלול לינה ותשלום: '), el('strong', {}, a.track ? trackLabel(a.track) : 'לא נקבע'));
  const err = el('p', { class: 'field-error', role: 'alert', hidden: true });
  const seg = el('div', { class: 'segmented admg-track-seg', role: 'group', 'aria-label': 'מסלול לינה ותשלום' });
  const paint = v => { for (const b of seg.children) b.setAttribute('aria-pressed', String(b.dataset.track === (v ?? ''))); };
  const set = async track => {
    err.hidden = true;
    try { await api('POST', '/api/admissions/office/track', { id: a.id, track }); paint(track); await refresh(); }
    catch (error) { err.hidden = false; err.textContent = error.message; }
  };
  for (const t of TRACKS) seg.append(el('button', { type: 'button', 'data-track': t.key, onclick: () => { if (a.track !== t.key) set(t.key); } }, t.label));
  paint(a.track);
  return el('div', { class: 'admg-track' }, el('span', { class: 'admg-track-label muted' }, 'מסלול לינה ותשלום'), seg, err);
}

// ===== סטטוס הסימון במשרד והדיווח לאיגוד =====
function statePart(data, refresh) {
  const a = data.applicant;
  const items = [];
  if (a.officeAcceptedAt) items.push(el('div', { class: 'notice notice-ok admg-state-line' }, icon('checkCircle', { size: 16 }),
    el('span', {}, 'סומן Accepted במשרד', when(a.officeAcceptedAt, a.officeAcceptedBy) ? ` · ${when(a.officeAcceptedAt, a.officeAcceptedBy)}` : '')));
  if (a.unionReportedAt) items.push(el('div', { class: 'notice notice-ok admg-state-line' }, icon('megaphone', { size: 16 }),
    el('span', {}, 'דווח לאיגוד תלמידי הקבוצה', when(a.unionReportedAt, a.unionReportedBy) ? ` · ${when(a.unionReportedAt, a.unionReportedBy)}` : '')));
  if (data.can.accept) items.push(acceptRow(data, refresh));
  return items.length ? el('div', { class: 'admg-state' }, items) : null;
}

function acceptRow(data, refresh) {
  const a = data.applicant;
  const b = button('סמן Accepted במשרד', async () => {
    const { openOfficeAccept } = await import('./screens/adm-office.mjs').catch(() => ({}));
    if (typeof openOfficeAccept !== 'function') { toast('לא ניתן לפתוח את חלון הסימון', { kind: 'error' }); return; }
    openOfficeAccept([{ id: a.id, name: a.name }], { adm: data.can, onDone: refresh });
  }, { variant: 'secondary', iconName: 'checkCircle' });
  return el('div', { class: 'admg-accept-row' },
    el('p', { class: 'muted small' }, data.can.manual ? 'במשרד מסמנים בפורטל שלהם, וכאן רק רושמים שזה נעשה.' : 'התקבל אצלנו ועוד לא סומן Accepted במשרד.'),
    b);
}

// ===== הרשומה במשרד מול הפרטים אצלנו =====
function recordPart(data, rec, refresh) {
  const diffs = (rec.fields ?? []).filter(f => f.state !== 'same');
  const same = (rec.fields ?? []).filter(f => f.state === 'same');
  const head = el('div', { class: 'admg-rec-head' },
    el('div', {},
      el('strong', {}, rec.name || rec.nameEn || '(בלי שם)'),
      rec.nameEn && rec.name ? el('span', { class: 'ltr muted small' }, ` ${rec.nameEn}`) : null,
      el('span', { class: 'muted small' }, ` · מס׳ במשרד ${rec.officeId}`)),
    el('span', { class: `adm-chip admg-state admg-state-${rec.state === 'accepted' ? 'ok' : 'open'}`, title: rec.statusNote || null },
      rec.stateLabel, rec.stateDate ? el('span', { class: 'muted' }, ` · ${fmtDay(rec.stateDate)}`) : null));

  const rowOf = f => el('tr', { class: `admg-cmp-${f.state}` },
    el('th', { scope: 'row' }, f.label),
    el('td', {}, fieldValue(f, f.ours)),
    el('td', {}, fieldValue(f, f.theirs)));
  const table = el('table', { class: 'data admg-cmp-table' },
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'שדה'), el('th', { scope: 'col' }, 'אצלנו'), el('th', { scope: 'col' }, 'במשרד'))),
    el('tbody', {}, diffs.map(rowOf), same.length ? el('tr', { class: 'admg-cmp-more-row' }, el('td', { colspan: 3 },
      el('details', { class: 'admg-cmp-more' }, el('summary', {}, `עוד ${same.length} שדות זהים`), el('table', { class: 'data' }, el('tbody', {}, same.map(rowOf)))))) : null));

  return el('div', { class: 'admg-rec' }, head,
    diffs.length ? el('p', { class: 'muted small admg-cmp-note' }, 'ההבדלים בין מה שאצלנו למה שבמשרד מודגשים.') : el('p', { class: 'muted small' }, 'הפרטים זהים לאלה שאצלנו.'),
    el('div', { class: 'admg-rec-cols' }, el('div', { class: 'table-wrap' }, table), photoPart(data, rec, refresh)));
}

function photoPart(data, rec, refresh) {
  if (!rec.hasPhoto && !rec.photoFile) return null;
  const box = el('div', { class: 'admg-photo' });
  if (rec.photoIsImage === false) {
    put(box, el('p', { class: 'muted small' }, 'במשרד הועלה קובץ שאינו תמונה (ככל הנראה PDF).'),
      el('a', { class: 'btn btn-quiet btn-sm', href: `/api/admissions/office/photo?id=${encodeURIComponent(rec.id)}`, target: '_blank', rel: 'noopener' }, icon('file', { size: 16 }), el('span', { class: 'btn-label' }, 'פתיחת הקובץ')));
    return box;
  }
  if (rec.photoError) { put(box, el('p', { class: 'muted small' }, rec.photoError)); return box; }
  const src = `/api/admissions/office/photo?id=${encodeURIComponent(rec.id)}`;
  const img = el('img', { class: 'admg-photo-img', src, alt: `התמונה מהמשרד של ${rec.name || rec.nameEn}`, loading: 'lazy', decoding: 'async' });
  const note = el('p', { class: 'admg-photo-note' });
  img.addEventListener('error', () => { put(box, el('p', { class: 'muted small' }, 'לא הצלחנו לטעון את התמונה מהמשרד.')); });
  put(box, img, note);
  if (data.can.manage && !data.applicant.hasPhoto) {
    note.append(button('השתמש כתמונת התיק', async () => {
      try { await api('POST', '/api/admissions/office/use-photo', { applicant: data.applicant.id, record: rec.id }); toast('התמונה מהמשרד נקבעה כתמונת התיק'); await refresh(); }
      catch (error) { toast(error.message, { kind: 'error' }); }
    }, { size: 'sm', variant: 'quiet', iconName: 'image' }));
  }
  return box;
}

const fieldValue = (f, v) => {
  if (!v) return el('span', { class: 'muted' }, '—');
  if (f.type === 'phone') return phoneLink(v);
  if (f.type === 'email') return el('span', { class: 'ltr' }, v);
  return el('span', {}, v);
};

function noRecordPart(data) {
  const a = data.applicant;
  const accepted = ['accepted', 'conditional'].includes(a.decision);
  return el('div', { class: 'admg-norecord' }, icon('info', { size: 16 }),
    el('span', {}, accepted ? 'עדיין לא נמצא רישום שלו במשרד הגשמי. ייתכן שעוד לא נרשם שם, או שהרשומה עוד לא שויכה אליו במסך ההתאמות.' : 'אין רישום שלו במשרד הגשמי.'));
}
