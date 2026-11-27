// אילו משתמשים מותר למשתמש לנהל (סבב 12).
// מי שיש לו "ניהול משתמשים" מנהל את כולם (בכפוף לתפקידים שהוא רשאי להוסיף). מי שיש לו רק "הוספת משתמשים" (כברירת מחדל: משגיח)
// מנהל רק את "המשתמשים שלו": מהתפקידים שהוא רשאי להוסיף (כברירת מחדל: רושמים), שהוא הוסיף בעצמו או שכל הקבוצות שלהם בתוך הקבוצות שלו.
import { can, addableRoles, SCOPED_ROLES, ROLE_DEFAULTS, PERMISSIONS } from './permissions.mjs';

export const seesAll = p => p.scopeAll ?? !SCOPED_ROLES.has(p.role);
/**
 * האם הוא נותן רק את הקבוצות והכיתות שלו. מי שמנהל משתמשים נותן הכל. מי שרק מוסיף משתמשים (משגיח) ויש לו "קבוצות שלו"
 * נותן רק אותן, גם אם הוא עצמו רואה את כל התלמידים: רושם של משגיח אחד לא מקבל קבוצה של משגיח אחר.
 */
export const givesOnlyOwn = me => !can(me, 'users.manage') && (me.scopes.groups.size + me.scopes.classes.size > 0 || !seesAll(me));
const roleOf = r => (r === 'rav_kita' ? 'mashgiach' : r);

/**
 * target: { id, role, created_by, scope_all }, scopes: [{ kind: 'group' | 'class', id }], overrides: { permission: true | false }.
 * מי שמנהל משתמש יכול לקבוע לו סיסמה ולהיכנס בשמו, ולכן מי שרק מוסיף משתמשים לא מנהל משתמש שיש לו יותר ממנו:
 * הרשאה שאין לו בעצמו, או (למי שמוגבל לקבוצות שלו) תלמידים מחוץ לקבוצות שלו. משתמש כזה מנהל רק מנהל משתמשים.
 */
export function inUserDomain(me, target, scopes = [], overrides = {}) {
  if (!me || !target) return false;
  const role = roleOf(target.role);
  if (!addableRoles(me).includes(role)) return false;
  if (can(me, 'users.manage')) return true;
  if (!can(me, 'users.create') || target.id === me.id) return false;
  const targetHas = p => overrides[p] ?? ROLE_DEFAULTS[role].has(p);
  if (PERMISSIONS.some(p => targetHas(p) && !can(me, p))) return false;
  const mine = s => (s.kind === 'group' ? me.scopes.groups : me.scopes.classes).has(String(s.id));
  const within = !(target.scope_all ?? !SCOPED_ROLES.has(target.role)) && scopes.length > 0 && scopes.every(mine);
  if (!seesAll(me)) return within;                                        // מוגבל לקבוצות שלו: רק מי שכולו בתוכן
  if (target.created_by === me.id || !givesOnlyOwn(me)) return true;      // רואה את כל התלמידים: מי שהוא הוסיף, או (בלי קבוצות משלו) כולם
  return within;
}

/** האם המשתמש רשאי לנהל את המשתמש הזה (לפי המסד) */
export async function canManageUser(db, me, userId) {
  const target = (await db.query('SELECT id, role, created_by, scope_all FROM users WHERE id = $1 AND deleted_at IS NULL', [String(userId ?? '')])).rows[0];
  if (!target) return false;
  const scopes = (await db.query('SELECT scope_kind AS kind, scope_id AS id FROM user_scopes WHERE user_id = $1', [target.id])).rows;
  const overrides = Object.fromEntries((await db.query('SELECT permission, granted FROM user_permission_overrides WHERE user_id = $1', [target.id])).rows.map(r => [r.permission, r.granted]));
  return inUserDomain(me, target, scopes, overrides);
}
