// Round 15, the sign-in policy: an invisible check before a sign-in code is sent, all from our own server (no third-party script).
// It starts as soon as the form opens and is usually done before the address is typed. token() waits for it ("רק רגע…" on the
// button is the caller's), reset() starts a new one (a solution is good once). See src/altcha.mjs for the server side.
/** challenge: where the challenge comes from (the admissions site asks /api/apply/altcha, round 21) */
export function altchaCheck({ challenge = '/api/altcha/challenge' } = {}) {
  let current = null;
  const solve = async () => {
    const c = await (await fetch(challenge, { cache: 'no-store' })).json();
    const number = await new Promise((resolve, reject) => {
      const w = new Worker('/altcha-worker.js');
      const t = setTimeout(() => { w.terminate(); reject(new Error('timeout')); }, 60_000);
      w.onmessage = e => { clearTimeout(t); w.terminate(); resolve(e.data?.number); };
      w.onerror = err => { clearTimeout(t); w.terminate(); reject(err); };
      w.postMessage({ salt: c.salt, challenge: c.challenge, max: c.maxnumber });
    });
    if (number == null) throw new Error('unsolved');
    return btoa(JSON.stringify({ algorithm: c.algorithm, challenge: c.challenge, number, salt: c.salt, signature: c.signature }));
  };
  const start = () => { current = solve(); current.catch(() => {}); return current; };
  start();
  return {
    async token() {
      try { return await (current ?? start()); }
      catch { throw new Error('לא הצלחנו לאמת את הדפדפן. רעננו את הדף ונסו שוב.'); }
    },
    reset() { start(); },
  };
}
