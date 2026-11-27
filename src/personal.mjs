// "אישי": תזכורות ומשימות, התראות קבועות ודוח בוקר, ותצוגות שמורות. מחבר את המודולים לשרת בשורה אחת (server.mjs).
// לוח הבקרה האישי נמצא ב־src/dashboard.mjs.
import { remindersModule } from './reminders.mjs';
import { savedViewRoutes } from './saved-views.mjs';

/**
 * @returns {{ routes: Record<string, Function>, start: () => void, reminders: ReturnType<typeof remindersModule> }}
 * start(): פעם בדקה מפעיל תזכורות שהגיע זמנן, התראות קבועות ודוחות בוקר (רק בשרת האמיתי; בהדגמה ובבדיקות זה קורה כשנטען הפעמון).
 */
export function personalModule({ db, transports, whatsapp, mail, ai, cipher, routes, now }) {
  const reminders = remindersModule({ db, transports, whatsapp, mail, ai, cipher, routes, now });
  const views = savedViewRoutes({ db });
  return { routes: { ...reminders.routes, ...views.routes }, start: reminders.start, reminders };
}
