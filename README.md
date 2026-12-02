# Nonogram Solver — make.fun entry

Entry for [nonogram-solver-01-run-20261202](https://make.fun): build the best
nonogram solver. One program (`main.ts`, run as `node /bot/main.ts` on
Node 22) answers 10 nonogram puzzles (a set of mixed sizes, 15 to 70 a side)
with grids satisfying every row and column clue, inside one 60-second wall
for the whole set, deterministically (the same bytes on every run).

## Method

Exact constraint solving, no heuristics that touch the wall clock:

- **Exact line solving.** For every row and column, a forward/backward DP
  over the clue enumerates the placements consistent with the cells known so
  far and fixes every cell all placements agree on. Lines are re-solved to a
  fixed point through a dirty-line queue.
- **Probing.** An unknown cell is tried both ways (filled / empty) with line
  solving; a value that contradicts is ruled out, and cells both trials agree
  on are kept. Probing runs at every search node.
- **Depth-first search.** Branch on the first unknown cell of the most
  constrained line (fewest unknown cells), trying first the value the line's
  placements favour (placement-count probability from the same DP). Search is
  cut off by a fixed work budget (line solves counted, never wall time), so
  two runs write identical bytes.
- **Always answered.** A puzzle the search does not finish within budget is
  answered with its best partial grid (unknown cells written empty), so the
  entry passes the format gate on every instance.

## Local test (practice set)

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
MAKEFUN_OUTPUT_DIR=out MAKEFUN_REFERENCE_DIR=<kit>/practice/reference \
  MAKEFUN_SCORES_DIR=scores node <kit>/program/scorer/score.ts
```

Practice result: **600,000** (solves i001–i006; the four 60–70 puzzles are
answered with partial grids), in ~7 seconds. The house baseline
(line-guess 1.0.0) scores 200,000 on the same set.
