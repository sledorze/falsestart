/**
 * The `/v1/systemone` client, against a real server on a random port.
 *
 * The refusals are the point. A decision server that answers a different question — missing an
 * option, probabilities that do not sum to one, an error page — must fail the measurement, because
 * scoring it would print a confident number about nothing.
 */
import { describe, expect, it, layer, live } from '@effect/vitest'
import { Duration, Effect } from 'effect'
import { FetchHttpClient, HttpServerResponse } from 'effect/unstable/http'
import { answer, received, serverUrl, slowServer, systemOneServer } from '../testSupport/systemOne.ts'
import type { Question } from './refinement.ts'
import { readVerdict, systemOneJudge } from './judge.ts'

const question: Question = {
  criteria: { crud: 'a storage operation', domain: null },
  instructions: 'Classify this event.',
  type: 'choice',
}

describe('checking a response against the question', () => {
  it('returns the probabilities and the model the server named', () => {
    const verdict = readVerdict(
      { answers: { refinement: { probabilities: { crud: 0.75, domain: 0.25 } } }, model: 'lev' },
      question,
    )

    expect(verdict).toEqual({ model: 'lev', probabilities: { crud: 0.75, domain: 0.25 } })
  })

  it('refuses a response that answers no question by the id asked', () => {
    expect(readVerdict({ answers: { other: { probabilities: { crud: 1, domain: 0 } } } }, question)).toContain(
      'no answer for the question asked',
    )
  })

  it('names every missing option', () => {
    const three = { ...question, criteria: { crud: null, domain: null, unsure: null } }

    expect(readVerdict({ answers: { refinement: { probabilities: { crud: 1 } } } }, three)).toBe(
      'the answer has no probability for domain, unsure',
    )
  })

  it('refuses an answer missing one of the options', () => {
    expect(readVerdict({ answers: { refinement: { probabilities: { crud: 1 } } } }, question)).toBe(
      'the answer has no probability for domain',
    )
  })

  it('sums only the options asked, so a server adding its own keys is still answering', () => {
    const verdict = readVerdict(
      { answers: { refinement: { probabilities: { crud: 0.75, domain: 0.25, unsure: 0.5 } } } },
      question,
    )

    expect(verdict).toEqual({ model: undefined, probabilities: { crud: 0.75, domain: 0.25, unsure: 0.5 } })
  })

  it('refuses probabilities outside [0, 1] even when they sum to one', () => {
    // Scored, this printed a Brier of 1.17 — impossible for a probability — and exited 0.
    expect(readVerdict({ answers: { refinement: { probabilities: { crud: 1.5, domain: -0.5 } } } }, question)).toBe(
      'probabilities must lie in [0, 1]; got crud=1.5, domain=-0.5',
    )
    expect(readVerdict({ answers: { refinement: { probabilities: { crud: 1, domain: 0 } } } }, question)).toBeTypeOf(
      'object',
    )
  })

  it('refuses probabilities that do not sum to one, and accepts rounding noise', () => {
    const sum = (crud: number, domain: number) =>
      readVerdict({ answers: { refinement: { probabilities: { crud, domain } } } }, question)

    expect(sum(0.6, 0.6)).toBe('the probabilities sum to 1.2000, not 1')
    expect(sum(0.4, 0.4)).toBe('the probabilities sum to 0.8000, not 1')
    expect(sum(0.6, 0.4005)).toBeTypeOf('object')
    expect(sum(0.6, 0.3995)).toBeTypeOf('object')
  })
})

layer(systemOneServer(() => answer(0.75)))('a server that answers', (scoped) => {
  scoped.effect('posts the state and the question, under one id, to /v1/systemone', () =>
    Effect.gen(function* () {
      received.length = 0
      // Trailing slashes, however many, must not produce `//v1/systemone`.
      const judge = yield* systemOneJudge(`${yield* serverUrl}///`)
      const verdict = yield* judge('OrderUpdated { order: Order }', question)

      expect(verdict).toEqual({ model: 'test-model.gguf', probabilities: { crud: 0.75, domain: 0.25 } })
      expect(received).toEqual([{ questions: { refinement: question }, state: 'OrderUpdated { order: Order }' }])
    }),
  )
})

layer(systemOneServer(() => HttpServerResponse.text('model not loaded', { status: 503 })))(
  'a server that errors',
  (scoped) => {
    scoped.effect('fails the call, naming the endpoint, rather than scoring an error page', () =>
      Effect.gen(function* () {
        const url = yield* serverUrl
        const error = yield* Effect.flip((yield* systemOneJudge(url))('X { }', question))

        expect(error._tag).toBe('JudgeError')
        expect(error.message).toMatch(new RegExp(`^${url}: request failed`))
      }),
    )
  },
)

layer(systemOneServer(() => HttpServerResponse.jsonUnsafe({ answers: { refinement: { choice: 'crud' } } })))(
  'a server answering without probabilities',
  (scoped) => {
    scoped.effect('fails as not a /v1/systemone response, rather than reading a missing map', () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip((yield* systemOneJudge(yield* serverUrl))('X { }', question))

        expect(error.reason).toContain('not a /v1/systemone response')
      }),
    )
  },
)

layer(systemOneServer(() => HttpServerResponse.jsonUnsafe({ choices: [] })))(
  'a server speaking another protocol',
  (scoped) => {
    scoped.effect('fails with "not a /v1/systemone response"', () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip((yield* systemOneJudge(yield* serverUrl))('X { }', question))

        expect(error.reason).toContain('not a /v1/systemone response')
      }),
    )
  },
)

layer(
  systemOneServer(() =>
    HttpServerResponse.jsonUnsafe({ answers: { refinement: { probabilities: { crud: 0.9, domain: 0.9 } } } }),
  ),
)('a server answering with probabilities that are not one', (scoped) => {
  scoped.effect('fails with the protocol check rather than returning the numbers', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip((yield* systemOneJudge(yield* serverUrl))('X { }', question))

      expect(error.reason).toBe('the probabilities sum to 1.8000, not 1')
    }),
  )
})

describe('a server that accepts and does not answer in time', () => {
  // `live`: under `effect` the test clock never advances, so neither the delay nor the timeout fires.
  live('fails the call after the timeout, saying so', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        (yield* systemOneJudge(yield* serverUrl, Duration.millis(50)))('X { }', question),
      )

      expect(error.reason).toBe('no answer within 50ms')
    }).pipe(Effect.provide(slowServer('2 seconds'))),
  )
})

describe('an endpoint nothing listens on', () => {
  it.effect('fails the call rather than hanging or defecting', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        systemOneJudge('http://127.0.0.1:9').pipe(
          Effect.flatMap((judge) => judge('X { }', question)),
          Effect.provide(FetchHttpClient.layer),
        ),
      )

      expect(error.reason).toContain('request failed')
    }),
  )
})
