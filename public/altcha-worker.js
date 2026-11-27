// Round 15: the invisible proof of work (ALTCHA protocol), off the page's thread. Gets { salt, challenge, max }, answers { number }.
self.onmessage = async e => {
  const { salt, challenge, max } = e.data || {};
  const enc = new TextEncoder();
  for (let n = 0; n <= max; n++) {
    const buf = await crypto.subtle.digest('SHA-256', enc.encode(salt + n));
    let hex = '';
    for (const b of new Uint8Array(buf)) hex += b.toString(16).padStart(2, '0');
    if (hex === challenge) { self.postMessage({ number: n }); return; }
  }
  self.postMessage({ number: null });
};
