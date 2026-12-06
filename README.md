# Rubik's Cube Solver — v2

[![Bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/TUHIN729/rubiks-cube-solver-01/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/TUHIN729/rubiks-cube-solver-01/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

An offline Rubik's Cube solver for the make.fun bounty
**rubiks-cube-solver-01-run-20261206**. One program answers all 10 cubes of a
set in a single run: it reads `/input/<id>/cube.txt` (54-letter facelet
string, Kociemba order U,R,F,D,L,B) and writes `/output/<id>/solution.txt`
(space-separated moves, half-turn metric). No network, no clock, no
randomness — the search is budgeted by node count only, so two runs write
byte-identical output.

## How it works

A from-scratch Kociemba-style two-phase solver with IDA*, written by hand
(no solver library, no copied code):

- **Coordinates.** Phase 1: corner twist (3^7), edge flip (2^11) and the
  UD-slice (C(12,4)). Phase 2: corner permutation (8!), UD-edge permutation
  (8!) and slice permutation (4!). All move tables are derived at start-up
  from the six cubejs face turns.
- **Combined pruning tables.** Instead of single-coordinate tables, the
  solver BFS-generates (twist × slice), (flip × slice),
  (corner-perm × slice-perm) and (edge-perm × slice-perm) tables, so the
  heuristic is the exact distance in each two-coordinate projection.
- **Many phase-1 solutions.** For each cube it finds the minimal phase-1
  depth, then enumerates thousands of phase-1 solutions at that depth and
  up to four deeper — spread across first moves so the set of resulting G1
  cubes is diverse — and runs the (optimal, IDA*) phase-2 search on each,
  keeping the shortest verified total.
- **Verification.** Every candidate that would improve the best is replayed
  on the cube before it is accepted, so a search slip can never store a
  non-solution.

## How to run

```sh
node main.ts
# or, on a local set:
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22, no dependencies, no install step. The whole entry is one file,
`main.ts` (~24 KB).

## Measured results (practice set, kit grade-local, `--driver process`)

| instance | moves | points |
|----------|-------|--------|
| i001 | 21 | 664.399 |
| i002 | 20 | 592.000 |
| i003 | 20 | 650.000 |
| i004 | 21 | 555.556 |
| i005 | 19 | 767.313 |
| i006 | 20 | 592.000 |
| i007 | 20 | 712.000 |
| i008 | 19 | 698.615 |
| i009 | 19 | 698.615 |
| i010 | 20 | 650.000 |

- **Score: 658,050** (average 19.9 moves; v1 scored 604,625 at 21.2 moves).
- **Wall: 12.7 s / 12.9 s** for the two grade-local executions (60 s budget).
- **Determinism:** the L1 regrade reproduced the output byte for byte.
- **Extra scrambles:** 40/40 random 16–18-move scrambles solved, average
  19.25 moves, worst 21, mean 682.9 points per cube.
