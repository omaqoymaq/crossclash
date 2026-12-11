// CrossClash arrowword generator.
//
// Standalone and dependency-free: runs in Node (see cli.mjs) or in a browser.
// Produces "arrowword" (Scandinavian-style) grids where clues live inside grid
// squares and point with an arrow to the word they describe, tuned for
// CrossClash's tile-duel rules (see docs/RULES.md):
//
//  * every letter square belongs to at least one clued word, so every tile a
//    player draws has a findable home;
//  * a few starter letters are revealed so both players have a foothold;
//  * rare letters (J, Q, X, Z) are capped so racks stay playable;
//  * no word repeats inside a puzzle, and the CLI spreads words across a pack.
//
// Arrow kinds (clue square -> first letter of the word):
//   right      clue square is left of the word, word runs right
//   down       clue square is above the word, word runs down
//   downRight  clue square is above the word's first letter, word runs right
//   rightDown  clue square is left of the word's first letter, word runs down

// anchors: long words (8-10 letters) placed first, before the short fill.
export const SIZES = {
  regular: { w: 9, h: 9, maxLen: 7, anchors: 2, label: 'Regular' },
  large: { w: 11, h: 12, maxLen: 6, anchors: 4, anchorCross: 1, label: 'Large' },
  // 12 anchors were asked for ExtraLarge; 5 is the most that fills reliably (see docs/PUZZLE-FORMAT.md)
  xl: { w: 13, h: 15, maxLen: 6, anchors: 5, anchorCross: 1, label: 'ExtraLarge' },
};
export const ANCHOR_MIN = 8;
export const ANCHOR_MAX = 10;

const RARE = new Set(['J', 'Q', 'X', 'Z']);

// ---------------------------------------------------------------- utilities
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(str) {
  // FNV-1a 32-bit, hex
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function shuffle(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const popcount = (x) => {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};

// ---------------------------------------------------------------- word index
/**
 * Prepares a lexicon ({ WORD: { f, c: [clues] } }) for fast pattern lookups.
 * Reuse the returned index across many generatePuzzle calls.
 */
export function buildIndex(lexiconWords, { minLen = 2, maxLen = 10, handOnly = false } = {}) {
  const byLen = new Map();
  for (const [word, entry] of Object.entries(lexiconWords)) {
    if (!/^[A-Z]+$/.test(word) || word.length < minLen || word.length > maxLen) continue;
    if (!entry.c || !entry.c.length) continue;
    if (handOnly && !entry.hand) continue;
    if (word.length > 2 && !/[AEIOUY]/.test(word)) continue; // skip abbreviations
    if (!byLen.has(word.length)) byLen.set(word.length, []);
    byLen.get(word.length).push(word);
  }
  const index = new Map();
  for (const [len, words] of byLen) {
    words.sort();
    const nWords32 = Math.ceil(words.length / 32);
    // bits[pos][letter] -> Uint32Array bitset over words
    const bits = [];
    for (let p = 0; p < len; p++) {
      const row = [];
      for (let l = 0; l < 26; l++) row.push(new Uint32Array(nWords32));
      bits.push(row);
    }
    words.forEach((w, i) => {
      for (let p = 0; p < len; p++) bits[p][w.charCodeAt(p) - 65][i >>> 5] |= 1 << (i & 31);
    });
    const freq = words.map((w) => lexiconWords[w].f || 0);
    const hand = words.map((w) => !!lexiconWords[w].hand);
    index.set(len, { words, bits, nWords32, freq, hand });
  }
  const allowed = new Set([...byLen.values()].flat());
  return { index, lexicon: lexiconWords, allowed };
}

/** Returns a bitset of words of length len that match pattern (array of letters or null). */
function matchSet(entry, pattern) {
  const out = new Uint32Array(entry.nWords32).fill(0xffffffff);
  const extra = entry.words.length & 31;
  if (extra) out[entry.nWords32 - 1] = (1 << extra) - 1 >>> 0;
  for (let p = 0; p < pattern.length; p++) {
    const ch = pattern[p];
    if (!ch) continue;
    const b = entry.bits[p][ch.charCodeAt(0) - 65];
    for (let k = 0; k < out.length; k++) out[k] &= b[k];
  }
  return out;
}

function countSet(set) {
  let n = 0;
  for (let k = 0; k < set.length; k++) if (set[k]) n += popcount(set[k]);
  return n;
}

function listSet(set) {
  const res = [];
  for (let k = 0; k < set.length; k++) {
    let v = set[k];
    while (v) {
      const t = v & -v;
      res.push((k << 5) + (31 - Math.clz32(t)));
      v ^= t;
    }
  }
  return res;
}

// ---------------------------------------------------------------- template
/**
 * Builds a random arrowword layout. cells[r][c] is true for a clue square.
 * Border pattern: clue squares on even columns of row 0 and even rows of
 * column 0; interior clue squares split runs into words of length 2..maxLen.
 */
export function makeTemplate(w, h, maxLen, rand, nAnchors = 0, maxCross = 0) {
  const clue = Array.from({ length: h }, () => new Array(w).fill(false));
  for (let c = 0; c < w; c += 2) clue[0][c] = true;
  for (let r = 0; r < h; r += 2) clue[r][0] = true;
  const anchors = placeAnchors(clue, w, h, nAnchors, rand, maxCross);
  if (anchors.length < nAnchors) return null;
  const locked = new Set(anchors.flatMap((a) => a.cells.map(([r, c]) => r * w + c)));
  const canPlace = (cl, r, c) => !locked.has(r * w + c) && canPlaceAt(cl, r, c, w, h);

  // Break long runs with interior clue squares. Alternate across/down passes.
  const target = () => 3 + Math.floor(rand() * (maxLen - 2)); // preferred word length
  // where to split the run [b, e): near a preferred length, else any square that is allowed
  const pickCut = (b, e, forced, ok) => {
    const want = b + Math.min(e - b - 3, Math.max(2, target()));
    const order = [];
    for (let k = b + 2; k <= e - (forced ? 3 : 4); k++) order.push(k); // pieces of 2+ (3+ when optional)
    order.sort((x, y) => Math.abs(x - want) - Math.abs(y - want) || rand() - 0.5);
    if (forced) order.push(e - 2); // last resort: a 1-letter tail covered by its crossing word
    for (const k of forced ? order : order.slice(0, 1)) if (k > b + 1 && ok(k)) return k;
    return null;
  };
  const anchorEnds = new Set();
  for (const a of anchors) {
    const [r, c] = a.start;
    anchorEnds.add(a.dir === 'across' ? r * w + c - 1 : (r - 1) * w + c);
    anchorEnds.add(a.dir === 'across' ? r * w + c + a.len : (r + a.len) * w + c);
  }
  for (let round = 0; round < 4; round++) {
  for (let pass = 0; pass < 6; pass++) {
    // across runs
    for (let r = 1; r < h; r++) {
      let c = 0;
      while (c < w) {
        if (clue[r][c]) { c++; continue; }
        let e = c;
        while (e < w && !clue[r][e]) e++;
        const len = e - c;
        if (len > maxLen && anchors.some((a) => a.dir === 'across' && a.start[0] === r && a.start[1] === c && a.len === len)) { c = e; continue; }
        if (len > maxLen || (len > 4 && rand() < 0.25)) {
          const cut = pickCut(c, e, len > maxLen, (k) => canPlace(clue, r, k));
          if (cut != null) clue[r][cut] = true;
        }
        c = e;
      }
    }
    // down runs
    for (let c = 1; c < w; c++) {
      let r = 0;
      while (r < h) {
        if (clue[r][c]) { r++; continue; }
        let e = r;
        while (e < h && !clue[e][c]) e++;
        const len = e - r;
        if (len > maxLen && anchors.some((a) => a.dir === 'down' && a.start[0] === r && a.start[1] === c && a.len === len)) { r = e; continue; }
        if (len > maxLen || (len > 4 && rand() < 0.25)) {
          const cut = pickCut(r, e, len > maxLen, (k) => canPlace(clue, k, c));
          if (cut != null) clue[cut][c] = true;
        }
        r = e;
      }
    }
  }
  // repair letter squares that ended up in no word by opening a neighbouring clue square
  let fixed = false;
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    if (clue[r][c]) continue;
    const open = (rr, cc) => rr >= 0 && cc >= 0 && rr < h && cc < w && !clue[rr][cc];
    if (open(r, c - 1) || open(r, c + 1) || open(r - 1, c) || open(r + 1, c)) continue;
    const nb = [[r, c - 1], [r, c + 1], [r - 1, c], [r + 1, c]].filter(([rr, cc]) => rr >= 1 && cc >= 1 && rr < h && cc < w && !anchorEnds.has(rr * w + cc));
    if (nb.length) { const [rr, cc] = nb[Math.floor(rand() * nb.length)]; clue[rr][cc] = false; fixed = true; }
  }
  if (!fixed) break;
  }
  clue.anchors = anchors;
  return clue;
}

/**
 * Reserves n long slots (alternating across/down) bounded by clue squares.
 * Parallel anchors keep a free line between them so the short crossings stay fillable.
 */
function placeAnchors(clue, w, h, n, rand, maxCross = 0) {
  const anchors = [];
  let crossings = 0;
  const taken = new Map(); // r*w+c -> dir of the anchor using it
  const isClue = (r, c) => clue[r][c];
  for (let k = 0; k < n; k++) {
    let done = false;
    for (let tries = 0; tries < 120 && !done; tries++) {
      const dir = rand() < 0.5 ? 'across' : 'down';
      const len = ANCHOR_MIN + Math.floor(rand() * (ANCHOR_MAX - ANCHOR_MIN + 1));
      const across = dir === 'across';
      const lineMax = across ? h : w, runMax = across ? w : h;
      if (len > runMax - 1) continue;
      const line = 1 + Math.floor(rand() * (lineMax - 1));
      const b0 = 1 + Math.floor(rand() * (runMax - len));
      const at = (b) => (across ? [line, b] : [b, line]);
      const cells = Array.from({ length: len }, (_, i) => at(b0 + i));
      if (cells.some(([r, c]) => isClue(r, c) || taken.get(r * w + c) === dir)) continue;
      // anchors may cross each other at most `maxCross` times in total (crossings make fills much harder)
      const cross = cells.filter(([r, c]) => taken.has(r * w + c)).length;
      if (crossings + cross > maxCross) continue;
      // keep parallel anchors apart, and do not let them overlap end to end
      if (anchors.some((a) => a.dir === dir && Math.abs(a.line - line) < 2 && a.b0 < b0 + len + 1 && b0 < a.b0 + a.len + 1)) continue;
      const [pr, pc] = at(b0 - 1);
      const endB = b0 + len;
      const ends = [[pr, pc, true]];
      if (endB < runMax) ends.push([...at(endB), false]);
      let ok = true;
      for (const [r, c] of ends) {
        if (isClue(r, c)) continue;
        if (taken.has(r * w + c) || !canPlaceAt(clue, r, c, w, h)) { ok = false; break; }
      }
      if (!ok) continue;
      // the square after the anchor must not leave a 1-letter stub at the edge
      if (endB < runMax && runMax - endB - 1 === 1) continue;
      for (const [r, c] of ends) clue[r][c] = true;
      crossings += cells.filter(([r, c]) => taken.has(r * w + c)).length;
      cells.forEach(([r, c]) => taken.set(r * w + c, dir));
      anchors.push({ dir, line, b0, len, start: cells[0], cells });
      done = true;
    }
    if (!done) break;
  }
  return anchors;
}

function canPlaceAt(clue, r, c, w, h) {
  if (r < 1 || c < 1) return false;
  // avoid clumps: no orthogonally adjacent interior clue squares
  for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const rr = r + dr, cc = c + dc;
    if (rr >= 1 && cc >= 1 && rr < h && cc < w && clue[rr][cc]) return false;
  }
  return true;
}

/** Extracts word slots and assigns each to a clue square. Returns null if the layout is invalid. */
export function analyse(clue, w, h, maxLen) {
  const anchorKeys = new Set((clue.anchors || []).map((a) => `${a.dir}:${a.start[0]},${a.start[1]}:${a.len}`));
  const slots = [];
  const inWord = Array.from({ length: h }, () => new Array(w).fill(0));
  const addRuns = (dir) => {
    const outer = dir === 'across' ? h : w;
    const inner = dir === 'across' ? w : h;
    for (let a = 0; a < outer; a++) {
      let b = 0;
      while (b < inner) {
        const [r0, c0] = dir === 'across' ? [a, b] : [b, a];
        if (clue[r0][c0]) { b++; continue; }
        let e = b;
        while (e < inner && !(dir === 'across' ? clue[a][e] : clue[e][a])) e++;
        const len = e - b;
        if (len >= 2) {
          const key = `${dir}:${r0},${c0}:${len}`;
          if (len > maxLen && !anchorKeys.has(key)) { analyse.why = 'long'; return false; }
          const cells = [];
          for (let k = b; k < e; k++) cells.push(dir === 'across' ? [a, k] : [k, a]);
          cells.forEach(([r, c]) => inWord[r][c]++);
          slots.push({ dir, len, cells, start: cells[0], anchor: len > maxLen || anchorKeys.has(key) });
        }
        b = e;
      }
    }
    return true;
  };
  if (!addRuns('across') || !addRuns('down')) return null;
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) if (!clue[r][c] && !inWord[r][c]) { analyse.why = 'orphan'; return null; }

  // candidate clue squares for each slot
  const isClue = (r, c) => r >= 0 && c >= 0 && r < h && c < w && clue[r][c];
  for (const s of slots) {
    const [r, c] = s.start;
    s.options = [];
    if (s.dir === 'across') {
      if (isClue(r, c - 1)) s.options.push({ at: [r, c - 1], arrow: 'right' });
      if (isClue(r - 1, c)) s.options.push({ at: [r - 1, c], arrow: 'downRight' });
    } else {
      if (isClue(r - 1, c)) s.options.push({ at: [r - 1, c], arrow: 'down' });
      if (isClue(r, c - 1)) s.options.push({ at: [r, c - 1], arrow: 'rightDown' });
    }
    if (!s.options.length) { analyse.why = 'noclue'; return null; }
  }
  // bipartite matching, each clue square holds at most 2 clues (Kuhn's algorithm)
  const owner = new Map(); // "r,c#k" -> slot index
  const keyOf = (o, k) => `${o.at[0]},${o.at[1]}#${k}`;
  const tryAssign = (si, seen) => {
    for (const o of slots[si].options) {
      for (let k = 0; k < 2; k++) {
        const key = keyOf(o, k);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!owner.has(key) || tryAssign(owner.get(key), seen)) {
          owner.set(key, si);
          slots[si].clueAt = o.at;
          slots[si].arrow = o.arrow;
          return true;
        }
      }
    }
    return false;
  };
  // prefer straight arrows: they are easier to read
  slots.forEach((s) => s.options.sort((a, b) => (a.arrow === 'right' || a.arrow === 'down' ? 0 : 1) - (b.arrow === 'right' || b.arrow === 'down' ? 0 : 1)));
  for (let i = 0; i < slots.length; i++) if (!tryAssign(i, new Set())) { analyse.why = 'match'; return null; }
  // recompute final assignment from owner map (augmenting paths may have moved slots)
  for (const [key, si] of owner) {
    const [rc] = key.split('#');
    const at = rc.split(',').map(Number);
    const s = slots[si];
    const o = s.options.find((x) => x.at[0] === at[0] && x.at[1] === at[1]);
    s.clueAt = o.at;
    s.arrow = o.arrow;
  }
  // every clue square should carry at least one clue (except the corner, which may be decorative)
  const used = new Set(slots.map((s) => `${s.clueAt[0]},${s.clueAt[1]}`));
  let empty = 0;
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) if (clue[r][c] && !used.has(`${r},${c}`)) empty++;
  return { slots, emptyClueSquares: empty };
}

// ---------------------------------------------------------------- fill
function fill(slots, w, h, idx, rand, opts) {
  const grid = Array.from({ length: h }, () => new Array(w).fill(null));
  const cellSlots = new Map(); // "r,c" -> [{si, pos}]
  slots.forEach((s, si) => s.cells.forEach(([r, c], pos) => {
    const k = r * w + c;
    if (!cellSlots.has(k)) cellSlots.set(k, []);
    cellSlots.get(k).push({ si, pos });
  }));
  const assigned = new Array(slots.length).fill(null);
  const usedWords = new Set();
  let nodes = 0;
  let budget = opts.maxNodes;
  let collect = null;
  const avoid = opts.avoid || new Map();

  const pattern = (s) => s.cells.map(([r, c]) => grid[r][c]);
  const candidates = (s) => {
    const entry = idx.index.get(s.len);
    if (!entry) return null;
    return matchSet(entry, pattern(s));
  };

  const order = (s, set) => {
    const entry = idx.index.get(s.len);
    const ids = listSet(set);
    // weighted random order: common words first, previously used words last
    const scored = ids.map((i) => {
      const word = entry.words[i];
      const f = entry.freq[i];
      const penalty = avoid.get(word) || 0;
      // prefer common words and words with hand-written clues
      return { word, key: Math.log2(2 + f) * 0.6 + rand() * 2.2 - penalty * 0.6 - (word.length === 2 ? 1 : 0) + (entry.hand[i] ? opts.handBoost ?? 3 : 0) };
    });
    scored.sort((a, b) => b.key - a.key);
    return scored.slice(0, opts.branch || 24).map((x) => x.word);
  };

  const solve = () => {
    if (++nodes > budget) return false;
    // choose unassigned slot with fewest candidates (MRV)
    let best = -1, bestSet = null, bestCount = Infinity;
    for (let si = 0; si < slots.length; si++) {
      if (assigned[si]) continue;
      const set = candidates(slots[si]);
      if (!set) return false;
      const n = countSet(set);
      if (n === 0) return false;
      if (n < bestCount) { best = si; bestSet = set; bestCount = n; }
      if (n === 1) break;
    }
    if (best < 0) {
      if (!collect) return true;
      // improvement search: remember the best complete patch and keep looking
      const sc = collect.score();
      if (sc > collect.best) { collect.best = sc; collect.grid = grid.map((row) => row.slice()); collect.assigned = assigned.slice(); }
      return false;
    }
    const s = slots[best];
    for (const word of order(s, bestSet)) {
      if (usedWords.has(word)) continue;
      if (opts.rareLimit != null) {
        let rare = 0;
        for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) if (grid[r][c] && RARE.has(grid[r][c])) rare++;
        const add = s.cells.reduce((n, [r, c], p) => n + (!grid[r][c] && RARE.has(word[p]) ? 1 : 0), 0);
        if (rare + add > opts.rareLimit) continue;
      }
      const placed = [];
      s.cells.forEach(([r, c], p) => { if (!grid[r][c]) { grid[r][c] = word[p]; placed.push([r, c]); } });
      assigned[best] = word;
      usedWords.add(word);
      // auto-assign crossing slots that became complete, checking validity & uniqueness
      const completed = [];
      let ok = true;
      for (const [r, c] of placed) {
        for (const { si } of cellSlots.get(r * w + c)) {
          if (assigned[si]) continue;
          const pat = pattern(slots[si]);
          if (pat.every(Boolean)) {
            const wd = pat.join('');
            const entry = idx.index.get(wd.length);
            if (!entry || usedWords.has(wd) || !idx.allowed.has(wd)) { ok = false; break; }
            assigned[si] = wd; usedWords.add(wd); completed.push(si);
          }
        }
        if (!ok) break;
      }
      if (ok && solve()) return true;
      for (const si of completed) { usedWords.delete(assigned[si]); assigned[si] = null; }
      usedWords.delete(word);
      assigned[best] = null;
      for (const [r, c] of placed) grid[r][c] = null;
      if (nodes > budget) return false;
    }
    return false;
  };
  const ok = solve();
  if (ok && opts.improve) improve(opts.improve);
  return ok ? { grid, words: assigned, nodes } : null;

  // Themed specials: after a fill, repeatedly clear a non-theme word and the words crossing it,
  // refill that patch (theme words are tried first) and keep the change if it raises the number
  // of theme words in the grid. Anchors are never touched.
  function improve(rounds) {
    const theme = new Set();
    for (const entry of idx.index.values()) entry.words.forEach((wd, i) => { if (entry.hand[i]) theme.add(wd); });
    const crossers = slots.map((s) => {
      const set = new Set();
      for (const [r, c] of s.cells) for (const { si } of cellSlots.get(r * w + c)) set.add(si);
      return set;
    });
    const score = () => assigned.reduce((n, wd) => n + (theme.has(wd) ? 1 : 0), 0);
    let cur = score();
    for (let round = 0; round < rounds; round++) {
      const weak = slots.map((s, si) => si).filter((si) => !slots[si].anchor && !theme.has(assigned[si]));
      if (!weak.length) break;
      const pick = weak[Math.floor(rand() * weak.length)];
      const patch = new Set([...crossers[pick]].filter((si) => !slots[si].anchor));
      const spread = opts.improveSpread ?? 0.5;
      for (const si of [...patch]) for (const x of crossers[si]) if (!slots[x].anchor && rand() < spread) patch.add(x);
      const saveGrid = grid.map((row) => row.slice());
      const saveAssigned = assigned.slice();
      for (const si of patch) { usedWords.delete(assigned[si]); assigned[si] = null; }
      for (const si of patch) for (const [r, c] of slots[si].cells) {
        if (!cellSlots.get(r * w + c).some(({ si: o }) => assigned[o])) grid[r][c] = null;
      }
      nodes = 0; budget = opts.improveNodes ?? 3000;
      collect = { best: -1, score };
      solve();
      const found = collect; collect = null;
      if (found.best > cur || (found.best === cur && rand() < 0.3)) {
        for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) grid[r][c] = found.grid[r][c];
        usedWords.clear();
        found.assigned.forEach((wd, si) => { assigned[si] = wd; if (wd) usedWords.add(wd); });
        cur = found.best;
        continue;
      }
      for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) grid[r][c] = saveGrid[r][c];
      usedWords.clear();
      saveAssigned.forEach((wd, si) => { assigned[si] = wd; if (wd) usedWords.add(wd); });
    }
  }
}

// ---------------------------------------------------------------- puzzle
/**
 * Generates one puzzle.
 * @param {object} args
 * @param {'regular'|'large'|'xl'} args.size
 * @param {{index:Map, lexicon:object}} args.index  from buildIndex()
 * @param {number} [args.seed]
 * @param {Map<string,number>} [args.avoid]  word -> how strongly to avoid (reuse across a pack)
 * @returns {object|null} puzzle with solution (see docs/PUZZLE-FORMAT.md)
 */
export function generatePuzzle({ size = 'regular', index, seed = Date.now(), avoid, maxTemplates = 600, maxNodes = 1500, anchors, spec: specOverride, handBoost, improve }) {
  const spec = specOverride || SIZES[size];
  if (!spec) throw new Error(`unknown size ${size}`);
  const rand = mulberry32(seed);
  const { w, h, maxLen } = spec;
  const nAnchors = anchors ?? spec.anchors ?? 0;
  for (let attempt = 0; attempt < maxTemplates; attempt++) {
    const clue = makeTemplate(w, h, maxLen, rand, nAnchors, spec.anchorCross ?? 0);
    if (!clue) continue;
    const layout = analyse(clue, w, h, maxLen);
    if (!layout || layout.emptyClueSquares > 1) continue;
    const { slots } = layout;
    const letters = slots.length && clue.flat().filter((x) => !x).length;
    if (letters < w * h * 0.55) continue;
    const res = fill(slots, w, h, index, rand, { maxNodes, avoid, handBoost, improve, rareLimit: Math.max(2, Math.round(letters / 30)) });
    if (!res) continue;
    return finalize({ size, spec, clue, slots, res, rand, index, seed, attempt });
  }
  return null;
}

function finalize({ size, spec, clue, slots, res, rand, index, seed, attempt }) {
  const { w, h } = spec;
  const rows = [];
  for (let r = 0; r < h; r++) {
    let line = '';
    for (let c = 0; c < w; c++) line += clue[r][c] ? '#' : res.grid[r][c];
    rows.push(line);
  }
  const clues = slots.map((s, i) => {
    const answer = res.words[i];
    const options = index.lexicon[answer].c;
    return {
      id: i,
      at: s.clueAt,
      arrow: s.arrow,
      dir: s.dir,
      start: s.start,
      len: s.len,
      answer,
      text: options[Math.floor(rand() * options.length)],
      options: [...options],
      ...(s.anchor ? { anchor: true } : {}),
    };
  });
  // order clues inside each square: the first listed goes in the top half
  clues.sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || (a.dir === 'across' ? -1 : 1));
  clues.forEach((c, i) => { c.id = i; });

  // starter letters: one letter in roughly every third long word, spread out,
  // never completing a word on its own.
  const revealed = new Set();
  const longWords = shuffle(clues.filter((c) => c.len >= 4), rand);
  const want = Math.max(3, Math.round(clues.length / 4));
  for (const c of longWords) {
    if (revealed.size >= want) break;
    const cells = cellsOf(c);
    const p = 1 + Math.floor(rand() * (c.len - 2));
    const [r, cc] = cells[p];
    const k = `${r},${cc}`;
    const near = [...revealed].some((x) => { const [a, b] = x.split(',').map(Number); return Math.abs(a - r) + Math.abs(b - cc) < 2; });
    if (!near) revealed.add(k);
  }
  const bag = {};
  let letterCount = 0;
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    if (clue[r][c] || revealed.has(`${r},${c}`)) continue;
    const ch = res.grid[r][c];
    bag[ch] = (bag[ch] || 0) + 1;
    letterCount++;
  }
  const solution = rows.join('');
  return {
    id: `${size[0].toUpperCase()}${hashString(solution)}`,
    size,
    w,
    h,
    rows,
    clues,
    revealed: [...revealed].map((k) => k.split(',').map(Number)),
    stats: { words: clues.length, tiles: letterCount, bag, seed, templateAttempts: attempt + 1, fillNodes: res.nodes },
  };
}

export function cellsOf(clue) {
  const [r, c] = clue.start;
  return Array.from({ length: clue.len }, (_, k) => (clue.dir === 'across' ? [r, c + k] : [r + k, c]));
}

/** Strips answers so the puzzle can be sent to players. */
export function publicView(p) {
  const revealed = new Set(p.revealed.map(([r, c]) => `${r},${c}`));
  return {
    id: p.id, size: p.size, w: p.w, h: p.h,
    rows: p.rows.map((row, r) => [...row].map((ch, c) => (ch === '#' ? '#' : revealed.has(`${r},${c}`) ? ch : '.')).join('')),
    clues: p.clues.map(({ answer, ...rest }) => rest),
    revealed: p.revealed,
  };
}

/** Sanity checks a generated puzzle against a lexicon; returns list of problems. */
export function validatePuzzle(p, lexicon) {
  const problems = [];
  const seen = new Set();
  for (const c of p.clues) {
    const word = cellsOf(c).map(([r, cc]) => p.rows[r][cc]).join('');
    if (word !== c.answer) problems.push(`clue ${c.id}: grid spells ${word}, answer ${c.answer}`);
    if (!lexicon[word]) problems.push(`clue ${c.id}: ${word} not in lexicon`);
    if (seen.has(word)) problems.push(`duplicate word ${word}`);
    seen.add(word);
    const [ar, ac] = c.at;
    if (p.rows[ar][ac] !== '#') problems.push(`clue ${c.id}: clue square ${ar},${ac} is not a clue square`);
  }
  const perSquare = {};
  for (const c of p.clues) { const k = c.at.join(','); perSquare[k] = (perSquare[k] || 0) + 1; }
  for (const [k, n] of Object.entries(perSquare)) if (n > 2) problems.push(`square ${k} holds ${n} clues`);
  const covered = new Set();
  for (const c of p.clues) for (const [r, cc] of cellsOf(c)) covered.add(`${r},${cc}`);
  for (let r = 0; r < p.h; r++) for (let cc = 0; cc < p.w; cc++) {
    if (p.rows[r][cc] !== '#' && !covered.has(`${r},${cc}`)) problems.push(`cell ${r},${cc} not in any word`);
  }
  return problems;
}
