// Puts a signed release of the app where the server serves it, for tablets set up by QR code:
//   dist/apk/rishum.apk         -> https://rishum.school.example/android/rishum.apk (public: the setup wizard downloads it)
//   dist/apk/provision-qr.png   -> shown to admins in Admin -> Tablets -> "New tablet: install by QR code"
//   dist/apk/release.json       -> version, checksums and the provisioning payload inside the QR code
//
// Run from the repository root after building the tablet release (see android/README.md):
//   cd android; .\gradlew.bat assembleTabletRelease; cd ..
//   node android/tools/publish-apk.mjs [--base https://rishum.school.example]
// Only the tablet edition (org.kvutza.rishum) goes here. The phone edition (org.kvutza.rishum.phone) is for Google Play only.
// Needs the Android SDK build-tools (apksigner and aapt2) and sharp (a dev dependency of the site).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { qrPng } from './qr.mjs';
import path from 'node:path';

const root = process.cwd();
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const base = (arg('--base') ?? 'https://rishum.school.example').replace(/\/$/, '');
const apk = path.join(root, 'android', 'app', 'build', 'outputs', 'apk', 'tablet', 'release', 'app-tablet-release.apk');
if (!existsSync(apk)) throw new Error(`no tablet release build at ${apk}. Build it first: cd android && gradlew assembleTabletRelease`);

const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk');
const tools = path.join(sdk, 'build-tools');
const latest = readdirSync(tools).filter(v => /^\d/.test(v) && !v.includes('rc')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
const apksigner = path.join(tools, latest, process.platform === 'win32' ? 'apksigner.bat' : 'apksigner');
const aapt = path.join(tools, latest, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2');
// apksigner needs Java: JAVA_HOME, else Android Studio's own JDK, else the one installed for this build machine
const javaHome = process.env.JAVA_HOME ?? [path.join(process.env.ProgramFiles ?? 'C:/Program Files', 'Android', 'Android Studio', 'jbr'), path.join(os.homedir(), 'android-tools', 'jdk-21')].find(existsSync);
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32' && cmd.endsWith('.bat'), env: { ...process.env, ...(javaHome ? { JAVA_HOME: javaHome } : {}) } });

// the signing certificate's SHA-256, as Android's provisioning expects it: base64url without padding
const certs = run(apksigner, ['verify', '--print-certs', apk]);
const certHex = certs.match(/certificate SHA-256 digest: ([0-9a-f]{64})/i)?.[1];
if (!certHex) throw new Error('the APK is not signed (is keystore.properties in place?)');
if (/CN=Android Debug/.test(certs)) throw new Error('this APK is signed with the debug key; build the release with the real key');
const signatureChecksum = Buffer.from(certHex, 'hex').toString('base64url');

const badging = run(aapt, ['dump', 'badging', apk]);
const pkg = badging.match(/package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/);
const [, packageName, versionCode, versionName] = pkg;
// the managed tablets install and update only the tablet edition; a phone or test build must never land in dist/apk
if (packageName !== 'org.kvutza.rishum') throw new Error(`this is ${packageName}, not the tablet edition (org.kvutza.rishum)`);
const bytes = readFileSync(apk);

const provisioning = {
  'android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME': `${packageName}/org.kvutza.rishum.kiosk.AdminReceiver`,
  'android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION': `${base}/android/rishum.apk`,
  'android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM': signatureChecksum,
  // keep the camera and the file picker (uploads); the kiosk blocks everything else anyway
  'android.app.extra.PROVISIONING_LEAVE_ALL_SYSTEM_APPS_ENABLED': true,
  'android.app.extra.PROVISIONING_TIME_ZONE': 'America/New_York',
  'android.app.extra.PROVISIONING_ADMIN_EXTRAS_BUNDLE': { kiosk: 'true' },
};

const out = path.join(root, 'dist', 'apk');
mkdirSync(out, { recursive: true });
copyFileSync(apk, path.join(out, 'rishum.apk'));
writeFileSync(path.join(out, 'release.json'), JSON.stringify({
  packageName, versionName, versionCode: Number(versionCode), builtAt: new Date().toISOString(),
  apkSha256: createHash('sha256').update(bytes).digest('hex'), signatureChecksum, provisioning,
}, null, 2) + '\n');
// the QR code: the provisioning payload, scanned in the setup wizard (6 taps on the first screen)
const qr = await qrPng(JSON.stringify(provisioning), path.join(out, 'provision-qr.png'));
console.log(`published ${packageName} ${versionName} (${versionCode}), ${Math.round(bytes.length / 1024)} KB, to ${out}; QR version ${qr.version}`);
