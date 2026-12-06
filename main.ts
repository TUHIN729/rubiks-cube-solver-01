// main.ts — a from-scratch Rubik's Cube solver for make.fun
// rubiks-cube-solver-01-run-20261206.
//
// Design (written by hand in this session, no solver library, no copied code):
//   * Kociemba-style two-phase search with IDA*, over cubie coordinates.
//   * Phase 1: corner twist (3^7), edge flip (2^11) and UD-slice (C(12,4))
//     coordinates, with COMBINED pruning tables (twist x slice) and
//     (flip x slice) generated at start-up by BFS in the half-turn metric.
//   * Phase 2: corner permutation (8!), UD-edge permutation (8!) and slice
//     permutation (4!), with COMBINED pruning tables (corner-perm x slice)
//     and (edge-perm x slice) under the ten phase-2 moves.
//   * Many phase-1 solutions are enumerated at the minimal depth and up to
//     four deeper, spread across first moves (a plain DFS clusters its
//     first solutions under one prefix), and the shortest total wins.
//   * Every candidate that would improve the best is verified by replaying
//     it on the cube before it is accepted, so a search slip can never
//     store a non-solution.
//   * All search budgets are NODE COUNTS, never wall-clock time, so two runs
//     write byte-identical output. No Date, no Math.random, no env variation
//     in the search. (SOLVER_DEBUG only adds stderr logging.)
//
// NOTE on axes: an earlier version also tried the other two G1 axes by
// rotating the cube. That is unsound here: a whole-cube rotation moves the
// centres, so the rotated cube (read against fixed centres) has corner
// parity != edge parity and no face-turn sequence can solve it — the
// phase-2 search correctly finds nothing, and any "solution" it reported
// was spurious. This version solves the one true axis only.
//
// Move definitions: the six cubejs BASIC face turns from the kit's
// generator/subject/cube.mjs header (corners URF UFL ULB UBR DFR DLF DBL DRB,
// edges UR UF UL UB DR DF DL DB FR FL BL BR). Everything else is derived
// from them at start-up: the 18 move cubes, every coordinate move table and
// every pruning table.
//
// Input:  /input/<id>/cube.txt (54-letter facelet string, Kociemba order)
// Output: /output/<id>/solution.txt (space-separated moves, half-turn metric)
// Env overrides: MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DEBUG = process.env.SOLVER_DEBUG === '1';
function dbg(...a: unknown[]): void { if (DEBUG) console.error(...a); }

// ---------------------------------------------------------------------------
// Move definitions (cubejs BASIC turns, from the kit's cube.mjs header)
// ---------------------------------------------------------------------------
const MOVE_NAMES = ['U', "U2", "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

type CubeT = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

// Compose two cubie moves: apply a first, then b.
function composeMove(a: CubeT, b: CubeT): CubeT {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const MC: CubeT[] = [];
for (let f = 0; f < 6; f++) {
  const base: CubeT = { cp: BASIC_CP[f].slice(), co: BASIC_CO[f].slice(), ep: BASIC_EP[f].slice(), eo: BASIC_EO[f].slice() };
  let cur = base;
  for (let p = 0; p < 3; p++) {
    MC[f * 3 + p] = cur;
    cur = composeMove(cur, base);
  }
}

// ---------------------------------------------------------------------------
// Small combinatorics helpers
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK[n] = [];
  for (let k = 0; k <= 4; k++) {
    if (k === 0) CNK[n][k] = 1;
    else if (k > n) CNK[n][k] = 0;
    else CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

// Permutation <-> Lehmer index (n <= 8).
function permIdx(p: number[], n: number): number {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permOf(idx: number, n: number, out: number[]): void {
  const rem: number[] = [];
  for (let i = 0; i < n; i++) rem.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    out[i] = rem[c];
    rem.splice(c, 1);
  }
}

// Corner twist: base-3 of co[0..6]; co[7] is forced by the sum mod 3.
function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function coOf(t: number, out: number[]): void {
  let s = 0;
  for (let i = 6; i >= 0; i--) {
    out[i] = t % 3;
    s += out[i];
    t = (t / 3) | 0;
  }
  out[7] = (3 - (s % 3)) % 3;
}
// Edge flip: base-2 of eo[0..10]; eo[11] is forced by the parity.
function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function eoOf(f: number, out: number[]): void {
  let s = 0;
  for (let i = 10; i >= 0; i--) {
    out[i] = f & 1;
    s += out[i];
    f >>= 1;
  }
  out[11] = s & 1;
}
// Slice coordinate: the 4 UD-slice edges (FR FL BL BR, edges 8..11) among the
// 12 positions. Ranked in the combinatorial number system so the solved
// state (slice edges at positions 8,9,10,11) is index 0.
function sliceIdxOfMask(mask: number): number {
  const p: number[] = [];
  for (let i = 0; i < 12; i++) if ((mask >> i) & 1) p.push(i);
  let idx = 0;
  for (let k = 0; k < 4; k++) idx += CNK[11 - p[3 - k]][k + 1];
  return idx;
}
function maskOfSlice(idx: number): number {
  const q = [0, 0, 0, 0];
  let rem = idx;
  for (let k = 3; k >= 0; k--) {
    let qq = k;
    while (CNK[qq + 1][k + 1] <= rem) qq++;
    q[k] = qq;
    rem -= CNK[qq][k + 1];
  }
  let mask = 0;
  for (let i = 0; i < 4; i++) mask |= 1 << (11 - q[3 - i]);
  return mask;
}

// ---------------------------------------------------------------------------
// Coordinate move tables (built once at start-up from the 18 move cubes)
// ---------------------------------------------------------------------------
const TW = new Int32Array(2187 * 18); // twist move table
const FL = new Int32Array(2048 * 18); // flip move table
const SL = new Int32Array(495 * 18); // slice move table
// Phase-2 move tables (10 moves: U U2 U' D D2 D' R2 L2 F2 B2).
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const CPM = new Int32Array(40320 * 10); // corner-perm move table
const EPM = new Int32Array(40320 * 10); // UD-edge-perm move table
const SPM = new Int32Array(24 * 10); // slice-perm move table

function buildMoveTables(): void {
  const co = new Array<number>(8);
  const nco = new Array<number>(8);
  for (let t = 0; t < 2187; t++) {
    coOf(t, co);
    for (let m = 0; m < 18; m++) {
      const mv = MC[m];
      for (let to = 0; to < 8; to++) nco[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
      TW[t * 18 + m] = twistOf(nco);
    }
  }
  const eo = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let f = 0; f < 2048; f++) {
    eoOf(f, eo);
    for (let m = 0; m < 18; m++) {
      const mv = MC[m];
      for (let to = 0; to < 12; to++) neo[to] = (eo[mv.ep[to]] + mv.eo[to]) % 2;
      FL[f * 18 + m] = flipOf(neo);
    }
  }
  for (let s = 0; s < 495; s++) {
    const mask = maskOfSlice(s);
    for (let m = 0; m < 18; m++) {
      const mv = MC[m];
      let nm = 0;
      for (let to = 0; to < 12; to++) if ((mask >> mv.ep[to]) & 1) nm |= 1 << to;
      SL[s * 18 + m] = sliceIdxOfMask(nm);
    }
  }
  const cp = new Array<number>(8);
  const ncp = new Array<number>(8);
  for (let c = 0; c < 40320; c++) {
    permOf(c, 8, cp);
    for (let slot = 0; slot < 10; slot++) {
      const mv = MC[P2[slot]];
      for (let to = 0; to < 8; to++) ncp[to] = cp[mv.cp[to]];
      CPM[c * 10 + slot] = permIdx(ncp, 8);
    }
  }
  const ep = new Array<number>(8);
  const nep = new Array<number>(8);
  for (let e = 0; e < 40320; e++) {
    permOf(e, 8, ep);
    for (let slot = 0; slot < 10; slot++) {
      const mv = MC[P2[slot]];
      for (let to = 0; to < 8; to++) nep[to] = ep[mv.ep[to]];
      EPM[e * 10 + slot] = permIdx(nep, 8);
    }
  }
  const sp = new Array<number>(4);
  const nsp = new Array<number>(4);
  for (let s = 0; s < 24; s++) {
    permOf(s, 4, sp);
    for (let slot = 0; slot < 10; slot++) {
      const mv = MC[P2[slot]];
      for (let to = 0; to < 4; to++) nsp[to] = sp[mv.ep[8 + to] - 8];
      SPM[s * 10 + slot] = permIdx(nsp, 4);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: BFS over a product of two coordinates.
// state = a * nB + b; next = MA[a*nMoves+m] * nB + MB[b*nMoves+m].
// ---------------------------------------------------------------------------
function bfsProduct(nA: number, nB: number, nMoves: number, MA: Int32Array, MB: Int32Array): Int8Array {
  const n = nA * nB;
  const dist = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = dist[idx];
    const a = (idx / nB) | 0;
    const b = idx - a * nB;
    const aBase = a * nMoves;
    const bBase = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const j = MA[aBase + m] * nB + MB[bBase + m];
      if (dist[j] < 0) {
        dist[j] = d + 1;
        queue[tail++] = j;
      }
    }
  }
  return dist;
}

let TS: Int8Array; // twist x slice
let FS: Int8Array; // flip x slice
let CS: Int8Array; // corner-perm x slice-perm
let ES: Int8Array; // UD-edge-perm x slice-perm

function buildPruningTables(): void {
  TS = bfsProduct(2187, 495, 18, TW, SL);
  FS = bfsProduct(2048, 495, 18, FL, SL);
  CS = bfsProduct(40320, 24, 10, CPM, SPM);
  ES = bfsProduct(40320, 24, 10, EPM, SPM);
  if (DEBUG) {
    const stats = (a: Int8Array): string => {
      let mx = -1;
      let neg = 0;
      for (let i = 0; i < a.length; i++) { if (a[i] > mx) mx = a[i]; if (a[i] < 0) neg++; }
      return `max=${mx} unreachable=${neg}`;
    };
    dbg(`prune tables: TS ${stats(TS)} | FS ${stats(FS)} | CS ${stats(CS)} | ES ${stats(ES)}`);
  }
}

// ---------------------------------------------------------------------------
// Facelet parsing (Kociemba order U,R,F,D,L,B; no centre check so a rotated
// cube, whose centres sit on other faces, still parses).
// ---------------------------------------------------------------------------
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseFacelets(s: string): CubeT {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    const c0 = s[fl[ori]];
    const c1 = s[fl[(ori + 1) % 3]];
    const c2 = s[fl[(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (CORNER_COLOR[k][0] === c0 && CORNER_COLOR[k][1] === c1 && CORNER_COLOR[k][2] === c2) { j = k; break; }
    }
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]];
    const b = s[fl[1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) {
      if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; o = 0; break; }
      if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; o = 1; break; }
    }
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function cloneCube(c: CubeT): CubeT {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

function applyMoveInPlace(c: CubeT, m: number): void {
  const mv = MC[m];
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = c.cp[mv.cp[to]];
    co[to] = (c.co[mv.cp[to]] + mv.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = c.ep[mv.ep[to]];
    eo[to] = (c.eo[mv.ep[to]] + mv.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

function phase1Coords(c: CubeT): [number, number, number] {
  let mask = 0;
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) mask |= 1 << i;
  return [twistOf(c.co), flipOf(c.eo), sliceIdxOfMask(mask)];
}

function phase2Coords(c: CubeT): [number, number, number] {
  const ep8 = new Array<number>(8);
  const sp = new Array<number>(4);
  for (let i = 0; i < 8; i++) ep8[i] = c.ep[i];
  for (let i = 0; i < 4; i++) sp[i] = c.ep[8 + i] - 8;
  return [permIdx(c.cp, 8), permIdx(ep8, 8), permIdx(sp, 4)];
}

// ---------------------------------------------------------------------------
// Search. Budgets are node counts only — deterministic.
// ---------------------------------------------------------------------------
const BUDGET = { tag: 'budget' };
let nodes = 0;
let nodeLimit = 0;
// Per-phase-2-call node cap: a single bad G1 cube must not eat the budget.
let p2Limit = 0;
let p2Aborted = false;
let p2Calls = 0;
let p2Aborts = 0;

const path = new Int32Array(32); // current phase-1 path
const path2 = new Int32Array(32); // current phase-2 path
const cand = new Int32Array(32 * 18); // candidate scratch, phase 1
const cand2 = new Int32Array(32 * 10); // candidate scratch, phase 2

function h1(t: number, f: number, s: number): number {
  const a = TS[t * 495 + s];
  const b = FS[f * 495 + s];
  return a > b ? a : b;
}
function h2(cp: number, ep: number, sp: number): number {
  const a = CS[cp * 24 + sp];
  const b = ES[ep * 24 + sp];
  return a > b ? a : b;
}

// Depth-limited DFS over phase-1 coordinates. Calls onSol() when a solution
// of exactly maxDepth is reached; if onSol returns false, enumeration stops
// and dfsP1 returns false. Returns true when the whole tree was walked.
function dfsP1(t: number, f: number, s: number, depth: number, maxDepth: number, prevFace: number, onSol: () => boolean): boolean {
  if (++nodes > nodeLimit) throw BUDGET;
  if (depth === maxDepth) {
    if (t === 0 && f === 0 && s === 0) return onSol();
    return true;
  }
  if (depth + h1(t, f, s) > maxDepth) return true;
  const base = depth * 18;
  let nc = 0;
  for (let m = 0; m < 18; m++) {
    if (((m / 3) | 0) === prevFace) continue;
    const t2 = TW[t * 18 + m];
    const f2 = FL[f * 18 + m];
    const s2 = SL[s * 18 + m];
    const hh = h1(t2, f2, s2);
    if (depth + 1 + hh > maxDepth) continue;
    cand[base + nc++] = hh * 32 + m;
  }
  for (let i = 1; i < nc; i++) {
    const v = cand[base + i];
    let j = i - 1;
    while (j >= 0 && cand[base + j] > v) { cand[base + j + 1] = cand[base + j]; j--; }
    cand[base + j + 1] = v;
  }
  for (let i = 0; i < nc; i++) {
    const m = cand[base + i] & 31;
    path[depth] = m;
    if (!dfsP1(TW[t * 18 + m], FL[f * 18 + m], SL[s * 18 + m], depth + 1, maxDepth, (m / 3) | 0, onSol)) return false;
  }
  return true;
}

// Phase-2 DFS: minimal solution up to maxDepth, or null. Aborts (returns
// null) when the per-call node cap is hit, so one hard G1 cube cannot eat
// the whole budget; the caller then tries the next phase-1 solution.
function dfsP2(cp: number, ep: number, sp: number, depth: number, maxDepth: number, prevFace: number): boolean {
  if (++nodes > nodeLimit) throw BUDGET;
  if (nodes > p2Limit) { p2Aborted = true; return false; }
  if (cp === 0 && ep === 0 && sp === 0) return true;
  if (depth === maxDepth) return false;
  if (depth + h2(cp, ep, sp) > maxDepth) return false;
  const base = depth * 10;
  let nc = 0;
  for (let slot = 0; slot < 10; slot++) {
    const m = P2[slot];
    if (((m / 3) | 0) === prevFace) continue;
    const cp2 = CPM[cp * 10 + slot];
    const ep2 = EPM[ep * 10 + slot];
    const sp2 = SPM[sp * 10 + slot];
    const hh = h2(cp2, ep2, sp2);
    if (depth + 1 + hh > maxDepth) continue;
    cand2[base + nc++] = hh * 32 + slot;
  }
  for (let i = 1; i < nc; i++) {
    const v = cand2[base + i];
    let j = i - 1;
    while (j >= 0 && cand2[base + j] > v) { cand2[base + j + 1] = cand2[base + j]; j--; }
    cand2[base + j + 1] = v;
  }
  for (let i = 0; i < nc; i++) {
    const slot = cand2[base + i] & 31;
    path2[depth] = P2[slot];
    if (dfsP2(CPM[cp * 10 + slot], EPM[ep * 10 + slot], SPM[sp * 10 + slot], depth + 1, maxDepth, (P2[slot] / 3) | 0)) return true;
  }
  return false;
}

function solveP2(cp: number, ep: number, sp: number, maxDepth: number): number[] | null {
  p2Calls++;
  // Cheap when no solution exists yet (find a first solution fast), roomier
  // once a bound exists (the depth cap already bounds the search then).
  p2Limit = nodes + (bestLenGlobal === Infinity ? 8000 : 40000);
  p2Aborted = false;
  const lo = h2(cp, ep, sp);
  for (let d = lo; d <= maxDepth; d++) {
    if (dfsP2(cp, ep, sp, 0, d, -1)) {
      const out: number[] = [];
      for (let i = 0; i < d; i++) out.push(path2[i]);
      return out;
    }
    if (p2Aborted) { p2Aborts++; return null; }
  }
  return null;
}

// Best length found so far for the current cube (mirrored for solveP2's cap).
let bestLenGlobal = Infinity;

// ---------------------------------------------------------------------------
// Per-cube solve
// ---------------------------------------------------------------------------
const PER_CUBE_NODES = 8000000;
// Per-first-move enumeration caps (solutions per first move, per depth).
const ENUM_CAPS = [3200, 3200, 1600, 800, 400];

function solveCube(cube: CubeT): number[] {
  nodes = 0;
  p2Calls = 0;
  p2Aborts = 0;
  let bestLen = Infinity;
  let bestMoves: number[] | null = null;
  bestLenGlobal = Infinity;
  nodeLimit = nodes + PER_CUBE_NODES;

  // Replay a candidate on the original cube; only a real solution may win.
  const verify = (moves: number[]): boolean => {
    const c = cloneCube(cube);
    for (const m of moves) applyMoveInPlace(c, m);
    for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
    return true;
  };

  const consider = (d1: number, p1moves: number[]): void => {
    const g = cloneCube(cube);
    for (const m of p1moves) applyMoveInPlace(g, m);
    const [cp, ep, sp] = phase2Coords(g);
    if (d1 + h2(cp, ep, sp) >= bestLen) return;
    const sol2 = solveP2(cp, ep, sp, Math.min(bestLen - 1 - d1, 26 - d1));
    if (sol2 !== null && d1 + sol2.length < bestLen) {
      const cand = p1moves.concat(sol2);
      if (!verify(cand)) { dbg('VERIFY FAIL, rejecting a', cand.length, 'move candidate'); return; }
      bestLen = cand.length;
      bestLenGlobal = bestLen;
      bestMoves = cand;
      dbg(`improve: d1=${d1} d2=${sol2.length} total=${bestLen}`);
    }
  };

  const [t0, f0, s0] = phase1Coords(cube);
  // Minimal phase-1 depth by iterative deepening.
  let d1min = h1(t0, f0, s0);
  let found = false;
  while (!found) {
    try {
      dfsP1(t0, f0, s0, 0, d1min, -1, () => { found = true; return false; });
    } catch (e) {
      if (e !== BUDGET) throw e;
      break;
    }
    if (!found) d1min++;
    if (d1min > 16) break;
  }
  dbg(`h1 root=${d1min} (t=${t0} f=${f0} s=${s0})`);
  if (found) {
    // Enumerate phase-1 solutions at d1min .. d1min+4, spread across first
    // moves (a plain DFS clusters its first solutions under one prefix, so
    // cap each first-move subtree separately for a diverse set of G1 cubes).
    for (let extra = 0; extra < 5; extra++) {
      const d1 = d1min + extra;
      if (d1 > 16) break;
      if (bestLen <= 18) break;
      const cap = ENUM_CAPS[extra];
      try {
        for (let m0 = 0; m0 < 18; m0++) {
          if (nodes > nodeLimit) break;
          const t1 = TW[t0 * 18 + m0];
          const f1 = FL[f0 * 18 + m0];
          const s1 = SL[s0 * 18 + m0];
          if (1 + h1(t1, f1, s1) > d1) continue;
          let count = 0;
          path[0] = m0;
          dfsP1(t1, f1, s1, 1, d1, (m0 / 3) | 0, () => {
            if (count >= cap) return false;
            count++;
            const p1: number[] = [];
            for (let i = 0; i < d1; i++) p1.push(path[i]);
            consider(d1, p1);
            return true;
          });
        }
      } catch (e) {
        if (e !== BUDGET) throw e;
        break;
      }
      if (nodes > nodeLimit) break;
    }
  }

  // Safety net: if no solution at all (budget exhausted before any), spend a
  // large extra allowance with a one-solution cap.
  if (bestMoves === null) {
    nodeLimit = nodes + 5000000;
    let d1 = h1(t0, f0, s0);
    let done = false;
    try {
      while (!done && d1 <= 16) {
        dfsP1(t0, f0, s0, 0, d1, -1, () => {
          const p1: number[] = [];
          for (let i = 0; i < d1; i++) p1.push(path[i]);
          consider(d1, p1);
          done = true;
          return false;
        });
        d1++;
      }
    } catch (e) {
      if (e !== BUDGET) throw e;
    }
  }
  if (bestMoves === null) return [];
  dbg(`cube solved in ${bestLen} moves, nodes=${nodes} p2calls=${p2Calls} p2aborts=${p2Aborts}`);
  return bestMoves as number[];
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
function main(): void {
  buildMoveTables();
  buildPruningTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const cubePath = join(I, id, 'cube.txt');
    if (!existsSync(cubePath)) continue;
    const s = readFileSync(cubePath, 'utf8').trim();
    const cube = parseFacelets(s);
    const moves = solveCube(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

main();
