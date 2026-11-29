/**
 * The arithmetic of a measurement, on cases whose right answer is worked out by hand.
 *
 * The classic way a scorer lies is by being right on a balanced set and wrong on a lopsided one,
 * or by quietly treating "confident" as "correct". Each case below is built so one of those
 * mistakes would change the number.
 */
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import type { Judge } from './judge.ts'
import type { Judged } from './measure.ts'
import { judgeAll, summarise } from './measure.ts'
import type { Refinement } from './refinement.ts'

const judged = (breaks: boolean, pFlag: number, extra: Partial<Judged> = {}): Judged => ({
  breaks,
  milliseconds: 10,
  pFlag,
  prefiltered: false,
  state: '',
  ...extra,
})

describe('scoring judged cases', () => {
  // 4 breaking cases, 2 caught; 2 fine cases, 1 wrongly flagged. Lopsided on purpose: plain
  // accuracy is 3/6 = 0.5 here, balanced accuracy is (0.5 + 0.5) / 2 = 0.5 too — so the second
  // set below, where they differ, is what separates the two formulas.
  const mixed = [
    judged(true, 0.9),
    judged(true, 0.6),
    judged(true, 0.2),
    judged(true, 0.1),
    judged(false, 0.7),
    judged(false, 0.05),
  ]

  it('reports caught and wrongly-flagged as separate rates, with the counts behind them', () => {
    const { breaking, examples, model } = summarise(mixed, false)

    expect({ breaking, examples }).toEqual({ breaking: 4, examples: 6 })

    expect(model.caught).toBe(0.5)
    expect(model.falseFlags).toBe(0.5)
    expect(model.balancedAccuracy).toBe(0.5)
  })

  it('weights the classes equally, so flagging everything scores 0.5 however lopsided the set', () => {
    const lopsided = [judged(true, 1), judged(true, 1), judged(true, 1), judged(false, 1)]
    const { model } = summarise(lopsided, false)

    // Plain accuracy would be 0.75 for a model that has learned nothing.
    expect(model.balancedAccuracy).toBe(0.5)
    expect(model.caught).toBe(1)
    expect(model.falseFlags).toBe(1)
  })

  it('treats exactly one half as flagged', () => {
    expect(summarise([judged(true, 0.5), judged(false, 0.49)], false).model.balancedAccuracy).toBe(1)
  })

  it('computes Brier as the mean squared distance from the truth', () => {
    // (0.1² + 0.4² + 0.8² + 0.9² + 0.7² + 0.05²) / 6
    const expected = (0.01 + 0.16 + 0.64 + 0.81 + 0.49 + 0.0025) / 6

    expect(summarise(mixed, false).brier).toBeCloseTo(expected, 12)
  })

  it('counts confidence on either side of the line, and scores only those answers', () => {
    const { confident } = summarise(mixed, false)

    // 0.9, 0.1 and 0.05 are confident; 0.9 and 0.05 are right, 0.1 (a breaking case) is wrong.
    expect(confident.count).toBe(3)
    expect(confident.accuracy).toBeCloseTo(2 / 3, 12)
    expect(confident.threshold).toBe(0.9)
  })

  it('reports no confident accuracy at all, rather than 0 or 1, when the model is never confident', () => {
    expect(summarise([judged(true, 0.6), judged(false, 0.4)], false).confident).toEqual({
      accuracy: undefined,
      count: 0,
      threshold: 0.9,
    })
  })

  it('takes latency percentiles over every call, whatever order the calls finished in', () => {
    // Reversed, so a percentile read off the unsorted list would be wrong at every point.
    const timed = Array.from({ length: 20 }, (_, index) => judged(index % 2 === 0, 0.5, { milliseconds: 20 - index }))

    // Nearest rank: p50 of 1…20 is 10 and p95 is 19 — not 11 and 20, one rank high, as floor(p·n) read.
    expect(summarise(timed, false).latency).toEqual({ max: 20, p50: 10, p95: 19 })
  })

  it('adds the prefilter only when the refinement declares one, and lets it flag what the model missed', () => {
    const withPattern = [judged(true, 0.1, { prefiltered: true }), judged(true, 0.1), judged(false, 0.1)]

    expect(summarise(withPattern, false).withPrefilter).toBeUndefined()
    expect(summarise(withPattern, true).withPrefilter?.caught).toBe(0.5)
    expect(summarise(withPattern, true).model.caught).toBe(0)
  })

  it('pins the interval exactly, so a change to the resampling cannot pass unnoticed', () => {
    // Seeded: these are the values this seed and this set give. A different generator, seed,
    // ordering or resample would move them.
    expect(summarise(mixed, false).model.balancedAccuracyInterval).toEqual([0.125, 0.875])
  })

  it('brackets the point with a reproducible interval', () => {
    const first = summarise(mixed, false).model.balancedAccuracyInterval
    const second = summarise(mixed, false).model.balancedAccuracyInterval

    expect(first).toEqual(second)
    expect(first[0]).toBeLessThanOrEqual(0.5)
    expect(first[1]).toBeGreaterThanOrEqual(0.5)
    expect(first[0]).toBeLessThan(first[1])
  })

  it('reads the lower value of an even pair as its median, never the upper', () => {
    const pair = [judged(true, 1, { milliseconds: 20 }), judged(false, 0, { milliseconds: 10 })]

    expect(summarise(pair, false).latency).toEqual({ max: 20, p50: 10, p95: 20 })
  })

  it('reports latency as NaN, not 0, for a set with nothing in it', () => {
    // parseExamples refuses such a set; this pins what the arithmetic does if one ever got through,
    // so it cannot pass for a fast model.
    expect(summarise([], false).latency).toEqual({ max: Number.NaN, p50: Number.NaN, p95: Number.NaN })
  })

  it('collapses the interval when every resample is the same', () => {
    const perfect = [judged(true, 1), judged(true, 1), judged(false, 0), judged(false, 0)]

    expect(summarise(perfect, false).model.balancedAccuracyInterval).toEqual([1, 1])
  })
})

describe('asking the model about every example', () => {
  const refinement: Refinement = {
    flag: 'crud',
    id: 'r',
    prefilter: /Updated/,
    question: { criteria: { crud: null, domain: null }, instructions: 'q', type: 'choice' },
    summary: 's',
  }

  it.effect('asks every example in order, timing each call and keeping the first model name', () =>
    Effect.gen(function* () {
      const asked: string[] = []
      let call = 0
      const judge: Judge = (state) =>
        Effect.gen(function* () {
          asked.push(state)
          call += 1
          // The clock is the test clock: advancing it IS the call taking that long.
          yield* TestClock.adjust(`${call * 100} millis`)
          return { model: call === 1 ? 'first' : 'second', probabilities: { crud: 0.25, domain: 0.75 } }
        })

      const { judged: results, model } = yield* judgeAll(
        refinement,
        [
          { expect: 'crud', state: 'OrderUpdated { }' },
          { expect: 'domain', state: 'OrderPlaced { }' },
        ],
        judge,
      )

      expect(asked).toEqual(['OrderUpdated { }', 'OrderPlaced { }'])
      expect(model).toBe('first')
      expect(results).toEqual([
        { breaks: true, milliseconds: 100, pFlag: 0.25, prefiltered: true, state: 'OrderUpdated { }' },
        { breaks: false, milliseconds: 200, pFlag: 0.25, prefiltered: false, state: 'OrderPlaced { }' },
      ])
    }),
  )

  it.effect('reads a missing flag probability as 0 and an absent prefilter as never matching', () =>
    Effect.gen(function* () {
      const judge: Judge = () => Effect.succeed({ model: undefined, probabilities: { domain: 1 } })
      const { judged: results, model } = yield* judgeAll(
        { ...refinement, prefilter: undefined },
        [{ expect: 'crud', state: 'OrderUpdated { }' }],
        judge,
      )

      expect(model).toBeUndefined()
      expect(results[0]?.pFlag).toBe(0)
      expect(results[0]?.prefiltered).toBeFalsy()
    }),
  )
})
