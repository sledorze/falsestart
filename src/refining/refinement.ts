/**
 * A refinement: a judgement a pattern cannot make, asked of a decision model.
 *
 * A rule matches syntax. Some conventions are about MEANING — "an event names a business fact, not
 * a storage operation" — and no pattern separates `CustomerRelocated` from `AddressUpdated` without
 * also refusing `ItemRemovedFromCart`. A refinement states that judgement as one typed question,
 * asked of a model through the `/v1/systemone` protocol, together with the examples that measure
 * how well a given model answers it.
 *
 * The examples are not decoration. A model's answer to a question like this is a claim, and a claim
 * whose accuracy nobody measured on the machine that will run it is a guess; `falsestart calibrate`
 * exists so the number is written down before anyone relies on the answer.
 *
 * A refinement is a DIRECTORY, and the kind is the directory: `refinement.yml` holds the question,
 * `examples.yml` the labelled cases, `measurements/` what calibration observed. Adding a kind is
 * adding a directory, with no code to register — which is what lets a second kind sit beside the
 * first without this module knowing either.
 */
import { Data, Effect, Schema } from 'effect'
import { parse as parseYaml } from 'yaml'

export class RefinementError extends Data.TaggedError('RefinementError')<{
  readonly origin: string
  readonly reason: string
}> {
  override get message(): string {
    return `${this.origin}: ${this.reason}`
  }
}

/**
 * The one question a refinement asks.
 *
 * `choice` only. `/v1/systemone` also defines `noul` and `score`, and both are left out on purpose:
 * a refinement has to say which answer means "this code breaks the convention", and for a choice
 * that is one named option. Accepting the other types before anything needs them would mean
 * inventing that mapping for each, untested.
 */
const QuestionSchema = Schema.Struct({
  /** Option name to a description of when it applies. `null` sends the bare option name. */
  criteria: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
  instructions: Schema.NonEmptyString,
  type: Schema.Literal('choice'),
})

const PrefilterSchema = Schema.Struct({
  /** Tested against the state. A match decides `flag` without asking the model. */
  pattern: Schema.NonEmptyString,
})

const RefinementSchema = Schema.Struct({
  /** The option that means the code breaks the convention. Must be one of `question.criteria`. */
  flag: Schema.NonEmptyString,
  id: Schema.NonEmptyString,
  /**
   * A deterministic first step. Measured, not assumed: on the shipped event refinement, a suffix
   * pattern caught cases every model tried missed, and the combination beat either alone.
   */
  prefilter: Schema.optional(PrefilterSchema),
  question: QuestionSchema,
  summary: Schema.NonEmptyString,
})

export type Question = typeof QuestionSchema.Type

export interface Refinement {
  readonly flag: string
  readonly id: string
  readonly prefilter: RegExp | undefined
  readonly question: Question
  readonly summary: string
}

const isMapping = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const readYaml = (source: string, origin: string): Effect.Effect<unknown, RefinementError> =>
  Effect.try({
    catch: (cause) => new RefinementError({ origin, reason: `invalid YAML (${String(cause)})` }),
    try: (): unknown => parseYaml(source),
  })

const compilePattern = (pattern: string, origin: string): Effect.Effect<RegExp, RefinementError> =>
  Effect.try({
    catch: (cause) => new RefinementError({ origin, reason: `prefilter.pattern does not compile (${String(cause)})` }),
    try: () => new RegExp(pattern),
  })

/**
 * Parses `refinement.yml`.
 *
 * Fails closed on every inconsistency the schema cannot see, because each one would otherwise
 * surface as a measurement that looks fine: a `flag` naming no option makes every case "not
 * flagged", and a one-option question makes every answer certain.
 */
export const parseRefinement = (source: string, origin: string): Effect.Effect<Refinement, RefinementError> =>
  Effect.gen(function* () {
    const document = yield* readYaml(source, origin)
    if (!isMapping(document)) {
      return yield* new RefinementError({ origin, reason: 'a refinement must be a YAML mapping' })
    }

    const decoded = yield* Schema.decodeUnknownEffect(RefinementSchema)(document).pipe(
      Effect.mapError((error) => new RefinementError({ origin, reason: String(error) })),
    )

    const options = Object.keys(decoded.question.criteria)
    if (options.length < 2) {
      return yield* new RefinementError({ origin, reason: 'question.criteria needs at least two options' })
    }
    if (!options.includes(decoded.flag)) {
      return yield* new RefinementError({
        origin,
        reason: `flag "${decoded.flag}" is not one of the options (${options.join(', ')})`,
      })
    }

    const prefilter =
      decoded.prefilter === undefined ? undefined : yield* compilePattern(decoded.prefilter.pattern, origin)

    return {
      flag: decoded.flag,
      id: decoded.id,
      prefilter,
      question: decoded.question,
      summary: decoded.summary,
    }
  })
