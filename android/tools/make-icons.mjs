// Builds the app's icons from the site's own images, so the app and the site look the same:
// the launcher icon from public/icon-512.png (the yeshiva seal), the status-bar icons from public/badge-*.png,
// and the shortcut icons from the line icons in public/icons.mjs.
// Run from the repository root: node android/tools/make-icons.mjs   (needs sharp, a dev dependency of the site)
import sharp from 'sharp';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RES = path.join(ROOT, 'android', 'app', 'src', 'main', 'res');
const PUB = path.join(ROOT, 'public');
const DENS = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const out = (dir, name) => { mkdirSync(path.join(RES, dir), { recursive: true }); return path.join(RES, dir, name); };

// launcher: legacy square and round icons (48dp), and the adaptive foreground (108dp, the seal inside the 66dp safe zone)
const seal = path.join(PUB, 'icon-512.png');
for (const [d, k] of Object.entries(DENS)) {
  const px = Math.round(48 * k);
  const inner = Math.round(px * 0.92);
  const sealPng = await sharp(seal).resize(inner, inner).png().toBuffer();
  const circle = Buffer.from(`<svg width="${px}" height="${px}"><circle cx="${px / 2}" cy="${px / 2}" r="${px / 2}" fill="#fff"/></svg>`);
  const base = sharp({ create: { width: px, height: px, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } });
  await base.clone().composite([{ input: circle }, { input: sealPng, gravity: 'center' }]).png().toFile(out(`mipmap-${d}`, 'ic_launcher_round.png'));
  const square = Buffer.from(`<svg width="${px}" height="${px}"><rect width="${px}" height="${px}" rx="${px * 0.18}" fill="#fff"/></svg>`);
  await base.clone().composite([{ input: square }, { input: sealPng, gravity: 'center' }]).png().toFile(out(`mipmap-${d}`, 'ic_launcher.png'));
  const fg = Math.round(108 * k);
  const sealFg = await sharp(seal).resize(Math.round(fg * 0.64), Math.round(fg * 0.64)).png().toBuffer();
  await sharp({ create: { width: fg, height: fg, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: sealFg, gravity: 'center' }]).png().toFile(out(`mipmap-${d}`, 'ic_launcher_foreground.png'));
}
writeFileSync(out('mipmap-anydpi-v26', 'ic_launcher.xml'), `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@android:color/white" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
`);
writeFileSync(out('mipmap-anydpi-v26', 'ic_launcher_round.xml'), readFileSync(out('mipmap-anydpi-v26', 'ic_launcher.xml')));

// status-bar icons: the same four glyphs the site's notification uses (white on transparent, 24dp)
for (const tone of ['ok', 'busy', 'offline', 'error']) {
  for (const [d, k] of Object.entries(DENS)) {
    await sharp(path.join(PUB, `badge-${tone}.png`)).resize(Math.round(24 * k), Math.round(24 * k)).png().toFile(out(`drawable-${d}`, `ic_stat_${tone}.png`));
  }
}

// shortcut and widget icons: the site's line icons in white on the brand color
const icons = readFileSync(path.join(PUB, 'icons.mjs'), 'utf8');
const pathOf = name => icons.match(new RegExp(`\\n\\s+${name}: '([^']+)'`))[1];
const shortcut = (glyph) => `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="48dp" android:height="48dp" android:viewportWidth="48" android:viewportHeight="48">
    <path android:fillColor="#334237" android:pathData="M24,0a24,24 0 1,0 0.001,0z" />
    <group android:translateX="12" android:translateY="12">
        <path android:pathData="${pathOf(glyph)}" android:strokeColor="#FFFFFF" android:strokeWidth="2" android:strokeLineCap="round" android:strokeLineJoin="round" android:fillColor="#00000000" />
    </group>
</vector>
`;
const line = (glyph, color) => `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
    <path android:pathData="${pathOf(glyph)}" android:strokeColor="${color}" android:strokeWidth="2" android:strokeLineCap="round" android:strokeLineJoin="round" android:fillColor="#00000000" />
</vector>
`;
for (const [file, glyph] of [['ic_sc_register', 'checkCircle'], ['ic_sc_dashboard', 'home'], ['ic_sc_students', 'users'], ['ic_sc_attendance', 'table']]) writeFileSync(out('drawable', `${file}.xml`), shortcut(glyph));
for (const [file, glyph] of [['ic_refresh', 'refresh'], ['ic_wifi', 'wifi'], ['ic_wifi_off', 'wifiOff'], ['ic_lock', 'lock'], ['ic_settings', 'settings']]) writeFileSync(out('drawable', `${file}.xml`), line(glyph, '#334237'));
console.log('icons written to', RES);
