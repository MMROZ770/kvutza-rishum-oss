// סבב 10: עדכון מרחוק של אפליקציית האנדרואיד. מנהל מעלה APK במסך הטאבלטים, השרת בודק אותו (חבילה, גרסה, מפתח חתימה),
// שומר אותו במסד, והטאבלטים מקבלים אותו בתשובה לדיווח שלהם: קודם רק טאבלטים שנבחרו, אחר כך כולם, ואפשר לעצור.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';

// the server reads its baseline release (dist/apk) from here: a temporary folder with a known signing certificate
const CERT_A = Buffer.from('test certificate A (stands in for the DER of the yeshiva key)');
const CERT_B = Buffer.from('another key');
const dist = mkdtempSync(path.join(tmpdir(), 'rishum-apk-'));
process.env.RISHUM_APK_DIR = dist;

const { openMemoryDb } = await import('../src/db.mjs');
const { seedDemo, DEMO_USERS } = await import('../src/seed-demo.mjs');
const { createApp, demoTransports } = await import('../src/server.mjs');
const { internalCipher } = await import('../src/security.mjs');
const { apkInfo } = await import('../src/apk-info.mjs');
const { cleanNativeInfo } = await import('../src/android.mjs');

// ===== a minimal APK built here: binary AndroidManifest.xml, stored in a ZIP, with an APK Signing Block (scheme v2) =====
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const lp = buf => Buffer.concat([u32(buf.length), buf]);

function axml({ pkg, code, name }) {
  const strings = ['package', 'versionCode', 'versionName', 'manifest', pkg, name];
  const encoded = strings.map(s => Buffer.concat([u16(s.length), Buffer.from(s, 'utf16le'), u16(0)]));
  let offs = 0; const offsets = encoded.map(e => { const o = offs; offs += e.length; return u32(o); });
  let data = Buffer.concat(encoded); if (data.length % 4) data = Buffer.concat([data, Buffer.alloc(4 - (data.length % 4))]);
  const poolHeader = 28, stringsStart = poolHeader + 4 * strings.length;
  const pool = Buffer.concat([u16(0x0001), u16(poolHeader), u32(stringsStart + data.length), u32(strings.length), u32(0), u32(0), u32(stringsStart), u32(0), ...offsets, data]);
  const resMap = Buffer.concat([u16(0x0180), u16(8), u32(16), u32(0), u32(0x0101021b)]);     // index 0: package (no id), 1: versionCode
  const attr = (nameIdx, raw, type, value) => Buffer.concat([u32(0xffffffff), u32(nameIdx), u32(raw), u16(8), Buffer.from([0, type]), u32(value)]);
  const attrs = [attr(0, 4, 0x03, 4), attr(1, 0xffffffff, 0x10, code), attr(2, 5, 0x03, 5)];
  const ext = Buffer.concat([u32(0xffffffff), u32(3), u16(20), u16(20), u16(attrs.length), u16(0), u16(0), u16(0)]);
  const body = Buffer.concat([ext, ...attrs]);
  const start = Buffer.concat([u16(0x0102), u16(16), u32(16 + body.length), u32(1), u32(0xffffffff), body]);
  const content = Buffer.concat([pool, resMap, start]);
  return Buffer.concat([u16(0x0003), u16(8), u32(8 + content.length), content]);
}

function fakeApk({ pkg = 'org.kvutza.rishum', code, name = `1.${code}.0`, cert = CERT_A, signed = true }) {
  const fname = Buffer.from('AndroidManifest.xml');
  const data = axml({ pkg, code, name });
  const local = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc32(data)), u32(data.length), u32(data.length), u16(fname.length), u16(0), fname, data]);
  let block = Buffer.alloc(0);
  if (signed) {
    const signedData = Buffer.concat([lp(Buffer.alloc(0)), lp(lp(cert)), lp(Buffer.alloc(0))]);
    const signer = Buffer.concat([lp(signedData), lp(Buffer.alloc(0)), lp(Buffer.alloc(0))]);
    const value = lp(lp(signer));
    const pair = Buffer.concat([u64(4 + value.length), u32(0x7109871a), value]);
    const size = pair.length + 8 + 16;
    block = Buffer.concat([u64(size), pair, u64(size), Buffer.from('APK Sig Block 42')]);
  }
  const cdOffset = local.length + block.length;
  const central = Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc32(data)), u32(data.length), u32(data.length),
    u16(fname.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(0), fname]);
  const eocd = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(1), u16(1), u32(central.length), u32(cdOffset), u16(0)]);
  return Buffer.concat([local, block, central, eocd]);
}

const sha = b => createHash('sha256').update(b).digest('hex');
const V1 = fakeApk({ code: 1 });
writeFileSync(path.join(dist, 'rishum.apk'), V1);
writeFileSync(path.join(dist, 'release.json'), JSON.stringify({ packageName: 'org.kvutza.rishum', versionName: '1.1.0', versionCode: 1, apkSha256: sha(V1),
  signatureChecksum: createHash('sha256').update(CERT_A).digest('base64url') }));

async function app() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 8 });
  const clock = { t: Date.parse('2026-11-20T10:00:00Z') };
  const server = createApp({ db, demo: true, now: () => new Date(clock.t), cipher: internalCipher('5a'.repeat(32)), transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, p, body, who = 'admin') => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', origin: base, ...(who && jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set && who) jar[who] = set.split(';')[0];
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()), type };
  };
  const login = who => call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  return { db, clock, call, login, close: async () => { server.close(); await db.close(); } };
}

const publicJwk = () => {
  const { x, y } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
  return { kty: 'EC', crv: 'P-256', x, y };
};
const upload = (apk, extra = {}) => ({ dataUrl: `data:application/vnd.android.package-archive;base64,${apk.toString('base64')}`, ...extra });

test('apk reader: package, version and signing key, also of the real release in dist/apk', () => {
  const info = apkInfo(fakeApk({ code: 7, name: '2.0.1' }));
  assert.deepEqual([info.packageName, info.versionCode, info.versionName], ['org.kvutza.rishum', 7, '2.0.1']);
  assert.equal(info.certSha256, sha(CERT_A));
  assert.throws(() => apkInfo(Buffer.from('not a zip at all, just text '.repeat(10))), /APK/);
  assert.throws(() => apkInfo(fakeApk({ code: 2, signed: false })), /לא חתום/);
  const real = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'dist', 'apk');
  if (existsSync(path.join(real, 'rishum.apk')) && existsSync(path.join(real, 'release.json'))) {
    const rel = JSON.parse(readFileSync(path.join(real, 'release.json'), 'utf8'));
    const got = apkInfo(readFileSync(path.join(real, 'rishum.apk')));
    assert.deepEqual([got.packageName, got.versionCode, got.signatureChecksum, got.apkSha256], [rel.packageName, rel.versionCode, rel.signatureChecksum, rel.apkSha256]);
  }
});

test('remote update: upload checked, a trial on one tablet, then every tablet, withdraw and resume', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const enroll = async label => (await t.call('POST', '/api/devices/enroll', { publicKey: publicJwk(), label })).body.deviceId;
    const a = await enroll('טאבלט א'), b = await enroll('טאבלט ב');
    const report = async id => (await t.call('POST', '/api/devices/native', { deviceId: id, info: { app: '1.1.0', versionCode: 1, kiosk: true, update: 'failed 2: checksum', wifi: 'Yeshiva' } }, null)).body;

    // before any upload: the baseline from dist/apk, with the address to download it from
    assert.deepEqual((await report(a)).latest, { versionCode: 1, versionName: '1.1.0', apkSha256: sha(V1), url: '/android/rishum.apk?v=1' });
    const none = (await t.call('GET', '/api/devices/android')).body;
    assert.deepEqual([none.release.versionCode, none.releases.length, none.file.versionCode], [1, 0, 1]);

    // only an admin with devices.manage; a file that is not the app, a debug build, another key or an old version are refused
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/devices/android/releases', upload(fakeApk({ code: 2 })), 'registrar')).status, 403);
    const refused = async (apk, re) => { const r = await t.call('POST', '/api/devices/android/releases', upload(apk)); assert.equal(r.status, 400, JSON.stringify(r.body)); assert.match(r.body.error, re); };
    await refused(Buffer.from('PK nothing'), /APK|קובץ/);
    await refused(fakeApk({ code: 2, pkg: 'org.kvutza.rishum.debug' }), /debug/);
    await refused(fakeApk({ code: 2, pkg: 'com.example.other' }), /לא אפליקציית הרישום/);
    await refused(fakeApk({ code: 2, cert: CERT_B }), /מפתח אחר/);
    await refused(fakeApk({ code: 1 }), /גבוה מהגרסה האחרונה \(1\)/);

    // check first: nothing is stored
    const v2 = fakeApk({ code: 2, name: '1.2.0' });
    const dry = await t.call('POST', '/api/devices/android/releases', upload(v2, { dryRun: true }));
    assert.deepEqual([dry.status, dry.body.versionCode, dry.body.versionName, dry.body.previous, dry.body.apkSha256], [200, 2, '1.2.0', 1, sha(v2)]);
    assert.equal((await t.call('GET', '/api/devices/android')).body.releases.length, 0);

    // a trial on tablet A only
    const pub = await t.call('POST', '/api/devices/android/releases', upload(v2, { notes: 'כפתור Wi-Fi בטאבלט נעול', target: [a] }));
    assert.equal(pub.status, 200, JSON.stringify(pub.body));
    assert.deepEqual(pub.body.target, [a]);
    assert.deepEqual((await report(a)).latest, { versionCode: 2, versionName: '1.2.0', apkSha256: sha(v2), url: '/android/rishum.apk?v=2' });
    assert.equal((await report(b)).latest.versionCode, 1);
    const got2 = await t.call('GET', '/android/rishum.apk?v=2', null, null);
    assert.deepEqual([got2.status, got2.type, sha(got2.body)], [200, 'application/vnd.android.package-archive', sha(v2)]);
    assert.equal(sha((await t.call('GET', '/android/rishum.apk', null, null)).body), sha(V1));    // a new tablet's QR install still gets the version for everyone
    assert.equal((await t.call('POST', '/api/devices/android/releases', upload(fakeApk({ code: 3 }), { target: ['no-such-device'] }))).status, 400);

    // the devices screen shows the tablet's update state and network
    const listed = (await t.call('GET', '/api/devices')).body.devices.find(d => d.id === a);
    assert.deepEqual([listed.native_info.update, listed.native_info.wifi], ['failed 2: checksum', 'Yeshiva']);
    const screen = (await t.call('GET', '/api/devices/android')).body;
    assert.deepEqual([screen.releases.length, screen.releases[0].versionCode, screen.releases[0].targetDevices, screen.releases[0].notes, screen.release.versionCode], [1, 2, [a], 'כפתור Wi-Fi בטאבלט נעול', 1]);
    assert.equal('apk' in screen.releases[0], false);

    // to every tablet
    assert.equal((await t.call('POST', '/api/devices/android/release-state', { versionCode: 2, action: 'all' })).status, 200);
    assert.equal((await report(b)).latest.versionCode, 2);
    assert.equal(sha((await t.call('GET', '/android/rishum.apk', null, null)).body), sha(v2));
    assert.equal((await t.call('GET', '/api/devices/android')).body.release.versionCode, 2);

    // withdrawn: tablets that did not install it yet fall back to the previous version, and the file is no longer served
    assert.equal((await t.call('POST', '/api/devices/android/release-state', { versionCode: 2, action: 'withdraw' })).status, 200);
    assert.equal((await report(a)).latest.versionCode, 1);
    assert.equal((await t.call('GET', '/android/rishum.apk?v=2', null, null)).status, 404);
    assert.equal((await t.call('POST', '/api/devices/android/release-state', { versionCode: 2, action: 'resume' })).status, 200);
    assert.equal((await report(a)).latest.versionCode, 2);
    assert.equal((await t.call('POST', '/api/devices/android/release-state', { versionCode: 9, action: 'all' })).status, 404);
    assert.equal((await t.call('POST', '/api/devices/android/release-state', { versionCode: 2, action: 'explode' })).status, 400);

    // the next version must carry the same key, and a higher number than every upload (also a withdrawn one)
    await refused(fakeApk({ code: 2 }), /\(2\)/);
    await refused(fakeApk({ code: 3, cert: CERT_B }), /מפתח אחר/);
    assert.equal((await t.call('POST', '/api/devices/android/releases', upload(fakeApk({ code: 3 })))).status, 200);
    assert.equal((await report(b)).latest.versionCode, 3);

    const actions = (await t.db.query("SELECT action FROM audit_log WHERE action LIKE 'android.%' ORDER BY id")).rows.map(r => r.action);
    assert.deepEqual(actions, ['android.release_upload', 'android.release_all', 'android.release_withdraw', 'android.release_resume', 'android.release_upload']);
  } finally { await t.close(); }
});

test('remote update: the connectors see the tablets and can roll a version out, with the same permission', async () => {
  const t = await app();
  try {
    const { androidMcpTools } = await import('../src/android-tools.mjs');
    const names = androidMcpTools().map(x => x.name);
    for (const n of ['tablets_status', 'tablet_kiosk', 'app_release_rollout']) assert.ok(names.includes(n), n);
    // round 11: sign-in policy, registrar codes; round 16: "allowed" by whoever adds users, and a registrar's own registrations
    assert.ok(androidMcpTools().every(x => ['devices.manage', 'settings.manage', 'users.manage', 'users.create', 'attendance.mark'].includes(x.perm)));
    assert.equal(cleanNativeInfo({ update: 'x'.repeat(500), wifi: 7 }).update.length, 80);
    assert.equal(cleanNativeInfo({ wifi: 7 }).wifi, null);
  } finally { await t.close(); }
});
