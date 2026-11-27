// Service Worker: שומר את האפליקציה במכשיר כדי שתיפתח מיד (גם בחיבור חלש וגם בלי אינטרנט),
// ושולח את תור הרישומים ברקע כשהחיבור חוזר (Background Sync, באנדרואיד / Chrome).
//
// איך מתעדכנים: השרת מזריק לקובץ הזה את מזהה הגרסה (BUILD) ואת רשימת הקבצים. כשעולה גרסה חדשה הקובץ משתנה,
// הדפדפן מתקין את ה־Service Worker החדש, הוא מוריד את כל הקבצים של הגרסה החדשה יחד, ורק אז מחליף את הישן.
// כך תמיד רצה גרסה שלמה אחת, ולא ערבוב של קבצים ישנים וחדשים.
import { syncNow } from './offline.mjs';
import { updateStatusNote, NOTE_TAG } from './status-note.mjs';

const BUILD = '__BUILD__';
const SHELL = '__SHELL__';
const CACHE = `rishum-shell-${BUILD}`;
const PHOTOS = 'rishum-photos-v1';

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // cache: 'reload' = תמיד מהשרת, לא מהמטמון של הדפדפן, כדי שהגרסה תהיה אחידה
    await Promise.all(SHELL.map(async url => {
      const res = await fetch(new Request(url, { cache: 'reload' }));
      if (!res.ok) throw new Error(`precache ${url}: ${res.status}`);
      await cache.put(url, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE && key !== PHOTOS && !key.startsWith('rishum-data-')) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin) return;

  // תמונות תלמידים: הכתובת כוללת גרסה, ולכן העותק השמור תמיד נכון. כך התמונות מוצגות מיד, וגם בלי אינטרנט.
  if (url.pathname === '/api/student/photo') {
    event.respondWith((async () => {
      const cache = await caches.open(PHOTOS);
      const hit = await cache.match(event.request);
      if (hit) return hit;
      const fresh = await fetch(event.request);
      if (fresh.ok) cache.put(event.request, fresh.clone()).catch(() => {});
      return fresh;
    })());
    return;
  }
  if (url.pathname.startsWith('/api/')) return;
  // Standalone public pages (privacy policy, data deletion, portal maintenance, any future one) are not part of the app:
  // never answer them with the cached app, let the browser load them from the server. /index.html is the app itself.
  if (/\.html$/i.test(url.pathname) && url.pathname !== '/index.html') return;

  // כל כתובת של מסך מחזירה את האפליקציה עצמה, מהעותק השמור
  const key = event.request.mode === 'navigate' || !/\.[a-z0-9]+$/i.test(url.pathname) ? '/' : url.pathname;
  event.respondWith((async () => {
    const hit = await (await caches.open(CACHE)).match(key);
    if (hit) return hit;
    return fetch(event.request);
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'build') event.source?.postMessage({ build: BUILD });
});

// שליחה ברקע: גם כשהדפדפן סגור, כשהחיבור חוזר (Background Sync). Chrome מעיר את ה־Service Worker ברגע שיש רשת,
// אבל בשניות הראשונות החיבור עוד לא תמיד עובד (Wi-Fi שמתחבר, DNS). לכן מנסים כמה פעמים בתוך אותה הפעלה (עד כשתי דקות),
// ובינתיים ההתראה מראה "X מתוך Y רישומים סונכרנו". אם גם זה נכשל, Chrome ינסה שוב בעצמו.
const wait = ms => new Promise(r => setTimeout(r, ms));
const backgroundSync = async () => {
  let last = null;
  for (const delay of [0, 3000, 7000, 15000, 30000, 60000]) {
    if (delay) await wait(delay);
    try {
      await syncNow(fetch, { batchSize: 25, onProgress: () => updateStatusNote(self.registration, { online: true }) });
      await updateStatusNote(self.registration, { online: true });
      return;
    } catch (error) {
      last = error;
      await updateStatusNote(self.registration, error.status ? { online: true, error: `S${error.status}` } : { online: false });
      if (error.status && error.status < 500) break;               // שגיאה של ממש (למשל חיבור שפג): לא עוזר לנסות שוב
    }
  }
  throw last;
};
self.addEventListener('sync', event => {
  if (event.tag === 'marks') event.waitUntil(backgroundSync());
});

self.addEventListener('periodicsync', event => {
  if (event.tag === 'marks') event.waitUntil(backgroundSync().catch(() => {}));
});

// ההתראה הקבועה: מי שהחליק אותה הצידה מקבל אותה בחזרה מיד (כל עוד היא מופעלת בהגדרות)
self.addEventListener('notificationclose', event => {
  if (event.notification.tag !== NOTE_TAG) return;
  event.waitUntil(updateStatusNote(self.registration, { force: true }));
});

// לחיצה על התראה פותחת את מסך הרישום (או מביאה אותו לחזית אם הוא כבר פתוח). התראת המצב לא נסגרת בלחיצה.
self.addEventListener('notificationclick', event => {
  if (event.notification.tag !== NOTE_TAG) event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = all.find(c => new URL(c.url).origin === location.origin);
    if (open) return open.focus();
    return self.clients.openWindow(event.notification.data?.url ?? '/register');
  })());
});
