// ייצוא ל־Google Sheets: כל טבלה שאפשר להוריד כאקסל אפשר גם לפתוח כגיליון בחשבון Google של ההנהלה, ולשתף אותו.
// ההרשאה שבשימוש היא drive.file: המערכת רואה ומשנה רק קבצים שהיא עצמה יצרה, ולא שום דבר אחר ב־Drive של החשבון.
// שיתוף: רק החשבון עצמו (ברירת מחדל), אנשים לפי כתובת מייל, או כל מי שיש לו את הקישור.
import { audit } from './store.mjs';
import { can } from './permissions.mjs';
import { loadToken, ACCOUNTS } from './integrations/google.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const hasDrive = token => /auth\/drive(\.file)?(\s|$)/.test(`${token?.scopes ?? ''} `);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const colName = i => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

/** לקוח קטן ל־Google APIs עם חידוש מפתח הגישה */
export function createGoogleApi({ clientId, clientSecret, refreshToken, fetchImpl = fetch }) {
  let access = null;
  async function token() {
    if (access && access.expires > Date.now() + 60_000) return access.value;
    const res = await fetchImpl('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw fail(502, 'החיבור לחשבון Google פג. צריך לחבר אותו מחדש.');
    const body = await res.json();
    access = { value: body.access_token, expires: Date.now() + body.expires_in * 1000 };
    return access.value;
  }
  const call = async function call(method, url, body) {
    const res = await fetchImpl(url, { method, signal: AbortSignal.timeout(60_000), headers: { Authorization: `Bearer ${await token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { /* תשובה שאינה JSON */ }
    if (!res.ok) {
      const reason = data.error?.status ?? '';
      const message = String(data.error?.message ?? '');
      if (res.status === 403 && /SERVICE_DISABLED|has not been used|is disabled/i.test(`${reason} ${message}`)) throw fail(409, 'ה־API של Google Sheets או של Google Drive עדיין לא הופעל בפרויקט של החיבור ב־Google Cloud. מפעילים אותו שם פעם אחת.');
      if (res.status === 401 || res.status === 403) throw fail(409, 'לחיבור של חשבון Google אין הרשאה ליצור גיליונות. צריך לחבר אותו מחדש עם ההרשאה החדשה.');
      throw fail(502, `Google דחתה את הבקשה (${res.status}).`);
    }
    return data;
  };
  call.token = token;             // מפתח הגישה עצמו (להעלאת קבצים, שאינה JSON)
  return call;
}

/**
 * @param {{ db: any, account?: string, api?: (token: any) => (method: string, url: string, body?: any) => Promise<any>, tokenOf?: (account: string) => Promise<any>, demo?: boolean }} deps
 */
export function sheetsRoutes({ db, account = 'hanhala', api = token => createGoogleApi(token), tokenOf = loadToken, demo = false }) {
  const made = [];              // בהדגמה: גיליונות "שנוצרו", כדי שאפשר יהיה לנסות את המסך
  async function client() {
    if (demo) return null;
    const token = await tokenOf(account);
    if (!token) throw fail(409, `החשבון ${ACCOUNTS[account]} עדיין לא חובר.`);
    if (!hasDrive(token)) throw fail(409, 'לחיבור של חשבון Google אין עדיין הרשאה ליצור גיליונות. צריך לחבר אותו מחדש פעם אחת (ניהול ← חיבורים).');
    return api(token);
  }

  const myEmails = async me => (await db.query('SELECT email, extra_emails FROM users WHERE id = $1', [me.id])).rows.flatMap(u => [u.email, ...(u.extra_emails ?? [])]).filter(Boolean).map(e => e.toLowerCase());
  async function manageable(me, id, { read = false } = {}) {
    if (!me) throw fail(401, 'לא מחובר');
    const row = (await db.query('SELECT * FROM shared_sheets WHERE id = $1', [String(id ?? '')])).rows[0];
    if (!row) throw fail(404, 'הגיליון לא נמצא ברשימה של המערכת');
    const mine = await myEmails(me);
    const share = (row.shares ?? []).find(x => mine.includes(String(x.email).toLowerCase()));
    const canManage = can(me, 'settings.manage') || row.created_by === me.id || share?.role === 'writer';
    if (!canManage && !(read && share)) throw fail(403, 'הגיליון לא שותף איתך');
    return { ...row, canManage };
  }
  async function listPerms(id) {
    if (demo) return made.find(x => x.id === id)?.perms ?? [];
    const call = await client();
    return (await call('GET', `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}/permissions?supportsAllDrives=true&fields=permissions(id,type,role,emailAddress,displayName)`)).permissions ?? [];
  }
  const summarize = perms => ({ people: perms.filter(p => p.type === 'user' || p.type === 'group').map(p => ({ email: p.emailAddress, name: p.displayName ?? null, role: p.role })),
    link: perms.find(p => p.type === 'anyone')?.role ?? null });
  async function saveShares(id, perms) {
    const s = summarize(perms);
    await db.query('UPDATE shared_sheets SET shares = $2, link_role = $3 WHERE id = $1', [id, JSON.stringify(s.people.filter(p => p.role !== 'owner')), s.link]);
  }

  return {
    /** האם אפשר לייצא ל־Google Sheets, ולמי אפשר לשתף מהרשימה */
    'GET /api/export/sheets/status': async ({ me }) => {
      need(me, 'export');
      const token = demo ? { scopes: 'drive.file' } : await tokenOf(account).catch(() => null);
      const people = (await db.query("SELECT display_name, email FROM users WHERE is_active AND email IS NOT NULL ORDER BY display_name")).rows.map(u => ({ name: u.display_name, email: u.email }));
      return { available: demo || !!token, ready: demo || hasDrive(token), account: demo ? 'hanhala@example.test' : ACCOUNTS[account], people, demo };
    },

    /**
     * יצירת גיליון חדש מטבלה: columns [{ header, type: text|number|percent, width }], rows [[...]].
     * note: שורה אחת מתחת לטבלה, אחרי שורה ריקה, מחוץ לסינון ולעיצוב (בדוח נוכחות: שורת החישוב), כמו בקובץ האקסל.
     */
    'POST /api/export/sheets': async ({ me, body }) => {
      need(me, 'export');
      const title = String(body.title ?? '').replace(/\.xlsx$|\.csv$/i, '').trim().slice(0, 200) || 'ייצוא ממערכת הרישום';
      const sheetName = String(body.sheetName ?? 'גיליון1').replace(/[\\/?*[\]:]/g, ' ').slice(0, 90) || 'גיליון1';
      const columns = (Array.isArray(body.columns) ? body.columns : []).slice(0, 400).map(c => ({ header: String(c.header ?? '').slice(0, 200), type: ['number', 'percent'].includes(c.type) ? c.type : 'text', width: Number(c.width) || null }));
      const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 20_000);
      if (!columns.length) throw fail(400, 'אין מה לייצא');
      const value = (v, type) => (v == null || v === '' ? '' : type !== 'text' && Number.isFinite(Number(v)) ? Number(v) : String(v).slice(0, 5000));
      const grid = [columns.map(c => c.header), ...rows.map(r => columns.map((c, i) => value(Array.isArray(r) ? r[i] : null, c.type)))];
      const note = String(body.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
      // the values written: the table, and under it (a blank row between) the note; the formats and the filter cover the table only
      const values = note ? [...grid, [], [note]] : grid;
      if (demo) {
        const id = `demo-sheet-${made.length + 1}`;
        made.push({ id, title, rows: grid.length - 1, note: note || null, values, shared: 'private', perms: [{ id: 'owner', type: 'user', role: 'owner', emailAddress: 'hanhala@example.test', displayName: 'הנהלה' }] });
        await db.query("INSERT INTO shared_sheets (id, title, url, kind, created_by) VALUES ($1,$2,$3,'export',$4) ON CONFLICT (id) DO NOTHING", [id, title, `https://docs.google.com/spreadsheets/d/${id}/edit`, me.id]);
        await audit(db, { userId: me.id, action: 'export.sheets', entity: 'export', entityId: id, after: { title, rows: rows.length, columns: columns.length } });
        return { ok: true, id, url: `https://docs.google.com/spreadsheets/d/${id}/edit`, rows: rows.length, demo: true, ...(note ? { note, lastRow: values.length } : {}) };
      }
      const call = await client();
      const created = await call('POST', 'https://sheets.googleapis.com/v4/spreadsheets', { properties: { title, locale: 'iw_IL', timeZone: 'America/New_York' },
        sheets: [{ properties: { title: sheetName, rightToLeft: true, gridProperties: { rowCount: Math.max(grid.length + 20, 50), columnCount: Math.max(columns.length, 8), frozenRowCount: 1 } } }] });
      const id = created.spreadsheetId;
      const sheetId = created.sheets?.[0]?.properties?.sheetId ?? 0;
      // הערכים נכתבים כמו שהם (RAW): מספר טלפון שמתחיל ב־"+" נשאר טקסט, ולא הופך לנוסחה
      await call('PUT', `https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${encodeURIComponent(`'${sheetName.replace(/'/g, "''")}'!A1`)}?valueInputOption=RAW`, { values });
      const PCT = { green: { red: 0.85, green: 0.95, blue: 0.89 }, yellow: { red: 1, green: 0.96, blue: 0.84 }, red: { red: 0.98, green: 0.85, blue: 0.86 } };
      const col = i => colName(i);
      const pctRules = columns.flatMap((c, i) => (c.type !== 'percent' ? [] : [['>0.7', PCT.green], ['>0.4', PCT.yellow], ['<=0.4', PCT.red]].map(([op, color]) => ({ addConditionalFormatRule: { index: 0, rule: {
        ranges: [{ sheetId, startRowIndex: 1, endRowIndex: grid.length, startColumnIndex: i, endColumnIndex: i + 1 }],
        booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: op === '>0.4' ? `=AND(ISNUMBER(${col(i)}2),${col(i)}2>0.4,${col(i)}2<=0.7)` : `=AND(ISNUMBER(${col(i)}2),${col(i)}2${op})` }] }, format: { backgroundColor: color } } } } }))));
      // סימני נוכחות (כמו בטבלה במערכת): נוכח ירוק, חסר אדום, אישור כחול, איחור כתום
      const statusRules = [['נוכח', PCT.green], ['חסר', PCT.red], ['נעדר', PCT.red], ['אישור', { red: 0.86, green: 0.91, blue: 0.98 }], ['איחור', { red: 0.99, green: 0.92, blue: 0.78 }]].map(([text, color]) => ({ addConditionalFormatRule: { index: 0, rule: {
        ranges: [{ sheetId, startRowIndex: 1, endRowIndex: grid.length, startColumnIndex: 0, endColumnIndex: columns.length }], booleanRule: { condition: { type: 'TEXT_STARTS_WITH', values: [{ userEnteredValue: text }] }, format: { backgroundColor: color } } } } }));
      const requests = [
        { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } }, backgroundColor: { red: 0.2, green: 0.25, blue: 0.21 }, horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat(textFormat,backgroundColor,horizontalAlignment,verticalAlignment,wrapStrategy)' } },
        { updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 1, frozenColumnCount: 1 } }, fields: 'gridProperties(frozenRowCount,frozenColumnCount)' } },
        { addBanding: { bandedRange: { range: { sheetId, startRowIndex: 1, endRowIndex: grid.length, startColumnIndex: 0, endColumnIndex: columns.length }, rowProperties: { firstBandColor: { red: 1, green: 1, blue: 1 }, secondBandColor: { red: 0.97, green: 0.96, blue: 0.93 } } } } },
        { repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: grid.length, startColumnIndex: 0, endColumnIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: 'userEnteredFormat.textFormat' } },
        ...pctRules, ...statusRules,
        { setBasicFilter: { filter: { range: { sheetId, startRowIndex: 0, endRowIndex: grid.length, startColumnIndex: 0, endColumnIndex: columns.length } } } },
        ...columns.map((c, i) => (c.type === 'percent' ? { repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: grid.length, startColumnIndex: i, endColumnIndex: i + 1 }, cell: { userEnteredFormat: { numberFormat: { type: 'PERCENT', pattern: '0%' } } }, fields: 'userEnteredFormat.numberFormat' } } : null)).filter(Boolean),
        ...columns.map((c, i) => (c.width ? { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: i, endIndex: i + 1 }, properties: { pixelSize: Math.round(Math.min(60, Math.max(6, c.width)) * 7.5) }, fields: 'pixelSize' } } : null)).filter(Boolean),
      ];
      await call('POST', `https://sheets.googleapis.com/v4/spreadsheets/${id}:batchUpdate`, { requests });
      await db.query("INSERT INTO shared_sheets (id, title, url, kind, created_by) VALUES ($1,$2,$3,'export',$4) ON CONFLICT (id) DO NOTHING", [id, title, created.spreadsheetUrl ?? `https://docs.google.com/spreadsheets/d/${id}/edit`, me.id]);
      await audit(db, { userId: me.id, action: 'export.sheets', entity: 'export', entityId: id, after: { title, rows: rows.length, columns: columns.length, lastColumn: colName(columns.length - 1) } });
      return { ok: true, id, url: created.spreadsheetUrl ?? `https://docs.google.com/spreadsheets/d/${id}/edit`, rows: rows.length };
    },

    /** הגיליונות שהמערכת יצרה ושהמשתמש רשאי לראות: מי שיצר, מי ששותף איתו (לפי המייל שלו), ומנהל המערכת */
    'GET /api/sheets': async ({ me }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const mine = await myEmails(me);
      const all = can(me, 'settings.manage');
      const rows = (await db.query('SELECT s.*, u.display_name AS by_name FROM shared_sheets s LEFT JOIN users u ON u.id = s.created_by WHERE s.archived_at IS NULL ORDER BY s.created_at DESC LIMIT 300')).rows;
      return { sheets: rows.filter(r => all || r.created_by === me.id || (r.shares ?? []).some(x => mine.includes(String(x.email).toLowerCase()))).map(r => {
        const myRole = r.created_by === me.id || all ? 'manager' : (r.shares ?? []).find(x => mine.includes(String(x.email).toLowerCase()))?.role ?? null;
        return { id: r.id, title: r.title, url: r.url, kind: r.kind, createdAt: r.created_at, by: r.by_name, linkRole: r.link_role, shares: r.shares ?? [], canManage: myRole === 'manager' || myRole === 'writer', myRole };
      }) };
    },

    /** מי שותף כרגע בגיליון (מ־Google עצמו), ועדכון הרשימה השמורה */
    'GET /api/sheets/permissions': async ({ me, url }) => {
      const sheet = await manageable(me, url.searchParams.get('id'), { read: true });
      const perms = await listPerms(sheet.id);
      await saveShares(sheet.id, perms);
      return { id: sheet.id, title: sheet.title, url: sheet.url, ...summarize(perms), canManage: sheet.canManage };
    },

    /**
     * שינוי השיתוף במסך אחד: people [{ email, role }] (הוספה או שינוי הרשאה), remove [email], link: off / reader / commenter / writer.
     * גם אנשים מחוץ למערכת (כל כתובת מייל). "כל מי שיש לו את הקישור" דורש אישור מפורש.
     */
    'POST /api/sheets/permissions': async ({ me, body }) => {
      const sheet = await manageable(me, body.id);
      if (!sheet.canManage) throw fail(403, 'אין לך הרשאה לשנות את השיתוף של הגיליון הזה');
      const ROLES = ['reader', 'commenter', 'writer'];
      const people = (Array.isArray(body.people) ? body.people : []).map(x => ({ email: String(x.email ?? '').trim().toLowerCase(), role: ROLES.includes(x.role) ? x.role : 'reader' })).filter(x => EMAIL.test(x.email)).slice(0, 60);
      const remove = new Set((Array.isArray(body.remove) ? body.remove : []).map(e => String(e).trim().toLowerCase()));
      const link = body.link === undefined ? undefined : ROLES.includes(body.link) ? body.link : 'off';
      if (link && link !== 'off' && body.confirmLink !== true) throw fail(400, 'שיתוף לכל מי שיש לו את הקישור דורש אישור מפורש');
      let perms = await listPerms(sheet.id);
      const base = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(sheet.id)}/permissions`;
      const call = demo ? null : await client();
      const demoSheet = demo ? made.find(x => x.id === sheet.id) : null;
      for (const p of perms.filter(x => x.type === 'user' && remove.has(String(x.emailAddress).toLowerCase()) && x.role !== 'owner')) {
        if (demo) demoSheet.perms = demoSheet.perms.filter(x => x !== p); else await call('DELETE', `${base}/${encodeURIComponent(p.id)}?supportsAllDrives=true`);
      }
      for (const want of people) {
        const cur = perms.find(x => x.type === 'user' && String(x.emailAddress).toLowerCase() === want.email);
        if (cur?.role === 'owner' || cur?.role === want.role) continue;
        if (demo) { if (cur) cur.role = want.role; else demoSheet.perms.push({ id: `p${Date.now()}${Math.random()}`, type: 'user', role: want.role, emailAddress: want.email }); continue; }
        if (cur) await call('PATCH', `${base}/${encodeURIComponent(cur.id)}?supportsAllDrives=true`, { role: want.role });
        else await call('POST', `${base}?supportsAllDrives=true&sendNotificationEmail=${body.notify !== false}`, { type: 'user', role: want.role, emailAddress: want.email });
      }
      if (link !== undefined) {
        const anyone = perms.find(x => x.type === 'anyone');
        if (demo) { demoSheet.perms = demoSheet.perms.filter(x => x.type !== 'anyone'); if (link !== 'off') demoSheet.perms.push({ id: 'anyone', type: 'anyone', role: link }); }
        else if (link === 'off') { if (anyone) await call('DELETE', `${base}/${encodeURIComponent(anyone.id)}?supportsAllDrives=true`); }
        else if (anyone) { if (anyone.role !== link) await call('PATCH', `${base}/${encodeURIComponent(anyone.id)}?supportsAllDrives=true`, { role: link }); }
        else await call('POST', `${base}?supportsAllDrives=true`, { type: 'anyone', role: link });
      }
      perms = await listPerms(sheet.id);
      await saveShares(sheet.id, perms);
      await audit(db, { userId: me.id, action: 'export.sheets.share', entity: 'export', entityId: sheet.id, after: { people: people.length, removed: remove.size, link } });
      return { ok: true, id: sheet.id, url: sheet.url, ...summarize(perms) };
    },

    /** שיתוף גיליון שנוצר כאן: mode = link (כל מי שיש לו את הקישור) או people (כתובות מייל). role = reader / commenter / writer. */
    'POST /api/export/sheets/share': async ({ me, body }) => {
      need(me, 'export');
      const id = String(body.id ?? '');
      if (!/^[\w-]{10,120}$/.test(id)) throw fail(400, 'גיליון לא תקין');
      const role = ['reader', 'commenter', 'writer'].includes(body.role) ? body.role : 'reader';
      const mode = body.mode === 'link' ? 'link' : 'people';
      const emails = [...new Set((Array.isArray(body.emails) ? body.emails : []).map(e => String(e).trim().toLowerCase()).filter(e => EMAIL.test(e)))].slice(0, 40);
      if (mode === 'people' && !emails.length) throw fail(400, 'צריך לפחות כתובת מייל אחת');
      if (mode === 'link' && body.confirm !== true) throw fail(400, 'שיתוף לכל מי שיש לו את הקישור דורש אישור מפורש');
      if (demo) { const m = made.find(x => x.id === id); if (m) m.shared = mode === 'link' ? 'link' : emails.join(','); }
      else {
        const call = await client();
        const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}/permissions?supportsAllDrives=true&sendNotificationEmail=${mode === 'people' && body.notify !== false}`;
        if (mode === 'link') await call('POST', url, { type: 'anyone', role });
        else for (const emailAddress of emails) await call('POST', url, { type: 'user', role, emailAddress });
      }
      await audit(db, { userId: me.id, action: 'export.sheets.share', entity: 'export', entityId: id, after: { mode, role, people: emails.length } });
      return { ok: true, mode, role, people: emails.length };
    },
  };
}
