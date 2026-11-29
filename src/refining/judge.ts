/**
 * Asking a decision model one question, over `/v1/systemone`.
 *
 * The protocol, not a model. `/v1/systemone` is TypeSafe's System One API, which llama.cpp's
 * `llama-server` also serves for every decision model it loads (OpenJev, lev, Laya and others) —
 * so one client reaches a hosted model and a local one alike, and which model, under which licence,
 * on which hardware, stays the caller's decision rather than this package's.
 *
 * A decision model returns a probability for every option in one forward pass and generates no
 * text. That is the whole reason it is fast enough to consider at all, and it is also why the
 * answer is validated here rather than trusted: probabilities that do not cover the options asked,
 * or do not sum to one, are a server answering a different question, and scoring them would turn a
 * protocol mismatch into a confident-looking measurement.
 */
import { Data, Duration, Effect, Schema } from 'effect'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/unstable/http'
import type { Question } from './refinement.ts'

export class JudgeError extends Data.TaggedError('JudgeError')<{
  readonly endpoint: string
  readonly reason: string
}> {
  override get message(): string {
    return `${this.endpoint}: ${this.reason}`
  }
}

export interface Verdict {
  /** The model's own name for itself, when the server reports one. */
  readonly model: string | undefined
  /** One probability per option, summing to one. */
  readonly probabilities: Readonly<Record<string, number>>
}

export type Judge = (state: string, question: Question) => Effect.Effect<Verdict, JudgeError>

const QUESTION_ID = 'refinement'

const AnswerSchema = Schema.Struct({ probabilities: Schema.Record(Schema.String, Schema.Number) })

const ResponseSchema = Schema.Struct({
  answers: Schema.Record(Schema.String, AnswerSchema),
  model: Schema.optional(Schema.String),
})

export type SystemOneResponse = typeof ResponseSchema.Type

/** How far from one a probability sum may drift before it is a different question's answer. */
const SUM_TOLERANCE = 1e-3

/**
 * The verdict a response carries, or why it is not one.
 *
 * Pure and exported so the protocol checks are tested without a server — the server-backed test
 * proves the wiring, this proves the refusals.
 */
export const readVerdict = (response: SystemOneResponse, question: Question): Verdict | string => {
  const answer = response.answers[QUESTION_ID]
  if (answer === undefined) {
    return `the response has no answer for the question asked`
  }

  const options = Object.keys(question.criteria)
  const missing = options.filter((option) => answer.probabilities[option] === undefined)
  if (missing.length > 0) {
    return `the answer has no probability for ${missing.join(', ')}`
  }

  // Each one in [0, 1], not only the sum: `{crud: 1.5, domain: -0.5}` sums to one, and scored it
  // printed a Brier of 1.17 — a number no probability can produce — with exit 0.
  const outOfRange = Object.entries(answer.probabilities).filter(
    ([option, probability]) => options.includes(option) && !(probability >= 0 && probability <= 1),
  )
  if (outOfRange.length > 0) {
    return `probabilities must lie in [0, 1]; got ${outOfRange.map(([option, probability]) => `${option}=${probability}`).join(', ')}`
  }

  // Only the options asked: a server may add its own keys, and those are not part of this answer.
  const total = Object.entries(answer.probabilities)
    .filter(([option]) => options.includes(option))
    .reduce((sum, [, probability]) => sum + probability, 0)
  if (Math.abs(total - 1) > SUM_TOLERANCE) {
    return `the probabilities sum to ${total.toFixed(4)}, not 1`
  }

  return { model: response.model, probabilities: answer.probabilities }
}

/**
 * A `Judge` backed by the server at `endpoint` — its base URL, e.g. `http://127.0.0.1:8080`.
 */
/**
 * How long one call may take before it is a failure. A server that accepts the connection and never
 * answers would otherwise stall the run on every example, with nothing printed.
 */
export const DEFAULT_TIMEOUT: Duration.Duration = Duration.seconds(60)

export const systemOneJudge = (
  endpoint: string,
  timeout: Duration.Duration = DEFAULT_TIMEOUT,
): Effect.Effect<Judge, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    const url = `${endpoint.replace(/\/+$/, '')}/v1/systemone`
    const failure = (reason: string) => new JudgeError({ endpoint, reason })

    return (state, question) =>
      Effect.gen(function* () {
        // A defect rather than a JudgeError: the body is a string and a question decoded from YAML,
        // so an encoding failure is a bug here, not something a server or a user can cause.
        const request = yield* HttpClientRequest.bodyJson(HttpClientRequest.post(url), {
          questions: { [QUESTION_ID]: question },
          state,
        }).pipe(Effect.orDie)

        const response = yield* client.execute(request).pipe(
          Effect.mapError((error) => failure(`request failed (${error.message})`)),
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () => Effect.fail(failure(`no answer within ${Duration.format(timeout)}`)),
          }),
        )

        const body = yield* HttpClientResponse.schemaBodyJson(ResponseSchema)(response).pipe(
          Effect.mapError((error) => failure(`not a /v1/systemone response (${String(error)})`)),
        )

        const verdict = readVerdict(body, question)
        return typeof verdict === 'string' ? yield* failure(verdict) : verdict
      })
  })
