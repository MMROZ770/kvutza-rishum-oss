// סבב 16: הערוץ החי (GET /api/live, Server-Sent Events). שני תפקידים:
//  1. סימן חיים כל 3 שניות. הדפדפן יודע שהוא "מחובר" רק כשהסימנים מגיעים מהשרת עצמו, ולא לפי ה־Wi‑Fi (ברשת בלי אינטרנט
//     אמיתי הטאבלט הציג "מחובר · כל הרישומים נשלחו").
//  2. דחיפת שינויים למכשירים המחוברים (publish), כדי שיתעדכנו מיד. הדחיפה עוברת דרך Postgres (LISTEN/NOTIFY) כשיש חיבור כזה,
//     כך שהיא תעבוד גם כשיהיה יותר משרת אחד; בלי Postgres (הדגמה ובדיקות) היא נשארת בתהליך.
// גם בלי משתמש מחובר (מסך הכניסה בטאבלט) מקבלים את סימני החיים, ורק אותם.

const BEAT_MS = 3000;
const MAX_CLIENTS = 2000;
const CHANNEL = 'rishum_live';

/**
 * @param {{ now?: () => Date, listen?: (channel: string, onMessage: (payload: string) => void) => Promise<void>, notify?: (channel: string, payload: string) => Promise<void> }} options
 */
export function createLive({ now = () => new Date(), listen = null, notify = null } = {}) {
  const clients = new Set();
  let listening = false;

  const send = (c, event, data) => { try { c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* the socket closed */ } };
  const deliver = msg => { for (const c of clients) if (!msg.userIds || (c.userId && msg.userIds.includes(c.userId))) send(c, msg.event, msg.data); };

  async function startListening() {
    if (listening || !listen) return;
    listening = true;
    try { await listen(CHANNEL, payload => { try { deliver(JSON.parse(payload)); } catch { /* not ours */ } }); } catch (error) { listening = false; console.error('live listen', error.message); }
  }

  return {
    /** the stream for one browser tab (the page keeps one per device and shares it between its tabs) */
    handle(req, res, me) {
      if (clients.size >= MAX_CLIENTS) { res.writeHead(503, { 'Retry-After': '10' }); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`retry: 2000\n\n`);
      const c = { res, userId: me?.id ?? null };
      clients.add(c);
      send(c, 'hello', { serverTime: now().toISOString(), signedIn: !!me });
      const beat = setInterval(() => send(c, 'beat', now().getTime()), BEAT_MS);
      const end = () => { clearInterval(beat); clients.delete(c); };
      req.on('close', end);
      res.on('error', end);
      startListening();
    },
    /** something changed: every connected device (or only these users) hears it at once */
    async publish(event, data, userIds = null) {
      const msg = { event, data, ...(userIds ? { userIds } : {}) };
      if (notify && listening) { try { await notify(CHANNEL, JSON.stringify(msg)); return; } catch { /* fall back to this process */ } }
      deliver(msg);
    },
    size: () => clients.size,
    close() { for (const c of clients) { try { c.res.end(); } catch { /* closed */ } } clients.clear(); },
  };
}
