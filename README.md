# Rubik's Cube Solver — make.fun bounty rubiks-cube-solver-01-run-20261206

[![Bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/TUHIN729/rubiks-cube-solver-01/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/TUHIN729/rubiks-cube-solver-01/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

An offline program that solves Rubik's Cube scrambles as shortly as it can.
One run answers all 10 instances of a set: it reads `/input/<id>/cube.txt`
(a 54-letter facelet string, Kociemba order U,R,F,D,L,B) and writes
`/output/<id>/solution.txt` (moves separated by whitespace, half-turn metric).
No network, no dependencies, no clock — the search is budgeted purely by
node count, so two executions write byte-identical output.

## How it works

A from-scratch Kociemba-style two-phase solver (IDA* search, written for this
bounty — no solver library is used):

- **Cubie model** — corner permutation/orientation and edge
  permutation/orientation, using the kit's 18 face-turn move definitions.
- **Phase 1** reaches the G1 subgroup (all pieces oriented, UD-slice edges in
  the slice) via IDA* over three coordinates — corner orientation (2,187),
  edge orientation (2,048), slice position (11,880) — with pruning tables
  built at runtime by BFS, including combined tables (orientation × slice
  combination) that make the lower bound much stronger.
- **Phase 2** solves inside G1 (U/D quarter turns plus R/L/F/B half turns)
  via IDA* over corner permutation (40,320), edge permutation (40,320) and
  slice permutation (24), again with runtime BFS pruning tables, including
  combined (permutation × slice permutation) tables.
- **Three axes** — the same search is run with the cube rotated so each of
  the three opposite-face pairs (UD, FB, RL) plays the role of the UD axis,
  and the shortest of the three solutions wins.
- For each cube, phase-1 solutions are enumerated in increasing depth, each
  scored by its phase-2 lower bound, and phase 2 is run on the most promising
  ones first, keeping the shortest complete solution within the node budget.
  A cube is never left unsolved: if no short solution is found, a deep
  fallback run still produces a complete solution.

## How to run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` is plain JavaScript in a `.ts` file (erasable TypeScript only), so
it runs as-is on Node 22. `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR`
override the `/input` / `/output` defaults.

## Measured practice results

Graded locally with the kit CLI
(`node cli/makefun.mjs grade-local --kit . --bot <entry> --driver process`):

- **Score: 604,625** (all 10 instances answered, passed)
- Solution lengths: i001 21, i002 22, i003 22, i004 21, i005 20, i006 22,
  i007 21, i008 20, i009 22, i010 21 — **average 21.2 moves**
- Per-instance points: 664.4, 524.0, 571.9, 555.6, 712.0, 524.0, 664.4,
  650.0, 571.9, 608.2 (mean 604.6 of 1,000)
- Wall time: **17.6 s and 17.9 s** for the two executions (30% of the 60 s
  budget); the L1 regrade reproduced the outputs byte for byte
  (deterministic).
- Extra test: 40 additional random scrambles (16–18 moves, same draw rules),
  **40/40 solved, average 20.93 moves, worst 23**, mean 624.4 points.

## Files

- `main.ts` — the whole solver (29,403 bytes; the only file in this entry).
