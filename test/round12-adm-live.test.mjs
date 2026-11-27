// Round 12, admissions: the "live list" for the students' union and the material office.
// Instead of sending lists, each gets a protected read-only link (?t=<token>) that always shows the current students approved
// for placement on its track. Only the agreed fields; the token is stored hashed; revoked / expired / wrong / missing → the same 404.
import test from 'node:test';
import assert from 'node:assert/strict';
import { admApp } from './adm-helpers.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { createApplicant, recompute } from '../src/adm-core.mjs';
import { newId, sha256 } from '../src/security.mjs';

const KEY = 'admissions.live.links';
const text = r => (Buffer.isBuffer(r.body) ? r.body.toString('utf8') : JSON.stringify(r.body));
const tokenOf = url => new URL(url).searchParams.get('t');

/** An applicant of the season with a decision, a track and (by default) the assembly attended, then recomputed (auto approval) */
async function applicant(t, { first, last, track, decision = 'accepted', assembly = true, conditions = [], season = '5788', phone = null, yeshiva = 'צפת' }) {
  const a = await createApplicant(t.db, { season, ident: { firstName: first, lastName: last, phone, yeshiva, email: `${last}@example.test`, fatherEmail: `abba.${last}@example.test`, fatherPhone: '+17185550199' } });
  await t.db.query(`UPDATE adm_applicants SET decision = $2, decided_at = now() - interval '5 days', track = $3, assembly_at = $4, conditions = $5,
    note = 'NOTE-SECRET', decision_note = 'DECISION-NOTE-SECRET', grade = 'ב+', grade_note = 'GRADE-NOTE-SECRET' WHERE id = $1`,
  [a.id, decision, track, assembly ? new Date() : null, JSON.stringify(conditions)]);
  await recompute(t.db, a.id);
  return a.id;
}
async function viewer(t) {
  await t.db.query(`INSERT INTO users (id, display_name, email, role, created_by, password_hash) SELECT 'u-view', 'צופה בקבלה', 'view@example.test', 'mashgiach', 'test', password_hash FROM users WHERE id = 'u-manager'`);
  await t.db.query(`INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-view', 'admissions.view', true)`);
  return t.login('view', { email: 'view@example.test', password: DEMO_USERS.manager.password });
}
const stored = async t => (await t.db.query('SELECT value FROM settings WHERE key = $1', [KEY])).rows[0]?.value ?? [];

test('live links: only a manager creates, lists and revokes them; the input is validated', async () => {
  const t = await admApp();
  try {
    await t.login('admin'); await t.login('manager'); await t.login('registrar'); await t.mashgiach(); await viewer(t);
    // refused: not signed in, registrar, mashgiach, a user who may only view admissions
    assert.equal((await t.call('POST', '/api/admissions/live/create', { audience: 'union' }, 'anon')).status, 401);
    for (const who of ['registrar', 'mashgiach', 'view']) {
      assert.equal((await t.call('POST', '/api/admissions/live/create', { audience: 'union' }, who)).status, 403, who);
      assert.equal((await t.call('GET', '/api/admissions/live/links', null, who)).status, 403, who);
      assert.equal((await t.call('POST', '/api/admissions/live/revoke', { id: 'lv-x' }, who)).status, 403, who);
    }
    assert.deepEqual(await stored(t), [], 'nothing was created');
    // validation
    for (const body of [{}, { audience: 'nobody' }, { audience: '__proto__' }, { audience: 'union', days: 0 }, { audience: 'union', days: 366 }, { audience: 'union', days: 'abc' }, { audience: 'union', days: 1.5 }]) {
      assert.equal((await t.call('POST', '/api/admissions/live/create', body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await t.call('GET', '/api/admissions/live/links?audience=nobody')).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/live/revoke', {})).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/live/revoke', { id: 'lv-nothere' })).status, 404);

    // a manager creates one: the full URL comes back once, with a long random token
    const made = await t.call('POST', '/api/admissions/live/create', { audience: 'union', label: '  מזכיר   האיגוד ' }, 'manager');
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.match(made.body.url, new RegExp(`^${t.base}/api/admissions/live\\?t=[A-Za-z0-9_-]{43}$`));
    assert.equal(made.body.path, made.body.url.slice(t.base.length));
    assert.equal(Buffer.from(tokenOf(made.body.url), 'base64url').length, 32, '32 random bytes');
    assert.equal(made.body.link.label, 'מזכיר האיגוד');
    assert.equal(made.body.link.state, 'active');
    const days = Math.round((Date.parse(made.body.link.expiresAt) - Date.parse(made.body.link.createdAt)) / 86_400_000);
    assert.equal(days, 180, 'default validity: 180 days');
    const office = await t.call('POST', '/api/admissions/live/create', { audience: 'office', days: 365 });
    assert.equal(office.status, 200);
    assert.notEqual(tokenOf(office.body.url), tokenOf(made.body.url));

    // the list: no token, no hash; filter by audience
    const all = await t.call('GET', '/api/admissions/live/links');
    assert.equal(all.status, 200);
    assert.equal(all.body.links.length, 2);
    const raw = JSON.stringify(all.body);
    for (const url of [made.body.url, office.body.url]) {
      assert.ok(!raw.includes(tokenOf(url)), 'the token is never listed');
      assert.ok(!raw.includes(sha256(tokenOf(url))), 'neither is its hash');
    }
    const union = (await t.call('GET', '/api/admissions/live/links?audience=union')).body;
    assert.deepEqual(union.links.map(l => l.id), [made.body.link.id]);
    assert.deepEqual(Object.keys(union.links[0]).sort(), ['audience', 'audienceLabel', 'createdAt', 'createdByName', 'expiresAt', 'id', 'label', 'lastOpenedAt', 'openCount', 'revokedAt', 'revokedByName', 'state']);
    assert.ok(union.audiences.find(a => a.key === 'union').fields.some(f => f.includes('תנאים')));
    assert.ok(!union.audiences.find(a => a.key === 'office').fields.some(f => f.includes('תנאים')));

    // stored: only the hash, never the token
    const rows = await stored(t);
    assert.equal(rows.length, 2);
    const dbText = JSON.stringify(rows) + JSON.stringify((await t.db.query("SELECT before, after FROM audit_log WHERE action LIKE 'admissions.live.%'")).rows);
    for (const url of [made.body.url, office.body.url]) assert.ok(!dbText.includes(tokenOf(url)), 'the token is not in the database (settings or audit)');
    assert.equal(rows.find(r => r.id === made.body.link.id).hash, sha256(tokenOf(made.body.url)));
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'admissions.live.create'")).rows[0].n, 2);
  } finally { await t.close(); }
});

test('live view: the token shows only the approved students of its track, with only the agreed fields; CSV; the open count grows', async () => {
  const t = await admApp();
  try {
    await t.login('admin');
    const U1 = await applicant(t, { first: 'לוי', last: 'אבני', track: 'union', phone: '+19295550101' });
    const B1 = await applicant(t, { first: 'משה', last: 'בירנבוים', track: 'both', phone: '+972585550102', decision: 'conditional' });
    const U3 = await applicant(t, { first: 'שמואל', last: 'גלעדי', track: 'union', conditions: [{ id: 'c1', kind: 'terms', text: 'חתימה', blocks: 'none', status: 'open' }] });
    await applicant(t, { first: 'אהרן', last: 'דורון', track: 'office' });                                   // office only
    await applicant(t, { first: 'דוד', last: 'הורוביץ', track: 'union', assembly: false });                  // accepted, not at the assembly
    await applicant(t, { first: 'יעקב', last: 'וייס', track: 'union', conditions: [{ id: 'c2', kind: 'deposit', text: 'משכון', blocks: 'placement', status: 'open' }] });   // blocking condition
    await applicant(t, { first: 'חיים', last: 'זלצמן', track: 'none' });                                    // no lodging
    await applicant(t, { first: 'נחום', last: 'חסיד', track: 'union', season: '5787' });                    // another season
    await applicant(t, { first: 'בנימין', last: 'טננבוים', track: 'union', decision: 'waitlist' });         // not accepted
    const approved = (await t.db.query('SELECT id FROM adm_applicants WHERE approved_at IS NOT NULL')).rows.map(r => r.id);
    assert.ok([U1, B1, U3].every(id => approved.includes(id)), 'the three are approved for placement');

    const union = (await t.call('POST', '/api/admissions/live/create', { audience: 'union' })).body;
    const office = (await t.call('POST', '/api/admissions/live/create', { audience: 'office' })).body;
    // opened by anybody, without signing in (a plain fetch: we also look at the headers)
    const res = await fetch(union.url);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/html; charset=utf-8/);
    assert.match(res.headers.get('cache-control'), /no-store/);
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
    const html = await res.text();
    assert.match(html, /<html lang="he" dir="rtl">/);
    assert.match(html, /<link rel="stylesheet" href="\/adm-live\.css">/);
    assert.ok(!/<script/i.test(html) && !/\sstyle=/i.test(html), 'CSP: no script, no inline style');
    assert.match(html, /עודכן ב־<time datetime="[^"]+">[^<]+, \d{2}:\d{2}<\/time>/);
    assert.match(html, /הישיבה המרכזית תומכי תמימים/);
    assert.ok(html.includes(`?t=${tokenOf(union.url)}&amp;format=csv`), 'a link to the CSV');
    const names = [...html.matchAll(/<span class="live-last">([^<]+)<\/span> ([^<]+)<\/th>/g)].map(m => `${m[1]} ${m[2]}`);
    assert.deepEqual(names, ['אבני לוי', 'בירנבוים משה', 'גלעדי שמואל'], 'only approved, union + both, this season, sorted by last name');
    assert.ok(html.includes('href="tel:+19295550101"') && html.includes('+1-929-555-0101'), 'the student phone, as a tel: link');
    assert.ok(html.includes('+972-58-555-0102'));
    assert.match(html, /תנאים פתוחים/);
    assert.match(html, /<span class="live-yes">כן<\/span>/, 'U3 still has a (non-blocking) open condition');
    for (const secret of ['NOTE-SECRET', 'DECISION-NOTE-SECRET', 'GRADE-NOTE-SECRET', 'example.test', '+17185550199', '718-555-0199', 'ב+', 'חתימה', 'ap-']) {
      assert.ok(!html.includes(secret), `the page does not show ${secret}`);
    }

    // the office: office + both, no conditions column
    const off = await t.call('GET', office.path, null, 'anon');
    const offHtml = text(off);
    assert.equal(off.status, 200);
    assert.deepEqual([...offHtml.matchAll(/<span class="live-last">([^<]+)<\/span>/g)].map(m => m[1]), ['בירנבוים', 'דורון']);
    assert.ok(!offHtml.includes('תנאים פתוחים'));

    // CSV
    const csvRes = await fetch(`${union.url}&format=csv`);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type'), /^text\/csv; charset=utf-8/);
    assert.match(csvRes.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''/);
    const csv = Buffer.from(await csvRes.arrayBuffer()).toString('utf8');
    assert.ok(csv.startsWith('﻿'), 'BOM, so Excel reads the Hebrew');
    const lines = csv.slice(1).trim().split('\r\n');
    assert.equal(lines[0], '"שם משפחה","שם פרטי","ישיבה","טלפון התלמיד","תאריך ההחלטה","אושר לשיבוץ","תנאים פתוחים"');
    assert.equal(lines.length, 4);
    assert.ok(lines[1].startsWith('"אבני","לוי","צפת","\'+1-929-555-0101",'), `a phone that starts with + is not read as a formula: ${lines[1]}`);
    assert.ok(lines[3].endsWith(',"כן"'));
    for (const secret of ['NOTE-SECRET', 'example.test', 'ב+']) assert.ok(!csv.includes(secret));
    const offCsv = text(await t.call('GET', `${office.path}&format=csv`, null, 'anon'));
    assert.ok(!offCsv.includes('תנאים פתוחים'));

    // the open count and the last opening
    const links = (await t.call('GET', '/api/admissions/live/links')).body.links;
    const u = links.find(l => l.id === union.link.id);
    const o = links.find(l => l.id === office.link.id);
    assert.equal(u.openCount, 2);
    assert.equal(o.openCount, 2);
    assert.ok(Date.now() - Date.parse(u.lastOpenedAt) < 60_000);

    // live: a change shows on the next opening
    await t.db.query("UPDATE adm_applicants SET track = 'office' WHERE id = $1", [U1]);
    const again = text(await t.call('GET', union.path, null, 'anon'));
    assert.ok(!again.includes('אבני') && again.includes('בירנבוים'));
    assert.equal((await t.call('GET', '/api/admissions/live/links?audience=union')).body.links[0].openCount, 3);
  } finally { await t.close(); }
});

test('live view: revoked, expired, wrong, malformed or missing token → the same neutral 404; repeated bad tokens are slowed down', async () => {
  const t = await admApp();
  try {
    await t.login('admin'); await t.login('registrar');
    await applicant(t, { first: 'לוי', last: 'אבני', track: 'union' });
    const keep = (await t.call('POST', '/api/admissions/live/create', { audience: 'union' })).body;
    const gone = (await t.call('POST', '/api/admissions/live/create', { audience: 'union', label: 'ישן' })).body;
    const old = (await t.call('POST', '/api/admissions/live/create', { audience: 'office', days: 1 })).body;
    assert.equal((await t.call('GET', gone.path, null, 'anon')).status, 200, 'works before it is revoked');

    // revoke
    const rv = await t.call('POST', '/api/admissions/live/revoke', { id: gone.link.id });
    assert.equal(rv.status, 200);
    assert.equal(rv.body.link.state, 'revoked');
    assert.equal(rv.body.already, false);
    assert.equal((await t.call('POST', '/api/admissions/live/revoke', { id: gone.link.id })).body.already, true, 'revoking twice is harmless');
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'admissions.live.revoke' AND entity_id = $1", [gone.link.id])).rows[0].n, 1);
    // expire one (as if its time had passed)
    const rows = await stored(t);
    rows.find(r => r.id === old.link.id).expiresAt = new Date(Date.now() - 60_000).toISOString();
    await t.db.query('UPDATE settings SET value = $2 WHERE key = $1', [KEY, JSON.stringify(rows)]);
    const states = Object.fromEntries((await t.call('GET', '/api/admissions/live/links')).body.links.map(l => [l.id, l.state]));
    assert.deepEqual(states, { [keep.link.id]: 'active', [gone.link.id]: 'revoked', [old.link.id]: 'expired' });

    const bad = [gone.path, old.path, `/api/admissions/live?t=${newId(32)}`, '/api/admissions/live?t=abc', '/api/admissions/live', `${gone.path}&format=csv`];
    const bodies = [];
    for (const p of bad) {
      const r = await t.call('GET', p, null, 'anon');
      assert.equal(r.status, 404, p);
      assert.match(r.type, /^text\/html/);
      bodies.push(text(r));
    }
    assert.ok(bodies.every(b => b === bodies[0]), 'every bad link gets the very same answer');
    assert.match(bodies[0], /הקישור אינו פעיל/);
    assert.ok(!bodies[0].includes('אבני'));
    // a parameter-less call by a signed-in registrar: 404 too (the registrar fence)
    assert.equal((await t.call('GET', '/api/admissions/live', null, 'registrar')).status, 404);
    // the counters of the bad ones did not move
    const after = await stored(t);
    assert.equal(after.find(r => r.id === gone.link.id).openCount, 1);
    assert.equal(after.find(r => r.id === old.link.id).openCount, 0);
    // the good one still works
    assert.equal((await t.call('GET', keep.path, null, 'anon')).status, 200);

    // 7 bad tries so far from this address (10 are free); 4 more and even a good link waits (429, an HTML page)
    for (let i = 0; i < 4; i++) assert.equal((await t.call('GET', `/api/admissions/live?t=${newId(32)}`, null, 'anon')).status, 404);
    const slowed = await fetch(`${t.base}${keep.path}`);
    assert.equal(slowed.status, 429);
    assert.ok(Number(slowed.headers.get('retry-after')) > 0);
    assert.match(await slowed.text(), /נא לנסות שוב/);
  } finally { await t.close(); }
});
