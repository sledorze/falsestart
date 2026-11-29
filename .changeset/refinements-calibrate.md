---
'@sledorze/falsestart': minor
---

Add refinements and `falsestart calibrate`: judgements a pattern cannot make, asked of a local decision model, and measured before anything relies on them.

A refinement is a directory (`refinement.yml`, `examples.yml`, `measurements/`) holding one typed question, the labelled positive and negative examples that score it, and the numbers calibration observed. The first one ships: `events-not-crud`, which asks whether an event-sourcing event names a business fact (`CustomerRelocated`) or a storage operation (`CustomerUpdated`), with 63 examples two independent labellers agreed on.

`falsestart calibrate --endpoint <url>` asks a model every example over `/v1/systemone` — the TypeSafe System One API, which `llama-server` serves from llama.cpp 1.1.0 — and reports balanced accuracy with a 95% interval, how much it caught, how much good code it would wrongly flag, whether its probabilities mean anything (Brier, confident accuracy), and latency. `--write` stores a digest-stamped record per model, machine and device beside the refinement; `--list` prints what is stored. Measurements for lev (Q8_0, the published file, and Q5_K_M) and OpenJev (Q4_K_M) on an Apple M4 Max GPU are included. `--write` refuses `node_modules` and prints the `cp -R` that copies the refinements out.

A new guide, `docs/writing-a-refinement.md`, invites you to write your own conventions that need judgement as refinements in your repository. It covers when a refinement is the right tool instead of a rule, how to phrase the question and build the example set, how to read the numbers, and a complete worked example (`actionable-errors`) you can paste in. `calibrate --help`, the README and the hook guide point at it.

Nothing that passed before can fail because of this: refinements are measured only. The hook and `scan` do not read them, import nothing from them, and make no network call; `calibrate` is the only command that does, and only to the endpoint you name. The library also exports the refinement, judging and scoring functions (`parseRefinement`, `loadRefinements`, `systemOneJudge`, `judgeAll`, `summarise`, `runCalibration` and their error classes).
