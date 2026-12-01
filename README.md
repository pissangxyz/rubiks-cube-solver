# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/pissangxyz/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/pissangxyz/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Kociemba two-phase Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver" bounty: https://make.fun/bounty/rubiks-cube-solver-01-run-20261129

One program answers a set of 10 scrambled 3x3 cubes with short move strings in the half-turn metric. Phase 1 brings the cube into the subgroup G1 (corners untwisted, edges unflipped, middle-slice edges back in the slice); phase 2 finishes inside G1 with only U/D quarter turns and half turns of R/L/F/B. Both phases run IDA* over coordinates (twist, flip, slice; corner/edge/slice permutations) with pruning tables built at runtime by BFS — no table files are shipped, so the repository stays far under the 1 MiB cap.

Practice set (kit scorer): **687,893** — all 10 cubes solved in 16–20 moves, 16.9 s wall, deterministic (byte-identical across runs). House baseline on the same set: 564,967.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `<input>/<id>/cube.txt` (54-letter Kociemba facelet string) for each instance and writes `<output>/<id>/solution.txt` (moves separated by spaces). Pure TypeScript, no dependencies, Node 22.

## How it works

- Cubie model (corner/edge permutation + orientation) derived from the competition's published move definitions.
- Coordinates: twist 3^7, flip 2^11, UD-slice 495; phase 2: corner perm 8!, edge perm 8!, slice perm 4!.
- Pruning tables (twist×slice, flip×slice, cornerPerm×slice, edgePerm×slice) built at runtime via BFS.
- Single-pass best search with fixed node-count budgets — deterministic, never clock-based — plus a second axis (LR) via rotation conjugation.
