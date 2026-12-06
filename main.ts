// Rubik's Cube solver — a from-scratch Kociemba-style two-phase solver.
//
// Design (my own): cubie model (corner perm/orientation, edge perm/orientation)
// with the kit's 18 face-turn move definitions. Phase 1 reaches the G1 subgroup
// (all pieces oriented, UD-slice edges in the slice) via IDA* over three
// coordinates (corner orientation 2187, edge orientation 2048, slice position
// 11880) with pruning tables built at runtime by BFS. Phase 2 solves inside G1
// (U/D quarter turns + R/L/F/B half turns) via IDA* over corner permutation
// (40320), edge permutation of the 8 non-slice edges (40320) and slice
// permutation (24), again with runtime BFS pruning tables.
//
// Search is budgeted purely by NODE COUNT (never by wall clock, Date or
// Math.random), so two executions produce byte-identical output. For each
// cube we enumerate phase-1 solutions in increasing depth and run phase 2 on
// each, keeping the shortest complete solution found within the node budget.
//
// Usage: node main.ts  (reads /input, writes /output; override with
// MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR for local runs)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Move definitions (the kit's 6 face turns: cubie permutations + orientation
// changes, clockwise quarter turn as seen looking at the face).
// Corners: URF UFL ULB UBR DFR DLF DBL DRB (0..7).
// Edges:   UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// ---------------------------------------------------------------------------
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
const FACES = 'URFDLB';
// Move number m = face*3 + power (power 0 = quarter, 1 = half, 2 = counter).
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAME.push(FACES[f] + ['', '2', "'"][p]);
// G1 moves (phase 2): U/D quarter turns + R/L/F/B half turns.
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// The 18 move tables, built by composing the quarter-turn tables.
function composeMove(a, b) {
  // Apply a, then b: newCp[to] = a.cp[b.cp[to]] etc.
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = a.cp[b.cp[to]]; co[to] = (a.co[b.cp[to]] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = a.ep[b.ep[to]]; eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
const IDENTITY = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
const MOVES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) {
  let m = IDENTITY;
  for (let k = 0; k <= p; k++) m = composeMove(m, BASIC[f]);
  MOVES.push(m);
}

// Apply move-table m to a cubie state (cp, co, ep, eo arrays) in place.
function applyMoveTo(cp, co, ep, eo, m) {
  const ncp = new Array(8); const nco = new Array(8);
  const nep = new Array(12); const neo = new Array(12);
  for (let to = 0; to < 8; to++) { ncp[to] = cp[m.cp[to]]; nco[to] = (co[m.cp[to]] + m.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { nep[to] = ep[m.ep[to]]; neo[to] = (eo[m.ep[to]] + m.eo[to]) % 2; }
  for (let i = 0; i < 8; i++) { cp[i] = ncp[i]; co[i] = nco[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = nep[i]; eo[i] = neo[i]; }
}

// ---------------------------------------------------------------------------
// Facelet string -> cubie state (Kociemba order U,R,F,D,L,B; the kit's net).
// ---------------------------------------------------------------------------
const FACELET = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [FACELET('U', 9), FACELET('R', 1), FACELET('F', 3)], [FACELET('U', 7), FACELET('F', 1), FACELET('L', 3)],
  [FACELET('U', 1), FACELET('L', 1), FACELET('B', 3)], [FACELET('U', 3), FACELET('B', 1), FACELET('R', 3)],
  [FACELET('D', 3), FACELET('F', 9), FACELET('R', 7)], [FACELET('D', 1), FACELET('L', 9), FACELET('F', 7)],
  [FACELET('D', 7), FACELET('B', 9), FACELET('L', 7)], [FACELET('D', 9), FACELET('R', 9), FACELET('B', 7)],
];
const EDGE_FACELET = [
  [FACELET('U', 6), FACELET('R', 2)], [FACELET('U', 8), FACELET('F', 2)], [FACELET('U', 4), FACELET('L', 2)], [FACELET('U', 2), FACELET('B', 2)],
  [FACELET('D', 6), FACELET('R', 8)], [FACELET('D', 2), FACELET('F', 8)], [FACELET('D', 4), FACELET('L', 8)], [FACELET('D', 8), FACELET('B', 8)],
  [FACELET('F', 6), FACELET('R', 4)], [FACELET('F', 4), FACELET('L', 6)], [FACELET('B', 6), FACELET('L', 4)], [FACELET('B', 4), FACELET('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  const seenC = new Set(); const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]]; const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Cubie state -> facelet string (Kociemba order U,R,F,D,L,B).
function cubeToFacelets(cube) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + cube.co[i]) % 3]] = CORNER_COLOR[cube.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + cube.eo[i]) % 2]] = EDGE_COLOR[cube.ep[i]][n];
  return out.join('');
}

// ---------------------------------------------------------------------------
// Whole-cube rotations, for trying the other two G1 axes (FB and RL as the
// UD axis). A facelet's 3D position is derived from the kit's net; a rotation
// is a signed permutation matrix. Rotating the cube means permuting the
// stickers and renaming the colours so each face centre keeps its own letter.
// A move on face g in the rotated frame is a move on face R^-1(g) in the
// original frame, with the same power.
// ---------------------------------------------------------------------------
function faceletPos(face, r, c) {
  if (face === 0) return [c - 1, 1, r - 1];       // U
  if (face === 1) return [1, 1 - r, 1 - c];       // R
  if (face === 2) return [c - 1, 1 - r, 1];       // F
  if (face === 3) return [c - 1, -1, 1 - r];      // D
  if (face === 4) return [-1, 1 - r, c - 1];      // L
  return [1 - c, 1 - r, -1];                      // B
}
const ROT_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const ROT_POS = []; const ROT_NOR = [];
for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
  ROT_POS.push(faceletPos(f, r, c)); ROT_NOR.push(ROT_NORMALS[f]);
}
function rotMatVec(M, v) {
  return [M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2], M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2], M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2]];
}
function rotFindFacelet(p, n) {
  for (let i = 0; i < 54; i++) {
    if (ROT_POS[i][0] === p[0] && ROT_POS[i][1] === p[1] && ROT_POS[i][2] === p[2] &&
      ROT_NOR[i][0] === n[0] && ROT_NOR[i][1] === n[1] && ROT_NOR[i][2] === n[2]) return i;
  }
  return -1;
}
// For a rotation matrix M: pi (sticker permutation) and invFace (move mapping:
// a move on new face g is a move on original face invFace[g]).
function rotBuild(M) {
  const pi = new Array(54);
  for (let i = 0; i < 54; i++) pi[i] = rotFindFacelet(rotMatVec(M, ROT_POS[i]), rotMatVec(M, ROT_NOR[i]));
  const R = new Array(6);
  for (let f = 0; f < 6; f++) {
    const n = rotMatVec(M, ROT_NORMALS[f]);
    R[f] = ROT_NORMALS.findIndex((nn) => nn[0] === n[0] && nn[1] === n[1] && nn[2] === n[2]);
  }
  const invFace = new Array(6);
  for (let f = 0; f < 6; f++) invFace[R[f]] = f;
  return { pi, R, invFace };
}
// FB axis -> UD axis: (x,y,z) -> (x,-z,y); RL axis -> UD axis: (x,y,z) -> (-y,x,z).
const ROTATIONS = [rotBuild([[1, 0, 0], [0, 0, -1], [0, 1, 0]]), rotBuild([[0, -1, 0], [1, 0, 0], [0, 0, 1]])];
function rotateCubeString(s, rot) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[rot.pi[i]] = FACES[rot.R[FACES.indexOf(s[i])]];
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinates: factorial number system + combinatorial number system.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function binom(n, k) {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
// Permutation (array of distinct 0..n-1) <-> Lehmer coordinate.
function permToCoord(p) {
  const n = p.length; let c = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) s++;
    c += s * FACT[n - 1 - i];
  }
  return c;
}
function coordToPerm(c, n) {
  const avail = []; for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (c / f) | 0; c %= f;
    p[i] = avail.splice(d, 1)[0];
  }
  return p;
}
function encodeCo(co) { let c = 0; for (let i = 0; i < 7; i++) c += co[i] * (3 ** i); return c; }
function decodeCo(c) {
  const co = new Array(8); let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = c % 3; c = (c / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function encodeEo(eo) { let c = 0; for (let i = 0; i < 11; i++) c += eo[i] * (2 ** i); return c; }
function decodeEo(c) {
  const eo = new Array(12); let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = c % 2; c = (c / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
// Slice coordinate: comb part (which 4 of 12 positions hold slice edges 8..11)
// times 24 plus the permutation of the slice edges at those positions.
function encodeSlice(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  const comb = binom(pos[3], 4) + binom(pos[2], 3) + binom(pos[1], 2) + binom(pos[0], 1);
  const seq = pos.map((p) => ep[p] - 8);
  return comb * 24 + permToCoord(seq);
}
function decodeSlice(s) {
  const perm = coordToPerm(s % 24, 4);
  let comb = (s / 24) | 0;
  const pos = new Array(4);
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (binom(p + 1, k + 1) <= comb) p++;
    pos[k] = p; comb -= binom(p, k + 1);
  }
  const ep = new Array(12);
  const nonSlicePos = [];
  for (let i = 0; i < 12; i++) if (pos.indexOf(i) < 0) nonSlicePos.push(i);
  for (let k = 0; k < 8; k++) ep[nonSlicePos[k]] = k;
  for (let k = 0; k < 4; k++) ep[pos[k]] = 8 + perm[k];
  return ep;
}
const SLICE_SOLVED = 494 * 24; // slice edges occupy positions 8..11

// Slice-combination coordinate (0..494): which 4 of the 12 edge positions hold
// slice edges. Combined with an orientation coordinate it gives a strictly
// stronger phase-1 lower bound than either coordinate alone.
function combToPositions(comb) {
  const pos = new Array(4);
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (binom(p + 1, k + 1) <= comb) p++;
    pos[k] = p; comb -= binom(p, k + 1);
  }
  return pos;
}
function positionsToComb(pos) {
  return binom(pos[3], 4) + binom(pos[2], 3) + binom(pos[1], 2) + binom(pos[0], 1);
}
function encodeCp(cp) { return permToCoord(cp); }
function encodeEp8(ep) { return permToCoord(ep.slice(0, 8)); }
function encodeSlicePerm(ep) { return permToCoord(ep.slice(8, 12).map((v) => v - 8)); }

// ---------------------------------------------------------------------------
// Move tables for the coordinates, built by applying moves to representatives.
// ---------------------------------------------------------------------------
function buildMoveTables() {
  const twist = []; const flip = []; const slice = [];
  const cpM = []; const epM = []; const spM = [];
  for (let m = 0; m < 18; m++) {
    const mv = MOVES[m];
    const tw = new Int16Array(2187); const fl = new Int16Array(2048); const sl = new Int16Array(11880);
    for (let c = 0; c < 2187; c++) {
      const co = decodeCo(c);
      const cp = [0, 1, 2, 3, 4, 5, 6, 7]; const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; const eo = new Array(12).fill(0);
      applyMoveTo(cp, co, ep, eo, mv);
      tw[c] = encodeCo(co);
    }
    for (let e = 0; e < 2048; e++) {
      const eo = decodeEo(e);
      const cp = [0, 1, 2, 3, 4, 5, 6, 7]; const co = new Array(8).fill(0); const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      applyMoveTo(cp, co, ep, eo, mv);
      fl[e] = encodeEo(eo);
    }
    for (let s = 0; s < 11880; s++) {
      const ep = decodeSlice(s);
      const cp = [0, 1, 2, 3, 4, 5, 6, 7]; const co = new Array(8).fill(0); const eo = new Array(12).fill(0);
      applyMoveTo(cp, co, ep, eo, mv);
      sl[s] = encodeSlice(ep);
    }
    twist.push(tw); flip.push(fl); slice.push(sl);
    if (G1_MOVES.includes(m)) {
      const cpm = new Int32Array(40320); const epm = new Int32Array(40320); const spm = new Int16Array(24);
      for (let c = 0; c < 40320; c++) {
        const cp = coordToPerm(c, 8);
        const co = new Array(8).fill(0); const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; const eo = new Array(12).fill(0);
        applyMoveTo(cp, co, ep, eo, mv);
        cpm[c] = encodeCp(cp);
      }
      for (let e = 0; e < 40320; e++) {
        const p8 = coordToPerm(e, 8);
        const ep = p8.concat([8, 9, 10, 11]);
        const cp = [0, 1, 2, 3, 4, 5, 6, 7]; const co = new Array(8).fill(0); const eo = new Array(12).fill(0);
        applyMoveTo(cp, co, ep, eo, mv);
        epm[e] = encodeEp8(ep);
      }
      for (let s = 0; s < 24; s++) {
        const sp = coordToPerm(s, 4);
        const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(sp.map((v) => v + 8));
        const cp = [0, 1, 2, 3, 4, 5, 6, 7]; const co = new Array(8).fill(0); const eo = new Array(12).fill(0);
        applyMoveTo(cp, co, ep, eo, mv);
        spm[s] = encodeSlicePerm(ep);
      }
      cpM.push(cpm); epM.push(epm); spM.push(spm);
    } else { cpM.push(null); epM.push(null); spM.push(null); }
  }
  return { twist, flip, slice, cpM, epM, spM };
}

// BFS pruning table: dist from `start` under the given move tables.
function buildPrune(size, moveTables, moves, start = 0) {
  const dist = new Int8Array(size).fill(-1);
  dist[start] = 0;
  const queue = [start];
  let head = 0;
  while (head < queue.length) {
    const c = queue[head++];
    const d = dist[c];
    for (const m of moves) {
      const n = moveTables[m][c];
      if (dist[n] < 0) { dist[n] = d + 1; queue.push(n); }
    }
  }
  return dist;
}

const T = buildMoveTables();
const ALL_MOVES = [...Array(18).keys()];
const twistP = buildPrune(2187, T.twist, ALL_MOVES);
const flipP = buildPrune(2048, T.flip, ALL_MOVES);
const sliceP = buildPrune(11880, T.slice, ALL_MOVES, SLICE_SOLVED);
const cpP = buildPrune(40320, T.cpM, G1_MOVES);
const epP = buildPrune(40320, T.epM, G1_MOVES);
const spP = buildPrune(24, T.spM, G1_MOVES);

// Combined phase-1 pruning tables: (corner orientation, slice combination)
// 2187*495 states and (edge orientation, slice combination) 2048*495 states.
// The slice-combination move table is built from representatives (identity
// slice-edge permutation); the new combination depends only on positions.
const sliceCombMove = [];
for (let m = 0; m < 18; m++) {
  const tab = new Int16Array(495);
  for (let comb = 0; comb < 495; comb++) {
    const pos = combToPositions(comb);
    const ep = new Array(12);
    const nonSlicePos = [];
    for (let i = 0; i < 12; i++) if (pos.indexOf(i) < 0) nonSlicePos.push(i);
    for (let k = 0; k < 8; k++) ep[nonSlicePos[k]] = k;
    for (let k = 0; k < 4; k++) ep[pos[k]] = 8 + k;
    const cp = [0, 1, 2, 3, 4, 5, 6, 7]; const co = new Array(8).fill(0); const eo = new Array(12).fill(0);
    applyMoveTo(cp, co, ep, eo, MOVES[m]);
    const npos = [];
    for (let i = 0; i < 12; i++) if (ep[i] >= 8) npos.push(i);
    tab[comb] = positionsToComb(npos);
  }
  sliceCombMove.push(tab);
}
function buildCombinedPrune(nOri, oriMove, start) {
  // States: ori*495 + comb. BFS from the solved state (ori 0, comb 494).
  const size = nOri * 495;
  const dist = new Int8Array(size).fill(-1);
  dist[start] = 0;
  const queue = new Int32Array(size);
  queue[0] = start;
  let head = 0; let tail = 1;
  while (head < tail) {
    const c = queue[head++];
    const d = dist[c];
    const ori = (c / 495) | 0; const comb = c % 495;
    for (let m = 0; m < 18; m++) {
      const nc = oriMove[m][ori] * 495 + sliceCombMove[m][comb];
      if (dist[nc] < 0) { dist[nc] = d + 1; queue[tail++] = nc; }
    }
  }
  return dist;
}
const twistCombP = buildCombinedPrune(2187, T.twist, 494);
const flipCombP = buildCombinedPrune(2048, T.flip, 494);

// Combined phase-2 pruning tables: (corner permutation, slice permutation)
// 40320*24 states and (edge permutation, slice permutation) 40320*24 states,
// BFS under the 10 G1 moves from the solved state (coord 0).
function buildCombinedPrune2(nPerm, permMove) {
  const size = nPerm * 24;
  const dist = new Int8Array(size).fill(-1);
  dist[0] = 0;
  const queue = new Int32Array(size);
  queue[0] = 0;
  let head = 0; let tail = 1;
  while (head < tail) {
    const c = queue[head++];
    const d = dist[c];
    const perm = (c / 24) | 0; const sp = c % 24;
    for (const m of G1_MOVES) {
      const nc = permMove[m][perm] * 24 + T.spM[m][sp];
      if (dist[nc] < 0) { dist[nc] = d + 1; queue[tail++] = nc; }
    }
  }
  return dist;
}
const cpSpP = buildCombinedPrune2(40320, T.cpM);
const epSpP = buildCombinedPrune2(40320, T.epM);

// ---------------------------------------------------------------------------
// Search. All budgets are node counts, so runs are deterministic.
// Move ordering: at each node, children are tried in ascending resulting
// heuristic (ties: lower move index). Ordering state lives in preallocated
// per-depth scratch arrays, so the search allocates nothing while running.
// ---------------------------------------------------------------------------
const OPPOSITE = [3, 4, 5, 0, 1, 2]; // opposite face of face f
let nodes = 0;
let nodeLimit = 0;
const ABORT = 2;
const MAXD = 24;
// Per-depth scratch: candidate move, child heuristic, child coords.
const scrM = []; const scrH = []; const scrA = []; const scrB = []; const scrC = [];
for (let d = 0; d <= MAXD; d++) {
  scrM.push(new Int8Array(18)); scrH.push(new Int8Array(18));
  scrA.push(new Int32Array(18)); scrB.push(new Int32Array(18)); scrC.push(new Int32Array(18));
}

function p1Heuristic(co, eo, sl) {
  const a = twistP[co]; const b = flipP[eo]; const c = sliceP[sl];
  const comb = (sl / 24) | 0;
  const d = twistCombP[co * 495 + comb];
  const e = flipCombP[eo * 495 + comb];
  let h = a > b ? a : b;
  if (c > h) h = c;
  if (d > h) h = d;
  if (e > h) h = e;
  return h;
}

// Phase-1 DFS enumerating G1 solutions at depth <= maxDepth.
// Sols collects move arrays; stops early when maxSols reached or nodeLimit hit.
function p1dfs(co, eo, sl, depth, maxDepth, lastFace, path, sols, maxSols) {
  nodes++;
  if (nodes > nodeLimit) return false;
  const h = p1Heuristic(co, eo, sl);
  if (h === 0) { sols.push(path.slice()); return sols.length < maxSols; }
  if (depth + h > maxDepth || depth === maxDepth) return true;
  const mArr = scrM[depth]; const hArr = scrH[depth];
  const aArr = scrA[depth]; const bArr = scrB[depth]; const cArr = scrC[depth];
  let n = 0;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace >= 0 && OPPOSITE[f] === lastFace && f < lastFace) continue;
    const nco = T.twist[m][co]; const neo = T.flip[m][eo]; const nsl = T.slice[m][sl];
    mArr[n] = m; hArr[n] = p1Heuristic(nco, neo, nsl);
    aArr[n] = nco; bArr[n] = neo; cArr[n] = nsl; n++;
  }
  // Insertion sort by (h, m) — n <= 18.
  for (let i = 1; i < n; i++) {
    const hm = hArr[i]; const mm = mArr[i]; const am = aArr[i]; const bm = bArr[i]; const cm = cArr[i];
    let j = i - 1;
    while (j >= 0 && (hArr[j] > hm || (hArr[j] === hm && mArr[j] > mm))) {
      hArr[j + 1] = hArr[j]; mArr[j + 1] = mArr[j]; aArr[j + 1] = aArr[j]; bArr[j + 1] = bArr[j]; cArr[j + 1] = cArr[j]; j--;
    }
    hArr[j + 1] = hm; mArr[j + 1] = mm; aArr[j + 1] = am; bArr[j + 1] = bm; cArr[j + 1] = cm;
  }
  for (let i = 0; i < n; i++) {
    path.push(mArr[i]);
    const ok = p1dfs(aArr[i], bArr[i], cArr[i], depth + 1, maxDepth, (mArr[i] / 3) | 0, path, sols, maxSols);
    path.pop();
    if (!ok) return false;
  }
  return true;
}

function p2Heuristic(cp, ep, sp) {
  const a = cpP[cp]; const b = epP[ep]; const c = spP[sp];
  const d = cpSpP[cp * 24 + sp]; const e = epSpP[ep * 24 + sp];
  let h = a > b ? a : b;
  if (c > h) h = c;
  if (d > h) h = d;
  if (e > h) h = e;
  return h;
}

// Phase-2 IDA*: returns a move array solving the G1 state, or null.
function p2dfs(cp, ep, sp, depth, maxDepth, lastFace, path) {
  nodes++;
  if (nodes > nodeLimit) return ABORT;
  const h = p2Heuristic(cp, ep, sp);
  if (h === 0) return path.slice();
  if (depth + h > maxDepth || depth === maxDepth) return null;
  const mArr = scrM[depth]; const hArr = scrH[depth];
  const aArr = scrA[depth]; const bArr = scrB[depth]; const cArr = scrC[depth];
  let n = 0;
  for (const m of G1_MOVES) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace >= 0 && OPPOSITE[f] === lastFace && f < lastFace) continue;
    const ncp = T.cpM[m][cp]; const nep = T.epM[m][ep]; const nsp = T.spM[m][sp];
    mArr[n] = m; hArr[n] = p2Heuristic(ncp, nep, nsp);
    aArr[n] = ncp; bArr[n] = nep; cArr[n] = nsp; n++;
  }
  for (let i = 1; i < n; i++) {
    const hm = hArr[i]; const mm = mArr[i]; const am = aArr[i]; const bm = bArr[i]; const cm = cArr[i];
    let j = i - 1;
    while (j >= 0 && (hArr[j] > hm || (hArr[j] === hm && mArr[j] > mm))) {
      hArr[j + 1] = hArr[j]; mArr[j + 1] = mArr[j]; aArr[j + 1] = aArr[j]; bArr[j + 1] = bArr[j]; cArr[j + 1] = cArr[j]; j--;
    }
    hArr[j + 1] = hm; mArr[j + 1] = mm; aArr[j + 1] = am; bArr[j + 1] = bm; cArr[j + 1] = cm;
  }
  for (let i = 0; i < n; i++) {
    path.push(mArr[i]);
    const r = p2dfs(aArr[i], bArr[i], cArr[i], depth + 1, maxDepth, (mArr[i] / 3) | 0, path);
    path.pop();
    if (r !== null) return r;
  }
  return null;
}
function phase2(cp, ep, sp, maxDepth, cap) {
  const h0 = p2Heuristic(cp, ep, sp);
  if (h0 > maxDepth) return null;
  const savedLimit = nodeLimit;
  nodeLimit = nodes + cap;
  let result = null;
  for (let lim = h0; lim <= maxDepth; lim++) {
    const r = p2dfs(cp, ep, sp, 0, lim, -1, []);
    if (r === ABORT || r !== null) { result = r === ABORT ? null : r; break; }
    if (nodes > nodeLimit) break;
  }
  nodeLimit = savedLimit;
  return result;
}

// Apply a move list to a cubie state (copy), returning the new state.
function applyMoves(cube, moves) {
  const cp = cube.cp.slice(); const co = cube.co.slice();
  const ep = cube.ep.slice(); const eo = cube.eo.slice();
  for (const m of moves) applyMoveTo(cp, co, ep, eo, MOVES[m]);
  return { cp, co, ep, eo };
}

// Node budget per cube, shared across the three axes. Tuned so 10 cubes fit
// well inside the 60 s wall.
const NODES_PER_CUBE = 26000000;

// Solve one orientation of a cube within a node allowance. Returns the best
// move list found, or null. `bestLen` is the length to beat (0 = none).
// The shared counters `nodes` / `nodeLimit` are updated so later axes see
// what is left; this call may use at most `allowance` more nodes.
function solveOriented(cube, maxSols, levelCap, bestLen, allowance) {
  const callStart = nodes;
  const callLimit = Math.min(nodeLimit, callStart + allowance);
  const co0 = encodeCo(cube.co); const eo0 = encodeEo(cube.eo); const sl0 = encodeSlice(cube.ep);
  if (co0 === 0 && eo0 === 0 && sl0 === SLICE_SOLVED &&
    encodeCp(cube.cp) === 0 && encodeEp8(cube.ep) === 0 && encodeSlicePerm(cube.ep) === 0) return [];
  const h1 = p1Heuristic(co0, eo0, sl0);
  const candidates = [];
  const seen = new Set();
  for (let d1 = h1; d1 <= 12; d1++) {
    if (nodes > callStart + allowance * 0.6) break;
    const sols = [];
    const levelLimit = nodes + levelCap;
    const savedLimit = nodeLimit;
    nodeLimit = Math.min(callLimit, levelLimit);
    p1dfs(co0, eo0, sl0, 0, d1, -1, [], sols, maxSols);
    nodeLimit = savedLimit;
    for (const s1 of sols) {
      const key = s1.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      const g1 = applyMoves(cube, s1);
      const cp = encodeCp(g1.cp); const ep = encodeEp8(g1.ep); const sp = encodeSlicePerm(g1.ep);
      const h2 = p2Heuristic(cp, ep, sp);
      candidates.push({ s1, d1: s1.length, cp, ep, sp, h2 });
    }
  }
  candidates.sort((a, b) => (a.d1 + a.h2) - (b.d1 + b.h2) || a.d1 - b.d1);
  let best = null;
  const savedLimit = nodeLimit;
  nodeLimit = callLimit;
  for (const cand of candidates) {
    if (nodes >= callLimit) break;
    const lim2 = best !== null ? best.length - cand.d1 - 1 : (bestLen > 0 ? bestLen - cand.d1 - 1 : 14);
    if (cand.h2 > lim2) continue;
    const cap2 = best !== null ? 800000 : 2000000;
    const s2 = phase2(cand.cp, cand.ep, cand.sp, lim2, cap2);
    if (s2 !== null) {
      const total = cand.s1.concat(s2);
      if (best === null || total.length < best.length) best = total;
    }
  }
  nodeLimit = savedLimit;
  return best;
}

function solveCube(cube) {
  nodes = 0;
  nodeLimit = NODES_PER_CUBE;
  let best = solveOriented(cube, 150, 2500000, 0, 12000000);
  // Try the other two G1 axes on the rotated cube; map the moves back.
  const facelets = cubeToFacelets(cube);
  for (const rot of ROTATIONS) {
    if (nodes >= nodeLimit) break;
    const rcube = cubeFromFacelets(rotateCubeString(facelets, rot));
    if (rcube === null) continue;
    const rsol = solveOriented(rcube, 120, 2500000, best !== null ? best.length : 0, 9000000);
    if (rsol !== null) {
      const mapped = rsol.map((m) => rot.invFace[(m / 3) | 0] * 3 + (m % 3));
      if (best === null || mapped.length < best.length) best = mapped;
    }
  }
  // Safety net: if nothing found yet, one plain deep attempt.
  if (best === null) {
    const sols = [];
    const savedLimit = nodeLimit;
    nodeLimit = NODES_PER_CUBE;
    const co0 = encodeCo(cube.co); const eo0 = encodeEo(cube.eo); const sl0 = encodeSlice(cube.ep);
    p1dfs(co0, eo0, sl0, 0, 12, -1, [], sols, 1);
    nodeLimit = savedLimit;
    if (sols.length > 0) {
      const g1 = applyMoves(cube, sols[0]);
      const s2 = phase2(encodeCp(g1.cp), encodeEp8(g1.ep), encodeSlicePerm(g1.ep), 18, 6000000);
      if (s2 !== null) best = sols[0].concat(s2);
    }
  }
  return best === null ? [] : best;
}

// ---------------------------------------------------------------------------
// Driver: one run answers every instance in the input directory.
// ---------------------------------------------------------------------------
const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(INPUT).sort();
for (const id of ids) {
  let moves = [];
  try {
    const text = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(text);
    if (cube !== null) moves = solveCube(cube);
  } catch { moves = []; }
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
}
