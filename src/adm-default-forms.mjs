// קבלת תלמידים: שני טופסי ברירת המחדל.
// השאלות, הנוסחים, האפשרויות ושאלות החובה לקוחים מהשאלון של השנה (27 השאלות של טופס Google) ומגיליון ההמלצות (הסולם ותשע שורות הדירוג),
// עם השיפורים האלה:
//   · נוספו תאריך לידה (לפיו מתאימים בין שאלון, המלצה ורישום במשרד) וטלפונים של ההורים (לא היו בשום מקום).
//   · הישיבה הגדולה נבחרת מרשימה סגורה (19 הישיבות של השנה + "אחר"), במקום משפט חופשי שנכתב ב־270 צורות.
//   · "סמרטפון" ו"התעסקות נוספת" הן שאלות כן / לא, ותיבת טקסט נפתחת רק למי שענה כן.
//   · טלפונים ומיילים הם שדות אמיתיים (נבדקים ומנורמלים). המייל של האם אינו חובה (22% הקלידו את אותה כתובת פעמיים).
//   · חמש ההתחייבויות הן חמישה סימוני אישור עם הנוסח המלא שלהן.
//   · הטופס מחולק לעמודים, במקום עמוד אחד ארוך.
// שתי השאלות על המשפחה והרקע שהיו בגיליון ההמלצות קיימות כאן כבויות ומסומנות "רגיש", עד שהמנהל מחליט אם לשאול ולשמור אותן.
// מנהל ואדמין משנים הכל בבונה השאלות. הטפסים נוצרים כטיוטה שעוד לא פורסמה: האתר הציבורי נפתח רק כשמנהל מפרסם את הטופס.
//
// מזהים קבועים שחלקים אחרים נשענים עליהם (לא לשנות):
//   שאלון: smartphone (yes | no), otherPlans (yes | no), yeshiva (רשימת YESHIVOT)
//   המלצה: rating (שורות: nigleh chassidus kima zmanim hasmada midos chassidish chaver levush · סולם: s1 הטוב ביותר … s6 החלש ביותר),
//          fullDay (full | most | hard), devices (ok | watch), smartphone (no | yes | unsure), howLong (year | trial), semicha (yes | no), years (y84 … y87)
import { cleanDefinition } from '../public/adm-form-core.mjs';

const yesNo = [{ id: 'yes', label: 'כן' }, { id: 'no', label: 'לא' }];

/** הישיבות הגדולות שמהן הגיעו המלצות השנה, לפי מספר התלמידים. אותה רשימה בשאלון (הישיבה שבה למד) ובהמלצה (הישיבה של הממליץ). */
export const YESHIVOT = [
  { id: 'tzfat', label: 'צפת' },
  { id: 'kfar-chabad', label: 'כפר חב״ד' },
  { id: 'kiryat-gat', label: 'קרית גת' },
  { id: 'beit-shemesh', label: 'בית שמש' },
  { id: 'tveria', label: 'טבריה' },
  { id: 'toras-emes', label: 'תורת אמת' },
  { id: 'daas', label: 'דעת' },
  { id: 'kiryat-ata', label: 'קרית אתא' },
  { id: 'darkei-tmimim', label: 'דרכי תמימים תל אביב' },
  { id: 'bucharim', label: 'בוכארים' },
  { id: 'kfar-sitrin', label: 'כפר סיטרין' },
  { id: 'migdal-haemek', label: 'מגדל העמק' },
  { id: 'migdal-haemek-zal', label: 'מגדל העמק, הזאל הקטן' },
  { id: 'rishon', label: 'ראשון לציון' },
  { id: 'or-yehuda', label: 'אור יהודה' },
  { id: 'machon-ran', label: 'מכון ר״ן' },
  { id: 'machon-chassidi', label: 'המכון החסידי טכנולוגי' },
  { id: 'yitzhar', label: 'יצהר' },
  { id: 'brunoy', label: 'ברינוא' },
];

const EMAIL_HELP = 'נא לדייק באיות. זו הכתובת שתשמש את הישיבה לשלוח הודעות במהלך הרישום ובזמן הלימודים.';

const APPLICANT = {
  intro: {
    title: 'שאלון לתלמיד: קבוצה תשפ״ח',
    text: [
      'חצרות קדשנו',
      '',
      'לכבוד התלמיד שי׳',
      'נא למלא את השאלון דלהלן.',
      '',
      'הבהרה:',
      'כל תלמיד הרוצה להתקבל זקוק להמלצה ודיווח אישי שתישלח אלינו ישירות מהישיבה בה לומד.',
      '',
      'לאחרי תהליך ההרשמה צריכים לקבל הודעה מאת ההנהלה שהתקבלו לישיבה.',
      '',
      'הודעה ע״ד קבלה לישיבה, וכן מידע נוסף על שנת הקבוצה הבעל״ט ישלחו מכתובת האימייל admissions@school.example. בכל בקשה ועניין אפשר לפנות להנהלה הרוחנית בכתובת זו.',
      '',
      'בברכה',
    ].join('\n'),
  },
  done: {
    title: 'הטופס התקבל',
    text: [
      'הטופס התקבל במערכת ההרשמה.',
      '',
      'אין קבלה לישיבה עד שמתקבל הודעה רשמית מאת ההנהלה הרוחנית שהתלמיד התקבל.',
      'יחד עם ההודעה על הקבלה לישיבה, יצורף המידע על סידור העניינים הגשמיים.',
      '',
      'באזור האישי באתר הזה אפשר לראות מה התקבל ומה חסר, ולהשלים פרטים.',
      '',
      'לפניות להנהלה הרוחנית יש לכתוב מייל לכתובת:',
      'admissions@school.example',
    ].join('\n'),
  },
  items: [
    { id: 's-student', type: 'section', label: 'פרטי התלמיד' },
    { id: 'lastName', type: 'text', label: 'שם התלמיד משפחה', required: true, role: 'lastName', half: true },
    { id: 'firstName', type: 'text', label: 'שם התלמיד פרטי', required: true, role: 'firstName', half: true, help: 'השם המלא, כולל שם שני אם יש.' },
    { id: 'nickname', type: 'text', label: 'כינוי (אם שונה מהשם הפרטי)', role: 'nickname', half: true },
    { id: 'birthDate', type: 'date', label: 'תאריך לידה', required: true, role: 'birthDate', half: true, help: 'התאריך הלועזי. התאריך העברי מוצג לצידו לבדיקה.' },
    { id: 'photo', type: 'photo', label: 'נא להעלות תמונה ברורה ועדכנית (לא תמונת דרכון, רישיון וכיו״ב)', required: true, role: 'photo' },
    { id: 'phone', type: 'phone', label: 'מספר טלפון נייד של תלמיד (באם יש)', role: 'phone', half: true },
    { id: 'email', type: 'email', label: 'כתובת אימייל של התלמיד (אם יש)', role: 'email', half: true },
    { id: 'city', type: 'text', label: 'עיר מגורים', required: true, role: 'city', half: true },

    { id: 's-parents', type: 'section', label: 'פרטי ההורים' },
    { id: 'fatherName', type: 'text', label: 'שם האב', required: true, role: 'fatherName', half: true },
    { id: 'motherName', type: 'text', label: 'שם האם', required: true, role: 'motherName', half: true },
    { id: 'fatherPhone', type: 'phone', label: 'מספר טלפון נייד של האב', role: 'fatherPhone', half: true },
    { id: 'motherPhone', type: 'phone', label: 'מספר טלפון נייד של האם', role: 'motherPhone', half: true },
    { id: 'fatherEmail', type: 'email', label: 'כתובת אימייל שימושית של האב', required: true, role: 'fatherEmail', half: true, help: EMAIL_HELP },
    { id: 'motherEmail', type: 'email', label: 'כתובת אימייל שימושית של האם', role: 'motherEmail', half: true, help: 'אם שונה מהכתובת של האב. נא לדייק באיות.' },

    { id: 's-yeshiva', type: 'section', label: 'ישיבות ולימודים' },
    { id: 'yeshivaKetana', type: 'text', label: 'שם הישיבה קטנה (באם יותר מאחד, נא לציין ובאיזה שנים)', required: true, role: 'yeshivaKetana' },
    { id: 'yeshiva', type: 'select', label: 'שם הישיבה גדולה', required: true, role: 'yeshiva', options: YESHIVOT, allowOther: true, help: 'הישיבה שבה אתה לומד עכשיו. אם היא לא ברשימה, בחר "אחר" וכתוב את שמה.' },
    { id: 'yeshivaGedolaMore', type: 'text', label: 'באם למדת ביותר מישיבה גדולה אחת, נא לציין באיזה ישיבות ובאיזה שנים' },
    { id: 'staffContact', type: 'text', label: 'איש צוות מהישיבה (או רב אחר) שהתלמיד עמו בקשר אישי', required: true },
    { id: 'friends', type: 'text', label: 'שם של חבר(ים)', required: true, role: 'friends' },
    { id: 'chassidusFrom', type: 'longtext', label: 'ממי שמעת שיעורים בחסידות בשנת ה׳תשפ״ז', required: true },
    { id: 'chassidusWhat', type: 'longtext', label: 'איזה חומר בחסידות. נא לפרט', required: true },
    { id: 'niglehFrom', type: 'longtext', label: 'ממי שמעת שיעורים בנגלה בשנת ה׳תשפ״ז', required: true },
    { id: 'niglehWhat', type: 'longtext', label: 'איזה חומר בנגלה. נא לפרט', required: true },

    { id: 's-year', type: 'section', label: 'שנת הקבוצה' },
    { id: 'otherPlans', type: 'choice', label: 'האם אתה מתכנן איזה התעסקות חוץ מלימוד התורה בשנת הקבוצה?', required: true, options: yesNo },
    { id: 'otherPlansWhat', type: 'longtext', label: 'נא לפרט איזה התעסקות ומדוע', required: true, showIf: { item: 'otherPlans', op: 'is', value: ['yes'] } },
    { id: 'smartphone', type: 'choice', label: 'האם אתה מחזיק ברשותך סמרטפון מחוץ לישיבה?', required: true, options: yesNo },
    { id: 'smartphoneWhat', type: 'longtext', label: 'נא לפרט (איזה מכשיר, ולאיזה צורך)', showIf: { item: 'smartphone', op: 'is', value: ['yes'] } },

    // פרטים רגישים: נשמרים מוצפנים ונראים רק להנהלת הקבלה, בהסכמה מפורשת של התלמיד (החלטת המנהל 20.11.2026)
    { id: 's-private', type: 'section', label: 'פרטים אישיים נוספים', help: 'הפרטים בעמוד הזה נשמרים מוצפנים, ורק הנהלת הישיבה רואה אותם.' },
    { id: 'idNumber', type: 'text', label: 'מספר תעודת זהות (אם יש)', sensitive: true, half: true },
    { id: 'passportNumber', type: 'text', label: 'מספר דרכון (אם יש)', sensitive: true, half: true },
    { id: 'medical', type: 'longtext', label: 'מידע רפואי שחשוב שההנהלה תדע (מחלות, רגישויות, תרופות קבועות)', sensitive: true, help: 'לא חובה. המידע עוזר לנו לדאוג לך כראוי.' },
    { id: 'privacyConsent', type: 'consent', required: true,
      label: 'אני מאשר/ת שהישיבה תשמור את הפרטים שבטופס, כולל מספר זהות, דרכון ומידע רפואי, בצורה מוצפנת ולצורך הטיפול בי בלבד.' },

    { id: 's-terms', type: 'section', label: 'התחייבות', help: 'נא לקרוא כל סעיף ולסמן.' },
    { id: 'termsDevices', type: 'consent', required: true,
      label: 'מכשירים: הנני נרשם לישיבה בהסכמה מלאה שבאם אתקבל לישיבה, לא אחזיק שום מכשיר חכם בלי רשות מהמשגיח, ומראש. הן טלפון הן מחשב הן טבלט או כל כיו״ב. ובאם אחזיק בלי רשות אפילו מסונן - המכשיר יוחרם, ולא יוחזר בלי תשלום קנס.' },
    { id: 'termsStudent', type: 'consent', required: true,
      label: 'תלמיד: הנני מבין שההגעה להיות בבית חיינו לשנת הקבוצה פירושה - להגיע לישיבת תומכי תמימים שבבית חיינו, והנני נרשם לישיבה בכוונה להיות חניך של הנהלת הישיבה.' },
    { id: 'termsBetween', type: 'consent', required: true,
      label: 'בין הסדרים: הנני מבין שכתלמיד הישיבה הריני נתון תחת אחריות ההנהלה גם בין הסדרים כולל שבת ויו״ט שלכן לא אסע לשום מקום בלי רשות ולא אתנהג גם בין הסדרים אלא כהדרכת ההנהלה.' },
    { id: 'termsBeisChayenu', type: 'consent', required: true,
      label: 'בית חיינו: הנני מבין שבית חיינו אינו במרות התלמידים כלל וכלל ולא אתעסק בשום הנהגה שאינה תואמת לרוח ההנהגה האחראית. וכן בשאר השכונה ובכל האזור.' },
    { id: 'termsPeriods', type: 'consent', required: true,
      label: 'הנני מבין שהשנה בקבוצה מחולק לתקופות. כשבסיום כל תקופה רק מי שהצליח לעמוד בלימודים זכאי להמשיך לתקופה הבאה.' },
    { id: 'notes', type: 'longtext', label: 'הערות ובקשות מיוחדות' },
    { id: 'closing', type: 'info', label: '', help: 'ונזכה לוהיו עיניך רואות את מוריך והוא יגאלנו ויורנו תורה חדשה שמאתי תצא תיכף ומיד ממש' },
  ],
};

// הסולם של הממליץ כפי שהיה בגיליון: שש מילים, מהטוב ביותר לחלש ביותר. המזהים s1 … s6 קבועים: הצעת הדרגה (חלק D) מחושבת לפי המיקום בסולם.
const RATING = [
  { id: 's1', label: 'מצוין מאוד' }, { id: 's2', label: 'מצוין' }, { id: 's3', label: 'טוב מאוד' },
  { id: 's4', label: 'טוב' }, { id: 's5', label: 'ממוצע' }, { id: 's6', label: 'חלש' },
];

const RECOMMENDATION = {
  intro: {
    title: 'המלצה ודיווח אישי על תלמיד: קבוצה תשפ״ח',
    text: [
      'לכבוד הנהלת הישיבה שיחיו.',
      'כל תלמיד הרוצה להתקבל לשנת הקבוצה זקוק להמלצה ודיווח אישי שנשלחים אלינו ישירות מהישיבה שבה הוא לומד. נא למלא טופס אחד על כל תלמיד.',
      'ההמלצה מגיעה להנהלה הרוחנית בלבד, ואינה מוצגת לתלמיד.',
      'אחרי שליחת המלצה אפשר למלא המלצה על תלמיד נוסף, בלי להקליד שוב את הפרטים שלכם.',
    ].join('\n'),
  },
  done: { title: 'ההמלצה התקבלה', text: 'תודה רבה. ההמלצה הגיעה להנהלה הרוחנית.\nלפניות: admissions@school.example' },
  items: [
    { id: 's-rec', type: 'section', label: 'פרטי הממליץ' },
    { id: 'recName', type: 'text', label: 'חתימה: שם הממליץ', required: true, role: 'recName', half: true },
    { id: 'recRole', type: 'text', label: 'תפקיד (ראש ישיבה, משפיע, מגיד שיעור)', required: true, role: 'recRole', half: true },
    { id: 'recYeshiva', type: 'select', label: 'ישיבת', required: true, role: 'recYeshiva', options: YESHIVOT, allowOther: true, half: true },
    { id: 'recPhone', type: 'phone', label: 'טלפון', role: 'recPhone', half: true },
    { id: 'recEmail', type: 'email', label: 'כתובת אימייל', role: 'recEmail', half: true },

    { id: 's-student', type: 'section', label: 'התלמיד' },
    { id: 'lastName', type: 'text', label: 'שם משפחה', required: true, role: 'lastName', half: true },
    { id: 'firstName', type: 'text', label: 'שם פרטי', required: true, role: 'firstName', half: true, help: 'נא לכתוב את השם הפרטי המלא, בלי ראשי תיבות.' },
    { id: 'birthDate', type: 'date', label: 'תאריך לידה של התלמיד (אם ידוע)', role: 'birthDate', half: true, help: 'עוזר לנו לחבר את ההמלצה לשאלון של התלמיד.' },
    { id: 'years', type: 'multi', label: 'למד אצלכם בשנים:', required: true,
      options: [{ id: 'y84', label: 'תשפ״ד' }, { id: 'y85', label: 'תשפ״ה' }, { id: 'y86', label: 'תשפ״ו' }, { id: 'y87', label: 'תשפ״ז' }] },
    { id: 'niglehTeacher', type: 'text', label: 'מגיד שיעור נגלה', half: true },
    { id: 'niglehMaterial', type: 'text', label: 'חומר לימודים נגלה לעיונא', half: true },
    { id: 'chassidusTeacher', type: 'text', label: 'מגיד שיעור בחסידות', half: true },
    { id: 'semicha', type: 'choice', label: 'התחיל סמיכה?', options: yesNo, half: true },

    { id: 's-rating', type: 'section', label: 'הערכה', help: 'נא לסמן בכל שורה את ההערכה המתאימה.' },
    { id: 'rating', type: 'grid', label: 'מצבו של התלמיד', required: true, scale: RATING, rows: [
      { id: 'nigleh', label: 'מצבו בלימוד נגלה' },
      { id: 'chassidus', label: 'מצבו בלימוד חסידות' },
      { id: 'kima', label: 'מצבו בקימה בבוקר' },
      { id: 'zmanim', label: 'בשמירת הזמנים' },
      { id: 'hasmada', label: 'בשקידה והתמדה' },
      { id: 'midos', label: 'מדות / מזג' },
      { id: 'chassidish', label: 'בהנהגה חסידית' },
      { id: 'chaver', label: 'בין אדם לחבירו' },
      { id: 'levush', label: 'לבוש / תספורת חסידית' },
    ] },
    { id: 'fullDay', type: 'choice', label: 'מסוגל ללמוד כל היום', required: true,
      options: [{ id: 'full', label: 'מסוגל ללמוד כל היום' }, { id: 'most', label: 'רוב היום' }, { id: 'hard', label: 'מתקשה' }] },
    { id: 'devices', type: 'choice', label: 'ציות מכשירים', required: true, options: [{ id: 'ok', label: 'לכתחילה' }, { id: 'watch', label: 'צריך מעקב' }] },
    { id: 'smartphone', type: 'choice', label: 'סמרטפון מחוץ לישיבה', required: true, options: [{ id: 'no', label: 'לא' }, { id: 'yes', label: 'כן' }, { id: 'unsure', label: 'ספק' }] },
    // שתי השאלות הבאות היו בגיליון של השנה. הן נוגעות לענייני משפחה, ולכן מסומנות "רגיש": נשמרות מוצפנות ונראות רק להנהלת הקבלה (המנהל החליט לשאול ולשמור אותן, 20.11.2026).
    // כמו בגיליון של השנה: מצב משפחה = רשימה סגורה, רקע = בחירה מרובה (עם "אחר" למקרים הנדירים)
    { id: 'family', type: 'select', label: 'מצב משפחה', sensitive: true, allowOther: true,
      options: [{ id: 'regular', label: 'רגיל' }, { id: 'divorced', label: 'הורים גרושים' }, { id: 'orphan', label: 'יתום' }] },
    { id: 'background', type: 'multi', label: 'רקע', sensitive: true, allowOther: true,
      options: [{ id: 'parents', label: 'ההורים לוקחים אחריות מלאה עליו בגו״ר' }, { id: 'yeshiva', label: 'ישיבתינו לוקחת האחריות במקום ההורים' }] },
    { id: 'howLong', type: 'choice', label: 'לכמה זמן ממליצים שיסע לכאן', required: true, options: [{ id: 'year', label: 'שנה מלאה' }, { id: 'trial', label: 'ניסיון לתקופה ובהמשך להכריע' }] },
    { id: 'notes', type: 'longtext', label: 'הערות' },
    { id: 'sign', type: 'consent', label: 'אני מאשר שהפרטים נכונים, ושמילאתי את ההמלצה בעצמי.', required: true },
  ],
};

export const DEFAULT_FORMS = [
  { id: 'applicant', kind: 'applicant', slug: 'rishum', title: 'שאלון לתלמיד', definition: APPLICANT,
    settings: { verify: 'start', channels: ['sms', 'whatsapp', 'email'], editAfter: 'missing' } },
  { id: 'recommendation', kind: 'recommendation', slug: 'hamlatza', title: 'המלצת ראש ישיבה', definition: RECOMMENDATION,
    settings: { verify: 'start', channels: ['sms', 'whatsapp', 'email'], editAfter: 'none' } },
];

/**
 * יוצר את טופסי ברירת המחדל שעוד אינם קיימים. בטוח לקריאה חוזרת, ואינו נוגע בטופס שכבר קיים.
 * publish: לפרסם מיד (להדגמה ולבדיקות). בלי זה הטופס נוצר כטיוטה, והאתר הציבורי סגור עד שמנהל מפרסם.
 * @returns {Promise<string[]>} מזהי הטפסים שנוצרו
 */
export async function ensureDefaultForms(db, { publish = false, by = null } = {}) {
  const have = new Set((await db.query('SELECT id FROM adm_forms')).rows.map(r => r.id));
  const made = [];
  for (const f of DEFAULT_FORMS) {
    if (have.has(f.id)) continue;
    const def = cleanDefinition(f.definition);
    await db.tx(async q => {
      await q.query(`INSERT INTO adm_forms (id, kind, slug, title, draft, published, version, is_open, settings, updated_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id) DO NOTHING`,
        [f.id, f.kind, f.slug, f.title, JSON.stringify(def), publish ? JSON.stringify(def) : null, publish ? 1 : 0, publish, JSON.stringify(f.settings), by]);
      if (publish) await q.query('INSERT INTO adm_form_versions (form_id, version, definition, published_by) VALUES ($1, 1, $2, $3) ON CONFLICT DO NOTHING', [f.id, JSON.stringify(def), by]);
    });
    made.push(f.id);
  }
  return made;
}
