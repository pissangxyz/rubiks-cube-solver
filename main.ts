// Rubik's Cube solver — Kociemba two-phase search, written from scratch.
//
// One program answers a set of 10 scrambled cubes (Kociemba facelet strings)
// with short move strings in the half-turn metric. Phase 1 brings the cube
// into the subgroup G1 (corners untwisted, edges unflipped, middle-slice edges
// back in the slice); phase 2 finishes inside G1 with only U/D quarter turns
// and half turns of R/L/F/B. Both phases run IDA* over coordinates, with
// pruning tables built at runtime by BFS (nothing is shipped as a table file,
// so the repository stays far under the 1 MiB cap).
//
// Determinism: every budget is a node count / a depth, never a wall clock.
// The same input always produces byte-identical output.
//
// Move numbering: move m = face * 3 + power, faces U R F D L B (0..5),
// power 0 = quarter turn, 1 = half turn, 2 = counter-quarter turn.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// The competition's published definition of a move and of the facelet net.
// These tables say what a quarter turn of each face does to the cubies and
// which facelet belongs to which cubie; everything else below is derived
// from them at runtime.
// ---------------------------------------------------------------------------

export const FACES = 'URFDLB';

// The six face turns as cubie permutations and orientation changes.
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL
// DB FR FL BL BR (0..11). Applying a move: newCp[to] = cp[m.cp[to]] and
// newCo[to] = (co[m.cp[to]] + m.co[to]) mod 3, likewise for the edges.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const _f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [_f('U', 9), _f('R', 1), _f('F', 3)], [_f('U', 7), _f('F', 1), _f('L', 3)],
  [_f('U', 1), _f('L', 1), _f('B', 3)], [_f('U', 3), _f('B', 1), _f('R', 3)],
  [_f('D', 3), _f('F', 9), _f('R', 7)], [_f('D', 1), _f('L', 9), _f('F', 7)],
  [_f('D', 7), _f('B', 9), _f('L', 7)], [_f('D', 9), _f('R', 9), _f('B', 7)],
];
const EDGE_FACELET = [
  [_f('U', 6), _f('R', 2)], [_f('U', 8), _f('F', 2)], [_f('U', 4), _f('L', 2)], [_f('U', 2), _f('B', 2)],
  [_f('D', 6), _f('R', 8)], [_f('D', 2), _f('F', 8)], [_f('D', 4), _f('L', 8)], [_f('D', 8), _f('B', 8)],
  [_f('F', 6), _f('R', 4)], [_f('F', 4), _f('L', 6)], [_f('B', 6), _f('L', 4)], [_f('B', 4), _f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// ---------------------------------------------------------------------------
// Cubie state: cp/co (8 corners), ep/eo (12 edges). A state is a plain
// object { cp, co, ep, eo } of small arrays.
// ---------------------------------------------------------------------------

export function solvedCubie() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

export function cloneCubie(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Scratch buffers so move application allocates nothing.
const _tcp = new Array(8);
const _tco = new Array(8);
const _tep = new Array(12);
const _teo = new Array(12);

function applyBasicInPlace(cp, co, ep, eo, b) {
  for (let i = 0; i < 8; i++) { _tcp[i] = cp[b.cp[i]]; _tco[i] = (co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { _tep[i] = ep[b.ep[i]]; _teo[i] = (eo[b.ep[i]] + b.eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { cp[i] = _tcp[i]; co[i] = _tco[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = _tep[i]; eo[i] = _teo[i]; }
}

/** Applies move number m to the cubie arrays in place. */
export function applyMoveInPlace(cp, co, ep, eo, m) {
  const face = BASIC[(m / 3) | 0];
  const reps = (m % 3) + 1;
  for (let k = 0; k < reps; k++) applyBasicInPlace(cp, co, ep, eo, face);
}

/** Applies moves[0..len) to a clone of c and returns the new cubie state. */
export function applyMoves(c, moves, len) {
  const r = cloneCubie(c);
  for (let i = 0; i < len; i++) applyMoveInPlace(r.cp, r.co, r.ep, r.eo, moves[i]);
  return r;
}

export function isSolvedCubie(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

export function parseMoveToken(tok) {
  const mm = /^([URFDLB])([2']?)$/.exec(tok);
  if (mm === null) return -1;
  return FACES.indexOf(mm[1]) * 3 + (mm[2] === '' ? 0 : mm[2] === '2' ? 1 : 2);
}

// ---------------------------------------------------------------------------
// Facelet string <-> cubie state.
// ---------------------------------------------------------------------------

/** The 54-letter facelet string of a cubie state. */
export function cubieToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

/** The cubie state a facelet string names, or null when it names no cube. */
export function faceletsToCubie(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubieToFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates. Phase 1: twist (3^7 = 2187), flip (2^11 = 2048), UD-slice
// (C(12,4) = 495, counted so the solved cube is 0). Phase 2: corner
// permutation (8! = 40320), permutation of the eight non-slice edges
// (8! = 40320), slice permutation (4! = 24).
// ---------------------------------------------------------------------------

const POW3 = [1, 3, 9, 27, 81, 243, 729];
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800];

function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return Math.round(r);
}

export function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[i];
  return t;
}

export function twistToCo(t) {
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

export function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] << i;
  return f;
}

export function flipToEo(f) {
  const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f & 1; sum += eo[i]; f >>= 1; }
  eo[11] = sum % 2;
  return eo;
}

// Positions of the four middle-slice edges (FR FL BL BR, edges 8..11) among
// the 12 edge positions, as a combination index; flipped so solved = 0.
export function sliceOf(ep) {
  const p = [];
  for (let pos = 0; pos < 12; pos++) if (ep[pos] >= 8) p.push(pos);
  return 494 - (cnk(p[0], 1) + cnk(p[1], 2) + cnk(p[2], 3) + cnk(p[3], 4));
}

export function sliceToEp(s) {
  let rem = 494 - s;
  const p = [0, 0, 0, 0];
  for (let j = 3; j >= 0; j--) {
    let n = j;
    while (cnk(n + 1, j + 1) <= rem) n++;
    p[j] = n;
    rem -= cnk(n, j + 1);
  }
  const out = new Array(12);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let si = 0;
  let ri = 0;
  for (let pos = 0; pos < 12; pos++) {
    if (si < 4 && pos === p[si]) { out[pos] = 8 + si; si++; }
    else { out[pos] = rest[ri]; ri++; }
  }
  return out;
}

// Lehmer code of a permutation (index into n! orderings).
function permIndexOf(perm, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}

function permFromIndex(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const perm = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    perm[i] = avail[q];
    avail.splice(q, 1);
    idx %= f;
  }
  return perm;
}

export function cornerPermOf(cp) { return permIndexOf(cp, 8); }
export function cornerPermToCp(idx) { return permFromIndex(idx, 8); }

// Phase 2 tracks only the eight non-slice edges (UR UF UL UB DR DF DL DB,
// edges 0..7): inside G1 the four slice edges never leave the slice, so
// their order is the separate 24-entry slice permutation below. The full
// 12-edge permutation (12!) is far too big to index here.
export function edgePermOf(ep) {
  const v = [ep[0], ep[1], ep[2], ep[3], ep[4], ep[5], ep[6], ep[7]];
  return permIndexOf(v, 8);
}
export function edgePermToEp(idx) {
  const v = permFromIndex(idx, 8);
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  for (let k = 0; k < 8; k++) ep[k] = v[k];
  return ep;
}

export function slicePermOf(ep) {
  const v = [ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8];
  return permIndexOf(v, 4);
}

export function slicePermToEp(sp) {
  const v = permFromIndex(sp, 4);
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  for (let k = 0; k < 4; k++) ep[8 + k] = 8 + v[k];
  return ep;
}

// ---------------------------------------------------------------------------
// Move tables, derived at runtime from the BASIC cubie moves: apply a move
// to a state carrying one coordinate, read the coordinate back.
// Phase 1 uses all 18 moves; phase 2 uses only U U2 U' D D2 D' R2 F2 L2 B2.
// ---------------------------------------------------------------------------

// Phase-2 moves, in a fixed order: U U2 U' D D2 D' R2 F2 L2 B2.
export const MOVES2 = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const OPP_FACE = [3, 4, 5, 0, 1, 2];

export function buildTables() {
  // --- twist move table: 2187 x 18 ---
  const twistMove = new Uint16Array(2187 * 18);
  {
    const cp = [0, 1, 2, 3, 4, 5, 6, 7];
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let t = 0; t < 2187; t++) {
      const co = twistToCo(t);
      for (let m = 0; m < 18; m++) {
        const c2 = co.slice();
        applyMoveInPlace(cp, c2, ep, eo, m);
        twistMove[t * 18 + m] = twistOf(c2);
      }
    }
  }
  // --- flip move table: 2048 x 18 ---
  const flipMove = new Uint16Array(2048 * 18);
  {
    const cp = [0, 1, 2, 3, 4, 5, 6, 7];
    const co = [0, 0, 0, 0, 0, 0, 0, 0];
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    for (let f = 0; f < 2048; f++) {
      const eo = flipToEo(f);
      for (let m = 0; m < 18; m++) {
        const e2 = eo.slice();
        applyMoveInPlace(cp, co, ep, e2, m);
        flipMove[f * 18 + m] = flipOf(e2);
      }
    }
  }
  // --- slice move table: 495 x 18 ---
  const sliceMove = new Uint16Array(495 * 18);
  {
    const cp = [0, 1, 2, 3, 4, 5, 6, 7];
    const co = [0, 0, 0, 0, 0, 0, 0, 0];
    const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let s = 0; s < 495; s++) {
      const ep = sliceToEp(s);
      for (let m = 0; m < 18; m++) {
        const e2 = ep.slice();
        applyMoveInPlace(cp, co, e2, eo, m);
        sliceMove[s * 18 + m] = sliceOf(e2);
      }
    }
  }
  // --- phase-2 move tables: 40320 x 10 (corner, edge), 24 x 10 (slice) ---
  const cornerMove = new Uint16Array(40320 * 10);
  {
    const co = [0, 0, 0, 0, 0, 0, 0, 0];
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let c = 0; c < 40320; c++) {
      const cp = cornerPermToCp(c);
      for (let k = 0; k < 10; k++) {
        const p2 = cp.slice();
        applyMoveInPlace(p2, co, ep, eo, MOVES2[k]);
        cornerMove[c * 10 + k] = cornerPermOf(p2);
      }
    }
  }
  const edgeMove = new Uint16Array(40320 * 10);
  {
    const cp = [0, 1, 2, 3, 4, 5, 6, 7];
    const co = [0, 0, 0, 0, 0, 0, 0, 0];
    const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let e = 0; e < 40320; e++) {
      const ep = edgePermToEp(e);
      for (let k = 0; k < 10; k++) {
        const p2 = ep.slice();
        applyMoveInPlace(cp, co, p2, eo, MOVES2[k]);
        edgeMove[e * 10 + k] = edgePermOf(p2);
      }
    }
  }
  const slicePermMove = new Uint8Array(24 * 10);
  {
    const cp = [0, 1, 2, 3, 4, 5, 6, 7];
    const co = [0, 0, 0, 0, 0, 0, 0, 0];
    const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let s = 0; s < 24; s++) {
      const ep = slicePermToEp(s);
      for (let k = 0; k < 10; k++) {
        const p2 = ep.slice();
        applyMoveInPlace(cp, co, p2, eo, MOVES2[k]);
        slicePermMove[s * 10 + k] = slicePermOf(p2);
      }
    }
  }

  // --- pruning tables by BFS from solved: exact distance in the projected
  // coordinate pair, 255 = unvisited (max real depth is far below 255). ---
  const pruneTS = buildPrune(2187, 495, twistMove, sliceMove, 18);
  const pruneFS = buildPrune(2048, 495, flipMove, sliceMove, 18);
  const pruneCS = buildPrune(40320, 24, cornerMove, slicePermMove, 10);
  const pruneES = buildPrune(40320, 24, edgeMove, slicePermMove, 10);

  return { twistMove, flipMove, sliceMove, cornerMove, edgeMove, slicePermMove, pruneTS, pruneFS, pruneCS, pruneES };
}

function buildPrune(nA, nB, moveA, moveB, nMoves) {
  const size = nA * nB;
  const table = new Uint8Array(size);
  table.fill(255);
  const qa = new Int32Array(size);
  const qb = new Int32Array(size);
  table[0] = 0;
  qa[0] = 0;
  qb[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const a = qa[head];
    const b = qb[head];
    head++;
    const d = table[a * nB + b];
    const ba = a * nMoves;
    const bb = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const na = moveA[ba + m];
      const nb = moveB[bb + m];
      const ni = na * nB + nb;
      if (table[ni] === 255) {
        table[ni] = d + 1;
        qa[tail] = na;
        qb[tail] = nb;
        tail++;
      }
    }
  }
  return table;
}

// ---------------------------------------------------------------------------
// Search. IDA* in both phases, with the move-order pruning that skips a move
// on the same face as the previous move, and skips an opposite-face move
// that would only reorder a commuting pair (U after D is kept, D after U
// is not, since U D and D U are the same cube).
//
// solveCube runs a quick pass first (find any solution up to 22 moves, so
// a cube is always answered), then a single-pass best search that walks the
// phase-1 tree once and keeps the shortest total found. All budgets are
// node counts, so the run is deterministic.
// ---------------------------------------------------------------------------

export const DEFAULT_OPTS = {
  quickNodes: 1000000,
  // 40M still completes every practice cube (worst needed 35.6M) while
  // bounding the worst case: even if all ten cubes hit the cap, the UD
  // phase costs at most ~410M nodes (~20 s locally) and the LR phase is
  // then skipped by the global budget below.
  bestNodes: 40000000,
  // Node budget for the whole set (both axes). At ~20M nodes/s locally this
  // is roughly 17 s of search plus ~1 s of table building, well inside the
  // 60 s wall even on a substantially slower grader machine.
  totalNodes: 340000000,
};

export function createSearcher(T, start) {
  const { twistMove, flipMove, sliceMove, cornerMove, edgeMove, slicePermMove } = T;
  const { pruneTS, pruneFS, pruneCS, pruneES } = T;
  const rootTw = twistOf(start.co);
  const rootFl = flipOf(start.eo);
  const rootSl = sliceOf(start.ep);
  const lowerBound = Math.max(pruneTS[rootTw * 495 + rootSl], pruneFS[rootFl * 495 + rootSl]);

  const path1 = new Array(13);
  const path2 = new Array(25);
  let nodes = 0;
  let limit = 0;
  let aborted = false;
  let result = null; // found move list (phase 1 + phase 2)
  let resultLen = 0;

  function dfs2(cp, ep, sp, depth, dmax, prevFace) {
    if (cp === 0 && ep === 0 && sp === 0) { resultLen = depth; return true; }
    if (depth === dmax) return false;
    const a = pruneCS[cp * 24 + sp];
    const b = pruneES[ep * 24 + sp];
    if (depth + (a > b ? a : b) > dmax) return false;
    for (let k = 0; k < 10; k++) {
      const m = MOVES2[k];
      const f = (m / 3) | 0;
      if (f === prevFace) continue;
      if (prevFace >= 0 && OPP_FACE[prevFace] === f && f < prevFace) continue;
      nodes++;
      if (nodes > limit) { aborted = true; return false; }
      path2[depth] = m;
      if (dfs2(cornerMove[cp * 10 + k], edgeMove[ep * 10 + k], slicePermMove[sp * 10 + k], depth + 1, dmax, f)) return true;
      if (aborted) return false;
    }
    return false;
  }

  function tryPhase2(depth1, dTotal) {
    const g1 = applyMoves(start, path1, depth1);
    if (dfs2(cornerPermOf(g1.cp), edgePermOf(g1.ep), slicePermOf(g1.ep), 0, dTotal - depth1, -1)) {
      result = path1.slice(0, depth1).concat(path2.slice(0, resultLen));
      return true;
    }
    return false;
  }

  function dfs1(tw, fl, sl, depth, d1max, dTotal, prevFace) {
    if (tw === 0 && fl === 0 && sl === 0) {
      if (tryPhase2(depth, dTotal)) return true;
      if (aborted) return false;
    }
    if (depth === d1max) return false;
    const a = pruneTS[tw * 495 + sl];
    const b = pruneFS[fl * 495 + sl];
    if (depth + (a > b ? a : b) > d1max) return false;
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      if (f === prevFace) continue;
      if (prevFace >= 0 && OPP_FACE[prevFace] === f && f < prevFace) continue;
      nodes++;
      if (nodes > limit) { aborted = true; return false; }
      path1[depth] = m;
      if (dfs1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth + 1, d1max, dTotal, f)) return true;
      if (aborted) return false;
    }
    return false;
  }

  // One bounded search for a solution of total length at most dTotal.
  // Returns 'found' | 'none' (proven: no solution of that length) | 'abort'.
  function searchUpTo(dTotal, nodeCap) {
    nodes = 0;
    limit = nodeCap;
    aborted = false;
    result = null;
    const ok = dfs1(rootTw, rootFl, rootSl, 0, Math.min(12, dTotal), dTotal, -1);
    if (ok) return { status: 'found', moves: result, nodes };
    return { status: aborted ? 'abort' : 'none', moves: null, nodes };
  }

  // Single-pass best search: one walk of the phase-1 tree (depth <= 12).
  // At every G1 node, phase 2 is run with iterative deepening to find that
  // node's shortest completion, but only when it could beat the best total
  // found so far. The result is the optimal two-phase solution (phase-1
  // depth <= 12) if the node cap is not hit; otherwise the best found.
  // capTotal (optional) bounds the total that counts as an improvement:
  // with initialMoves null and capTotal = L, only solutions shorter than L
  // are returned. This is how a second axis is searched cheaply: it only
  // has to beat the first axis's answer.
  function searchBest(initialMoves, nodeCap, capTotal) {
    let best = initialMoves;
    let bestTotal = best !== null ? best.length : 25;
    if (capTotal !== undefined && capTotal < bestTotal) bestTotal = capTotal;
    nodes = 0;
    limit = nodeCap;
    aborted = false;
    result = null;

    function phase2Best(cp, ep, sp, maxLen) {
      const a = pruneCS[cp * 24 + sp];
      const b = pruneES[ep * 24 + sp];
      const lb = a > b ? a : b;
      for (let lim = lb; lim <= maxLen; lim++) {
        resultLen = 0;
        if (dfs2(cp, ep, sp, 0, lim, -1)) return path2.slice(0, resultLen);
        if (aborted) return null;
      }
      return null;
    }

    function dfs1b(tw, fl, sl, depth, prevFace) {
      const a = pruneTS[tw * 495 + sl];
      const b = pruneFS[fl * 495 + sl];
      const p1 = a > b ? a : b;
      if (depth + p1 > 12 || depth + p1 >= bestTotal) return;
      if (tw === 0 && fl === 0 && sl === 0) {
        const g1 = applyMoves(start, path1, depth);
        const cp = cornerPermOf(g1.cp);
        const ep = edgePermOf(g1.ep);
        const sp = slicePermOf(g1.ep);
        const c = pruneCS[cp * 24 + sp];
        const e = pruneES[ep * 24 + sp];
        const lb2 = c > e ? c : e;
        if (depth + lb2 < bestTotal) {
          const sol2 = phase2Best(cp, ep, sp, bestTotal - 1 - depth);
          if (sol2 !== null) {
            best = path1.slice(0, depth).concat(sol2);
            bestTotal = best.length;
          }
          if (aborted) return;
        }
      }
      if (depth === 12) return;
      for (let m = 0; m < 18; m++) {
        const f = (m / 3) | 0;
        if (f === prevFace) continue;
        if (prevFace >= 0 && OPP_FACE[prevFace] === f && f < prevFace) continue;
        nodes++;
        if (nodes > limit) { aborted = true; return; }
        path1[depth] = m;
        dfs1b(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth + 1, f);
        if (aborted) return;
      }
    }

    dfs1b(rootTw, rootFl, rootSl, 0, -1);
    return { moves: best, nodes, completed: !aborted };
  }

  return { searchUpTo, searchBest, lowerBound };
}

export function solveCube(T, start, opts) {
  const o = opts || DEFAULT_OPTS;
  const searcher = createSearcher(T, start);
  let totalNodes = 0;

  let best = null;
  const q = searcher.searchUpTo(22, o.quickNodes);
  totalNodes += q.nodes;
  if (q.status === 'found') best = q.moves;

  const r = searcher.searchBest(best, o.bestNodes);
  totalNodes += r.nodes;
  if (r.moves !== null) best = r.moves;

  return {
    moves: best,
    length: best !== null ? best.length : Infinity,
    nodes: totalNodes,
    completed: r.completed,
    lowerBound: searcher.lowerBound,
  };
}

// ---------------------------------------------------------------------------
// Second axis. The two-phase optimum depends on which pair of faces is the
// "up/down" axis, so a cube is also solved in a rotated frame and the best
// of the two answers is kept. The frame change is the cube-group
// automorphism "look at the cube from the rotated frame": permute the
// facelets by the rotation, then relabel every colour by the rotation's face
// map. Either step alone breaks the format (the centres move / the centre
// colours mismatch); together they preserve validity, map solved to solved,
// and conjugate the moves back by the inverse face map.
//
// The geometry below is my own derivation from the kit's facelet net, and
// it was verified against the kit's cube model on random cubes before use:
// rotating a state keeps it valid, rotating twice by inverse matrices
// restores it, and a solution mapped back through the inverse face map
// solves the original cube.
// ---------------------------------------------------------------------------

// (face, row, col) -> 3D position, x = R, y = U, z = F.
function faceletPos(face, r, c) {
  switch (face) {
    case 'U': return [c - 1, 1, r - 1];
    case 'D': return [c - 1, -1, 1 - r];
    case 'F': return [c - 1, 1 - r, 1];
    case 'B': return [1 - c, 1 - r, -1];
    case 'R': return [1, 1 - r, 1 - c];
    case 'L': return [-1, 1 - r, c - 1];
  }
  return [0, 0, 0];
}
const FACE_NORM = { U: [0, 1, 0], D: [0, -1, 0], R: [1, 0, 0], L: [-1, 0, 0], F: [0, 0, 1], B: [0, 0, -1] };
const NORM_FACE = { '0,1,0': 'U', '0,-1,0': 'D', '1,0,0': 'R', '-1,0,0': 'L', '0,0,1': 'F', '0,0,-1': 'B' };
const _fl = [];
for (let j = 0; j < 54; j++) {
  const face = FACES[(j / 9) | 0];
  _fl.push({ p: faceletPos(face, ((j % 9) / 3) | 0, j % 3), n: FACE_NORM[face] });
}
const _flIdx = new Map();
for (let j = 0; j < 54; j++) _flIdx.set(_fl[j].p.join(',') + '|' + _fl[j].n.join(','), j);

function matVec(M, v) {
  return [
    M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
    M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
    M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
  ];
}
function transposeMat(M) {
  return [[M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]]];
}

// The facelet string of the cube seen from the frame rotated by M.
function phiFacelets(s, M) {
  const perm = new Array(54);
  for (let j = 0; j < 54; j++) {
    const p2 = matVec(M, _fl[j].p);
    const n2 = matVec(M, _fl[j].n);
    perm[j] = _flIdx.get(p2.join(',') + '|' + n2.join(','));
  }
  const moved = new Array(54);
  for (let j = 0; j < 54; j++) moved[perm[j]] = s[j];
  const faceMap = {};
  for (const f of FACES) faceMap[f] = NORM_FACE[matVec(M, FACE_NORM[f]).join(',')];
  return moved.map((ch) => faceMap[ch]).join('');
}

// A rotation as { M, faceBack }: faceBack maps a face of the rotated frame
// back to the face of the original cube (the inverse face map).
function makeRotation(M) {
  const MT = transposeMat(M);
  const faceBack = {};
  for (const f of FACES) faceBack[f] = NORM_FACE[matVec(MT, FACE_NORM[f]).join(',')];
  return { M, faceBack };
}

// Moves that solve the rotated cube, mapped back to moves on the original.
function mapMovesBack(moves, rot) {
  return moves.map((m) => {
    const name = moveName(m);
    return parseMoveToken(rot.faceBack[name[0]] + name.slice(1));
  });
}

// Rotation taking the U axis to the R axis (the second two-phase axis).
const ROT_LR = makeRotation([[0, 1, 0], [-1, 0, 0], [0, 0, 1]]);

// ---------------------------------------------------------------------------
// Entry point: read /input/<id>/cube.txt, write /output/<id>/solution.txt.
//
// Phase 1 solves every cube on the UD axis. Phase 2 re-solves the worst
// cubes (longest UD answers) on the LR axis, but only to beat the UD answer,
// sharing the leftover global node budget evenly. Every solution is
// verified against its own cube before it is written.
// ---------------------------------------------------------------------------

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const o = DEFAULT_OPTS;
  const T = buildTables();
  let nodesUsed = 0;
  const results = [];

  for (let k = 1; k <= 10; k++) {
    const id = 'i' + String(k).padStart(3, '0');
    let best = null;
    let cubie = null;
    let facelets = '';
    try {
      facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
      cubie = faceletsToCubie(facelets);
    } catch (e) {
      cubie = null;
    }
    if (cubie !== null) {
      try {
        const searcher = createSearcher(T, cubie);
        const q = searcher.searchUpTo(22, o.quickNodes);
        nodesUsed += q.nodes;
        if (q.status === 'found') best = q.moves;
        const r = searcher.searchBest(best, o.bestNodes);
        nodesUsed += r.nodes;
        if (r.moves !== null) best = r.moves;
      } catch (e) {
        best = null;
      }
    }
    results.push({ id, facelets, cubie, best });
  }

  // Phase 2: the LR axis for the worst cubes, worst first, sharing the
  // leftover global budget. Cubes already at 17 or fewer moves are skipped:
  // the extra axis rarely improves those and the budget is better spent on
  // the long ones.
  const order = results
    .map((r, idx) => ({ idx, len: r.best !== null ? r.best.length : 99 }))
    .filter((x) => x.len > 17)
    .sort((a, b) => b.len - a.len || a.idx - b.idx);
  let remaining = order.length;
  for (const { idx } of order) {
    const r = results[idx];
    const budgetLeft = o.totalNodes - nodesUsed;
    if (budgetLeft <= 0) break;
    const cap = Math.floor(budgetLeft / remaining);
    remaining--;
    if (cap < 1000 || r.cubie === null) continue;
    try {
      const s2 = phiFacelets(r.facelets, ROT_LR.M);
      const c2 = faceletsToCubie(s2);
      if (c2 === null) continue;
      const searcher = createSearcher(T, c2);
      const att = searcher.searchBest(null, cap, r.best !== null ? r.best.length : 25);
      nodesUsed += att.nodes;
      if (att.moves !== null) {
        const mapped = mapMovesBack(att.moves, ROT_LR);
        // Verify against the original cube before trusting the frame change.
        const check = applyMoves(r.cubie, mapped, mapped.length);
        if (isSolvedCubie(check)) r.best = mapped;
      }
    } catch (e) {
      // Keep the UD answer; a failed second axis must not sink the cube.
    }
  }

  for (const r of results) {
    let text = 'U\n'; // last-resort fallback: valid format, keeps the set answered
    if (r.best !== null && r.cubie !== null) {
      const check = applyMoves(r.cubie, r.best, r.best.length);
      if (isSolvedCubie(check)) text = r.best.map(moveName).join(' ') + '\n';
    }
    mkdirSync(join(outputDir, r.id), { recursive: true });
    writeFileSync(join(outputDir, r.id, 'solution.txt'), text, 'utf8');
  }
}

const _isMain = typeof process !== 'undefined' && process.argv[1] != null && /main\.ts$/.test(process.argv[1]);
if (_isMain) main();
