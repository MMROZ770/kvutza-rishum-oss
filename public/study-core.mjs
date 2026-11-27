// חומר לימוד לכל סדר: הלוגיקה המשותפת לדפדפן ולשרת (בלי DOM).
// רשומה: { id, sederId, studentId, chavrutaId, material, detail, sort, source }
//   chavrutaId בלי studentId = חומר של הזוג, מופיע אצל שניהם.
//   studentId בלי chavrutaId = חומר אישי.
//   שניהם                    = חומר אישי שלו עם החברותא הזו, שגובר אצלו על החומר של הזוג.

export const MATERIAL_MAX = 80;
export const DETAIL_MAX = 160;
export const SOURCES = ['staff', 'form', 'connector', 'assistant', 'portal'];
export const SOURCE_LABEL = { staff: 'צוות', form: 'מהטופס', connector: 'חיבור', assistant: 'העוזר', portal: 'האזור האישי' };

const HEB = 'א-ת';

/** ניקוי לשמירה ולתצוגה: רווחים, סימני כיווניות, וגרשיים עבריים במקום מרכאות (תרס"ו ← תרס״ו) */
export function cleanMaterial(value, max = MATERIAL_MAX) {
  let t = String(value ?? '').replace(/[‎‏‪-‮⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();
  t = t.replace(new RegExp(`([${HEB}])(?:''|"|“|”)(?=[${HEB}])`, 'g'), '$1״')
    .replace(new RegExp(`([${HEB}])['’](?=[\\s,.;:)\\-]|$)`, 'g'), '$1׳');
  return t.slice(0, max).trim();
}

/** מפתח להשוואה ולקיבוץ: בלי גרשיים, פיסוק וסופיות, כך ש"תרסו" = "תרס״ו" ו"פסחים." = "פסחים" */
export function materialKey(value) {
  return cleanMaterial(value, 200).toLowerCase()
    .replace(/[׳״"'`’“”]/g, '')
    .replace(/[\-–—.,:;()[\]/]/g, ' ')
    .replace(/ך/g, 'כ').replace(/ם/g, 'מ').replace(/ן/g, 'נ').replace(/ף/g, 'פ').replace(/ץ/g, 'צ')
    .replace(/\s+/g, ' ').trim();
}

/** טקסט של רשומה אחת: "גמרא פסחים (עם גפ״ת)" */
export const entryText = item => `${item.material}${item.detail ? ` (${item.detail})` : ''}`;

/**
 * חומר הלימוד של תלמיד בסדר, כפי שהוא רואה אותו: החומר של הזוגות שלו (אם אין לו חומר אישי עם אותה חברותא) ואחריו החומר האישי.
 * data: { pairs: [{ id, sederId, a, b, ended }], study: [רשומה] }
 * @returns {{ item: object, shared: boolean, pair: object|null, partnerId: string|null }[]}
 */
export function studyOf(data, studentId, sederId) {
  const items = data.study ?? [];
  const pairs = new Map((data.pairs ?? []).filter(p => !p.ended && p.sederId === sederId && (p.a === studentId || p.b === studentId)).map(p => [p.id, p]));
  const own = items.filter(x => !x.ended && x.sederId === sederId && x.studentId === studentId);
  const overridden = new Set(own.filter(x => x.chavrutaId && pairs.has(x.chavrutaId)).map(x => x.chavrutaId));
  const shared = items.filter(x => !x.ended && !x.studentId && pairs.has(x.chavrutaId) && !overridden.has(x.chavrutaId));
  return [...shared, ...own].map(item => {
    const pair = item.chavrutaId ? pairs.get(item.chavrutaId) ?? null : null;
    return { item, shared: !item.studentId, pair, partnerId: pair ? (pair.a === studentId ? pair.b : pair.a) : null };
  }).sort((x, y) => (pairOrder(x) - pairOrder(y)) || (x.item.sort ?? 0) - (y.item.sort ?? 0) || x.item.id - y.item.id);
}
const pairOrder = e => (e.pair ? 0 : 1);

/** לכל תלמיד ולכל סדר: רשימת החומרים (לסינון, לעמודה ולמניין). מפה studentId → Map(sederId → [entry]) */
export function studyIndex(data, studentIds) {
  const out = new Map();
  const sedarim = [...new Set((data.study ?? []).map(x => x.sederId))];
  for (const id of studentIds) {
    const per = new Map();
    for (const sid of sedarim) { const list = studyOf(data, id, sid); if (list.length) per.set(sid, list); }
    if (per.size) out.set(id, per);
  }
  return out;
}

/** "ח״ב: המשך תרס״ו מסלול א; נ״ב: גמרא פסחים" */
export function studyText(per, sedarim) {
  if (!per) return '';
  return sedarim.filter(s => per.has(s.id)).map(s => `${s.shortName || s.name}: ${per.get(s.id).map(e => entryText(e.item)).join(', ')}`).join('; ');
}

/**
 * השמות האחידים: לכל מפתח, הכתיב הנפוץ ביותר ומספר הרשומות. מהנפוץ לנדיר.
 * @returns {{ key: string, name: string, count: number }[]}
 */
export function materialNames(items) {
  const by = new Map();
  for (const x of items) {
    if (x.ended) continue;
    const key = materialKey(x.material);
    if (!key) continue;
    const g = by.get(key) ?? { key, count: 0, spell: new Map() };
    g.count++;
    const spelling = cleanMaterial(x.material);
    g.spell.set(spelling, (g.spell.get(spelling) ?? 0) + 1);
    by.set(key, g);
  }
  return [...by.values()].map(g => ({ key: g.key, name: [...g.spell].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'he'))[0][0], count: g.count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'he'));
}
