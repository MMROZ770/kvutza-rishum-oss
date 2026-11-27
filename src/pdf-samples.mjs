// Generate A4 and Letter attendance PDFs from synthetic data.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openMemoryDb } from './db.mjs';
import { seedDemo } from './seed-demo.mjs';
import { cacheFor } from './cache.mjs';
import { slotsBetween } from './schedule.mjs';
import { internalCipher } from './security.mjs';
import { portalNotify } from './portal-notify.mjs';

const STUDENT = 's002';                     // לוי in the demo data; the full first name of the samples
const MATE = 's005';                        // another student of the same group, so the sedarim were held
const FROM = '2026-10-12', TO = '2026-11-22';
// synthetic attendance records
const APPROVED_DAYS = [['2026-10-26', '2026-10-27'], ['2026-11-18', '2026-11-18']];
const NOT_HELD = new Set(['2026-10-21|che', '2026-11-04|na', '2026-11-17|chb']);
function rnd(seed) { let h = 2166136261; for (const c of seed) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return ((h >>> 0) % 10000) / 10000; }

export async function makeSamples(out) {
  const db = await openMemoryDb();
  try {
    await seedDemo(db, { students: 30 });
    await db.query("UPDATE students SET first_name_full = 'ישראל מאיר' WHERE id = $1", [STUDENT]);
    await db.query("UPDATE settings SET value = '{\"kind\":\"count\",\"value\":1}' WHERE key = 'default_threshold'");
    const approved = new Set();
    for (const [i, [a, b]] of APPROVED_DAYS.entries()) {
      await db.query("INSERT INTO approvals (id, reason, starts_on, start_seder, ends_on, end_seder, created_by) VALUES ($1, 'family_event', $2, 'chb', $3, 'che', 'u-admin')", [`sample-${i}`, a, b]);
      await db.query('INSERT INTO approval_students VALUES ($1, $2)', [`sample-${i}`, STUDENT]);
      for (let d = new Date(`${a}T12:00:00Z`); d <= new Date(`${b}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) approved.add(d.toISOString().slice(0, 10));
    }
    const base = await cacheFor(db).base();
    const mark = (id, s, status, late = null) => db.query('INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id, late_minutes) VALUES ($1,$2,$3,$4,$5,gen_random_uuid(),$6)', [id, s.sederId, s.date, status, s.endsAt, late]);
    for (const s of slotsBetween(base.config, FROM, TO)) {
      const key = `${s.date}|${s.sederId === 'nm' ? 'na' : s.sederId}`;   // the seder of מוצאי שבת is "na" in the samples
      if (NOT_HELD.has(key)) continue;
      await mark(MATE, s, 'present');
      if (approved.has(s.date)) continue;
      const r = rnd(`${key}levi`);
      if (r < 0.075) await mark(STUDENT, s, 'absent');
      else if (r < 0.14) await mark(STUDENT, s, 'late', 5 + Math.floor(rnd(`${key}m`) * 21));
      else await mark(STUDENT, s, 'present');
    }
    cacheFor(db).noteWrite();
    const notify = portalNotify({ db, cipher: internalCipher('ab'.repeat(32)), now: () => new Date('2026-11-23T17:00:00Z') });   // Monday, י״ג כסלו, noon in New York
    const samples = [
      ['סיכום נוכחות יומי - י״ב כסלו תשפ״ז', { kind: 'daily' }],
      ['סיכום נוכחות שבועי - פרשת ויצא תשפ״ז', { kind: 'weekly', fixed: { from: '2026-11-15', to: '2026-11-21' } }],
      ['סיכום נוכחות חודשי - מרחשון תשפ״ז', { kind: 'monthly', fixed: { from: '2026-10-12', to: '2026-11-10' } }],
      ['סיכום נוכחות - א׳ מרחשון עד י״ב כסלו תשפ״ז', { kind: 'custom', from: FROM, to: TO }],
      ['סיכום נוכחות שבועי - פרשת ויצא תשפ״ז - כשאישור אינו נספר כנוכחות', { kind: 'weekly', fixed: { from: '2026-11-15', to: '2026-11-21' } }, 'separate'],
    ];
    mkdirSync(out, { recursive: true });
    const made = [];
    for (const paper of ['a4', 'letter']) {
      for (const [name, options, mode = 'excluded'] of samples) {
        await db.query("INSERT INTO settings (key, value) VALUES ('attendance_rules', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ approvalMode: mode })]);
        cacheFor(db).noteWrite();
        const r = await notify.report(STUDENT, { ...options, paper });
        const file = path.join(out, `${name}${paper === 'letter' ? ' (Letter)' : ''}.pdf`);
        writeFileSync(file, r.pdf);
        made.push({ file, served: r.filename });
      }
    }
    return made;
  } finally { await db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = process.argv[2] ? path.resolve(process.argv[2]) : mkdtempSync(path.join(tmpdir(), 'rishum-pdf-samples-'));
  const made = await makeSamples(out);
  for (const m of made) console.log(`${path.basename(m.file)}   (the server names it: ${m.served})`);
  console.log(`\n${made.length} files in ${out}`);
}
