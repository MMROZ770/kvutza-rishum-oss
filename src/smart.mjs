// מעקב מכשירים חכמים: הצהרת התלמיד, אישור ההורים, התקנת חסימה, בדיקות טכניות ודירוג סבירות.
import { audit, getSetting, displayNames } from './store.mjs';
import { can } from './permissions.mjs';
import { studentsInScope, studentInScope } from './staff.mjs';
import { intlPhone } from './phones.mjs';
import { importSmart } from './import-smart.mjs';
import { waPresenceMap, studentPresence } from './wa-presence.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = d => ISO.test(d ?? '') && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
const iso = d => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const text = (v, max = 300) => { const t = v == null ? '' : String(v).trim().slice(0, max); return t || null; };

export const HAS_SMART = ['unknown', 'no', 'simple', 'smart'];
export const APPROVAL = ['none', 'requested', 'received', 'refused'];
const CHECK_KINDS = ['imessage', 'rcs', 'whatsapp', 'other'];

/**
 * שלב הטיפול, מחושב מהנתונים (לא נשמר): כך אין מצב שהשדות והשלב סותרים זה את זה.
 * ok = אין מה לטפל · ask = יש מכשיר ועוד לא התבקש אישור הורים · approval = האישור התבקש ומחכים לו · refused = ההורים סירבו
 * filter = מחכה להתקנת חסימה · done = מכשיר מאושר וחסום · suspect = לא הצהיר ויש חשד
 */
export function smartStage(r) {
  if (!r) return 'unknown';
  if (r.has_smart === 'smart') {
    if (r.parent_approval === 'received') return r.filter_installed ? 'done' : 'filter';
    if (r.parent_approval === 'refused') return 'refused';
    return r.parent_approval === 'requested' ? 'approval' : 'ask';
  }
  if ((r.score_weighted ?? 0) >= 70 || (r.score_technical ?? 0) >= 85) return 'suspect';
  if (r.has_smart === 'unknown') return 'unknown';
  return 'ok';
}

function shape(r, cipher, withNotes) {
  if (!r) return null;
  let notes = null;
  if (withNotes && r.notes_enc) { try { notes = cipher.decrypt(r.notes_enc); } catch { notes = '(לא ניתן לפענח)'; } }
  return {
    formChoice: r.form_choice, formNote: r.form_note, questionnaire: r.questionnaire, hanhalaNote: r.hanhala_note, hasSmart: r.has_smart,
    parentApproval: r.parent_approval, parentApprovalOn: iso(r.parent_approval_on), parentApprovalRef: r.parent_approval_ref,
    filterInstalled: r.filter_installed, filterKind: r.filter_kind, filterOn: iso(r.filter_on), company: r.company, model: r.model, imei: r.imei,
    phoneIl: r.phone_il, phoneOther: r.phone_other, nextAction: r.next_action, priority: r.priority, assignee: r.assignee, followUpOn: iso(r.follow_up_on),
    scoreDeclared: r.score_declared, scoreTechnical: r.score_technical, scoreWeighted: r.score_weighted,
    explainDeclared: r.explain_declared, explainTechnical: r.explain_technical, explainWeighted: r.explain_weighted,
    notes, updatedAt: r.updated_at, stage: smartStage(r),
  };
}

export async function smartRecord(db, cipher, me, studentId) {
  if (!can(me, 'smart.view')) return null;
  const r = (await db.query('SELECT * FROM smart_devices WHERE student_id = $1', [studentId])).rows[0];
  const checks = (await db.query('SELECT id, phone, kind, result, source, checked_on, note FROM smart_device_checks WHERE student_id = $1 ORDER BY checked_on DESC NULLS LAST, id DESC', [studentId])).rows;
  const s = (await db.query('SELECT phone, phone_alt FROM students WHERE id = $1', [studentId])).rows[0] ?? {};
  const whatsapp = studentPresence(s, await waPresenceMap(db).catch(() => new Map())).student;
  return { record: shape(r, cipher, true), checks: checks.map(c => ({ id: c.id, phone: c.phone, kind: c.kind, result: c.result, source: c.source, checkedOn: iso(c.checked_on), note: c.note })), whatsapp };
}

/** רשימות לבחירה: סוגי חסימה, חברות, ודגמים (מה שהוגדר בניהול + כל דגם שכבר הוזן לתלמיד כלשהו) */
async function smartLists(db) {
  const lists = await getSetting(db, 'smart_lists', { filterKinds: [], companies: [] });
  const custom = await getSetting(db, 'smart_models', []);
  const used = (await db.query('SELECT DISTINCT model FROM smart_devices WHERE model IS NOT NULL')).rows.map(r => r.model);
  return { filterKinds: lists.filterKinds ?? [], companies: lists.companies ?? [], models: [...new Set([...(Array.isArray(custom) ? custom : []), ...used])] };
}

export function smartRoutes({ db, cipher }) {
  return {
    // ייבוא מגיליון "מעקב מכשירים חכמים" (שני קובצי CSV שמורידים מהגיליון). ברירת המחדל: רק תלמידים שעוד אין להם רשומה,
    // כך שעריכות שנעשו במערכת לא נדרסות. מחזיר כמה נקלטו ואת השמות שלא זוהו.
    'POST /api/smart/import': async ({ me, body }) => {
      need(me, 'settings.manage');
      const track = String(body.track ?? '');
      const control = String(body.audit ?? '');
      if (track.length < 50 || control.length < 50) throw fail(400, 'צריך לצרף את שני הקבצים: גיליון "מעקב" וגיליון "בקרת הצהרות ונתונים"');
      let stats;
      try { stats = await importSmart(db, cipher, track, control, { onlyMissing: body.onlyMissing !== false }); }
      catch (error) { throw fail(400, `הקבצים לא נקראו: ${String(error.message).slice(0, 160)}`); }
      await audit(db, { userId: me.id, action: 'smart.import', entity: 'smart', after: { tracked: stats.tracked, audited: stats.audited, checks: stats.checks, skipped: stats.skipped, unmatched: stats.unmatched.length } });
      return { ok: true, ...stats, unmatched: stats.unmatched.slice(0, 100) };
    },

    'GET /api/smart': async ({ me }) => {
      need(me, 'smart.view');
      const students = (await studentsInScope(db, me)).filter(s => (s.status ?? 'active') !== 'left');
      const names = displayNames(students);
      const records = new Map((await db.query('SELECT * FROM smart_devices')).rows.map(r => [r.student_id, r]));
      const checks = new Map();
      for (const c of (await db.query("SELECT student_id, kind, result FROM smart_device_checks")).rows) {
        if (!checks.has(c.student_id)) checks.set(c.student_id, {});
        const cur = checks.get(c.student_id);
        if (c.result === 'positive' || !cur[c.kind]) cur[c.kind] = c.result;      // תוצאה חיובית גוברת
      }
      // "בוואטסאפ": הודעת וואטסאפ למספר של התלמיד נמסרה (חזק יותר מהבדיקות): { on, at, phone } או null
      const presence = await waPresenceMap(db).catch(() => new Map());
      return {
        lists: await smartLists(db),
        canManage: can(me, 'smart.manage'),
        students: students.map(s => {
          const r = records.get(s.id);
          return { id: s.id, name: names.get(s.id), group: s.group_name, groupId: s.group_id, yeshiva: s.yeshiva_name, phone: s.phone, photoV: s.photo_v ?? null,
            dorm: s.dorm_name ?? null, fatherEmail: s.father_email, motherEmail: s.mother_email,
            ...(shape(r, cipher, false) ?? { hasSmart: 'unknown', parentApproval: 'none', filterInstalled: false, stage: 'unknown' }), checks: checks.get(s.id) ?? {},
            whatsapp: studentPresence(s, presence).student };
        }),
      };
    },

    // רשימות הבחירה של המעקב (סוגי חסימה, חברות, דגמים נוספים). למי שמורשה לנהל רשימות.
    'GET /api/smart/lists': async ({ me }) => {
      need(me, 'smart.view');
      const lists = await getSetting(db, 'smart_lists', { filterKinds: [], companies: [] });
      const models = await getSetting(db, 'smart_models', []);
      return { filterKinds: lists.filterKinds ?? [], companies: lists.companies ?? [], models: Array.isArray(models) ? models : [], canEdit: can(me, 'lists.manage') };
    },
    'POST /api/smart/lists': async ({ me, body }) => {
      need(me, 'lists.manage');
      const clean = (v, max) => [...new Set((Array.isArray(v) ? v : []).map(x => String(x).trim().slice(0, 80)).filter(Boolean))].slice(0, max);
      const lists = { filterKinds: clean(body.filterKinds, 40), companies: clean(body.companies, 60) };
      const models = clean(body.models, 600);
      await db.tx(async q => {
        await q.query("INSERT INTO settings (key, value) VALUES ('smart_lists', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(lists)]);
        await q.query("INSERT INTO settings (key, value) VALUES ('smart_models', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(models)]);
        await audit(q, { userId: me.id, action: 'smart.lists', entity: 'settings', after: { filterKinds: lists.filterKinds.length, companies: lists.companies.length, models: models.length } });
      });
      return { ok: true };
    },

    'GET /api/smart/student': async ({ me, url }) => {
      need(me, 'smart.view');
      const id = url.searchParams.get('id');
      if (!(await studentInScope(db, me, id))) throw fail(404, 'התלמיד לא נמצא');
      return { ...(await smartRecord(db, cipher, me, id)), lists: await smartLists(db), canManage: can(me, 'smart.manage') };
    },

    'POST /api/smart/save': async ({ me, body }) => {
      need(me, 'smart.manage');
      const student = await studentInScope(db, me, body.studentId);
      if (!student) throw fail(404, 'התלמיד לא נמצא');
      const c = body.changes ?? {};
      const set = {};
      if ('hasSmart' in c) { if (!HAS_SMART.includes(c.hasSmart)) throw fail(400, 'ערך לא תקין'); set.has_smart = c.hasSmart; }
      if ('parentApproval' in c) { if (!APPROVAL.includes(c.parentApproval)) throw fail(400, 'ערך לא תקין'); set.parent_approval = c.parentApproval; }
      for (const [key, col] of [['parentApprovalOn', 'parent_approval_on'], ['filterOn', 'filter_on'], ['followUpOn', 'follow_up_on']]) {
        if (!(key in c)) continue;
        set[col] = c[key] || null;
        if (set[col] && !validDate(set[col])) throw fail(400, 'תאריך לא תקין');
      }
      if ('filterInstalled' in c) set.filter_installed = c.filterInstalled === true;
      for (const [key, col, max] of [['formChoice', 'form_choice', 80], ['formNote', 'form_note', 600], ['questionnaire', 'questionnaire', 300], ['hanhalaNote', 'hanhala_note', 600],
        ['parentApprovalRef', 'parent_approval_ref', 300], ['filterKind', 'filter_kind', 80], ['company', 'company', 60], ['model', 'model', 80], ['imei', 'imei', 40],
        ['nextAction', 'next_action', 300], ['assignee', 'assignee', 80],
        ['explainDeclared', 'explain_declared', 700], ['explainTechnical', 'explain_technical', 700], ['explainWeighted', 'explain_weighted', 700]]) {
        if (key in c) set[col] = text(c[key], max);
      }
      // הדירוגים (0 עד 100): אפשר לתקן ידנית כשמתברר מידע חדש
      for (const [key, col] of [['scoreDeclared', 'score_declared'], ['scoreTechnical', 'score_technical'], ['scoreWeighted', 'score_weighted']]) {
        if (!(key in c)) continue;
        set[col] = c[key] === '' || c[key] == null ? null : Number(c[key]);
        if (set[col] != null && !(Number.isInteger(set[col]) && set[col] >= 0 && set[col] <= 100)) throw fail(400, 'דירוג הוא מספר שלם בין 0 ל־100');
      }
      for (const [key, col] of [['phoneIl', 'phone_il'], ['phoneOther', 'phone_other']]) {
        if (!(key in c)) continue;
        set[col] = c[key] ? intlPhone(c[key]) : null;
        if (c[key] && !set[col]) throw fail(400, 'מספר טלפון לא תקין');
      }
      if ('priority' in c) { set.priority = c.priority === '' || c.priority == null ? null : Number(c.priority); if (set.priority != null && !(Number.isInteger(set.priority) && set.priority >= 1 && set.priority <= 10)) throw fail(400, 'עדיפות בין 1 ל־10'); }
      if ('notes' in c) set.notes_enc = c.notes ? cipher.encrypt(String(c.notes).slice(0, 4000)) : null;
      const cols = Object.keys(set);
      if (!cols.length) return { ok: true };
      await db.tx(async q => {
        await q.query('INSERT INTO smart_devices (student_id) VALUES ($1) ON CONFLICT (student_id) DO NOTHING', [student.id]);
        await q.query(`UPDATE smart_devices SET ${cols.map((col, i) => `${col} = $${i + 2}`).join(', ')}, updated_at = now(), updated_by = $${cols.length + 2} WHERE student_id = $1`,
          [student.id, ...cols.map(col => set[col]), me.id]);
        const { notes_enc: _hidden, ...logged } = set;                         // תוכן ההערה הפנימית לא נכנס ליומן
        await audit(q, { userId: me.id, action: 'smart.update', entity: 'student', entityId: student.id, after: logged });
      });
      return { ok: true };
    },

    'POST /api/smart/check': async ({ me, body }) => {
      need(me, 'smart.manage');
      const student = await studentInScope(db, me, body.studentId);
      if (!student) throw fail(404, 'התלמיד לא נמצא');
      if (!CHECK_KINDS.includes(body.kind) || !['positive', 'negative', 'unknown'].includes(body.result)) throw fail(400, 'ערך לא תקין');
      if (body.checkedOn && !validDate(body.checkedOn)) throw fail(400, 'תאריך לא תקין');
      const r = await db.query(`INSERT INTO smart_device_checks (student_id, phone, kind, result, source, checked_on, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [student.id, body.phone ? intlPhone(body.phone) : null, body.kind, body.result, text(body.source, 80), body.checkedOn || null, text(body.note, 300), me.id]);
      await audit(db, { userId: me.id, action: 'smart.check', entity: 'student', entityId: student.id, after: { kind: body.kind, result: body.result } });
      return { id: r.rows[0].id };
    },
  };
}
