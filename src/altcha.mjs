// Round 15, the user's sign-in policy ("הגנה מבוטים בכניסה"): an invisible proof of work before a sign-in code is sent, served
// from our own server (no third-party script, nothing that depends on an IP address, so NetFree and Rimon have nothing to block).
// The protocol is ALTCHA's (https://altcha.org): the server hands out { algorithm, challenge, salt, signature, maxnumber };
// the browser finds the number n with SHA-256(salt + n) === challenge and sends it back. The server checks its own HMAC, the
// hash, the expiry, and that the same solution is not used twice.
// The salt carries when the challenge was made, so the same check also refuses a form sent faster than a person (2 seconds).
import { createHmac, createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

const CHALLENGE_TTL_MS = 10 * 60_000;
const MIN_FORM_MS = 2000;

const sha256 = text => createHash('sha256').update(text).digest('hex');

/**
 * @param {{ key?: string, maxNumber?: number, now?: () => number }} opts  key: the HMAC key (ALTCHA_HMAC_KEY, 32+ random bytes);
 *   without one a key is made for this process (challenges then die with a restart, which only costs a fresh challenge).
 */
export function createAltcha({ key = process.env.ALTCHA_HMAC_KEY || randomBytes(32).toString('hex'), maxNumber = 20_000, minFormMs = MIN_FORM_MS, now = () => Date.now() } = {}) {
  const used = new Map();          // signature -> expires (a solution is good once)
  const sign = text => createHmac('sha256', key).update(text).digest('hex');
  const sweep = () => { const t = now(); for (const [k, exp] of used) if (exp < t) used.delete(k); };

  return {
    /** a fresh challenge (GET /api/altcha/challenge; Cache-Control: no-store) */
    challenge() {
      const issued = now();
      const salt = `${randomBytes(12).toString('hex')}?issued=${issued}&expires=${issued + CHALLENGE_TTL_MS}`;
      const number = randomInt(0, maxNumber + 1);
      const challenge = sha256(salt + number);
      return { algorithm: 'SHA-256', challenge, maxnumber: maxNumber, salt, signature: sign(challenge) };
    },
    /**
     * Check a solution (the field "altcha": base64 of JSON { algorithm, challenge, number, salt, signature }).
     * @returns {{ ok: true } | { ok: false, reason: 'missing'|'bad'|'expired'|'reused'|'too-fast' }}
     */
    verify(payload) {
      if (!payload || typeof payload !== 'string' || payload.length > 2000) return { ok: false, reason: 'missing' };
      let p;
      try { p = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')); } catch { return { ok: false, reason: 'bad' }; }
      if (!p || p.algorithm !== 'SHA-256' || typeof p.challenge !== 'string' || typeof p.salt !== 'string' || typeof p.signature !== 'string' || !Number.isInteger(p.number)) return { ok: false, reason: 'bad' };
      const want = Buffer.from(sign(p.challenge));
      const got = Buffer.from(p.signature);
      if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: 'bad' };
      if (sha256(p.salt + p.number) !== p.challenge) return { ok: false, reason: 'bad' };
      const q = new URLSearchParams(p.salt.split('?')[1] ?? '');
      const issued = Number(q.get('issued'));
      const expires = Number(q.get('expires'));
      const t = now();
      if (!Number.isFinite(expires) || expires < t) return { ok: false, reason: 'expired' };
      if (Number.isFinite(issued) && t - issued < minFormMs) return { ok: false, reason: 'too-fast' };
      sweep();
      if (used.has(p.signature)) return { ok: false, reason: 'reused' };
      used.set(p.signature, expires);
      if (used.size > 50_000) used.clear();
      return { ok: true };
    },
  };
}
