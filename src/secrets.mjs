// סודות של חיבורים שאדמין מגדיר מתוך המערכת (ולא במשתני הסביבה של השרת): נשמרים בטבלה secrets, מוצפנים במפתח הפנימי.
// הערך לא נכתב ליומן ולא מוחזר לדפדפן, חוץ ממקומות שבהם אדמין צריך להעתיק אותו (כמו כתובת webhook).

/** @returns {Promise<string|null>} */
export async function getSecret(db, cipher, key) {
  const row = (await db.query('SELECT value_enc FROM secrets WHERE key = $1', [key])).rows[0];
  if (!row) return null;
  try { return cipher.decrypt(row.value_enc) || null; } catch { return null; }
}

export async function setSecret(db, cipher, key, value, userId = null) {
  if (value == null || value === '') { await db.query('DELETE FROM secrets WHERE key = $1', [key]); return; }
  await db.query(`INSERT INTO secrets (key, value_enc, updated_by) VALUES ($1,$2,$3)
    ON CONFLICT (key) DO UPDATE SET value_enc = EXCLUDED.value_enc, updated_by = EXCLUDED.updated_by, updated_at = now()`, [key, cipher.encrypt(String(value)), userId]);
}

/** כמה סודות יחד: { name: value } */
export async function getSecrets(db, cipher, keys) {
  const rows = (await db.query('SELECT key, value_enc FROM secrets WHERE key = ANY($1)', [keys])).rows;
  const out = {};
  for (const r of rows) { try { out[r.key] = cipher.decrypt(r.value_enc) || null; } catch { out[r.key] = null; } }
  return out;
}
