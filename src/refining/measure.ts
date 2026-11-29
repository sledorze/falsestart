/**
 * What a model is worth on a refinement, measured rather than assumed.
 *
 * Every number here exists because a plausible-looking one was wrong during the work that
 * introduced this module. A 4B model scored 0.93 on 34 hand-written cases and 0.81 on 63 that a
 * second labeller agreed with; a model's stated confidence was 0.9 or 1.0 on every answer,
 * including the wrong ones. So the report carries the counts behind each rate, an interval rather
 * than a point, the share of real code that would be wrongly flagged — the error a hook pays for —
 * and whether the probabilities mean anything (Brier, and accuracy where the model is confident).
 *
 * Binary on purpose: an answer is "flagged" when the flag option's probability is at least one
 * half. A question with more than two options still reduces to that, because a refinement only
 * ever has to decide whether code breaks the convention.
 */
import { Clock, Effect } from 'effect'
import type { Example } from './examples.ts'
import type { Judge, JudgeError } from './judge.ts'
import type { Refinement } from './refinement.ts'

export interface Judged {
  /** `true` when the example's expected answer is the refinement's flag. */
  readonly breaks: boolean
  readonly milliseconds: number
  /** The model's probability for the flag option. */
  readonly pFlag: number
  /** `true` when the deterministic prefilter alone would have flagged it. */
  readonly prefiltered: boolean
  readonly state: string
}

export interface Scores {
  /** Mean of `caught` and `1 - falseFlags`: chance is 0.5 whatever the class balance. */
  readonly balancedAccuracy: number
  /** 95% interval for `balancedAccuracy`, from a stratified, seeded bootstrap. */
  readonly balancedAccuracyInterval: readonly [number, number]
  /** Share of the cases that break the convention which were flagged. */
  readonly caught: number
  /** Share of the cases that do NOT break it which were flagged anyway — what a hook would block wrongly. */
  readonly falseFlags: number
}

export interface Metrics {
  readonly breaking: number
  /** Mean squared distance between `pFlag` and the truth. 0 is perfect, 0.25 is a coin. */
  readonly brier: number
  readonly confident: {
    readonly accuracy: number | undefined
    readonly count: number
    readonly threshold: number
  }
  readonly examples: number
  readonly latency: { readonly max: number; readonly p50: number; readonly p95: number }
  readonly model: Scores
  /** Absent when the refinement declares no prefilter. */
  readonly withPrefilter: Scores | undefined
}

export const CONFIDENT = 0.9
const RESAMPLES = 2000

/**
 * Asks the model about every example, timing each call.
 *
 * Sequential: concurrency would distort the latency, which is half of what is being measured.
 * Millisecond resolution, which is three orders of magnitude finer than the effect being measured.
 */
export const judgeAll = (
  refinement: Refinement,
  examples: readonly Example[],
  judge: Judge,
): Effect.Effect<{ readonly judged: readonly Judged[]; readonly model: string | undefined }, JudgeError> =>
  Effect.gen(function* () {
    const judged: Judged[] = []
    let model: string | undefined
    for (const example of examples) {
      const started = yield* Clock.currentTimeMillis
      const verdict = yield* judge(example.state, refinement.question)
      const finished = yield* Clock.currentTimeMillis
      model ??= verdict.model
      judged.push({
        breaks: example.expect === refinement.flag,
        milliseconds: finished - started,
        pFlag: verdict.probabilities[refinement.flag] ?? 0,
        prefiltered: refinement.prefilter?.test(example.state) ?? false,
        state: example.state,
      })
    }
    return { judged, model }
  })

/**
 * A seeded generator (Park–Miller), so the same results always print the same interval.
 *
 * Exact in double arithmetic — the product stays below 2^47 — which is why it is this one: a
 * bootstrap only needs reproducible, roughly uniform draws, not cryptographic ones.
 */
const MODULUS = 2_147_483_647
const seeded = (seed: number) => {
  let state = (seed % (MODULUS - 1)) + 1
  return () => {
    state = (state * 48_271) % MODULUS
    return state / MODULUS
  }
}

const rate = (flags: readonly boolean[]) => flags.filter(Boolean).length / flags.length

/** Draws `items.length` indices with replacement and returns the flags at them. */
const resample = (items: readonly boolean[], next: () => number): boolean[] =>
  items.map(() => items[Math.floor(next() * items.length)] === true)

/** Nearest rank: the smallest value with at least `fraction` of the set at or below it. */
const percentile = (sorted: readonly number[], fraction: number) =>
  sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] ?? Number.NaN

const score = (judged: readonly Judged[], flagged: (result: Judged) => boolean): Scores => {
  const breaking = judged.filter((result) => result.breaks).map(flagged)
  const fine = judged.filter((result) => !result.breaks).map(flagged)
  const balanced = (positives: readonly boolean[], negatives: readonly boolean[]) =>
    (rate(positives) + 1 - rate(negatives)) / 2

  const next = seeded(judged.length)
  const samples = Array.from({ length: RESAMPLES }, () => balanced(resample(breaking, next), resample(fine, next)))
  const sorted = samples.toSorted((a, b) => a - b)

  return {
    balancedAccuracy: balanced(breaking, fine),
    balancedAccuracyInterval: [percentile(sorted, 0.025), percentile(sorted, 0.975)],
    caught: rate(breaking),
    falseFlags: rate(fine),
  }
}

/**
 * The report for one model on one refinement.
 *
 * Expects both kinds of case to be present, which `parseExamples` guarantees; with either missing,
 * every rate here is undefined, and that is a set to fix rather than a number to print.
 */
export const summarise = (judged: readonly Judged[], hasPrefilter: boolean): Metrics => {
  const byModel = (result: Judged) => result.pFlag >= 0.5
  const confident = judged.filter((result) => Math.max(result.pFlag, 1 - result.pFlag) >= CONFIDENT)
  const times = judged.map((result) => result.milliseconds).toSorted((a, b) => a - b)

  return {
    breaking: judged.filter((result) => result.breaks).length,
    brier: judged.reduce((sum, result) => sum + (result.pFlag - (result.breaks ? 1 : 0)) ** 2, 0) / judged.length,
    confident: {
      accuracy:
        confident.length === 0
          ? undefined
          : confident.filter((result) => byModel(result) === result.breaks).length / confident.length,
      count: confident.length,
      threshold: CONFIDENT,
    },
    examples: judged.length,
    latency: { max: times.at(-1) ?? Number.NaN, p50: percentile(times, 0.5), p95: percentile(times, 0.95) },
    model: score(judged, byModel),
    withPrefilter: hasPrefilter ? score(judged, (result) => result.prefiltered || byModel(result)) : undefined,
  }
}
