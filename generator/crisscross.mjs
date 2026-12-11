// Themed "criss-cross" arrowword: every answer comes from one theme list.
//
// The everyday generator fills a dense grid, which needs thousands of short
// common words, so a themed grid made that way is mostly filler. Here theme
// words are placed one by one, each crossing words already on the board, until
// nothing more fits. Squares no word uses become blank (a clue square with no
// clue), so the grid is a little more open than an everyday one but every word
// in it is on theme. Output uses the normal puzzle format (docs/PUZZLE-FORMAT.md).
//
// Theme file lines: `ANSWER|Clue|Clue|Clue`. An answer may contain spaces or
// hyphens ("ROY KENT"); they are dropped from the grid and the clue gets the
// word lengths, e.g. "Richmond's grumpy captain (3,4)".

import { SIZES } from './arrowword.mjs';

export function parseTheme(text) {
  const words = [];
  const seen = new Set();
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [raw, ...cs] = line.split('|').map((x) => x.trim());
    const clues = cs.filter(Boolean);
    const parts = raw.toUpperCase().split(/[\s-]+/).filter(Boolean);
    const answer = parts.join('').replace(/[^A-Z]/g, '');
    if (!answer || !clues.length || seen.has(answer)) continue;
    seen.add(answer);
    const lens = parts.map((p) => p.replace(/[^A-Z]/g, '').length);
    const en = lens.length > 1 ? ` (${lens.join(',')})` : '';
    words.push({ answer, options: clues.map((c) => c + en) });
  }
  return words;
}

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 8);
}

/**
 * One attempt: greedy random placement. Returns the layout or null.
 * grid cells: null (free), '#' (clue square), or a letter.
 */
function attempt(words, w, h, rand, opts = {}) {
  const minLen = opts.minLen ?? 3;
  const grid = Array.from({ length: h }, () => new Array(w).fill(null));
  const clueCount = new Map(); // "r,c" -> clues in that square
  const placed = [];
  const at = (r, c) => (r < 0 || c < 0 || r >= h || c >= w ? undefined : grid[r][c]);
  const isLetter = (x) => typeof x === 'string' && x !== '#';

  // can word go at (r,c) in dir? returns crossings count or -1
  const check = (word, r, c, dir) => {
    const dr = dir === 'down' ? 1 : 0, dc = dir === 'across' ? 1 : 0;
    const len = word.length;
    const er = r + dr * (len - 1), ec = c + dc * (len - 1);
    if (er >= h || ec >= w) return -1;
    // clue square sits just before the start
    const qr = r - dr, qc = c - dc;
    if (qr < 0 || qc < 0) return -1;
    const q = grid[qr][qc];
    if (isLetter(q)) return -1;
    if (q === '#' && (clueCount.get(`${qr},${qc}`) || 0) >= 2) return -1;
    // the square after the end must not be a letter
    if (isLetter(at(er + dr, ec + dc))) return -1;
    let cross = 0;
    for (let k = 0; k < len; k++) {
      const rr = r + dr * k, cc = c + dc * k;
      const cur = grid[rr][cc];
      if (cur === '#') return -1;
      if (isLetter(cur)) {
        if (cur !== word[k]) return -1;
        // the existing letter must belong to a word running the other way
        if (placed.some((p) => p.dir === dir && p.cells.some(([a, b]) => a === rr && b === cc))) return -1;
        cross++;
      } else {
        // no side-by-side letters (they would form unintended words)
        const s1 = dir === 'across' ? at(rr - 1, cc) : at(rr, cc - 1);
        const s2 = dir === 'across' ? at(rr + 1, cc) : at(rr, cc + 1);
        if (isLetter(s1) || isLetter(s2)) return -1;
      }
    }
    if (cross === len) return -1;
    return cross;
  };
  const put = (wd, r, c, dir) => {
    const dr = dir === 'down' ? 1 : 0, dc = dir === 'across' ? 1 : 0;
    const qr = r - dr, qc = c - dc;
    grid[qr][qc] = '#';
    clueCount.set(`${qr},${qc}`, (clueCount.get(`${qr},${qc}`) || 0) + 1);
    const cells = [];
    for (let k = 0; k < wd.answer.length; k++) { grid[r + dr * k][c + dc * k] = wd.answer[k]; cells.push([r + dr * k, c + dc * k]); }
    placed.push({ ...wd, dir, start: [r, c], at: [qr, qc], cells });
  };

  const pool = words.filter((x) => x.answer.length >= minLen && x.answer.length <= Math.max(w, h) - 1);
  // weighted shuffle: longer words a little earlier
  const order = pool.map((x) => ({ x, k: rand() + x.answer.length * 0.04 })).sort((a, b) => b.k - a.k).map((o) => o.x);
  const first = order.find((x) => x.answer.length >= 7 && x.answer.length <= w - 2);
  if (!first) return null;
  const fr = 2 + Math.floor(rand() * (h - 4));
  const fc = 1 + Math.floor(rand() * (w - first.answer.length));
  if (check(first.answer, fr, fc, 'across') < 0) return null;
  put(first, fr, fc, 'across');
  const used = new Set([first.answer]);

  // each step: among all unused words, take the placement with the most crossings
  // then a few words that cross nothing may fill empty corners (their clue still guides the player)
  let loose = 0;
  for (;;) {
    let best = null;
    const allowLoose = loose < (opts.loose ?? 3);
    for (const wd of order) {
      if (used.has(wd.answer)) continue;
      // no ROJAS next to DANIROJAS: skip a word that sits inside another one on the board
      if ([...used].some((u) => u.includes(wd.answer) || wd.answer.includes(u))) continue;
      for (const dir of ['across', 'down']) {
        for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
          const x = check(wd.answer, r, c, dir);
          if (x < 0 || (x === 0 && !allowLoose)) continue;
          const key = x * 3 + wd.answer.length * 0.25 + rand() * 2.5 - (x === 0 ? 6 : 0);
          if (!best || key > best.key) best = { key, wd, r, c, dir, x };
        }
      }
    }
    if (!best) break;
    put(best.wd, best.r, best.c, best.dir);
    used.add(best.wd.answer);
    if (best.x === 0) loose++;
  }
  return { grid, placed };
}

/** Builds the best of `tries` layouts. */
export function generateThemed({ words, size = "large", seed = 1, tries = 2000, minLen = 3, ...opts }) {
  const { w, h } = SIZES[size];
  const rand = mulberry32(seed);
  let best = null;
  for (let t = 0; t < tries; t++) {
    const res = attempt(words, w, h, rand, { minLen, ...opts });
    if (!res) continue;
    const letters = res.grid.flat().filter((x) => x && x !== '#').length;
    const crossings = res.placed.reduce((n, p) => n + p.cells.length, 0) - letters;
    const score = letters + crossings * 2 + res.placed.length * (opts.wordWeight ?? 3);
    if (!best || score > best.score) best = { ...res, score, letters, crossings };
  }
  if (!best) return null;
  return finalize(best, size, w, h, rand, seed);
}

function finalize(best, size, w, h, rand, seed) {
  const rows = best.grid.map((row) => row.map((x) => x || '#').join(''));
  const clues = best.placed.map((p) => ({
    at: p.at,
    arrow: p.dir === 'across' ? 'right' : 'down',
    dir: p.dir,
    start: p.start,
    len: p.answer.length,
    answer: p.answer,
    text: p.options[0],
    options: [...p.options],
    ...(p.answer.length >= 8 ? { anchor: true } : {}),
  }));
  clues.sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || (a.dir === 'across' ? -1 : 1));
  clues.forEach((c, i) => { c.id = i; });
  // starter letters: crossing squares first, about one per four words, spread out
  const count = new Map();
  for (const p of best.placed) for (const [r, c] of p.cells) count.set(`${r},${c}`, (count.get(`${r},${c}`) || 0) + 1);
  const cand = [...count.entries()].sort((a, b) => b[1] - a[1] || rand() - 0.5).map(([k]) => k);
  const revealed = [];
  const want = Math.max(3, Math.round(clues.length / 4));
  for (const k of cand) {
    if (revealed.length >= want) break;
    const [r, c] = k.split(',').map(Number);
    if (revealed.some(([a, b]) => Math.abs(a - r) + Math.abs(b - c) < 3)) continue;
    revealed.push([r, c]);
  }
  const rk = new Set(revealed.map((x) => x.join(',')));
  const bag = {};
  let tiles = 0;
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const ch = rows[r][c];
    if (ch === '#' || rk.has(`${r},${c}`)) continue;
    bag[ch] = (bag[ch] || 0) + 1; tiles++;
  }
  return {
    id: `${size[0].toUpperCase()}${hashString(rows.join(''))}`,
    size, w, h, rows, clues, revealed,
    stats: { words: clues.length, tiles, bag, seed, letters: best.letters, crossings: best.crossings },
  };
}
