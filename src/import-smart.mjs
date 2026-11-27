// ייבוא חד־פעמי של גיליון "מעקב מכשירים חכמים" (שני הגיליונות: "מעקב" ו"בקרת הצהרות ונתונים"), מקובצי CSV.
// הרצה: node src/import-smart.mjs <מעקב.csv> <בקרה.csv> [קובץ לרשימת מי שלא זוהה] [--only-missing]
// --only-missing: רק תלמידים שעדיין אין להם רשומת מעקב. כך ייבוא חוזר לא דורס עריכות שנעשו במערכת.
// דרוש DATABASE_URL ו־RISHUM_INTERNAL_KEY (ההערות נשמרות מוצפנות). אפשר להריץ שוב: כל תלמיד מתעדכן במקום.
import { readFile, writeFile } from 'node:fs/promises';
import { openPostgres } from './db.mjs';
import { internalCipher } from './security.mjs';
import { intlPhone } from './phones.mjs';
import { expandName } from './names.mjs';

/** קורא CSV לפי התקן (מרכאות, פסיקים ושורות חדשות בתוך תא) */
export function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const norm = s => String(s ?? '').replace(/["״׳'`]/g, '').replace(/\s+/g, ' ').trim();
const truthy = v => /^(true|כן|v|✓|1)$/i.test(String(v ?? '').trim());
const text = (v, max = 600) => { const t = String(v ?? '').trim(); return t && t !== '—' && t !== '-' ? t.slice(0, max) : null; };
const num = v => { const n = parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10); return Number.isInteger(n) && n >= 0 && n <= 100 ? n : null; };
/** תאריך בצורת יום/חודש/שנה (כמו בגיליון) -> ISO */
function isoDate(v) {
  const m = /(\d{1,2})[/.](\d{1,2})[/.](\d{4})/.exec(String(v ?? ''));
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return new Date(iso + 'T12:00:00Z').toISOString().slice(0, 10) === iso ? iso : null;
}
const hasSmart = (choice, declared) => (truthy(declared) || /חכם/.test(choice ?? '') ? 'smart' : /פשוט/.test(choice ?? '') ? 'simple' : /אין מכשיר/.test(choice ?? '') ? 'no' : 'unknown');
/** תא בדיקה טכנית: "+972… — iMessage: חיובי (iBlueText)" */
function parseCheck(cell) {
  const t = String(cell ?? '').replace(/[⁦-⁩‎‏]/g, '').trim();
  if (!t || t === '—') return null;
  const result = /חיובי|רשום/.test(t) && !/לא רשום/.test(t) ? 'positive' : /שלילי|לא רשום/.test(t) ? 'negative' : 'unknown';
  return { result, phone: intlPhone(/\+\d[\d\s-]{7,}/.exec(t)?.[0] ?? ''), source: /\(([^)]+)\)/.exec(t)?.[1]?.slice(0, 80) ?? null, note: t.slice(0, 300) };
}

/** טבלה עם שורת כותרת (מזהים אותה לפי "שם משפחה") -> רשימת אובייקטים לפי שם העמודה */
function table(rows) {
  const h = rows.findIndex(r => r.some(c => norm(c) === 'שם משפחה'));
  if (h < 0) throw new Error('לא נמצאה שורת כותרת עם "שם משפחה"');
  const head = rows[h].map(norm);
  const col = (r, ...names) => { for (const n of names) { const i = head.findIndex(x => x.startsWith(norm(n))); if (i >= 0 && r[i] != null && String(r[i]).trim()) return r[i]; } return ''; };
  return rows.slice(h + 1).filter(r => norm(col(r, 'שם משפחה'))).map(r => ({ get: (...names) => col(r, ...names) }));
}

/**
 * @param {{ onlyMissing?: boolean }} [options] onlyMissing: מייבאים רק תלמידים שעדיין אין להם רשומת מעקב (לא דורסים עריכות שנעשו במערכת)
 */
export async function importSmart(db, cipher, trackCsv, auditCsv, { onlyMissing = false } = {}) {
  const students = (await db.query(`SELECT s.id, s.last_name, s.first_name, s.dorm_id, s.phone, s.phone_alt, y.name AS yeshiva, f.father_email, f.mother_email
    FROM students s LEFT JOIN yeshivot y ON y.id = s.yeshiva_id LEFT JOIN student_families sf ON sf.student_id = s.id LEFT JOIN families f ON f.id = sf.family_id`)).rows;
  const byName = new Map(); const byPhone = new Map(); const byEmail = new Map();
  const add = (map, key, st) => { if (!key) return; if (!map.has(key)) map.set(key, []); if (!map.get(key).includes(st)) map.get(key).push(st); };
  // בדעתא שמות רבים רשומים בקיצור (מ"מ, יי"צ) ובגיליון במלואם; לכן משווים גם את השם עם הקיצורים פתוחים
  const byFull = new Map();
  for (const st of students) {
    add(byName, `${norm(st.last_name)}|${norm(st.first_name)}`, st);
    add(byFull, `${expandName(st.last_name)}|${expandName(st.first_name)}`, st);
    add(byPhone, intlPhone(st.phone), st); add(byPhone, intlPhone(st.phone_alt), st);
    add(byEmail, String(st.father_email ?? '').toLowerCase(), st); add(byEmail, String(st.mother_email ?? '').toLowerCase(), st);
  }
  const byNumber = new Map();          // "מס׳ מקורי" בגיליון -> התלמיד שזוהה בגיליון "מעקב"
  /**
   * זיהוי התלמיד של שורה, מהוודאי לפחות ודאי: המספר המקורי (אם כבר זוהה), שם מדויק, טלפון, מייל הורים.
   * שורה שלא זוהתה בוודאות לא מיובאת (עדיף לדלג מלשייך מעקב לתלמיד הלא נכון).
   */
  const find = row => {
    const number = norm(row.get('מס׳ מקורי', 'מס'));
    if (number && byNumber.has(number)) return byNumber.get(number);
    let hit = null;
    const list = byName.get(`${norm(row.get('שם משפחה'))}|${norm(row.get('שם פרטי מלא'))}`) ?? [];
    const full = byFull.get(`${expandName(row.get('שם משפחה'))}|${expandName(row.get('שם פרטי מלא'))}`) ?? [];
    if (list.length === 1) hit = list[0];
    else if (!list.length && full.length === 1) hit = full[0];
    else if (list.length > 1) { const y = norm(row.get('ישיבה בה למד', 'ישיבה')); hit = list.find(st => y && norm(st.yeshiva).includes(y)) ?? null; }
    if (!hit) {
      for (const col of ['טלפון (סלולרי אמריקאי)', 'טלפון ארה״ב', 'מספר טלפון ישראלי', 'טלפון ישראלי']) {
        const c = byPhone.get(intlPhone(row.get(col)));
        if (c?.length === 1) { hit = c[0]; break; }
      }
    }
    if (!hit) {
      for (const e of String(row.get('מייל הורים (אב')).toLowerCase().split(/[,;\s]+/).filter(x => x.includes('@'))) {
        const c = byEmail.get(e);
        if (c?.length === 1) { hit = c[0]; break; }
      }
    }
    if (hit && number) byNumber.set(number, hit);
    return hit;
  };
  const stats = { tracked: 0, audited: 0, checks: 0, dorms: 0, skipped: 0, unmatched: [] };
  const existing = onlyMissing ? new Set((await db.query('SELECT student_id FROM smart_devices')).rows.map(r => r.student_id)) : new Set();
  const dormIds = new Map((await db.query('SELECT id, name FROM dorms')).rows.map(d => [norm(d.name), d.id]));

  await db.tx(async q => {
    for (const row of table(parseCsv(trackCsv))) {
      const s = find(row);
      if (!s) { stats.unmatched.push(`מעקב: ${norm(row.get('שם משפחה'))} ${norm(row.get('שם פרטי מלא'))}`); continue; }
      if (existing.has(s.id)) { stats.skipped++; continue; }
      const choice = text(row.get('מה סומן בטופס'), 80);
      const approval = String(row.get('אישור הורים התקבל')).trim();
      const notes = text(row.get('הערות'), 4000);
      await q.query(`INSERT INTO smart_devices (student_id, form_choice, form_note, has_smart, parent_approval, parent_approval_on, parent_approval_ref, filter_installed, filter_kind, filter_on,
          company, model, imei, phone_il, next_action, priority, assignee, follow_up_on, notes_enc, updated_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'import:sheet')
        ON CONFLICT (student_id) DO UPDATE SET form_choice = EXCLUDED.form_choice, form_note = EXCLUDED.form_note, has_smart = EXCLUDED.has_smart, parent_approval = EXCLUDED.parent_approval,
          parent_approval_on = EXCLUDED.parent_approval_on, parent_approval_ref = EXCLUDED.parent_approval_ref, filter_installed = EXCLUDED.filter_installed, filter_kind = EXCLUDED.filter_kind,
          filter_on = EXCLUDED.filter_on, company = EXCLUDED.company, model = EXCLUDED.model, imei = EXCLUDED.imei, phone_il = EXCLUDED.phone_il, next_action = EXCLUDED.next_action,
          priority = EXCLUDED.priority, assignee = EXCLUDED.assignee, follow_up_on = EXCLUDED.follow_up_on, notes_enc = EXCLUDED.notes_enc, updated_at = now()`,
        [s.id, choice, text(row.get('פירוט / הערה מהטופס')), hasSmart(choice, row.get('הצהיר על סמארטפון')),
          truthy(approval) || isoDate(approval) ? 'received' : 'none', isoDate(approval), text(row.get('מייל הורים'), 300), truthy(row.get('הותקן חסימה')), text(row.get('סוג חסימה'), 80),
          isoDate(row.get('תאריך התקנת חסימה')), text(row.get('חברה'), 60), text(row.get('דגם'), 80), text(row.get('IMEI'), 40), intlPhone(row.get('מספר טלפון ישראלי')),
          /אין פעולה נדרשת/.test(row.get('פעולה הבאה')) ? null : text(row.get('פעולה הבאה'), 300), (() => { const n = parseInt(row.get('עדיפות'), 10); return n >= 1 && n <= 10 ? n : null; })(),
          text(row.get('אחראי לטיפול'), 80), isoDate(row.get('מועד מעקב')), notes ? cipher.encrypt(notes) : null]);
      stats.tracked++;
    }

    for (const row of table(parseCsv(auditCsv))) {
      const s = find(row);
      if (!s) { stats.unmatched.push(`בקרה: ${norm(row.get('שם משפחה'))} ${norm(row.get('שם פרטי מלא'))}`); continue; }
      if (existing.has(s.id)) continue;
      const eWeighted = text(row.get('הסבר הדירוג המשוקלל'), 700), eDeclared = text(row.get('הסבר הדירוג (מקורות'), 700), eTechnical = text(row.get('הסבר הדירוג הטכני'), 700);
      await q.query(`INSERT INTO smart_devices (student_id, questionnaire, hanhala_note, phone_other, score_declared, score_technical, score_weighted, explain_weighted, explain_declared, explain_technical, updated_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'import:sheet')
        ON CONFLICT (student_id) DO UPDATE SET questionnaire = EXCLUDED.questionnaire, hanhala_note = EXCLUDED.hanhala_note, phone_other = EXCLUDED.phone_other,
          score_declared = EXCLUDED.score_declared, score_technical = EXCLUDED.score_technical, score_weighted = EXCLUDED.score_weighted, explain_weighted = EXCLUDED.explain_weighted, explain_declared = EXCLUDED.explain_declared, explain_technical = EXCLUDED.explain_technical, updated_at = now()`,
        [s.id, text(row.get('שאלון לתלמיד'), 300), text(row.get('בטופס ההמלצה'), 600), intlPhone(row.get('טלפון מדינה אחרת')),
          num(row.get('סבירות להחזקת מכשיר חכם')), num(row.get('סבירות לפי בדיקות טכניות')), num(row.get('דירוג משוקלל')), eWeighted, eDeclared, eTechnical]);
      stats.audited++;
      // בדיקות טכניות: מחליפים את מה שיובא קודם מהגיליון, בלי לגעת בבדיקות שנוספו במערכת
      await q.query("DELETE FROM smart_device_checks WHERE student_id = $1 AND created_by = 'import:sheet'", [s.id]);
      const on = isoDate(row.get('מועד בקרת נתונים'));
      for (const [kind, column] of [['imessage', 'iMessage'], ['rcs', 'RCS'], ['whatsapp', 'WhatsApp']]) {
        const c = parseCheck(row.get(column));
        if (!c) continue;
        await q.query(`INSERT INTO smart_device_checks (student_id, phone, kind, result, source, checked_on, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,'import:sheet')`, [s.id, c.phone, kind, c.result, c.source, on, c.note]);
        stats.checks++;
      }
      // שיבוץ פנימייה מהגיליון, רק למי שעוד אין לו שיבוץ במערכת
      const place = norm(row.get('מקום לינה'));
      if (place && !/לא אותר|לא תועד/.test(place) && !s.dorm_id) {
        if (!dormIds.has(place)) {
          const id = `dorm-${dormIds.size + 1}-${Date.now().toString(36)}`;
          await q.query('INSERT INTO dorms (id, name, sort_order) VALUES ($1,$2,$3)', [id, place, dormIds.size]);
          dormIds.set(place, id);
        }
        const room = [row.get('קומה'), row.get('חדר / יחידה')].map(x => text(x, 30)).filter(x => x && !/לא תועד|לא אותר/.test(x)).join(' · ');
        await q.query('UPDATE students SET dorm_id = $2, dorm_room = COALESCE(dorm_room, $3) WHERE id = $1', [s.id, dormIds.get(place), room.slice(0, 40) || null]);
        stats.dorms++;
      }
    }
    await q.query("INSERT INTO audit_log (user_id, action, entity, after) VALUES ('import:sheet', 'smart.import', 'smart_devices', $1)",
      [JSON.stringify({ tracked: stats.tracked, audited: stats.audited, checks: stats.checks, dorms: stats.dorms, unmatched: stats.unmatched.length })]);
  });
  return stats;
}

if (process.argv[1]?.endsWith('import-smart.mjs')) {
  const onlyMissing = process.argv.includes('--only-missing');
  const [trackFile, auditFile, unmatchedFile] = process.argv.slice(2).filter(a => !a.startsWith('--'));
  if (!trackFile || !auditFile) throw new Error('שימוש: node src/import-smart.mjs <מעקב.csv> <בקרה.csv> [קובץ לרשימת מי שלא זוהה]');
  if (!process.env.DATABASE_URL || !process.env.RISHUM_INTERNAL_KEY) throw new Error('דרושים DATABASE_URL ו־RISHUM_INTERNAL_KEY');
  const db = await openPostgres(process.env.DATABASE_URL);
  try {
    const stats = await importSmart(db, internalCipher(process.env.RISHUM_INTERNAL_KEY), await readFile(trackFile, 'utf8'), await readFile(auditFile, 'utf8'), { onlyMissing });
    if (unmatchedFile) await writeFile(unmatchedFile, stats.unmatched.join('\n'), 'utf8');
    console.log(`מעקב: ${stats.tracked} · בקרה: ${stats.audited} · בדיקות טכניות: ${stats.checks} · שיבוצי פנימייה: ${stats.dorms} · כבר קיימים (דולגו): ${stats.skipped} · לא זוהו: ${stats.unmatched.length}`);
  } finally { await db.close(); }
}
