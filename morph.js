/**
 * morph.js
 * Reproducible randomness for the morph / parts catalogue (SPEC.morph, SPEC.parts).
 *
 * morphRng(seed, partId, side, index) -> () => float in [0, 1)
 *   Same arguments always give the same sequence (no Math.random, no time, no global state),
 *   so a given SPEC.morph.seed rebuilds an identical creature after a page reload.
 *   - seed:   integer (SPEC.morph.seed)
 *   - partId: string id from SPEC.parts (hashed with FNV-1a)
 *   - side:   -1 = left, 0 = centre / mirrored, 1 = right
 *   - index:  instance number of that part on that side
 */

/** FNV-1a 32-bit hash of a string. */
function morphHashString(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Mix four integers into one 32-bit state (murmur3 finaliser per step). */
function morphMix(a, b, c, d) {
  let h = (a | 0) ^ 0x9e3779b9;
  for (const v of [b, c, d]) {
    h = Math.imul(h ^ (v | 0), 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return h >>> 0;
}

/** mulberry32 stream seeded from (seed, partId, side, index). */
function morphRng(seed, partId, side, index) {
  let s = morphMix(seed | 0, morphHashString(partId), (side | 0) + 2, index | 0);
  return function next() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Look up a catalogue entry by id (null when missing). */
function morphPart(id) {
  const parts = (typeof SPEC !== 'undefined' && SPEC.parts) || [];
  return parts.find((p) => p.id === id) || null;
}

if (typeof window !== 'undefined') {
  window.morphRng = morphRng;
  window.morphHashString = morphHashString;
  window.morphPart = morphPart;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { morphRng, morphHashString, morphPart };
}
