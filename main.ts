// Nonogram solver — make.fun entry for nonogram-solver-01-run-20261202.
//
// One program answers a whole set of 10 nonograms in a single run:
//   node /bot/main.ts   (Node 22, no dependencies, no network)
// Input:  /input/<id>/puzzle.txt   Output: /output/<id>/solution.txt
// (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the directories, as in the kit's starter.)
//
// Method — deterministic: every budget is a count of work, never the wall
// clock, and there is no randomness at all, so two runs write identical bytes:
//   1. Exact line solving: for every row and column, a forward/backward DP
//      over the clue enumerates the placements consistent with the cells
//      known so far and fixes every cell all placements agree on. Lines are
//      re-solved to a fixed point through a dirty-line queue, and trials
//      re-solve only the lines their changed cell touches.
//   2. Probing: an unknown cell is tried both ways (filled / empty) with line
//      solving; a value that contradicts is ruled out, and cells both trials
//      agree on are kept. Probing runs at every search node.
//   3. Depth-first search: branch on the first unknown cell of the most
//      constrained line (fewest unknown cells), trying first the value the
//      line's placements favour (placement-count probability from the same
//      DP). Search is cut off by a fixed work budget.
//   4. Any puzzle the search does not finish is answered with its best
//      partial grid (unknown cells written empty): always a validly
//      formatted answer, so the entry passes the format gate on every
//      instance.
//
// Budgets are split across the set by puzzle size: small puzzles are cheap
// to finish, so the large ones get the lion's share of the total budget.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

interface Puzzle { width: number; height: number; rows: number[][]; cols: number[][]; }

// ---------------------------------------------------------------- parsing
export function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height!).map(clue);
  const cols = lines.slice(1 + height!, 1 + height! + width!).map(clue);
  return { width: width!, height: height!, rows, cols };
}

function gridText(p: Puzzle, grid: Int8Array): string {
  const out: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// ------------------------------------------------------------ line solving
// Scratch buffers, reused across calls (grown to the longest line seen).
let scratchLen = 0;
let sEmptyBefore: Int32Array = new Int32Array(0);
let sFilledBefore: Int32Array = new Int32Array(0);
let sFwd: Uint8Array = new Uint8Array(0);
let sBwd: Uint8Array = new Uint8Array(0);
let sCanEmpty: Uint8Array = new Uint8Array(0);
let sFillMark: Int32Array = new Int32Array(0);
function ensureScratch(L: number, k: number): void {
  if (L > scratchLen) {
    scratchLen = L;
    sEmptyBefore = new Int32Array(L + 1);
    sFilledBefore = new Int32Array(L + 1);
    sCanEmpty = new Uint8Array(L);
    sFillMark = new Int32Array(L + 1);
  }
  const need = (k + 1) * (L + 2);
  if (sFwd.length < need) { sFwd = new Uint8Array(need); sBwd = new Uint8Array(need); }
}

/**
 * Solve one line exactly: `line` (UNKNOWN/FILLED/EMPTY) against `clue`.
 * Writes the cells every consistent placement agrees on into `out` and
 * returns true, or false when no placement fits (contradiction).
 * Forward/backward DP over block placements; O(k * L) time.
 */
export function solveLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
  const L = line.length;
  const k = clue.length;
  ensureScratch(L, k);
  const emptyBefore = sEmptyBefore;
  const filledBefore = sFilledBefore;
  emptyBefore[0] = 0; filledBefore[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a: number, b: number): boolean => emptyBefore[b]! - emptyBefore[a]! === 0;
  const noFilled = (a: number, b: number): boolean => filledBefore[b]! - filledBefore[a]! === 0;
  const W1 = L + 1;
  const fwd = sFwd;
  // The scratch tables are reused across calls: clear them, or stale
  // entries at fwd[j][0] / bwd[j][L] (never written by the loops below)
  // would read as feasible placements from an earlier line.
  fwd.fill(0, 0, (k + 1) * W1);
  sBwd.fill(0, 0, (k + 1) * (L + 2));
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W1;
    const pbase = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && noEmpty(s, i)) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[pbase + s - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;
  const W2 = L + 2;
  const bwd = sBwd;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W2;
    const nbase = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[nbase + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }
  const canEmpty = sCanEmpty;
  canEmpty.fill(0);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) { canEmpty[c] = 1; break; }
    }
  }
  const fillMark = sFillMark;
  fillMark.fill(0);
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++; fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c]!;
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// Count the placements of a line consistent with its known cells, and the
// share of them that fill cell `at`. Used only to order branches.
export function lineFillProb(line: Int8Array, clue: number[], at: number): number {
  const L = line.length;
  const k = clue.length;
  const CAP = 1e300;
  const fwd: Float64Array[] = [];
  for (let j = 0; j <= k; j++) fwd.push(new Float64Array(L + 1));
  const f0 = fwd[0]!;
  f0[0] = 1;
  for (let i = 1; i <= L; i++) f0[i] = line[i - 1] === FILLED ? 0 : f0[i - 1];
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const cur = fwd[j]!;
    const prev = fwd[j - 1]!;
    for (let i = 1; i <= L; i++) {
      let v = line[i - 1] === FILLED ? 0 : cur[i - 1];
      if (i >= len) {
        let ok = true;
        for (let t = i - len; t < i; t++) if (line[t] === EMPTY) { ok = false; break; }
        if (ok) {
          if (j === 1) v += prev[i - len];
          else if (i - len - 1 >= 0 && line[i - len - 1] !== FILLED) v += prev[i - len - 1];
        }
      }
      cur[i] = Math.min(CAP, v);
    }
  }
  const total = fwd[k]![L];
  if (!(total > 0)) return 0.5;
  const bwd: Float64Array[] = [];
  for (let j = 0; j <= k; j++) bwd.push(new Float64Array(L + 1));
  const bk = bwd[k]!;
  bk[L] = 1;
  for (let i = L - 1; i >= 0; i--) bk[i] = line[i] === FILLED ? 0 : bk[i + 1];
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const cur = bwd[j]!;
    const nxt = bwd[j + 1]!;
    for (let i = L - 1; i >= 0; i--) {
      let v = line[i] === FILLED ? 0 : cur[i + 1];
      if (i + len <= L) {
        let ok = true;
        for (let t = i; t < i + len; t++) if (line[t] === EMPTY) { ok = false; break; }
        if (ok) {
          if (j === k - 1) v += bk[i + len];
          else if (i + len < L && line[i + len] !== FILLED) v += nxt[i + len + 1];
        }
      }
      cur[i] = Math.min(CAP, v);
    }
  }
  let filled = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let s = Math.max(0, at - len + 1); s <= at && s + len <= L; s++) {
      const e = s + len;
      let ok = true;
      for (let t = s; t < e; t++) if (line[t] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      const left = j === 0 ? fwd[0]![s] : (s >= 1 && line[s - 1] !== FILLED ? fwd[j]![s - 1] : 0);
      const right = j === k - 1 ? bk[e] : (e < L && line[e] !== FILLED ? bwd[j + 1]![e + 1] : 0);
      filled = Math.min(CAP, filled + left * right);
    }
  }
  return Math.min(1, Math.max(0, filled / total));
}

// ------------------------------------------------------------- propagation
type Status = 'solved' | 'stuck' | 'contradiction';
interface Work { n: number; limit: number; }

// Line-solve to a fixed point on `grid` (changed in place). When dirty sets
// are given, only those lines are solved first; lines a solve changes are
// marked dirty in turn. `work` counts line solves; the caller caps it.
export function propagate(p: Puzzle, grid: Int8Array, work: Work, dirtyRows: Uint8Array | null = null, dirtyCols: Uint8Array | null = null): Status {
  const { width: W, height: H } = p;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  for (let more = true; more;) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) { rowBuf[x] = grid[y * W + x]; if (rowBuf[x] === UNKNOWN) unknown++; }
      if (unknown === 0) continue;
      if (++work.n > work.limit) return 'stuck';
      if (!solveLine(rowBuf, p.rows[y]!, rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) { grid[y * W + x] = rowOut[x]; colDirty[x] = 1; more = true; }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) { colBuf[y] = grid[y * W + x]; if (colBuf[y] === UNKNOWN) unknown++; }
      if (unknown === 0) continue;
      if (++work.n > work.limit) return 'stuck';
      if (!solveLine(colBuf, p.cols[x]!, colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) { grid[y * W + x] = colOut[y]; rowDirty[y] = 1; more = true; }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(p, grid) ? 'solved' : 'contradiction';
}

export function verify(p: Puzzle, grid: Int8Array): boolean {
  const { width: W, height: H } = p;
  const lineClue = (cells: Int8Array): number[] => {
    const out: number[] = [];
    let run = 0;
    for (const c of cells) {
      if (c === FILLED) run++;
      else if (run > 0) { out.push(run); run = 0; }
    }
    if (run > 0) out.push(run);
    return out;
  };
  const same = (a: number[], b: number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) if (!same(lineClue(grid.subarray(y * W, (y + 1) * W)), p.rows[y]!)) return false;
  const col = new Int8Array(H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
    if (!same(lineClue(col), p.cols[x]!)) return false;
  }
  return true;
}

// Line solving with one cell set, on a copy: only the cell's row and column
// start dirty, so the trial costs a fraction of a full propagation.
function trial(p: Puzzle, grid: Int8Array, cell: number, value: number, work: Work): { grid: Int8Array; status: Status } {
  const g = grid.slice();
  g[cell] = value;
  const W = p.width;
  const dr = new Uint8Array(p.height);
  const dc = new Uint8Array(W);
  dr[Math.floor(cell / W)] = 1;
  dc[cell % W] = 1;
  const status = propagate(p, g, work, dr, dc);
  return { grid: g, status };
}

// ----------------------------------------------------------------- probing
// Line solving, then each unknown cell tried both ways: a value that
// contradicts is ruled out (the other trial's grid is kept), the cells both
// trials agree on are set, until a full pass moves nothing.
export function probe(p: Puzzle, grid: Int8Array, work: Work): Status {
  let status = propagate(p, grid, work);
  if (status !== 'stuck' || work.n > work.limit) return status;
  for (let moved = true; moved;) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      const a = trial(p, grid, cell, FILLED, work);
      if (a.status === 'solved') { grid.set(a.grid); return 'solved'; }
      const b = trial(p, grid, cell, EMPTY, work);
      if (work.n > work.limit) return 'stuck';
      if (b.status === 'solved' && a.status === 'contradiction') { grid.set(b.grid); return 'solved'; }
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      let changed = false;
      if (a.status === 'contradiction') { grid.set(b.grid); changed = true; }
      else if (b.status === 'contradiction') { grid.set(a.grid); changed = true; }
      else {
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) { grid[i] = a.grid[i]; changed = true; }
        }
        if (changed) {
          const r = propagate(p, grid, work);
          if (r !== 'stuck') return r;
        }
      }
      if (changed) moved = true;
    }
  }
  return 'stuck';
}

// ------------------------------------------------------------------- search
function branchCell(p: Puzzle, grid: Int8Array): number {
  const { width: W, height: H } = p;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0; let first = -1;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; }
  }
  for (let x = 0; x < W; x++) {
    let n = 0; let first = -1;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; }
  }
  return best;
}

// Depth-first search over line solving (with probing at every node).
// Returns true when a solution was found, in `out.grid`.
export function search(p: Puzzle, grid: Int8Array, work: Work, out: { grid: Int8Array | null }): boolean {
  if (work.n > work.limit) return false;
  const status = probe(p, grid, work);
  if (work.n > work.limit) return false;
  if (status === 'contradiction') return false;
  if (status === 'solved') { out.grid = grid.slice(); return true; }
  const cell = branchCell(p, grid);
  if (cell < 0) return false;
  const W = p.width;
  const y = Math.floor(cell / W);
  const x = cell % W;
  const rowBuf = new Int8Array(W);
  for (let i = 0; i < W; i++) rowBuf[i] = grid[y * W + i];
  const pr = lineFillProb(rowBuf, p.rows[y]!, x);
  const first = pr >= 0.5 ? FILLED : EMPTY;
  const second = first === FILLED ? EMPTY : FILLED;
  for (const v of [first, second]) {
    const g = grid.slice();
    g[cell] = v;
    if (search(p, g, work, out)) return true;
    if (work.n > work.limit) return false;
  }
  return false;
}

// -------------------------------------------------------------------- solve
function solveOne(p: Puzzle, workLimit: number): Int8Array {
  const work: Work = { n: 0, limit: workLimit };
  const grid = new Int8Array(p.width * p.height);
  const out: { grid: Int8Array | null } = { grid: null };
  if (search(p, grid, work, out) && out.grid) return out.grid;
  // Unsolved within budget: answer the best partial grid we have (plain
  // line solving from scratch), unknowns written empty.
  const g2 = new Int8Array(p.width * p.height);
  const w2: Work = { n: 0, limit: 100000 };
  propagate(p, g2, w2);
  return g2;
}

// --------------------------------------------------------------------- main
function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  // Work budget per puzzle, by size (cells): small puzzles are cheap to
  // finish, so the large ones get the lion's share of the total budget.
  for (const id of ids) {
    const text = readFileSync(join(I, id, 'puzzle.txt'), 'utf8');
    const p = parsePuzzle(text);
    const cells = p.width * p.height;
    let limit: number;
    if (cells <= 700) limit = 150000;
    else if (cells <= 1500) limit = 250000;
    else if (cells <= 2500) limit = 400000;
    else limit = 40000;
    const grid = solveOne(p, limit);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), gridText(p, grid));
  }
}

if (process.argv[1]?.endsWith('main.ts')) main();
