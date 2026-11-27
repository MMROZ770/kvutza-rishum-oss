// A rabbi scoped to a class (not a group) gives, cancels and restores approvals for his class's students, and only theirs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';
import { internalCipher } from '../src/security.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { createApproval, cancelApproval, restoreApproval } from '../src/approvals.mjs';

test('approvals: a class-scoped rabbi may act for students of his class, not for others', async () => {
  const db = await openMemoryDb();
  const cipher = internalCipher('c1'.repeat(32));
  try {
    await seedDemo(db, { students: 12 });
    const [mine, other] = (await db.query('SELECT id FROM students WHERE deleted_at IS NULL ORDER BY id LIMIT 2')).rows.map(r => r.id);
    await db.query("INSERT INTO classes (id, name) VALUES ('c-test', 'כיתת בדיקה')");
    await db.query("INSERT INTO class_members VALUES ('c-test', $1)", [mine]);
    await db.query("INSERT INTO users (id, display_name, email, role, password_hash, scope_all) VALUES ('u-class', 'רב כיתה', 'class@example.test', 'mashgiach', 'x', false)");
    await db.query("INSERT INTO user_scopes VALUES ('u-class', 'class', 'c-test')");
    const me = await loadPrincipal(db, 'u-class');
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    const seder = (await db.query('SELECT id FROM sedarim ORDER BY sort_order LIMIT 1')).rows[0].id;
    const body = ids => ({ studentIds: ids, reasons: ['medical'], startsOn: day, startSeder: seder, endsOn: day, endSeder: seder });
    const made = await createApproval(db, me, body([mine]), cipher);
    const id = made.id ?? made.ids?.[0] ?? made;
    assert.ok(id, JSON.stringify(made));
    await cancelApproval(db, me, id);
    await restoreApproval(db, me, id);
    await assert.rejects(() => createApproval(db, me, body([other]), cipher), /אין הרשאה/);
  } finally { await db.close(); }
});
