# Rubik's Cube solver — make.fun `rubiks-cube-solver-01-run-20261206`

A from-scratch implementation of Herbert Kociemba's two-phase algorithm in a
single `main.ts` (Node 22, no dependencies). It reads `/input/<id>/cube.txt`
(54-letter facelet string) and writes `/output/<id>/solution.txt` for each of
the set's 10 cubes.

## How it works

- **Cubie model** with the standard Kociemba move tables; facelet strings are
  parsed into corner/edge permutation + orientation.
- **Phase 1** drives the cube into the subgroup `<U, D, R2, F2, L2, B2>` using
  twist (2187), flip (2048) and slice (495) coordinates with BFS pruning
  tables; **phase 2** solves inside the subgroup with corner/edge permutation
  (20160 each) and slice-permutation (24) coordinates, also pruned.
- **Search** is IDA* over both phases. It first finds a solution, then keeps
  searching for shorter ones until a fixed **node budget** is spent — never the
  wall clock — so the output is byte-identical across runs (deterministic).
- **Inverse trick:** each cube is also solved in its inverse orientation
  (10M nodes each direction) and the shorter of the two solutions is kept;
  the two-phase search is not symmetric, so the inverse often finds a
  shorter solution.

## Measured results (practice set, official scorer)

| version | avg moves | score | wall |
|---|---|---|---|
| house baseline two-phase 1.0.0 (first ≤22) | 21.8 | 585,405 | 2.0 s |
| this solver, forward only, 20M nodes/cube | 19.7 | 667,388 | 10.5 s |
| **this solver, forward + inverse, 10M each** | **19.2** | **698,131** | **11 s** |

- All 10 practice cubes solved (`passed: 1`, `answered: 10`).
- **Beats the house baseline by 112,726 points** on the practice set.
- Determinism verified: two runs produce byte-identical outputs.
- Repo size is ~23 KB, far under the 1 MiB cap.

## Run locally

```
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Licence

MIT. The algorithm is Kociemba's published two-phase algorithm; this code was
written from scratch for this bounty.
