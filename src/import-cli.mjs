// הרצת ייבוא מדעתא: `npm.cmd run import:daata`
// דרוש DATABASE_URL (המסד של מערכת הרישום). מפתח דעתא נקרא מ־DAATA_API_KEY,
// או מהכספת של Windows (אותו מפתח שהאזור האישי משתמש בו), דרך DAATA_KEYRING_PACKAGE.
import { createRequire } from 'node:module';
import { openPostgres } from './db.mjs';
import { createDaataReader, importFromDaata } from './import-daata.mjs';

let apiKey = process.env.DAATA_API_KEY;
if (!apiKey && process.env.DAATA_KEYRING_PACKAGE) {
  const { Entry } = createRequire(process.env.DAATA_KEYRING_PACKAGE)('@napi-rs/keyring');
  apiKey = new Entry('codex-daata-mcp', 'mcp-access').getPassword();
}
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const db = await openPostgres(process.env.DATABASE_URL);
try {
  const counts = await importFromDaata(db, createDaataReader({ apiKey }), { log: line => console.log(line) });
  console.log('הייבוא הושלם:', counts);
} finally {
  await db.close();
}
