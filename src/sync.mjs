// סנכרון אוטומטי מדעתא. כל עוד הרישום והעדכונים נעשים גם בדעתא, המערכת מושכת ממנה נתונים כל כמה דקות,
// כך שמערכת הרישום היא מקור האמת לכל מי שקורא נתונים (האזור האישי, הגיליון, הבוט), גם לפני המעבר המלא.
// קריאה בלבד מדעתא. שום דבר לא נכתב אליה.
//
// שני סוגי ריצה:
//   recent = הכל מלבד נוכחות ישנה: תלמידים, אישורים, סדרים, ונוכחות של שלושת הימים האחרונים. כל כמה דקות.
//   daily  = אותו דבר, עם נוכחות של 35 הימים האחרונים (תיקונים מאוחרים). כמה פעמים ביום.
import { importFromDaata, createDaataReader } from './import-daata.mjs';
import { audit, getSetting } from './store.mjs';
import { can } from './permissions.mjs';
import { recordFault } from './faults.mjs';
import { newId } from './security.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const DEFAULTS = { enabled: false, everyMinutes: 5, fullEveryHours: 6 };

/**
 * @param {{ db: import('./db.mjs').Db, reader?: { readAll: Function }, apiKey?: string, log?: (line: string) => void }} options
 */
export function createDaataSync({ db, reader, apiKey = process.env.DAATA_API_KEY, log = line => console.log(line) }) {
  const source = reader ?? (apiKey ? createDaataReader({ apiKey }) : null);
  let running = null;
  let timer = null;
  let lastFaultAt = 0;
  const settings = async () => ({ ...DEFAULTS, ...(await getSetting(db, 'daata_sync', {})) });
  /**
   * אחרי ייבוא ההשקה דעתא יצאה משימוש: לא מייבאים ממנה יותר שום דבר, לא בתזמון, לא ידנית ולא דרך חיבור או עוזר.
   * ייבוא נוסף היה מביא נתונים שנכתבו בדעתא אחרי המעבר, וייבוא השקה שני היה דורס רישומים שנעשו כאן.
   */
  const retired = async () => (await getSetting(db, 'daata_launch', null))?.state === 'done';
  /**
   * הייבוא הסופי (פעם אחת, אחרי ייבוא ההשקה): רק הנוכחות של היום, בלי לגעת בתלמידים ובאישורים, ורישום שנעשה כאן נשאר.
   * נועד לסדרים שנרשמו בדעתא ביום המעבר אחרי ייבוא ההשקה. אחריו דעתא נעולה לגמרי (final.state = 'done').
   */
  const finalDone = async () => (await getSetting(db, 'daata_final', null))?.state === 'done';
  const RETIRED = 'הייבוא מדעתא הסתיים ביום ההשקה. המערכת לא קולטת יותר נתונים מדעתא.';

  async function runOnce(mode = 'recent', { by = 'schedule' } = {}) {
    if (!source) throw fail(503, 'החיבור לדעתא לא הוגדר בשרת');
    if (mode === 'final' ? !(await retired()) || await finalDone() : await retired()) throw fail(409, mode === 'final' && await finalDone() ? 'הייבוא הסופי מדעתא כבר נעשה. דעתא נעולה.' : RETIRED);
    if (running) return running;
    running = (async () => {
      // נעילה במסד: ריצה אחת בכל רגע, גם אם שני תהליכים פעילים (למשל בזמן הפעלה מחדש)
      const holder = newId(6);
      const got = await db.query("UPDATE sync_lock SET holder = $1, expires_at = now() + interval '12 minutes' WHERE name = 'daata' AND expires_at < now() RETURNING name", [holder]);
      if (!got.rows.length) return { skipped: true };
      const runId = (await db.query("INSERT INTO sync_runs (source, mode) VALUES ('daata', $1) RETURNING id", [mode])).rows[0].id;
      const started = Date.now();
      try {
        // launch = the one-time full import on the day the tablets move here: everything since the start of the year, and Daatasys decides every slot
        const counts = await importFromDaata(db, source, mode === 'launch' ? { recentDays: null, authoritative: true }
          : mode === 'final' ? { fromDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()), marksOnly: true } : { recentDays: mode === 'daily' ? 35 : 3 });
        if (mode === 'final') await db.query("INSERT INTO settings (key, value) VALUES ('daata_final', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ state: 'done', at: new Date().toISOString(), by, counts })]);
        await db.query('UPDATE sync_runs SET finished_at = now(), ok = true, summary = $2 WHERE id = $1', [runId, JSON.stringify({ ...counts, seconds: Math.round((Date.now() - started) / 1000), by })]);
        return counts;
      } catch (error) {
        log(`daata sync failed: ${error.message}`);
        await db.query('UPDATE sync_runs SET finished_at = now(), ok = false, error = $2 WHERE id = $1', [runId, String(error.message).slice(0, 300)]).catch(() => {});
        // תקלה חוזרת נרשמת ברשימת התקלות פעם בשעה לכל היותר
        if (Date.now() - lastFaultAt > 3_600_000) {
          lastFaultAt = Date.now();
          await recordFault(db, { kind: 'sync', severity: 'error', summary: 'הסנכרון מדעתא נכשל. הנתונים במערכת נשארים כפי שהיו בסנכרון האחרון שהצליח.', details: { error: String(error.message).slice(0, 200), mode } });
        }
        throw error;
      } finally {
        await db.query("UPDATE sync_lock SET expires_at = 'epoch', holder = NULL WHERE name = 'daata' AND holder = $1", [holder]).catch(() => {});
      }
    })();
    try { return await running; } finally { running = null; }
  }

  /**
   * ייבוא ההשקה המתוזמן (פעם אחת): בשעה שנקבעה רץ ייבוא מלא שבו דעתא קובעת כל משבצת עד עכשיו (mode 'launch').
   * רק עד notAfter: ייבוא מאוחר יותר עלול לדרוס רישומים שכבר נעשו במערכת החדשה, ולכן במקום זה נרשמת תקלה.
   * רץ גם כשהסנכרון השוטף כבוי.
   */
  async function launchTick() {
    const plan = await getSetting(db, 'daata_launch', null);
    if (!plan?.at || plan.state) return false;
    const t = Date.now();
    if (t < Date.parse(plan.at)) return false;
    const save = next => db.query("INSERT INTO settings (key, value) VALUES ('daata_launch', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ ...plan, ...next })]);
    if (plan.notAfter && t > Date.parse(plan.notAfter)) {
      await save({ state: 'missed', checkedAt: new Date().toISOString() });
      await recordFault(db, { kind: 'sync', severity: 'error', summary: 'ייבוא ההשקה מדעתא לא רץ בזמן (השרת לא היה זמין בחלון שנקבע). הוא לא ירוץ לבד, כדי לא לדרוס רישומים שכבר נעשו במערכת. אפשר להריץ אותו ידנית אם זה עדיין נכון.', details: { at: plan.at, notAfter: plan.notAfter } }).catch(() => {});
      return true;
    }
    await save({ state: 'running', startedAt: new Date().toISOString() });
    // כמו בהרצה הידנית: מהיום, סדר בלי הצהרת רושם לא נספר (אם ההצהרה היא חובה ועוד לא נקבע תאריך)
    const d = (await db.query("SELECT value FROM settings WHERE key = 'declaration'")).rows[0]?.value;
    if (d && d.mode === 'required' && !d.from) await db.query("UPDATE settings SET value = $1 WHERE key = 'declaration'", [JSON.stringify({ ...d, from: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()) })]);
    try {
      const counts = await runOnce('launch', { by: 'scheduled-launch' });
      await save({ state: 'done', finishedAt: new Date().toISOString(), summary: counts ?? null });
      await recordFault(db, { kind: 'sync', severity: 'info', summary: `ייבוא ההשקה מדעתא הושלם: ${counts?.students ?? '?'} תלמידים, ${counts?.marks ?? '?'} רישומים, ${counts?.approvals ?? '?'} אישורים. מעכשיו רושמים רק במערכת הזו.`, details: counts ?? {} }).catch(() => {});
      await audit(db, { userId: 'system', action: 'sync.launch', entity: 'settings', after: counts ?? {} }).catch(() => {});
    } catch (error) {
      await save({ state: 'failed', finishedAt: new Date().toISOString(), error: String(error.message).slice(0, 300) });
    }
    return true;
  }

  async function tick() {
    if (source && await launchTick()) return;
    if (await retired()) return;
    const s = await settings();
    if (!s.enabled || !source) return;
    const last = new Map((await db.query("SELECT mode, max(started_at) AS at FROM sync_runs WHERE source = 'daata' AND ok GROUP BY mode")).rows.map(r => [r.mode, new Date(r.at).getTime()]));
    const attempt = (await db.query("SELECT max(started_at) AS at FROM sync_runs WHERE source = 'daata'")).rows[0].at;
    const sinceAttempt = attempt ? Date.now() - new Date(attempt).getTime() : Infinity;
    if (sinceAttempt < 60_000) return;                                        // אחרי כישלון: לא מנסים שוב לפני שעברה דקה
    // בלילה (חצות עד שש בבוקר, שעון ניו יורק) אין רישום, ולכן מספיק סנכרון פעם בשעה
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    const night = hour < 6;
    const everyMs = Math.max(2, night ? 60 : Number(s.everyMinutes) || 5) * 60_000;
    const fullMs = Math.max(1, Number(s.fullEveryHours) || 6) * 3_600_000;
    if (Date.now() - (last.get('daily') ?? 0) >= fullMs) return runOnce('daily');
    if (Date.now() - Math.max(last.get('recent') ?? 0, last.get('daily') ?? 0) >= everyMs) return runOnce('recent');
  }

  return {
    configured: !!source,
    runOnce,
    tick,                 // for tests: one check of the schedule (the launch import, then the regular sync)
    /** מתחיל את הסנכרון השוטף. הבדיקה הראשונה כמה שניות אחרי ההפעלה, ואחר כך פעם בדקה. */
    start() {
      if (timer || !source) return;
      const loop = () => tick().catch(() => {});
      timer = setInterval(loop, 60_000);
      timer.unref?.();
      setTimeout(loop, 8000).unref?.();
      // יומן הריצות נשמר שבועיים
      setInterval(() => db.query("DELETE FROM sync_runs WHERE started_at < now() - interval '14 days'").catch(() => {}), 6 * 3_600_000).unref?.();
    },
    stop() { clearInterval(timer); timer = null; },
    async status() {
      const s = await settings();
      const runs = (await db.query("SELECT id, mode, started_at, finished_at, ok, summary, error FROM sync_runs WHERE source = 'daata' ORDER BY id DESC LIMIT 12")).rows;
      const lastOk = (await db.query("SELECT max(finished_at) AS at FROM sync_runs WHERE source = 'daata' AND ok")).rows[0].at;
      return { configured: !!source, settings: s, running: !!running, lastOk, launch: await getSetting(db, 'daata_launch', null), retired: await retired(), final: await getSetting(db, 'daata_final', null),
        runs: runs.map(r => ({ id: r.id, mode: r.mode, startedAt: r.started_at, finishedAt: r.finished_at, ok: r.ok, summary: r.summary, error: r.error })) };
    },
  };
}

export function syncRoutes({ db, sync }) {
  const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
  const noSync = { configured: false, settings: DEFAULTS, running: false, lastOk: null, runs: [] };
  return {
    'GET /api/sync/status': async ({ me }) => {
      need(me, 'audit.view');
      return sync ? sync.status() : noSync;
    },
    'POST /api/sync/run': async ({ me, body }) => {
      need(me, 'settings.manage');
      if (!sync?.configured) throw fail(503, 'החיבור לדעתא לא הוגדר בשרת');
      const mode = body?.mode === 'launch' ? 'launch' : body?.mode === 'daily' ? 'daily' : body?.mode === 'final' ? 'final' : 'recent';
      // אחרי ההשקה: רק הייבוא הסופי של היום, פעם אחת, ורק לאדמין
      if ((await sync.status()).retired && mode !== 'final') throw fail(409, 'הייבוא מדעתא הסתיים ביום ההשקה. המערכת לא קולטת יותר נתונים מדעתא.');
      if (mode === 'final' && me.role !== 'admin') throw fail(403, 'admin only');
      if (mode === 'final' && (await sync.status()).final?.state === 'done') throw fail(409, 'הייבוא הסופי מדעתא כבר נעשה. דעתא נעולה.');
      if (mode === 'launch' && me.role !== 'admin') throw fail(403, 'admin only');
      await audit(db, { userId: me.id, action: 'sync.run', entity: 'settings', after: { mode } });
      // הריצה עצמה ברקע (היא יכולה להימשך יותר מחצי דקה); המסך מתעדכן מהסטטוס
      // ביום ההשקה: מהיום והלאה סדר בלי הצהרת רושם לא נספר (אם ההצהרה היא חובה ועוד לא נקבע תאריך)
      if (mode === 'launch') {
        const d = (await db.query("SELECT value FROM settings WHERE key = 'declaration'")).rows[0]?.value;
        if (d && d.mode === 'required' && !d.from) await db.query("UPDATE settings SET value = $1 WHERE key = 'declaration'", [JSON.stringify({ ...d, from: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()) })]);
      }
      sync.runOnce(mode, { by: me.id }).catch(() => {});
      return { started: true };
    },
    // ייבוא ההשקה המתוזמן: שעה (at) וגבול אחרון (notAfter). אדמין בלבד. cancel=true מבטל תזמון שעוד לא רץ.
    'POST /api/sync/launch-schedule': async ({ me, body }) => {
      need(me, 'settings.manage');
      if (me.role !== 'admin') throw fail(403, 'admin only');
      const cur = await getSetting(db, 'daata_launch', null);
      if (cur?.state === 'running') throw fail(409, 'ייבוא ההשקה רץ עכשיו');
      if (body?.cancel) {
        await db.query("DELETE FROM settings WHERE key = 'daata_launch'");
        await audit(db, { userId: me.id, action: 'sync.launch.cancel', entity: 'settings' });
        return { ok: true, launch: null };
      }
      const at = Date.parse(body?.at), notAfter = Date.parse(body?.notAfter);
      if (!Number.isFinite(at) || !Number.isFinite(notAfter) || notAfter <= at) throw fail(400, 'צריך שעת התחלה וגבול אחרון מאוחר ממנה');
      const plan = { at: new Date(at).toISOString(), notAfter: new Date(notAfter).toISOString(), by: me.id, setAt: new Date().toISOString() };
      await db.query("INSERT INTO settings (key, value) VALUES ('daata_launch', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(plan)]);
      await audit(db, { userId: me.id, action: 'sync.launch.schedule', entity: 'settings', after: plan });
      return { ok: true, launch: plan };
    },
    'POST /api/sync/settings': async ({ me, body }) => {
      need(me, 'settings.manage');
      const every = Number(body.everyMinutes);
      const full = Number(body.fullEveryHours);
      if (!Number.isInteger(every) || every < 2 || every > 120) throw fail(400, 'תדירות בין 2 ל־120 דקות');
      if (!Number.isInteger(full) || full < 1 || full > 48) throw fail(400, 'בדיקה מלאה כל 1 עד 48 שעות');
      const next = { enabled: body.enabled !== false, everyMinutes: every, fullEveryHours: full };
      if (next.enabled && sync && (await sync.status()).retired) throw fail(409, 'הייבוא מדעתא הסתיים ביום ההשקה. אי אפשר להפעיל שוב את הסנכרון.');
      await db.query("INSERT INTO settings (key, value) VALUES ('daata_sync', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(next)]);
      await audit(db, { userId: me.id, action: 'sync.settings', entity: 'settings', after: next });
      return { ok: true };
    },
  };
}
