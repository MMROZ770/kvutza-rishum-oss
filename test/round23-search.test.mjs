// Round 23, the screens search, stage 1 (the proposal of 25.11, 8.1): the general search's screens come from the menu's own list
// and rule (public/site-map.mjs). A screen the user may not open is not in the search at all (before: a fixed list of 14 for
// everyone: a read-only user saw "ניהול והגדרות", "מייל" and "רושמים"), and every screen of his menu is, also by other
// names. Checked for every role's defaults and for the Play reviewer; the browser part is in round23-search.e2e.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ctx } from '../public/ctx.mjs';
import { NAV, navItems, navOpen, canNav, searchScreens, searchNorm, REVIEWER_NAV } from '../public/site-map.mjs';
import { ROLE_DEFAULTS } from '../src/permissions.mjs';

const as = (role, extra = {}) => { ctx.me = { id: `u-${role}`, role, permissions: [...ROLE_DEFAULTS[role]], ...extra }; ctx.userFeatures = {}; };
const keys = list => list.map(x => x.key ?? x[0]);

test('for every role the empty search lists exactly the screens of the menu, each one the role may open, in the menu\'s order', () => {
  for (const role of Object.keys(ROLE_DEFAULTS)) {
    as(role);
    const menu = keys(navItems());
    assert.deepEqual(keys(searchScreens('')), menu, role);
    for (const [key, , , perm] of NAV) assert.equal(menu.includes(key), canNav(perm) && navOpen(key), `${role}: ${key}`);
  }
});

test('what each role sees: the leak of the fixed list is closed, and the missing screens are in', () => {
  as('mashgiach');
  const mashgiach = keys(searchScreens(''));
  for (const k of ['bot', 'admissions', 'my-registrations']) assert.ok(!mashgiach.includes(k), `a mashgiach does not see ${k}`);
  for (const k of ['dashboard', 'students', 'register', 'chavrutas', 'portal', 'registrars', 'help']) assert.ok(mashgiach.includes(k), `a mashgiach sees ${k}`);
  assert.deepEqual(keys(searchScreens('בוט')), [], 'a mashgiach typing "בוט" gets no screen');
  // #56: groups.settings opens "ניהול והגדרות" (its "סדרים ולוח שנה"), in the menu and so in the search; without it, neither
  assert.deepEqual(keys(searchScreens('הגדרות')), ['admin'], 'a mashgiach with groups.settings');
  ctx.me.permissions = ctx.me.permissions.filter(p => p !== 'groups.settings');
  assert.ok(!keys(searchScreens('')).includes('admin') && !keys(navItems()).includes('admin'), 'a mashgiach without groups.settings');

  as('readonly');
  const readonly = keys(searchScreens(''));
  assert.deepEqual(keys(searchScreens('הגדרות')), [], 'read-only typing "הגדרות" gets no screen');
  for (const k of ['mail', 'sms', 'smart', 'registrars', 'admin', 'register', 'events', 'bot', 'portal', 'admissions']) assert.ok(!readonly.includes(k), `read-only does not see ${k}`);
  assert.deepEqual(readonly, ['dashboard', 'students', 'attendance', 'approvals', 'chavrutas', 'calendar', 'tracking', 'help']);

  as('admin');
  const admin = keys(searchScreens(''));
  assert.deepEqual(admin, NAV.map(n => n[0]).filter(k => k !== 'my-registrations'), 'the admin: every screen but a registrar\'s own');
  for (const k of ['chavrutas', 'admissions', 'portal', 'bot']) assert.ok(admin.includes(k), `the screens the fixed list missed: ${k}`);

  as('registrar');
  assert.deepEqual(keys(searchScreens('')), ['register', 'events', 'my-registrations', 'help']);

  // the Google Play reviewer account: only its four screens, whatever its role gives
  as('admin', { reviewer: true });
  assert.deepEqual(keys(searchScreens('')), [...REVIEWER_NAV].sort((a, b) => keys(NAV).indexOf(a) - keys(NAV).indexOf(b)));
});

test('a screen is found by its name and by other names, forgiving the spelling', () => {
  as('admin');
  const find = q => keys(searchScreens(q));
  assert.deepEqual(find('סמס'), ['sms']);
  assert.deepEqual(find('SMS'), ['sms']);
  assert.deepEqual(find('וואטסאפ'), ['sms']);
  assert.deepEqual(find('הורים'), ['portal']);
  assert.deepEqual(find('settings'), ['admin']);
  assert.deepEqual(find('הגדרות'), ['admin']);
  assert.ok(find('רושם').includes('registrars'), 'a final letter typed matches the same letter inside a word');
  assert.deepEqual(find('טבלת נוכחות'), ['attendance'], 'every word typed');
  assert.ok(find('נוכחות').includes('register') && find('נוכחות').includes('attendance'));
  assert.deepEqual(find('חברותא'), ['chavrutas']);
  assert.deepEqual(find('מועמדים'), ['admissions']);
  assert.deepEqual(find('תזכורות'), ['calendar']);
  assert.deepEqual(find('xyz'), []);
  assert.equal(searchNorm('אחה"צ'), searchNorm('אחה״צ'));
  assert.equal(searchNorm('בּוֹט'), 'בוט', 'no niqqud');
});

test('one list and one rule: the menu, the routing and the search read public/site-map.mjs; the search keeps no list of its own', () => {
  const app = readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');
  const menu = readFileSync(new URL('../public/student-menu.mjs', import.meta.url), 'utf8');
  assert.match(app, /from '\.\/site-map\.mjs'/);
  assert.match(app, /navItems\(\)\.map/, 'the side menu');
  assert.match(app, /inNav\(screen\) \? !navOpen\(screen\)/, 'the routing');
  assert.doesNotMatch(app, /const NAV = \[/, 'no second copy of the menu');
  assert.match(menu, /searchScreens\(q\)/, 'the search');
  assert.doesNotMatch(menu, /\['\/admin', 'ניהול והגדרות'\]/, 'the old fixed list is gone');
  // the window opens at once: nothing is awaited before it is on the screen
  const open = menu.slice(menu.indexOf('export function openSearch'), menu.indexOf('ctx.openSearch = openSearch'));
  assert.ok(open.indexOf('document.body.append(overlay)') < open.indexOf('studentsIndex()'), 'the students are asked for after the window is shown');
  assert.ok(open.startsWith('export function openSearch()'), 'not async: nothing is waited for before it opens');
});
