// Timing checks that hold on a slow CI machine (3 to 10 times slower than a laptop, and busy with other tests) and still catch
// a return to quadratic time: the time at the full size against the time at a quarter of it. Linear gives about 4, quadratic about 16.
import assert from 'node:assert/strict';

/** the shortest of `tries` runs of fn(), in ms */
export function bestOf(fn, tries = 1) {
  let best = Infinity;
  for (let i = 0; i < tries; i++) { const start = performance.now(); fn(); best = Math.min(best, performance.now() - start); }
  return best;
}

/**
 * run(make(size)) grows linearly with size. Under `quick` ms at the full size passes at once: every quadratic case the reviewers
 * measured at 300K took 2.4 to 68 seconds, while below a second the noise (GC, JIT, a busy CI machine) is larger than the signal.
 * Slower than that: after one warm-up run that is not counted, three pairs, each a run at a quarter of the size and right after it
 * one at the full size; the middle of the three pairs' ratios must be under x10 (linear is about 4, quadratic about 16). A pair's
 * two runs share the machine's load of that moment (best-of-three of each size apart once compared a full size measured while the
 * CI machine was busy with a quarter measured after it calmed down: x10.1 for a linear function), and the middle of three leaves
 * out a pause in one of them. `ceiling` catches only a catastrophe. make(size) builds the input outside the timing.
 */
export function assertLinear(label, make, run, { size = 300_000, quick = 1000, ceiling = 10_000 } = {}) {
  const input = make(size);
  let full = bestOf(() => run(input));
  if (full < quick) return full;
  if (full >= ceiling) full = Math.min(full, bestOf(() => run(input), 2));
  assert.ok(full < ceiling, `${label}: ${Math.round(full)}ms at ${size} (ceiling ${ceiling}ms)`);
  const quarterInput = make(Math.floor(size / 4));
  run(quarterInput);                                  // warm-up, not counted
  const pairs = [];
  for (let i = 0; i < 3; i++) {
    const quarter = bestOf(() => run(quarterInput));
    const whole = bestOf(() => run(input));
    full = Math.min(full, whole);
    pairs.push({ quarter, whole, ratio: whole / Math.max(quarter, 1) });
  }
  const { quarter, whole, ratio } = pairs.sort((a, b) => a.ratio - b.ratio)[1];
  assert.ok(ratio < 10, `${label}: ${Math.round(quarter)}ms at ${Math.floor(size / 4)}, ${Math.round(whole)}ms at ${size}: x${ratio.toFixed(1)} `
    + `(the middle of 3 pairs: ${pairs.map(p => `x${p.ratio.toFixed(1)}`).join(', ')}; linear is about 4, quadratic about 16)`);
  return full;
}

/** one run under a wide ceiling (for the biggest sizes, whose linearity is checked at a smaller size) */
export function assertUnder(label, run, ceiling) {
  const ms = bestOf(run);
  assert.ok(ms < ceiling, `${label}: ${Math.round(ms)}ms (ceiling ${ceiling}ms)`);
  return ms;
}

/** s repeated to exactly n characters */
export const rep = (s, n) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
