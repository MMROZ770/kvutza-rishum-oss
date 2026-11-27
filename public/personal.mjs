// "אישי" בדפדפן: הפעמון של התזכורות בסרגל העליון, ושלושה עזרים שכל מסך משתמש בהם בשורה אחת, בלי import:
//   ctx.remindButton?.({ type: 'student', studentId, label })   כפתור "תזכורת" על הדבר שמוצג
//   ctx.openReminder?.(context, { kind: 'task' })              פתיחת החלונית ישירות (למשל מתפריט)
//   ctx.savedViews?.({ screen: 'students', filter, extra, apply }) כפתור "תצוגות" (סינון ומיון שמורים)
import { ctx } from './ctx.mjs';
import { remindButton, openReminderDialog, openAlerts, openItem, startBell, refreshBell } from './reminders.mjs';
import { savedViewsButton } from './saved-views.mjs';

export function startPersonal() {
  // every feature has a switch (admin for everyone, each user for himself): off = no button, no bell
  ctx.remindButton = (context, opts) => (ctx.feature('reminders') ? remindButton(context, opts) : null);
  ctx.openReminder = (context, opts) => openReminderDialog(context, opts);
  ctx.openReminderItem = (id, opts) => openItem(id, opts);
  ctx.openAlerts = () => openAlerts();
  ctx.refreshReminders = () => refreshBell();
  ctx.savedViews = opts => (ctx.feature('saved_views') ? savedViewsButton(opts) : null);
  if (ctx.can('students.view_full') && ctx.feature('reminders')) startBell();
}
