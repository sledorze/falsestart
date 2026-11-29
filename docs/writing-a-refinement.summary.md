# Writing a refinement — summary

A **refinement** writes down a convention that needs judgement, one a rule cannot check because
the answer depends on what the words mean: a question for a local decision model plus labelled
cases. `falsestart calibrate` measures it. Today it is measured only, with no hook or `scan`
blocking. The guide invites writing one for every convention reviewers keep explaining.

- **Rule or refinement:** syntax → a [rule](./using-the-hook.md); meaning (names, messages,
  titles) → a refinement; partly both → a refinement with a `prefilter` regex for the part a
  pattern decides.
- **Layout:** `refinements/<id>/{refinement.yml, examples.yml, measurements/}` in your repository,
  used with `--refinements ./refinements`; the shipped `events-not-crud` can be copied out of
  `node_modules` to start from.
- **Worked example:** `actionable-errors` (flag `vague` vs `actionable`), with a prefilter for
  bare failure words and 16 cases, two of them deliberately hard. A test loads it from the guide as
  pasted, and checks that its prefilter flags only vague cases. Presented as the format, not a
  finished measurement: lev Q5_K_M scores 1.00 [1.00–1.00] on its 16 cases against 0.93 on
  `events-not-crud`'s 63 agreed ones.
- **The question:** `instructions` say what is being looked at; describe every option in
  `criteria` (lev Q5_K_M: 0.97 with descriptions, 0.73 with bare names, on a held-out half of `events-not-crud`); `flag` is the breaking
  option; options cover every case without overlap.
- **The examples:** a compact `state` of just the thing judged; both kinds, balanced; near-misses;
  real cases with `source:`; two independent labellers, keeping only the cases they agree on and
  leaving out what needs project context (`events-not-crud` dropped 5 split and 10 unsettled names); don't
  tune the question on the scored cases.
- **Reading the result:** wrongly flagged first, then caught, the interval's width, Brier and
  confident accuracy, then p95 latency on the real device. `--write` and commit the measurement as
  evidence.

Decided by [refinement.ts](../src/refining/refinement.ts), [examples.ts](../src/refining/examples.ts),
[measure.ts](../src/refining/measure.ts) and [catalogue.ts](../src/refining/catalogue.ts).
