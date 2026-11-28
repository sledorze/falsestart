/**
 * `refinement.yml` and `examples.yml`: every inconsistency refused at load, because each one
 * would otherwise surface later as a measurement that looks fine.
 */
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { digestOf, parseExamples } from './examples.ts'
import { parseRefinement } from './refinement.ts'

const VALID = `
id: events-not-crud
summary: Events name a fact.
question:
  type: choice
  instructions: Classify this event.
  criteria:
    crud: a storage operation
    domain: null
flag: crud
prefilter:
  pattern: '^\\w*Updated\\s*\\{'
`

const refusal = (source: string) =>
  Effect.flip(parseRefinement(source, 'r.yml')).pipe(Effect.map((error) => error.message))

describe('reading refinement.yml', () => {
  it.effect('reads the question, the flag and a compiled prefilter', () =>
    Effect.gen(function* () {
      const refinement = yield* parseRefinement(VALID, 'r.yml')

      expect(refinement.id).toBe('events-not-crud')
      expect(refinement.flag).toBe('crud')
      expect(refinement.question.criteria).toEqual({ crud: 'a storage operation', domain: null })
      expect(refinement.prefilter?.test('OrderUpdated { order: Order }')).toBeTruthy()
      expect(refinement.prefilter?.test('OrderPlaced { orderId: OrderId }')).toBeFalsy()
    }),
  )

  it.effect('leaves the prefilter absent when none is declared', () =>
    Effect.gen(function* () {
      const refinement = yield* parseRefinement(VALID.replace(/prefilter:[\s\S]*$/, ''), 'r.yml')

      expect(refinement.prefilter).toBeUndefined()
    }),
  )

  it.effect('refuses YAML that does not parse, naming the file', () =>
    Effect.gen(function* () {
      expect(yield* refusal('id: [unclosed')).toMatch(/^r\.yml: invalid YAML/)
    }),
  )

  it.effect('refuses a document that is not a mapping: a list, a scalar, or nothing', () =>
    Effect.gen(function* () {
      for (const source of ['- a list', 'just text', '', '~']) {
        expect(yield* refusal(source)).toBe('r.yml: a refinement must be a YAML mapping')
      }
    }),
  )

  it.effect('refuses a prefilter with no pattern', () =>
    Effect.gen(function* () {
      expect(yield* refusal(VALID.replace(/pattern: .*/, 'other: x'))).toContain('pattern')
    }),
  )

  it.effect('refuses a question type it does not score', () =>
    Effect.gen(function* () {
      // `noul` and `score` are valid /v1/systemone types; a refinement has no defined flag for them.
      expect(yield* refusal(VALID.replace('type: choice', 'type: score'))).toContain('choice')
    }),
  )

  it.effect('refuses a question with a single option, whose every answer would be certain', () =>
    Effect.gen(function* () {
      expect(yield* refusal(VALID.replace('    domain: null\n', ''))).toBe(
        'r.yml: question.criteria needs at least two options',
      )
    }),
  )

  it.effect('refuses a flag that names no option, which would make every case "not flagged"', () =>
    Effect.gen(function* () {
      expect(yield* refusal(VALID.replace('flag: crud', 'flag: CRUD'))).toBe(
        'r.yml: flag "CRUD" is not one of the options (crud, domain)',
      )
    }),
  )

  it.effect('refuses a prefilter that does not compile', () =>
    Effect.gen(function* () {
      expect(yield* refusal(VALID.replace(/pattern: .*/, "pattern: '(unclosed'"))).toContain(
        'prefilter.pattern does not compile',
      )
    }),
  )
})

describe('reading examples.yml', () => {
  const examples = (lines: string) =>
    parseRefinement(VALID, 'r.yml').pipe(Effect.flatMap((refinement) => parseExamples(lines, 'e.yml', refinement)))

  const BOTH = `
- state: 'OrderUpdated { order: Order }'
  expect: crud
  source: synthetic
- state: 'OrderPlaced { orderId: OrderId }'
  expect: domain
`

  it.effect('reads both kinds of case and digests the bytes', () =>
    Effect.gen(function* () {
      const set = yield* examples(BOTH)

      expect(set.examples.map((example) => example.expect)).toEqual(['crud', 'domain'])
      expect(set.digest).toBe(digestOf(BOTH))
      expect(set.digest).toMatch(/^sha256:[\da-f]{64}$/)
    }),
  )

  it('gives a different digest for a different set, even by one character', () => {
    expect(digestOf(BOTH)).not.toBe(digestOf(`${BOTH} `))
  })

  it.effect('refuses an expected answer that is not an option, rather than counting it wrong', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(examples(BOTH.replace('expect: domain', 'expect: Domain')))

      expect(error.message).toBe('e.yml: expect must be one of crud, domain; got Domain')
    }),
  )

  it.effect('refuses a set with only one kind of case, which rewards a model that always says the same thing', () =>
    Effect.gen(function* () {
      const onlyBreaking = yield* Effect.flip(examples(BOTH.replace('expect: domain', 'expect: crud')))
      const onlyFine = yield* Effect.flip(examples(BOTH.replace('expect: crud', 'expect: domain')))

      expect(onlyBreaking.reason).toContain('needs cases that are "crud" and cases that are not')
      expect(onlyFine.reason).toContain('needs cases that are "crud" and cases that are not')
    }),
  )

  it.effect('names every unknown expected answer once', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        examples(
          `${BOTH}- { state: 'A { }', expect: Crud }\n- { state: 'B { }', expect: Crud }\n- { state: 'C { }', expect: x }\n`,
        ),
      )

      expect(error.reason).toBe('expect must be one of crud, domain; got Crud, x')
    }),
  )

  it.effect('refuses a case with no state', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(examples(`${BOTH}- { expect: crud }\n`))

      expect(error.reason).toContain('state')
    }),
  )

  it.effect('refuses a document that is not a list of cases', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(examples('state: alone'))

      expect(error.origin).toBe('e.yml')
    }),
  )

  it.effect('refuses YAML that does not parse', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(examples('- [unclosed'))

      expect(error.reason).toContain('invalid YAML')
    }),
  )
})
