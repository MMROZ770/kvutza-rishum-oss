// חיפוש לפי שם, כולל קיצורים מקובלים. בדעתא שמות רבים רשומים בקיצור (מ"מ, יי"צ, ש"ז),
// ולכן חיפוש של "מנחם מענדל" צריך למצוא גם את מי שרשום כ־מ"מ, ולהפך.
// הקובץ זהה ב־public/ וב־src/ (הדפדפן והשרת משתמשים באותו כלל).

const ABBR = {
  ממ: 'מנחם מענדל', ייצ: 'יוסף יצחק', יוצ: 'יוסף יצחק', שז: 'שניאור זלמן', שנז: 'שניאור זלמן',
  שדב: 'שלום דובער', לויצ: 'לוי יצחק', דב: 'דובער',
};
const bare = text => String(text ?? '').replace(/["״׳'`]/g, '').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

/** השם עם קיצורים פתוחים: "כהן מ"מ (בריי"צ)" -> "כהן מנחם מענדל בר יוסף יצחק" */
export function expandName(text) {
  return bare(text).split(' ').filter(Boolean).map(token => {
    if (ABBR[token]) return ABBR[token];
    if (token.startsWith('בר') && ABBR[token.slice(2)]) return `בר ${ABBR[token.slice(2)]}`;
    return token;
  }).join(' ');
}

/** מחרוזת לחיפוש: השם כפי שהוא, בלי גרשיים, ועם הקיצורים פתוחים */
export const searchKey = (...parts) => { const raw = parts.filter(Boolean).join(' '); return `${raw.toLowerCase()} ${bare(raw)} ${expandName(raw)}`; };

/** האם כל מילות החיפוש נמצאות בשם (בכל אחת מהצורות) */
export function nameHit(key, query) {
  const words = bare(query).split(' ').filter(Boolean);
  if (!words.length) return true;
  const expanded = expandName(query);
  return words.every(w => key.includes(w)) || key.includes(expanded);
}

/** האם השם מתאים לחיפוש */
export const nameMatches = (name, query) => nameHit(searchKey(name), query);
// ===== שם מלא ושם לתצוגה =====
// השם לתצוגה (במסד התלמידים ובמסך הרישום) הוא כפי שהיה בדעתא, למשל מ"מ. השם המלא מוצג בכרטיס התלמיד.
// לתלמיד חדש השם לתצוגה מחושב מהשם המלא לפי הקיצורים הנהוגים, ואפשר לשנות אותו ידנית.
const SHORT_FORMS = [['מנחם מענדל', 'מ"מ'], ['שניאור זלמן', 'שנ"ז'], ['יוסף יצחק', 'יי"צ'], ['לוי יצחק', 'לוי"צ'], ['שלום דובער', 'שד"ב']];

/** שם פרטי לתצוגה מתוך השם המלא: "מנחם מענדל" -> מ"מ, "לוי יצחק" -> לוי"צ. שמות אחרים נשארים כמו שהם. */
export function shortFirstName(full) {
  let s = ` ${String(full ?? '').replace(/\s+/g, ' ').trim()} `;
  for (const [long, short] of SHORT_FORMS) s = s.split(` ${long} `).join(` ${short} `);
  return s.trim();
}

/** שם פרטי מלא מתוך השם לתצוגה: מ"מ -> "מנחם מענדל". סוגריים שנוספו להבחנה בין שמות זהים נשמטים. */
export function fullFirstName(display) {
  return String(display ?? '').replace(/\s*\([^()]*\)/g, ' ').split(/\s+/).filter(Boolean)
    .map(token => (/["״]/.test(token) && ABBR[token.replace(/["״׳'`]/g, '')]) || token).join(' ');
}
