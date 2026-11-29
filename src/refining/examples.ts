/**
 * The labelled cases a refinement is measured against.
 *
 * Positives AND negatives, and both are required: a set with only violations rewards a model that
 * flags everything, which on a hook is the worst model available — blocking good code is what
 * teaches people to route around the guard.
 *
 * The digest is what ties a stored measurement to the cases that produced it. Change one example
 * and every number measured before it describes a set that no longer exists; the digest is how a
 * reader, or a test, can tell.
 */
import { createHash } from 'node:crypto'
import { Effect, Schema } from 'effect'
import type { Refinement } from './refinement.ts'
import { readYaml, RefinementError } from './refinement.ts'

const ExampleSchema = Schema.Struct({
  /** The option a correct answer picks. */
  expect: Schema.NonEmptyString,
  /** Where the case came from, so a reader can weigh it. Not used in scoring. */
  source: Schema.optional(Schema.String),
  /** What the model is shown: the compact declaration a selector extracts, not a whole file. */
  state: Schema.NonEmptyString,
})

export type Example = typeof ExampleSchema.Type

export interface ExampleSet {
  /** `sha256:` of the file's bytes. */
  readonly digest: string
  readonly examples: readonly Example[]
}

export const digestOf = (source: string): string => `sha256:${createHash('sha256').update(source).digest('hex')}`

/**
 * Parses `examples.yml` against the refinement it belongs to.
 *
 * An `expect` naming no option is refused rather than counted wrong: it would lower every model's
 * score by the same amount and look like a hard case.
 */
export const parseExamples = (
  source: string,
  origin: string,
  refinement: Refinement,
): Effect.Effect<ExampleSet, RefinementError> =>
  Effect.gen(function* () {
    const document = yield* readYaml(source, origin)
    const examples = yield* Schema.decodeUnknownEffect(Schema.Array(ExampleSchema))(document).pipe(
      Effect.mapError((error) => new RefinementError({ origin, reason: String(error) })),
    )

    const options = Object.keys(refinement.question.criteria)
    const unknown = examples.filter((example) => !options.includes(example.expect))
    if (unknown.length > 0) {
      return yield* new RefinementError({
        origin,
        reason: `expect must be one of ${options.join(', ')}; got ${[...new Set(unknown.map((example) => example.expect))].join(', ')}`,
      })
    }

    const flagged = examples.filter((example) => example.expect === refinement.flag).length
    if (flagged === 0 || flagged === examples.length) {
      return yield* new RefinementError({
        origin,
        reason: `needs cases that are "${refinement.flag}" and cases that are not; a one-sided set rewards a model that always gives the same answer`,
      })
    }

    return { digest: digestOf(source), examples }
  })
