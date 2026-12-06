// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, implemented from scratch.
// Phase 1 drives the cube into the subgroup <U, D, R2, F2, L2, B2> (all corners/edges
// oriented, middle-slice edges in the slice); phase 2 solves inside that subgroup.
// The search is IDA* over both phases with pruning tables, and keeps looking for
// shorter solutions until a fixed node budget is spent, so the output is deterministic:
// the search counts nodes, never the wall clock.
//
// Usage: node main.ts   (reads $MAKEFUN_INPUT_DIR or /input, writes $MAKEFUN_OUTPUT_DIR or /output)
//   /input/<id>/cube.txt  ->  /output/<id>/solution.txt   (moves in half-turn metric)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cubie model
// Corner positions: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB
// Edge positions:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB, 8 FR, 9 FL, 10 BL, 11 BR
// A clockwise quarter turn of face f (0=U, 1=R, 2=F, 3=D, 4=L, 5=B) sends the cubie at
// position CP_MOVE[f][i] to position i, twisting it by CO_MOVE[f][i] (corners) / EO_MOVE (edges).
const CP_MOVE = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const CO_MOVE = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP_MOVE = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const EO_MOVE = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Facelet string layout (Kociemba order, faces U R F D L B, 9 facelets each, row by row).
const F = (face: string, n: number) => 9 * 'URFDLB'.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [F('U', 9), F('R', 1), F('F', 3)], [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)], [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)], [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)], [F('D', 9), F('R', 9), F('B', 7)],
];
const EDGE_FACELET = [
  [F('U', 6), F('R', 2)], [F('U', 8), F('F', 2)], [F('U', 4), F('L', 2)], [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)], [F('D', 2), F('F', 8)], [F('D', 4), F('L', 8)], [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)], [F('F', 4), F('L', 6)], [F('B', 6), F('L', 4)], [F('B', 4), F('R', 6)],
];
// The colours of each cubie in home position, same order as the facelet lists above.
const CORNER_COLOR = [
  ['U', 'R', 'F'], ['U', 'F', 'L'], ['U', 'L', 'B'], ['U', 'B', 'R'],
  ['D', 'F', 'R'], ['D', 'L', 'F'], ['D', 'B', 'L'], ['D', 'R', 'B'],
];
const EDGE_COLOR = [
  ['U', 'R'], ['U', 'F'], ['U', 'L'], ['U', 'B'],
  ['D', 'R'], ['D', 'F'], ['D', 'L'], ['D', 'B'],
  ['F', 'R'], ['F', 'L'], ['B', 'L'], ['B', 'R'],
];

type Cubie = { cp: Int8Array; co: Int8Array; ep: Int8Array; eo: Int8Array };
const newCubie = (): Cubie => ({
  cp: Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7]),
  co: new Int8Array(8),
  ep: Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
  eo: new Int8Array(12),
});

// Apply one clockwise quarter turn of face f to the cubie (in place).
function applyFace(c: Cubie, f: number): void {
  const { cp, co, ep, eo } = c;
  const cpm = CP_MOVE[f], com = CO_MOVE[f], epm = EP_MOVE[f], eom = EO_MOVE[f];
  const ocp = cp.slice(), oco = co.slice(), oep = ep.slice(), oeo = eo.slice();
  for (let i = 0; i < 8; i++) { cp[i] = ocp[cpm[i]]; co[i] = (oco[cpm[i]] + com[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = oep[epm[i]]; eo[i] = (oeo[epm[i]] + eom[i]) % 2; }
}

// Move m = face*3 + power (power 0 = 90 deg, 1 = 180 deg, 2 = 270 deg): apply the face turn power+1 times.
function applyMove(c: Cubie, m: number): void {
  const f = (m / 3) | 0, n = (m % 3) + 1;
  for (let i = 0; i < n; i++) applyFace(c, f);
}

const MOVE_NAME = ['U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];

// Parse a 54-letter facelet string into a cubie. Throws on an invalid string.
function fromFacelets(s: string): Cubie {
  const c = newCubie();
  // Corners: the colour set names the cubie; the position of its U/D colour names the twist.
  for (let i = 0; i < 8; i++) {
    const [a, b, d] = CORNER_FACELET[i];
    const cols = [s[a], s[b], s[d]];
    let cubie = -1;
    for (let k = 0; k < 8; k++) {
      const cc = CORNER_COLOR[k];
      if (cc.includes(cols[0]) && cc.includes(cols[1]) && cc.includes(cols[2])) { cubie = k; break; }
    }
    if (cubie < 0) throw new Error('bad corner colours');
    c.cp[i] = cubie;
    const ud = CORNER_COLOR[cubie][0];
    c.co[i] = cols[0] === ud ? 0 : cols[1] === ud ? 1 : 2;
  }
  // Edges: the colour set names the cubie; the primary colour (U/D, or F/B in the slice)
  // on the first facelet means oriented.
  for (let i = 0; i < 12; i++) {
    const [a, b] = EDGE_FACELET[i];
    const cols = [s[a], s[b]];
    let cubie = -1;
    for (let k = 0; k < 12; k++) {
      const ec = EDGE_COLOR[k];
      if (ec.includes(cols[0]) && ec.includes(cols[1])) { cubie = k; break; }
    }
    if (cubie < 0) throw new Error('bad edge colours');
    c.ep[i] = cubie;
    c.eo[i] = EDGE_COLOR[cubie][0] === cols[0] ? 0 : 1;
  }
  return c;
}

// Cubie -> facelet string (inverse of fromFacelets).
function toFacelets(c: Cubie): string {
  const out = new Array<string>(54).fill("?");
  for (let i = 0; i < 6; i++) out[9 * i + 4] = "URFDLB"[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join("");
}
// The inverse cube: undoing it undoes the original. Solving the inverse and inverting
// the move sequence solves the original, and the two-phase search is not symmetric,
// so one direction often finds a shorter solution than the other.
function invertCubie(c: Cubie): Cubie {
  const inv = newCubie();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}
// Invert a move sequence: reverse order, invert each move (90<->270, 180 stays).
function invertMoves(moves: number[]): number[] {
  return moves.map((m) => ((m / 3) | 0) * 3 + (2 - (m % 3))).reverse();
}

// Parity (0 even, 1 odd) of the corner permutation, by inversion count.
function cornerParity(c: Cubie): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ------------------------------------------------------------------ combinatorics
function Cnk(n: number, k: number): number {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return Math.round(s);
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// A coordinate for a subset of cubies {start..end} among nPos positions.
// index = combinationRank * k! + permutationRank (Lehmer). With fromEnd, the combination
// rank is taken on mirrored positions, so that the subset sitting in the last k positions
// ranks 0 (used for the slice edges: in phase 2 they are all in the slice, so the
// FRtoBR coordinate of a phase-2 cube is just its slice permutation, 0..23).
function makePermCoord(nPos: number, start: number, end: number, fromEnd: boolean) {
  const k = end - start + 1;
  const factK = FACT[k];
  return {
    size: Cnk(nPos, k) * factK,
    get(perm: Int8Array): number {
      // Positions of the subset cubies, ascending; seq is the cubies in that order.
      const pos: number[] = [];
      const seq: number[] = [];
      for (let j = 0; j < nPos; j++) { const v = perm[j]; if (v >= start && v <= end) { pos.push(j); seq.push(v); } }
      // Combination rank: on mirrored positions when fromEnd, so the subset sitting in
      // the last k positions ranks 0 (the slice edges in the slice, in phase 2).
      const q = pos.map((p) => (fromEnd ? nPos - 1 - p : p)).sort((a, b) => a - b);
      let a = 0;
      for (let t = 0; t < k; t++) a += Cnk(q[t], t + 1);
      // Permutation rank (Lehmer) of seq in ascending-position order, so the identity
      // arrangement ranks 0 and the solved cube has coordinate 0.
      let b = 0;
      const rem: number[] = [];
      for (let v = start; v <= end; v++) rem.push(v);
      for (let t = 0; t < k; t++) {
        const idx = rem.indexOf(seq[t]);
        b = b * (k - t) + idx;
        rem.splice(idx, 1);
      }
      return a * factK + b;
    },
    set(perm: Int8Array, index: number): void {
      let a = (index / factK) | 0;
      let b = index % factK;
      const q: number[] = [];
      for (let t = k - 1; t >= 0; t--) {
        let p = t;
        while (p + 1 < nPos && Cnk(p + 1, t + 1) <= a) p++;
        q.push(p);
        a -= Cnk(p, t + 1);
      }
      q.sort((x, y) => x - y);
      const pos = q.map((v) => (fromEnd ? nPos - 1 - v : v)).sort((x, y) => x - y);
      const rem: number[] = [];
      for (let v = start; v <= end; v++) rem.push(v);
      const seq: number[] = [];
      for (let t = 0; t < k; t++) {
        const f = FACT[k - 1 - t];
        const idx = (b / f) | 0;
        seq.push(rem[idx]);
        rem.splice(idx, 1);
        b %= f;
      }
      for (let j = 0; j < nPos; j++) perm[j] = -1;
      for (let t = 0; t < k; t++) perm[pos[t]] = seq[t];
    },
  };
}

// Corner twist (0..2186) and edge flip (0..2047).
const twistGet = (c: Cubie): number => {
  let v = 0;
  for (let i = 0; i <= 6; i++) v = 3 * v + c.co[i];
  return v;
};
const twistSet = (c: Cubie, twist: number): void => {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { const o = twist % 3; twist = (twist / 3) | 0; c.co[i] = o; parity += o; }
  c.co[7] = (3 - (parity % 3)) % 3;
};
const flipGet = (c: Cubie): number => {
  let v = 0;
  for (let i = 0; i <= 10; i++) v = 2 * v + c.eo[i];
  return v;
};
const flipSet = (c: Cubie, flip: number): number => {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { const o = flip % 2; flip = (flip / 2) | 0; c.eo[i] = o; parity += o; }
  c.eo[11] = (2 - (parity % 2)) % 2;
  return 0;
};

const COORD_FRtoBR = makePermCoord(12, 8, 11, true);   // slice edges, 11880
const COORD_URFtoDLF = makePermCoord(8, 0, 5, false);   // corners 0..5, 20160
const COORD_URtoDF = makePermCoord(12, 0, 5, false);    // edges 0..5 (20160 inside phase 2)
const COORD_URtoUL = makePermCoord(12, 0, 2, false);    // edges 0..2 (336 inside phase 2)
const COORD_UBtoDF = makePermCoord(12, 3, 5, false);    // edges 3..5 (336 inside phase 2)

// ------------------------------------------------------------------ move tables
// Scratch cubie for building tables (single-threaded use).
const SC = newCubie();
const _ocp = new Int8Array(8), _oco = new Int8Array(8), _oep = new Int8Array(12), _oeo = new Int8Array(12);
function applyFaceFast(c: Cubie, f: number): void {
  const { cp, co, ep, eo } = c;
  _ocp.set(cp); _oco.set(co); _oep.set(ep); _oeo.set(eo);
  const cpm = CP_MOVE[f], com = CO_MOVE[f], epm = EP_MOVE[f], eom = EO_MOVE[f];
  for (let i = 0; i < 8; i++) { cp[i] = _ocp[cpm[i]]; co[i] = (_oco[cpm[i]] + com[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = _oep[epm[i]]; eo[i] = (_oeo[epm[i]] + eom[i]) % 2; }
}

// table[i*18 + f*3 + k] = coordinate after applying face f (k+1) quarter turns to coordinate i.
function buildMoveTable(size: number, setFn: (c: Cubie, i: number) => void, getFn: (c: Cubie) => number): Int32Array {
  const table = new Int32Array(size * 18);
  for (let i = 0; i < size; i++) {
    setFn(SC, i);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) {
        applyFaceFast(SC, f);
        table[i * 18 + f * 3 + k] = getFn(SC);
      }
      applyFaceFast(SC, f); // fourth quarter turn: back to the set state
    }
  }
  return table;
}

// Pruning table by BFS (queue-based). next(i, m) gives the neighbour index of i under move m.
// Values are the exact distance to the solved coordinate (255 = unreachable here).
function buildPruning(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let qh = 0, qt = 0;
  table[0] = 0;
  queue[qt++] = 0;
  while (qh < qt) {
    const i = queue[qh++];
    const d = table[i] + 1;
    for (let t = 0; t < moves.length; t++) {
      const j = next(i, moves[t]);
      if (j >= 0 && j < size && table[j] === 255) { table[j] = d; queue[qt++] = j; }
    }
  }
  return table;
}

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_SLICE2 = 24;
const N_URFtoDLF = 20160, N_URtoDF = 20160, N_PARITY = 2;
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
// Phase 2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
// Allowed next moves after a move of face `last` (6 = no previous move): no same face twice,
// opposite faces only in the order U-then-D, R-then-L, F-then-B.
const NEXT1: Int8Array[] = [];
const NEXT2: Int8Array[] = [];
for (let last = 0; last <= 6; last++) {
  const n1: number[] = [];
  for (let f = 0; f < 6; f++) {
    if (last === 6 || (f !== last && f !== last - 3)) for (let p = 0; p < 3; p++) n1.push(f * 3 + p);
  }
  NEXT1.push(Int8Array.from(n1));
  NEXT2.push(Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));
}
// Parity flip of a move: a quarter turn flips corner/edge parity, a half turn does not.
const parityFlip = (m: number): number => ((m % 3) === 1 ? 0 : 1);

let T: {
  twist: Int32Array; flip: Int32Array; frtobr: Int32Array;
  urftodlf: Int32Array; urtodf: Int32Array; urtoul: Int32Array; ubtodf: Int32Array;
  merge: Int32Array;
  sliceTwist: Uint8Array; sliceFlip: Uint8Array;
  sliceURFtoDLFParity: Uint8Array; sliceURtoDFParity: Uint8Array;
} | null = null;

function initTables(): void {
  if (T) return;
  const twist = buildMoveTable(N_TWIST, (c, i) => twistSet(c, i), twistGet);
  const flip = buildMoveTable(N_FLIP, (c, i) => { flipSet(c, i); }, flipGet);
  const frtobr = buildMoveTable(COORD_FRtoBR.size, (c, i) => COORD_FRtoBR.set(c.ep, i), (c) => COORD_FRtoBR.get(c.ep));
  const urftodlf = buildMoveTable(N_URFtoDLF, (c, i) => COORD_URFtoDLF.set(c.cp, i), (c) => COORD_URFtoDLF.get(c.cp));
  const urtodf = buildMoveTable(N_URtoDF, (c, i) => COORD_URtoDF.set(c.ep, i), (c) => COORD_URtoDF.get(c.ep));
  const urtoul = buildMoveTable(COORD_URtoUL.size, (c, i) => COORD_URtoUL.set(c.ep, i), (c) => COORD_URtoUL.get(c.ep));
  const ubtodf = buildMoveTable(COORD_UBtoDF.size, (c, i) => COORD_UBtoDF.set(c.ep, i), (c) => COORD_UBtoDF.get(c.ep));

  // merge[urtoul * 336 + ubtodf] = urtodf (edges 0..2 and 3..5 combined), -1 on conflict.
  const merge = new Int32Array(336 * 336);
  const A = newCubie(), B = newCubie();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD_URtoUL.set(A.ep, x);
      COORD_UBtoDF.set(B.ep, y);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (A.ep[i] !== -1) {
          if (B.ep[i] !== -1) { bad = true; break; }
          B.ep[i] = A.ep[i];
        }
      }
      merge[x * 336 + y] = bad ? -1 : COORD_URtoDF.get(B.ep);
    }
  }

  const sliceTwist = buildPruning(N_SLICE * N_TWIST, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const tw = (i / N_SLICE) | 0;
    return twist[tw * 18 + m] * N_SLICE + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  });
  const sliceFlip = buildPruning(N_SLICE * N_FLIP, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const fl = (i / N_SLICE) | 0;
    return flip[fl * 18 + m] * N_SLICE + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  });
  const sliceURFtoDLFParity = buildPruning(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (urftodlf[c * 18 + m] * N_SLICE2 + frtobr[slice * 18 + m]) * 2 + (parity ^ parityFlip(m));
  });
  const sliceURtoDFParity = buildPruning(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (urtodf[c * 18 + m] * N_SLICE2 + frtobr[slice * 18 + m]) * 2 + (parity ^ parityFlip(m));
  });
  T = { twist, flip, frtobr, urftodlf, urtodf, urtoul, ubtodf, merge, sliceTwist, sliceFlip, sliceURFtoDLFParity, sliceURtoDFParity };
}

// ------------------------------------------------------------------ the search
// Node budget per cube per direction (forward + inverse). The search is deterministic:
// it counts nodes, never the clock. Tuned so the whole set runs in ~11 s on this machine
// (well inside the 60 s wall, with room for a slower sandbox and a harder final set).
const NODES_PER_CUBE = 10000000;

function solve(cube: Cubie, maxLength = 22, nodes = NODES_PER_CUBE): number[] | null {
  const t = T!;
  const flip0 = flipGet(cube);
  const twist0 = twistGet(cube);
  const frtobr0 = COORD_FRtoBR.get(cube.ep);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD_URFtoDLF.get(cube.cp);
  const urtoul0 = COORD_URtoUL.get(cube.ep);
  const ubtodf0 = COORD_UBtoDF.get(cube.ep);

  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip: number, twist: number, slice: number): number =>
    Math.max(t.sliceFlip[N_SLICE * flip + slice], t.sliceTwist[N_SLICE * twist + slice]);
  const dist2 = (urtodf: number, urftodlf: number, frtobr: number, parity: number): number =>
    Math.max(
      t.sliceURtoDFParity[(N_SLICE2 * urtodf + frtobr) * 2 + parity],
      t.sliceURFtoDLFParity[(N_SLICE2 * urftodlf + frtobr) * 2 + parity],
    );

  function phase2(depth: number, togo: number, urtodf: number, urftodlf: number, frtobr: number, parity: number, last: number): boolean {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, t.urtodf[urtodf * 18 + m], t.urftodlf[urftodlf * 18 + m], t.frtobr[frtobr * 18 + m], parity ^ parityFlip(m), (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = t.urftodlf[urftodlf * 18 + m];
      frtobr = t.frtobr[frtobr * 18 + m];
      parity = parity ^ parityFlip(m);
      urtoul = t.urtoul[urtoul * 18 + m];
      ubtodf = t.ubtodf[ubtodf * 18 + m];
    }
    const urtodf = t.merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number): void {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, t.flip[flip * 18 + m], t.twist[twist * 18 + m], (t.frtobr[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return best;
}

// ------------------------------------------------------------------ driver
function main(): void {
  initTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    const fwd = solve(cube);
    const invCube = fromFacelets(toFacelets(invertCubie(cube)));
    const invSol = solve(invCube);
    const inv = invSol ? invertMoves(invSol) : null;
    const moves = !fwd ? inv : !inv ? fwd : inv.length < fwd.length ? inv : fwd;
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map((m) => MOVE_NAME[m]).join(' ') + '\n');
  }
}

main();
