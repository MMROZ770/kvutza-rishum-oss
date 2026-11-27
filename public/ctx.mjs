const ALWAYS_ON = new Set(['self_enroll', 'auto_refresh', 'sheets_export', 'grades_grid', 'tracking', 'attendance_text', 'mail_fold_quotes', 'student_menu', 'returned_hint', 'ai_draft', 'ai_history', 'ai_files', 'reminders', 'saved_views', 'chavrutas', 'study', 'mail_quick', 'filter_text', 'approval_templates', 'approval_from_message', 'multi_select', 'undo_toast', 'smart_autocomplete', 'evant_selfreg', 'portal_card', 'wa_presence']);
// מצב משותף לכל המסכים: המשתמש, ההרשאות ואזור התוכן.
export const ctx = {
  me: null,
  device: null,
  /** @type {HTMLElement} */ main: null,
  can: p => !!ctx.me?.permissions?.includes(p),
  /** האם יכולת פעילה: האדמין לא כיבה אותה, והמשתמש לא כיבה אותה לעצמו */
  // round 15: some abilities are always on, without a switch (src/features.mjs ALWAYS_ON); an old personal "off" no longer counts
  feature: key => ALWAYS_ON.has(key) || (!ctx.me?.featuresOff?.includes(key) && ctx.userFeatures?.[key] !== false),
  refreshConn: () => {},
  setTitle: () => {},
  /** אזור תוכן חדש לכל מסך; מחזיר את האלמנט ומשייך אליו מזהה כדי שמסך ישן לא יצייר מעל חדש */
  screenToken: 0,
  begin() { ctx.screenToken += 1; const token = ctx.screenToken; return () => token === ctx.screenToken; },
};
