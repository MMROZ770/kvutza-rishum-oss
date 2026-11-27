// הטאבלטים ואפליקציית האנדרואיד: כלים לחיבור MCP (src/mcp.mjs) ולעוזר הפנימי (src/ai.mjs).
// הכל עובר דרך אותם נתיבים ואותן בדיקות הרשאה כמו מסך הטאבלטים (devices.manage). העלאת קובץ APK נשארת במסך עצמו.
import { LIST_COLS, withMeshFields } from './mesh.mjs';
import { sharedWifi } from './shared-wifi.mjs';
import { wifiReveals } from './android.mjs';
import { revokeOneText } from '../public/revoke-text.mjs';
import { minutesText, phoneIdleLabel } from '../public/idle-text.mjs';
import { screenOffMinutes, phoneIdleMinutes } from './tablet-signin.mjs';
import { getSetting } from './store.mjs';

const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });

/** what a tablet reports, short: version, lock, waiting marks, last report, update state */
function brief(d, now = new Date()) {
  const n = d.native_info ?? null;
  const released = d.kiosk_released_until && new Date(d.kiosk_released_until) > now;
  return { id: d.id, label: d.label, active: !d.revoked_at, lastSeen: d.last_seen_at ?? undefined,
    // round 22: a phone of the Play app, or a tablet (or a browser); whose phone it is
    kind: d.kind === 'phone' ? 'phone' : 'tablet', phoneOf: d.kind === 'phone' ? d.mesh_user_name ?? undefined : undefined,
    // round 22: may it hold the personal codes; for a phone: marked trusted by a manager, and the last Play Integrity verdict
    personalCodes: d.codes_allowed ?? undefined,
    ...(d.kind === 'phone' ? { trusted: !!d.phone_trusted, playIntegrity: d.integrity_at ? { ok: d.integrity_ok === true, valid: !!d.integrity_valid, at: d.integrity_at,
      device: d.integrity_verdict?.device ?? undefined, app: d.integrity_verdict?.app ?? undefined } : 'not checked' } : {}),
    app: n ? { version: n.app ?? undefined, versionCode: n.versionCode ?? undefined, model: n.model ?? undefined, kiosk: n.kiosk ? (released ? `released until ${new Date(d.kiosk_released_until).toISOString()}` : 'locked') : 'not a kiosk',
      pending: n.pending ?? undefined, battery: n.battery ?? undefined, charging: n.charging ?? undefined, wifi: n.wifi ?? undefined, update: n.update ?? undefined, reportedAt: d.native_seen_at ?? undefined } : undefined,
    // round 11: approved for the registrars' list, and whether its reports are signed by the app's own key
    registrarsApproved: d.registrars_approved ?? undefined, signedReports: d.native_key_bound ?? (d.native_key !== undefined ? !!d.native_key : undefined),
    // round 22: the Bluetooth mesh (src/mesh.mjs): member or not, Bluetooth on, the members it saw lately, what it delivered for others
    // today (by its report and by the server's count), what it holds for others now, and its own marks another device delivered today
    mesh: { member: !!d.mesh_member, bluetooth: n?.bluetooth ?? undefined, peers: d.mesh_peers?.length ? d.mesh_peers : undefined,
      relayedTodayReported: n?.meshRelayedToday ?? undefined, relayedToday: d.relayed_today ?? 0, heldForOthers: n?.meshHeld ?? undefined, viaOthersToday: d.via_others_today ?? 0 } };
}

export function androidMcpTools() {
  return [
    { name: 'tablets_status', title: 'הטאבלטים ואפליקציית האנדרואיד', description: 'כל המכשירים הרשומים: סוג (טאבלט או טלפון, ושל מי הטלפון), גרסת האפליקציה, נעול או משוחרר (קיוסק), רישומים שממתינים במכשיר, סוללה וטעינה, רשת Wi‑Fi, מצב העדכון האחרון ומתי דיווח, ורשת הבלוטוס (mesh: חבר ברשת, בלוטוס דלוק, מכשירים שנראו, כמה העביר היום בשביל אחרים, כמה מחזיק בשביל אחרים, כמה רישומים שלו הגיעו היום דרך מכשיר אחר). וגם הגרסה שהטאבלטים מקבלים והגרסאות שהועלו (versionCode, למי הופצו, נעצרו).', perm: 'devices.manage',
      input: obj({}),
      run: async (_a, api) => {
        const [{ devices }, android] = await Promise.all([api.call('GET /api/devices'), api.call('GET /api/devices/android')]);
        return { devices: devices.map(d => brief(d)), latestForAll: android.release, releases: android.releases, localPinSet: android.pinSet };
      } },
    // round 22: revoking a device (a tablet, a browser or a phone of the Play app), as "ביטול מכשיר" on the tablets screen
    { name: 'device_revoke', title: 'ביטול מכשיר', description: 'ביטול מכשיר רשום (טאבלט, דפדפן או טלפון): רישומים חדשים ממנו לא יתקבלו יותר, והוא יוצא מרשת הבלוטוס. רישומים שנחתמו בו לפני הביטול עדיין מתקבלים כשהוא שולח אותם בעצמו. אפליקציית האנדרואיד (מגרסה 1.6.2), כשהיא שומעת שהמכשיר בוטל, מנסה קודם לשלוח את הרישומים שממתינים (עד דקה, כשיש רשת), ואחר כך מוחקת מהמכשיר את הנתונים המקומיים: רשימת הקודים האישיים, סיסמאות Wi‑Fi ונתוני המערכת. מה שלא נשלח נמחק, והמספר נרשם ביומן הפעולות כשהמכשיר מדווח (device.wipe, הדיווח שלפני המחיקה; לא ברשת הביטחון של יממה, ולא בלי מפתח אפליקציה מקושר). מגרסה 1.7.0: מחיקה שלא הושלמה אחרי שלושה ניסיונות לא מוצגת במכשיר כ"נמחקו", ונרשמת ביומן גם כ־device.wipe_incomplete. אפליקציה בגרסה ישנה יותר (versionCode עד 34, ב־tablets_status) לא מוחקת כלום, וגם עדכון אחרי הביטול לא מבטיח מחיקה (טאבלט שבוטל לא מקבל עדכון מרחוק): כדי שיימחקו, מעדכנים לפני הביטול. אין ביטול לביטול: מכשיר שבוטל צריך להירשם מחדש. deviceId מ־tablets_status.', perm: 'devices.manage', write: true, destructive: true, idempotent: true,
      input: obj({ deviceId: s('מזהה המכשיר') }, ['deviceId']),
      run: (a, api) => api.call('POST /api/devices/revoke', { body: { deviceId: a.deviceId } }) },
    // round 22: "a trusted device" for a phone: opens the personal codes on it without Play Integrity (the same permission as approving a tablet)
    { name: 'phone_trusted_set', title: 'טלפון מהימן (קוד אישי בטלפון)', description: 'סימון טלפון של אפליקציית Play כ"מכשיר מהימן": הטלפון מקבל את רשימת החשבונות עם קוד אישי (גיבובי הקודים, ולכל אחד חיבור קבוע), כמו טאבלט מנוהל, גם בלי אימות Play Integrity. רק לטלפון שאושר אחרי כניסה (חבר ברשת). trusted: false מבטל: בדיווח הבא הטלפון מוחק את הרשימה וכל החשבונות יוצאים ממנו. הסימון שייך למפתח שיש לטלפון עכשיו: אחרי התקנה מחדש מסמנים שוב. deviceId מ־tablets_status.', perm: 'devices.manage', write: true, idempotent: true,
      input: obj({ deviceId: s('מזהה הטלפון'), trusted: { type: 'boolean', description: 'true = מהימן, false = ביטול הסימון' } }, ['deviceId', 'trusted']),
      run: (a, api) => api.call('POST /api/devices/trusted', { body: { deviceId: a.deviceId, trusted: a.trusted } }) },
    { name: 'tablet_kiosk', title: 'שחרור או נעילה של טאבלט', description: 'שחרור טאבלט נעול לזמן מוגבל (minutes, עד שבוע), או נעילה מחדש מיד (minutes: 0). הטאבלט מקבל את השינוי בדיווח הבא שלו (עד דקה), אם הוא מחובר. deviceId מ־tablets_status.', perm: 'devices.manage', write: true, idempotent: true,
      input: obj({ deviceId: s('מזהה המכשיר'), minutes: { type: 'integer', minimum: 0, maximum: 10080, description: '0 = נעילה מיד' } }, ['deviceId', 'minutes']),
      run: (a, api) => api.call('POST /api/devices/kiosk', { body: { deviceId: a.deviceId, minutes: a.minutes } }) },
    { name: 'app_release_rollout', title: 'הפצת גרסה של האפליקציה', description: 'שינוי ההפצה של גרסה שהועלתה במסך הטאבלטים: all = לכל הטאבלטים, target = רק למכשירים שב־devices (ניסיון), withdraw = עצירה (מי שעוד לא התקין לא יקבל), resume = חידוש. הטאבלטים מתקינים לבד, בלי לגעת בהם, כשאין רישומים שממתינים לשליחה.', perm: 'devices.manage', write: true, idempotent: true,
      input: obj({ versionCode: { type: 'integer' }, action: s('פעולה', { enum: ['all', 'target', 'withdraw', 'resume'] }), devices: { type: 'array', items: { type: 'string' }, description: 'ל־target: מזהי המכשירים' } }, ['versionCode', 'action']),
      run: (a, api) => api.call('POST /api/devices/android/release-state', { body: { versionCode: a.versionCode, action: a.action, devices: a.devices } }) },

    // ----- round 11/16: personal codes for the tablets (formerly registrar codes), and the sign-in policy (src/tablet-signin.mjs) -----
    { name: 'signin_policy', title: 'מדיניות הכניסה לפי תפקיד', description: 'איך כל תפקיד נכנס ברשת (online: password, code = קוד חד־פעמי, passkey; באתר אין כניסה בקוד אישי) ואחרי כמה דקות בלי שימוש טאבלט חוזר למסך "מי רושם עכשיו?" (idleMinutes, 0 = לא חוזר לבד; לא בטלפון). תפקיד בלי כלל: הכל מותר. וגם הגדרות הטאבלטים והטלפונים: screenOffMinutes (כיבוי המסך בטאבלטים), phoneIdleMinutes (חזרה למסך הקוד בטלפון של אפליקציית Play, או לדף הכניסה בטלפון בלי רשימת קודים: לכל מי שמחובר באפליקציה, גם בקוד חד־פעמי או במפתח גישה מגרסה 1.7.0, במקום idleMinutes של התפקיד ובמקום השעה של האתר; 0 = רק ב"יציאה"; ברירת מחדל 720 = 12 שעות), allCodes. רושמים בטאבלטים נכנסים בקוד רושם (tablet_code_set).', perm: 'settings.manage',
      input: obj({}), run: (_a, api) => api.call('GET /api/signin-policy') },
    { name: 'signin_policy_set', title: 'קביעת מדיניות כניסה לתפקיד', description: 'קביעת הכלל לתפקיד (למשל registrar): online (מערך מתוך password, code, passkey), idleMinutes (רק בטאבלטים; הטלפון לפי phoneIdleMinutes ב־tablet_settings_set). שדה שלא נשלח נשאר כמו שהיה. הקוד האישי עובד רק בטאבלטים המנוהלים ובטלפון. clear: true מוחק את הכלל (הכל מותר). אי אפשר להגביל את התפקיד של מי שקובע.', perm: 'settings.manage', write: true, idempotent: true,
      input: obj({ role: s('התפקיד', { enum: ['registrar', 'mashgiach', 'rav_kita', 'manager', 'admin'] }), online: { type: 'array', items: { type: 'string', enum: ['password', 'code', 'passkey'] } },
        idleMinutes: { type: 'integer', minimum: 0, maximum: 1440 }, clear: { type: 'boolean' } }, ['role']),
      run: (a, api) => api.call('POST /api/signin-policy', { body: { role: a.role, rule: a.clear ? null : { online: a.online, idleMinutes: a.idleMinutes } } }) },
    { name: 'tablet_code_set', title: 'קוד אישי לטאבלטים', description: 'קביעה או מחיקה של הקוד האישי של משתמש (4 עד 12 ספרות, לא קוד פשוט כמו 1234). רושם עם קוד מופיע בכל הטאבלטים המנוהלים ונכנס בהם בבחירת השם והקוד, גם בלי אינטרנט. code: null מוחק את הקוד, והרושם יוצא מכל הטאבלטים. userId מ־users_list.', perm: 'users.manage', write: true, destructive: true, idempotent: true,
      input: obj({ userId: s('מזהה המשתמש'), code: { type: ['string', 'null'], description: '4 עד 12 ספרות, או null למחיקה' } }, ['userId']),
      run: (a, api) => api.call('POST /api/tablet-code', { body: { id: a.userId, code: a.code ?? null } }) },
    { name: 'personal_code_allowed', title: 'כניסה באמצעות קוד אישי למשתמש', description: 'הגדרה לכל משתמש: "אפשר כניסה באמצעות קוד אישי" (כניסה בלי רשת בטאבלטים המנוהלים, והשם מוצג במסך הכניסה שלהם). allowed: false מוציא אותו מהטאבלטים בדיווח הבא שלהם, והקוד שלו נשמר.', perm: 'users.create', write: true, idempotent: true,
      input: obj({ userId: s('מזהה המשתמש'), allowed: { type: 'boolean' } }, ['userId', 'allowed']),
      run: (a, api) => api.call('POST /api/personal-code/allowed', { body: { id: a.userId, allowed: a.allowed } }) },
    { name: 'tablet_settings_set', title: 'הגדרות הטאבלטים והטלפונים', description: 'screenOffMinutes: כיבוי המסך בטאבלטים אחרי כך וכך דקות בלי נגיעה (גם בטעינה; 0 = לפי אנדרואיד; ברירת מחדל 15), והכיבוי מחזיר למסך הקוד האישי. phoneIdleMinutes: חזרה למסך הקוד בטלפון של אפליקציית Play שיש בו רשימת קודים אישיים, אחרי כך וכך דקות בלי נגיעה (0 = רק בלחיצה על "יציאה"; ברירת מחדל 720 = 12 שעות; עד 1440). חל על כל מי שמחובר באפליקציה בטלפון, גם בקוד חד־פעמי או במפתח גישה (מגרסה 1.7.0), במקום idleMinutes של התפקיד ובמקום השעה של האתר; בטלפון בלי רשימת קודים הוא חוזר לדף הכניסה. לא חל על הטאבלטים ועל האתר בדפדפן; הטלפון מקבל אותו בדיווח הבא שלו (בדרך כלל עד רבע שעה). allCodes: קוד אישי לכל מי שמותרת לו כניסה באמצעות קוד אישי, ולא רק לרושמים. שדה שלא נשלח לא משתנה.', perm: 'settings.manage', write: true, idempotent: true,
      input: obj({ screenOffMinutes: { type: 'integer', minimum: 0, maximum: 240 }, phoneIdleMinutes: { type: 'integer', minimum: 0, maximum: 1440 }, allCodes: { type: 'boolean' } }),
      run: (a, api) => api.call('POST /api/tablet/settings', { body: { screenOffMinutes: a.screenOffMinutes, phoneIdleMinutes: a.phoneIdleMinutes, allCodes: a.allCodes } }) },
    // round 21: the Wi-Fi networks the managed tablets share (names only; a password never leaves the server this way)
    { name: 'tablets_wifi', title: 'רשתות ה־Wi‑Fi של הטאבלטים', description: 'הרשתות שהטאבלטים המנוהלים משתפים ביניהם דרך השרת: שם, סוג האבטחה, איזה טאבלט הוסיף, ומתי עבדה לאחרונה ובאיזה טאבלט. רק רשתות שהוזנו במסך ה־Wi‑Fi של האפליקציה ושהטאבלט התחבר אליהן עם אינטרנט. הסיסמאות לא מוצגות. reveals: 50 ההצגות האחרונות של סיסמה בטאבלט ("פרטים" אחרי קוד אישי): מתי, איזו רשת, מי ובאיזה טאבלט (בלי הסיסמה).',
      perm: 'devices.manage', input: obj({}), run: (_a, api) => api.call('GET /api/devices/wifi') },
    { name: 'tablets_wifi_remove', title: 'הסרת רשת Wi‑Fi משותפת', description: 'הסרה של רשת מהרשימה המשותפת. הטאבלטים שקיבלו אותה מהשרת מוחקים אותה בדיווח הבא שלהם.',
      perm: 'devices.manage', write: true, destructive: true, input: obj({ ssid: s('שם הרשת') }, ['ssid']), run: (a, api) => api.call('POST /api/devices/wifi/delete', { body: { ssid: a.ssid } }) },
    { name: 'my_registrations', title: 'הרישומים והשכר שלי', description: 'לרושם: הרישומים שרשם בטווח תאריכים (from, to; בדרך כלל חודש עברי, עד 100 יום), כמה סדרים ורישומים נספרו, השכר לפי התעריף (רק אם נקבע), וסדרים בלי הצהרה שאפשר לבקש מהמשגיח לאשר. שורה אחת לכל סדר ויום (מכל המכשירים); credited = הסדר נספר לו.', perm: 'attendance.mark',
      input: obj({ from: s('YYYY-MM-DD'), to: s('YYYY-MM-DD') }, ['from', 'to']),
      run: (a, api) => api.call('GET /api/registrars/mine', { query: { from: a.from, to: a.to } }) },
    { name: 'tablet_logins', title: 'הרושמים בטאבלט', description: 'הרושמים שהטאבלט מחזיק (כל מי שיש לו קוד רושם), מתי נוספו ומתי היו פעילים לאחרונה. deviceId מ־tablets_status.', perm: 'devices.manage',
      input: obj({ deviceId: s('מזהה הטאבלט') }, ['deviceId']), run: (a, api) => api.call('GET /api/tablet/logins', { query: { deviceId: a.deviceId } }) },
    { name: 'tablet_approve', title: 'אישור טאבלט לרושמים', description: 'טאבלט שרשם מי שאינו מנהל מכשירים לא מקבל את רשימת הרושמים עד שמאשרים אותו (registrarsApproved ב־tablets_status). approved: false מבטל את האישור, וכל הרושמים יוצאים ממנו בדיווח הבא שלו. deviceId מ־tablets_status.', perm: 'devices.manage', write: true, idempotent: true,
      input: obj({ deviceId: s('מזהה הטאבלט'), approved: { type: 'boolean', description: 'true = מאושר (ברירת מחדל), false = ביטול האישור' } }, ['deviceId']),
      run: (a, api) => api.call('POST /api/tablet/approve', { body: { deviceId: a.deviceId, approved: a.approved !== false } }) },
  ];
}

/** The internal assistant: reading is direct, a release or a rollout is a card the user confirms */
export function androidAiTools({ db, me, propose, can }) {
  const extra = signinAiTools({ db, me, propose, can });
  if (!can(me, 'devices.manage')) return extra;
  const tools = [...extra, {
    name: 'tablets_overview', label: () => 'בודק את הטאבלטים',
    description: 'הטאבלטים והטלפונים הרשומים ואפליקציית האנדרואיד: סוג (טאבלט או טלפון, ושל מי הטלפון), גרסה, נעול או משוחרר, רישומים שממתינים במכשיר, סוללה וטעינה, Wi‑Fi, עדכון אחרון, ורשת הבלוטוס (mesh: חבר ברשת, בלוטוס דלוק, מכשירים שנראו, כמה העביר היום בשביל אחרים, כמה מחזיק בשביל אחרים, כמה רישומים שלו הגיעו היום דרך מכשיר אחר). וגם הגרסאות שהועלו ולמי הופצו.',
    input_schema: { type: 'object', properties: {} },
    run: async () => {
      const rows = (await db.query(`SELECT d.id, d.label, d.revoked_at, d.last_seen_at, d.kiosk_released_until, d.native_info, d.native_seen_at, d.registrars_approved,
          d.native_key IS NOT NULL AS native_key_bound, ${LIST_COLS}
        FROM devices d LEFT JOIN users mu ON mu.id = d.mesh_user_id ORDER BY d.revoked_at NULLS FIRST, d.label`)).rows;
      const devices = await withMeshFields(db, rows);
      const releases = (await db.query('SELECT version_code, version_name, notes, target_devices, withdrawn_at, uploaded_at FROM android_releases ORDER BY version_code DESC LIMIT 10')).rows;
      return { devices: devices.map(d => brief(d)), releases: releases.map(r => ({ versionCode: r.version_code, versionName: r.version_name, notes: r.notes ?? undefined,
        to: r.target_devices ? `${r.target_devices.length} tablets` : 'all', withdrawn: !!r.withdrawn_at, uploadedAt: r.uploaded_at })) };
    },
  }];
  // round 22: revoke a device (also a phone), and "a trusted device" for a phone (the personal codes on it)
  const findDevice = async (q, { phones = false } = {}) => {
    const rows = (await db.query('SELECT id, label, kind, native_info FROM devices WHERE revoked_at IS NULL')).rows.filter(r => !phones || r.kind === 'phone');
    const d = rows.find(r => r.id === q) ?? rows.find(r => r.label === q) ?? rows.find(r => r.label.includes(q));
    if (!d) throw new Error(`${phones ? 'הטלפון' : 'המכשיר'} לא נמצא: ${q}. ${phones ? 'הטלפונים' : 'המכשירים'}: ${rows.map(r => r.label).join(', ') || 'אין'}`);
    return d;
  };
  // round 22: the shared Wi-Fi networks and the log of passwords shown on the tablets, as tablets_wifi in MCP (never a password)
  tools.push({
    name: 'tablets_wifi', label: () => 'בודק את רשתות ה־Wi‑Fi של הטאבלטים',
    description: 'הרשתות שהטאבלטים המנוהלים משתפים דרך השרת (שם, אבטחה, מי הוסיף, מתי עבדה לאחרונה), ו־reveals: ההצגות האחרונות של סיסמה בטאבלט ("פרטים" אחרי קוד אישי): מתי, איזו רשת, מי ובאיזה טאבלט. הסיסמאות לא מוצגות.',
    input_schema: { type: 'object', properties: {} },
    run: async () => ({ networks: await sharedWifi({ db, cipher: null }).list(), reveals: await wifiReveals(db) }),
  });
  if (propose) tools.push({
    name: 'propose_device_revoke', label: () => 'מכין ביטול של מכשיר לאישורך',
    description: 'הצעה לבטל מכשיר רשום (טאבלט, דפדפן או טלפון): רישומים חדשים ממנו לא יתקבלו יותר, והוא יוצא מרשת הבלוטוס. האפליקציה במכשיר, מגרסה 1.6.2 בלבד, תנסה קודם לשלוח את מה שממתין (עד דקה, כשיש רשת), ואחר כך תמחק את הנתונים המקומיים; גרסה ישנה יותר לא מוחקת כלום. device: שם המכשיר או המזהה. לא קורה דבר עד שהמשתמש מאשר בכרטיס.',
    input_schema: { type: 'object', properties: { device: { type: 'string' } }, required: ['device'] },
    run: async input => {
      const d = await findDevice(String(input.device ?? '').trim());
      return propose('device_revoke', { route: 'POST /api/devices/revoke', body: { deviceId: d.id } },
        // irreversible (a revoked device enrolls again from scratch): a card to confirm, even when confirming writes is off
        { title: d.kind === 'phone' ? 'ביטול טלפון' : 'ביטול מכשיר', icon: 'tablet', to: d.label, alwaysConfirm: true,
          // APK 1.6.2 (the user's decision): the app from 1.6.2 sends what waits first, then deletes; an older one keeps everything.
          // The same wording as the tablets screen (public/revoke-text.mjs).
          fields: [['מה', `רישומים חדשים מהמכשיר לא יתקבלו יותר, והוא יוצא מרשת הבלוטוס. ${revokeOneText(d.native_info)} אי אפשר לבטל את הביטול.`]], confirm: 'מאשר ומבטל' });
    },
  }, {
    name: 'propose_phone_trusted', label: input => (input.trusted === false ? 'מכין ביטול של "מכשיר מהימן" לאישורך' : 'מכין סימון טלפון כמהימן לאישורך'),
    description: 'הצעה לסמן טלפון של אפליקציית Play כ"מכשיר מהימן" (הטלפון מקבל את רשימת החשבונות עם קוד אישי, גם בלי Play Integrity), או לבטל את הסימון (trusted: false: בדיווח הבא הרשימה נמחקת מהטלפון). device: שם הטלפון או המזהה. לא קורה דבר עד שהמשתמש מאשר בכרטיס.',
    input_schema: { type: 'object', properties: { device: { type: 'string' }, trusted: { type: 'boolean' } }, required: ['device'] },
    run: async input => {
      const d = await findDevice(String(input.device ?? '').trim(), { phones: true });
      const trusted = input.trusted !== false;
      return propose('phone_trusted', { route: 'POST /api/devices/trusted', body: { deviceId: d.id, trusted } },
        { title: trusted ? 'טלפון מהימן' : 'ביטול "מכשיר מהימן"', icon: 'tablet', to: d.label,
          fields: [['מה', trusted ? 'הטלפון יקבל את רשימת החשבונות עם קוד אישי (גיבובי הקודים), כמו טאבלט מנוהל' : 'רשימת החשבונות נמחקת מהטלפון בדיווח הבא שלו']], confirm: trusted ? 'מאשר' : 'מאשר ומבטל' });
    },
  });
  if (propose) tools.push({
    name: 'propose_tablet_approve', label: input => (input.approved === false ? 'מכין ביטול אישור של טאבלט לאישורך' : 'מכין אישור של טאבלט לרושמים לאישורך'),
    description: 'הצעה לאשר טאבלט לרושמים (טאבלט שרשם מי שאינו מנהל מכשירים לא מקבל את רשימת הרושמים עד שמאשרים), או לבטל את האישור (approved: false: כל הרושמים יוצאים ממנו). device: שם הטאבלט או המזהה. לא קורה דבר עד שהמשתמש מאשר בכרטיס.',
    input_schema: { type: 'object', properties: { device: { type: 'string' }, approved: { type: 'boolean' } }, required: ['device'] },
    run: async input => {
      const q = String(input.device ?? '').trim();
      const rows = (await db.query('SELECT id, label FROM devices WHERE revoked_at IS NULL')).rows;
      const d = rows.find(r => r.id === q) ?? rows.find(r => r.label === q) ?? rows.find(r => r.label.includes(q));
      if (!d) throw new Error(`הטאבלט לא נמצא: ${q}. הטאבלטים: ${rows.map(r => r.label).join(', ')}`);
      const approved = input.approved !== false;
      return propose('tablet_approve', { route: 'POST /api/tablet/approve', body: { deviceId: d.id, approved } },
        { title: approved ? 'אישור טאבלט לרושמים' : 'ביטול אישור הטאבלט לרושמים', icon: 'tablet', to: d.label,
          fields: [['מה', approved ? 'הטאבלט יקבל את רשימת הרושמים (כל מי שיש לו קוד רושם)' : 'כל הרושמים יוצאים מהטאבלט']], confirm: approved ? 'מאשר' : 'מאשר ומבטל' });
    },
  }, {
    name: 'propose_tablet_kiosk', label: input => (Number(input.minutes) > 0 ? 'מכין שחרור של טאבלט לאישורך' : 'מכין נעילה של טאבלט לאישורך'),
    description: 'הצעה לשחרר טאבלט נעול לזמן מוגבל (minutes, עד 10080) או לנעול אותו מיד (minutes: 0). device: שם הטאבלט או המזהה. לא קורה דבר עד שהמשתמש מאשר בכרטיס.',
    input_schema: { type: 'object', properties: { device: { type: 'string' }, minutes: { type: 'integer' } }, required: ['device', 'minutes'] },
    run: async input => {
      const q = String(input.device ?? '').trim();
      const rows = (await db.query('SELECT id, label FROM devices WHERE revoked_at IS NULL')).rows;
      const d = rows.find(r => r.id === q) ?? rows.find(r => r.label === q) ?? rows.find(r => r.label.includes(q));
      if (!d) throw new Error(`הטאבלט לא נמצא: ${q}. הטאבלטים: ${rows.map(r => r.label).join(', ')}`);
      const minutes = Math.max(0, Math.min(10080, Math.round(Number(input.minutes) || 0)));
      const how = minutes === 0 ? 'נעילה מיד' : minutes < 60 ? `${minutes} דקות` : minutes < 1440 ? `${Math.round(minutes / 60)} שעות` : `${Math.round(minutes / 1440)} ימים`;
      return propose('tablet_kiosk', { route: 'POST /api/devices/kiosk', body: { deviceId: d.id, minutes } },
        { title: minutes ? 'שחרור טאבלט נעול' : 'נעילת טאבלט', icon: 'tablet', to: d.label, fields: [['מה', minutes ? `שחרור ל־${how}` : how]], confirm: minutes ? 'מאשר ומשחרר' : 'מאשר ונועל' });
    },
  }, {
    name: 'propose_app_rollout', label: () => 'מכין שינוי בהפצת האפליקציה לאישורך',
    description: 'הצעה לשנות את ההפצה של גרסה שהועלתה: all = לכל הטאבלטים, withdraw = עצירה, resume = חידוש. version_code מ־tablets_overview.',
    input_schema: { type: 'object', properties: { version_code: { type: 'integer' }, action: { type: 'string', enum: ['all', 'withdraw', 'resume'] } }, required: ['version_code', 'action'] },
    run: async input => {
      const r = (await db.query('SELECT version_code, version_name FROM android_releases WHERE version_code = $1', [Number(input.version_code)])).rows[0];
      if (!r) throw new Error('הגרסה לא נמצאה');
      const what = { all: 'הפצה לכל הטאבלטים', withdraw: 'עצירת ההפצה', resume: 'חידוש ההפצה' }[input.action];
      if (!what) throw new Error('פעולה לא מוכרת');
      return propose('app_rollout', { route: 'POST /api/devices/android/release-state', body: { versionCode: r.version_code, action: input.action } },
        { title: 'אפליקציית האנדרואיד', icon: 'tablet', to: `גרסה ${r.version_name}`, fields: [['מה', what]], confirm: 'מאשר' });
    },
  });
  return tools;
}

const ONLINE_TEXT = { password: 'סיסמה', code: 'קוד חד־פעמי', passkey: 'מפתח גישה' };

/** Round 11: the sign-in policy (settings.manage), registrar codes (users.manage) and who is on the tablets, for the internal assistant */
function signinAiTools({ db, me, propose, can }) {
  const tools = [];
  if (can(me, 'settings.manage') || can(me, 'users.manage') || can(me, 'devices.manage')) tools.push({
    name: 'signin_overview', label: () => 'בודק את מדיניות הכניסה ואת קודי הרושמים',
    description: 'מדיניות הכניסה לפי תפקיד (online: password / code / passkey; idleMinutes = חזרה למסך הקוד בטאבלט), מי מהמשתמשים יש לו קוד אישי לטאבלטים (ומאז מתי), וכמה משתמשים יש בכל טאבלט מנוהל. ולמי שמנהל הגדרות: devices = כיבוי המסך בטאבלטים (screenOffMinutes) והחזרה למסך הקוד בטלפון (phoneIdleMinutes, במקום idleMinutes של התפקיד; 0 = רק ב"יציאה").',
    input_schema: { type: 'object', properties: {} },
    run: async () => {
      const policy = (await db.query("SELECT value FROM settings WHERE key = 'signin_policy'")).rows[0]?.value ?? { roles: {} };
      const codes = (await db.query('SELECT id, display_name, role, tablet_pin_at FROM users WHERE tablet_pin IS NOT NULL AND deleted_at IS NULL ORDER BY display_name')).rows
        .map(u => ({ userId: u.id, name: u.display_name, role: u.role, codeSince: u.tablet_pin_at }));
      const tablets = can(me, 'devices.manage') ? (await db.query(`SELECT d.label AS tablet, count(*)::int AS registrars FROM tablet_logins t JOIN devices d ON d.id = t.device_id
        JOIN sessions s ON s.id = t.session_id WHERE t.revoked_at IS NULL AND s.ended_at IS NULL GROUP BY d.label ORDER BY d.label`)).rows : undefined;
      // the same settings as GET /api/signin-policy shows a settings manager (src/tablet-signin.mjs)
      const devices = can(me, 'settings.manage') ? { screenOffMinutes: screenOffMinutes(await getSetting(db, 'tablet_screen_off', null)), phoneIdleMinutes: phoneIdleMinutes(await getSetting(db, 'phone_idle', null)) } : undefined;
      return { policy: typeof policy === 'string' ? JSON.parse(policy) : policy, registrarsWithCode: can(me, 'users.manage') ? codes : codes.length, tablets, devices };
    },
  });
  if (!propose) return tools;
  // the phone app (24.11): back to the code screen on a phone, and the tablets' screen timeout, as on the tablets screen
  if (can(me, 'settings.manage')) tools.push({
    name: 'propose_device_settings', label: () => 'מכין שינוי בהגדרות הטאבלטים והטלפונים לאישורך',
    description: 'הצעה לשנות את ההגדרות שבכרטיס "כניסה בטאבלטים ובאתר" (ניהול ← טאבלטים): phoneIdleMinutes = אחרי כמה דקות בלי נגיעה טלפון של אפליקציית Play שיש בו רשימת קודים אישיים חוזר למסך הקוד (0 = רק בלחיצה על "יציאה"; עד 1440; ברירת מחדל 720 = 12 שעות; לכל מי שמחובר באפליקציה בטלפון, גם בקוד חד־פעמי או במפתח גישה מגרסה 1.7.0, במקום idleMinutes של התפקיד ובמקום השעה של האתר; בטלפון בלי רשימת קודים: לדף הכניסה; לא חל על הטאבלטים ועל האתר בדפדפן). screenOffMinutes = כיבוי המסך בטאבלטים (0 = לפי אנדרואיד; עד 240). שדה שלא נשלח לא משתנה. לא קורה דבר עד שהמשתמש מאשר בכרטיס.',
    input_schema: { type: 'object', properties: { phoneIdleMinutes: { type: 'integer', minimum: 0, maximum: 1440 }, screenOffMinutes: { type: 'integer', minimum: 0, maximum: 240 } } },
    run: async input => {
      const body = {};
      const fields = [];
      if (input.phoneIdleMinutes != null) {
        const m = Number(input.phoneIdleMinutes);
        if (!Number.isInteger(m) || m < 0 || m > 1440) throw new Error('הזמן לחזרה למסך הקוד בטלפון הוא 0 עד 1440 דקות (0 = רק ב"יציאה")');
        body.phoneIdleMinutes = m;
        fields.push(['חזרה למסך הקוד בטלפון', m ? `${phoneIdleLabel(m)} בלי נגיעה` : phoneIdleLabel(m)]);
      }
      if (input.screenOffMinutes != null) {
        const m = Number(input.screenOffMinutes);
        if (!Number.isInteger(m) || m < 0 || m > 240) throw new Error('זמן הכיבוי הוא 0 עד 240 דקות');
        body.screenOffMinutes = m;
        fields.push(['כיבוי המסך בטאבלטים', m ? `אחרי ${minutesText(m)} בלי נגיעה` : 'לפי הגדרת אנדרואיד בטאבלט']);
      }
      if (!fields.length) throw new Error('לא נבחרה הגדרה לשינוי (phoneIdleMinutes או screenOffMinutes)');
      return propose('device_settings', { route: 'POST /api/tablet/settings', body }, { title: 'הגדרות הטאבלטים והטלפונים', icon: 'tablet', to: 'כל המכשירים', fields, confirm: 'מאשר' });
    },
  });
  if (can(me, 'settings.manage')) tools.push({
    name: 'propose_signin_policy', label: () => 'מכין שינוי במדיניות הכניסה לאישורך',
    description: 'הצעה לקבוע איך תפקיד נכנס ברשת (למשל registrar): online (password, code, passkey), idleMinutes (חזרה למסך הקוד האישי בטאבלט; הטלפון לפי propose_device_settings), או clear למחיקת הכלל. שדה שלא נשלח נשאר כמו שהיה. לא קורה דבר עד שהמשתמש מאשר בכרטיס.',
    input_schema: { type: 'object', properties: { role: { type: 'string' }, online: { type: 'array', items: { type: 'string', enum: ['password', 'code', 'passkey'] } }, idleMinutes: { type: 'integer' }, clear: { type: 'boolean' } }, required: ['role'] },
    run: async input => {
      const role = String(input.role ?? '');
      const rule = input.clear ? null : { online: input.online, idleMinutes: input.idleMinutes };
      const fields = rule ? [
        ...(rule.online ? [['כניסה ברשת', rule.online.map(m => ONLINE_TEXT[m] ?? m).join(', ')]] : []),
        ...(rule.idleMinutes != null ? [['נעילה בטאבלט', rule.idleMinutes ? `אחרי ${rule.idleMinutes} דקות בלי שימוש` : 'לא ננעל לבד']] : []),
      ] : [['מה', 'מחיקת הכלל: כל דרכי הכניסה מותרות']];
      return propose('signin_policy', { route: 'POST /api/signin-policy', body: { role, rule } }, { title: 'מדיניות כניסה', icon: 'shield', to: role, fields, confirm: 'מאשר' });
    },
  });
  if (can(me, 'users.manage')) tools.push({
    name: 'propose_tablet_code', label: input => (input.code ? 'מכין קוד רושם לאישורך' : 'מכין מחיקה של קוד רושם לאישורך'),
    description: 'הצעה לקבוע קוד רושם למשתמש (code: 4 עד 6 ספרות, לא פשוט כמו 1234) או למחוק אותו (בלי code: הרושם יוצא מכל הטאבלטים). user: שם או מזהה. לא קורה דבר עד שהמשתמש מאשר בכרטיס.',
    input_schema: { type: 'object', properties: { user: { type: 'string' }, code: { type: 'string' } }, required: ['user'] },
    run: async input => {
      const q = String(input.user ?? '').trim();
      const rows = (await db.query('SELECT id, display_name FROM users WHERE deleted_at IS NULL AND is_active')).rows;
      const u = rows.find(r => r.id === q) ?? rows.find(r => r.display_name === q) ?? rows.find(r => r.display_name.includes(q));
      if (!u) throw new Error(`המשתמש לא נמצא: ${q}`);
      const code = input.code ? String(input.code).trim() : null;
      return propose('tablet_code', { route: 'POST /api/tablet-code', body: { id: u.id, code } },
        { title: code ? 'קוד רושם לטאבלטים' : 'מחיקת קוד רושם', icon: 'tablet', to: u.display_name, fields: code ? [['הקוד', code]] : [['מה', 'הקוד נמחק, והרושם יוצא מכל הטאבלטים']], confirm: code ? 'מאשר וקובע' : 'מאשר ומוחק' });
    },
  });
  return tools;
}
