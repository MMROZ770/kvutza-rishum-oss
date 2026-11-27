// round 11 P3: a student's phone from the staff (rabbis') channel, with the Evant contact and its groups: the old bot's
// prepare_student_phones and its "המשך עדכון טלפונים". The checks and the job are in src/evant-sync.mjs; this file only offers
// them to the model (topic 'phones' on the bot screen) and adds the fixed commands. The wording rules for the model are in
// PHONES_GUIDE (public/bot-shared.mjs), part of the staff channel's editable guide; every text the staff member sees is a setting.
import { randomUUID } from 'node:crypto';
import { planPhones, planLine, mayUsePhones, typedNumbers } from '../evant-sync.mjs';
import { fillText } from '../../public/bot-shared.mjs';

const ROUTE = 'POST /api/student/phones';
const norm = s => String(s ?? '').replace(/[?!.,:״"׳'`]/g, '').replace(/\s+/g, ' ').trim();
/** the text is one of the command's words (a setting: alternatives separated by commas or lines) */
const isCommand = (text, setting) => !!norm(text) && String(setting ?? '').split(/[,\n]/).map(norm).filter(Boolean).includes(norm(text));
const STATE_WORD = { open: 'ממתין', stopped: 'נעצר', done: 'הושלם', dropped: 'בוטל' };
const itemLine = i => `${i.name} ${i.phone}: ${i.state === 'done' ? 'הושלם' : i.state === 'dropped' ? 'בוטל' : `${STATE_WORD[i.state]} בשלב ${i.stageLabel}${i.error ? ` (${i.error})` : ''}`}`;

/** Evant group id → name for the proposal (the id itself when the list is not available) */
async function groupNames(evant) {
  try { const map = new Map((await evant?.groups?.() ?? []).map(g => [g.id, g.name])); return id => map.get(id) ?? String(id); } catch { return id => String(id); }
}
const jobsOf = async (c, limit = 3) => (await c.routes['GET /api/student/phones/jobs']({ me: c.me, url: new URL('http://local/') })).jobs.slice(0, limit);

async function command(c, what) {
  if (!mayUsePhones(c.cfg, c.me)) return null;
  const route = c.routes[`POST /api/student/phones/${what}`];
  try {
    if (what === 'status') {
      const jobs = await jobsOf(c);
      return { reply: jobs.length ? jobs.map(j => `${STATE_WORD[j.state]}: ${j.items.map(itemLine).join('; ')}`).join('\n') : 'אין עדכוני טלפונים מ־30 הימים האחרונים.' };
    }
    if (c.sim) {
      // the simulator never changes anything: only what would happen
      const open = (await jobsOf(c, 20)).filter(j => ['open', 'stopped'].includes(j.state));
      return { reply: `(סימולציה: לא בוצע דבר) ${open.length ? `היה ${what === 'resume' ? 'ממשיך' : 'מבטל'}: ${open.flatMap(j => j.items.filter(i => !['done', 'dropped'].includes(i.state)).map(itemLine)).join('; ')}` : 'אין עדכון טלפונים שממתין.'}` };
    }
    if (!route) return null;
    return { reply: (await route({ me: c.me, body: {}, ip: 'bot' })).reply };
  } catch (error) {
    return { reply: String(error.message ?? 'לא הצלחתי להשלים את הבקשה').slice(0, 600), reason: `phones-${what}-failed` };
  }
}

export default {
  id: 'phones',
  topics: { phones: ['propose_student_phones', 'phone_job_status'] },
  tools: ctx => {
    if (!mayUsePhones(ctx.cfg, ctx.me)) return [];
    const ps = ctx.cfg.staff.phones;
    return [{
      name: 'propose_student_phones',
      description: `הכנת עדכון של מספרי טלפון של תלמידים, 1 עד ${ps.maxPairs} זוגות של שם ומספר בקריאה אחת: במערכת${ps.evant ? ', ובאיש הקשר באיבנט עם הקבוצות שלו' : ''}. הכלי בודק הכל לפני שינוי (זיהוי השם בהיקף שלך, מספר אמריקאי מלא שנכתב בשיחה, מספר של אדם אחר, איבנט). מחזיר status clarify עם question, status nothing עם reply, או הצעה אחת עם קוד לכל הזוגות.`,
      input_schema: { type: 'object', properties: { pairs: { type: 'array', minItems: 1, maxItems: ps.maxPairs, items: { type: 'object', properties: {
        name: { type: 'string', description: 'שם התלמיד כפי שנכתב' },
        phone: { type: 'string', description: 'המספר החדש כפי שנכתב' },
        origin: { type: 'string', description: 'ישיבת מוצא, קבוצה או סימן מזהה, אם נכתבו' } }, required: ['name', 'phone'] } } }, required: ['pairs'] },
      run: async input => {
        const pairs = (Array.isArray(input.pairs) ? input.pairs : []).slice(0, 40).map(p => ({ name: String(p?.name ?? '').slice(0, 120), origin: String(p?.origin ?? '').slice(0, 120), phone: String(p?.phone ?? '').slice(0, 40) }));
        // "no guessed prefixes": each number must be written in full in this message or in his earlier messages of the conversation
        const typed = typeof ctx.text === 'string' ? typedNumbers([ctx.text, ...(ctx.history ?? []).filter(h => h.role === 'user' && typeof h.content === 'string').map(h => h.content)]) : null;
        const plan = await planPhones({ db: ctx.db, me: ctx.me, evant: ctx.evant, cfg: ctx.cfg, pairs, typed });
        if (plan.questions.length) return { status: 'clarify', question: plan.questions.join(' ') };
        const work = plan.items.filter(p => !p.current);
        if (!work.length) return { status: 'nothing', reply: fillText(ps.texts.nothing), students: plan.items.map(p => p.name) };
        const names = await groupNames(ctx.evant);
        const text = plan.items.map(p => planLine(p, names)).join('\n');
        // one code for the whole batch. With Evant: two steps under that code (rishum first, then Evant), so a stop in the Evant
        // part is reported as "done partly" with what is left, and resumed with the fixed command
        const key = randomUUID();
        const items = plan.items.map(p => ({ studentId: p.studentId, phone: p.newPhone, expect: p }));
        const save = work.filter(p => p.changing), withEvant = work.filter(p => p.evant);
        const who = list => list.map(p => p.name).join(', ');
        if (save.length && withEvant.length) {
          return ctx.propose('student_phones', [
            { route: ROUTE, body: { key, phase: 'rishum', items }, card: { title: 'שמירת הטלפונים במערכת', to: who(save), text, textLabel: 'הפירוט' } },
            { route: ROUTE, body: { key, phase: 'evant', items }, card: { title: 'איש קשר וקבוצות באיבנט', to: who(withEvant) } }], { title: 'עדכון טלפונים' });
        }
        return ctx.propose('student_phones', { route: ROUTE, body: { key, phase: save.length ? 'rishum' : 'evant', items } },
          { title: save.length ? 'עדכון טלפונים במערכת' : 'איש קשר וקבוצות באיבנט', to: who(work), text, textLabel: 'הפירוט' });
      },
    }, {
      name: 'phone_job_status',
      description: 'מה קרה עם עדכוני הטלפונים שלך מ־30 הימים האחרונים: לכל תלמיד אם הושלם, או באיזה שלב נעצר ומה נשאר.',
      input_schema: { type: 'object', properties: {} },
      run: async () => ({ jobs: (await jobsOf(ctx, 10)).map(j => ({ state: j.state, at: j.at, items: j.items.map(i => ({ student: i.name, phone: i.phone, state: i.state, stage: i.stageLabel, error: i.error ?? undefined, left: i.left })) })) }),
    }];
  },
  commands: [
    { id: 'phones-resume', channel: 'staff', match: (text, c) => isCommand(text, c.cfg?.staff?.phones?.commands?.resume), run: c => command(c, 'resume') },
    { id: 'phones-status', channel: 'staff', match: (text, c) => isCommand(text, c.cfg?.staff?.phones?.commands?.status), run: c => command(c, 'status') },
    { id: 'phones-drop', channel: 'staff', match: (text, c) => isCommand(text, c.cfg?.staff?.phones?.commands?.drop), run: c => command(c, 'drop') },
  ],
};
