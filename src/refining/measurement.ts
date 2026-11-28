/**
 * A measurement, as it is stored and as it is read.
 *
 * Stored beside the refinement it measures, one file per model per machine, because a number
 * without its conditions is not reusable: latency is a property of the hardware, accuracy of the
 * model AND the quantisation AND the example set. The record carries all of them, and the example
 * set by digest, so a measurement of cases that have since changed says so instead of passing for
 * current.
 *
 * Writing is scoped structurally, as AGENTS.md requires of any path that writes to a file a person
 * may own: the target must end in `.yml`, and if it already exists it must already BE a
 * measurement. A path that happens to name someone's config is refused, not overwritten.
 */
import { Data, Effect, FileSystem, Schema } from 'effect'
import { stringify } from 'yaml'
import type { Metrics, Scores } from './measure.ts'
import { readYaml } from './refinement.ts'

export class MeasurementError extends Data.TaggedError('MeasurementError')<{
  readonly path: string
  readonly reason: string
}> {
  override get message(): string {
    return `${this.path}: ${this.reason}`
  }
}

const ScoresSchema = Schema.Struct({
  balancedAccuracy: Schema.Number,
  balancedAccuracyInterval: Schema.Tuple([Schema.Number, Schema.Number]),
  caught: Schema.Number,
  falseFlags: Schema.Number,
})

const MetricsSchema = Schema.Struct({
  breaking: Schema.Number,
  brier: Schema.Number,
  confident: Schema.Struct({
    accuracy: Schema.optional(Schema.Number),
    count: Schema.Number,
    threshold: Schema.Number,
  }),
  examples: Schema.Number,
  latency: Schema.Struct({ max: Schema.Number, p50: Schema.Number, p95: Schema.Number }),
  model: ScoresSchema,
  withPrefilter: Schema.optional(ScoresSchema),
})

const MachineSchema = Schema.Struct({
  arch: Schema.String,
  cpu: Schema.String,
  /** Whether the model ran on a GPU — the single largest factor in latency, so it is recorded, not inferred. */
  device: Schema.String,
  memoryGb: Schema.Number,
  platform: Schema.String,
})

const MeasurementSchema = Schema.Struct({
  examples: Schema.Struct({ count: Schema.Number, digest: Schema.String }),
  falsestart: Schema.String,
  machine: MachineSchema,
  measuredAt: Schema.String,
  metrics: MetricsSchema,
  model: Schema.Struct({
    /** What the person running calibration called it — usually the file, e.g. `lev-Q5_K_M`. */
    label: Schema.String,
    /** What the server said it was, when it said. */
    reported: Schema.optional(Schema.String),
  }),
  refinement: Schema.String,
})

export type Machine = typeof MachineSchema.Type
export type Measurement = typeof MeasurementSchema.Type

/**
 * Four places for rates and whole milliseconds for latency. Anything finer is far inside the
 * interval on sets this size, so it is noise — and noise in a committed file is a diff on every run.
 */
const rounded = (value: number) => Math.round(value * 10_000) / 10_000

const roundedScores = (scores: Scores): Scores => ({
  balancedAccuracy: rounded(scores.balancedAccuracy),
  balancedAccuracyInterval: [rounded(scores.balancedAccuracyInterval[0]), rounded(scores.balancedAccuracyInterval[1])],
  caught: rounded(scores.caught),
  falseFlags: rounded(scores.falseFlags),
})

/**
 * `Metrics` as stored: rounded, and with an absent optional omitted rather than written, since
 * YAML has no `undefined`.
 */
export const storedMetrics = (metrics: Metrics): Measurement['metrics'] => {
  const { confident, latency, withPrefilter } = metrics
  return {
    breaking: metrics.breaking,
    brier: rounded(metrics.brier),
    confident: {
      count: confident.count,
      threshold: confident.threshold,
      ...(confident.accuracy === undefined ? {} : { accuracy: rounded(confident.accuracy) }),
    },
    examples: metrics.examples,
    latency: { max: Math.round(latency.max), p50: Math.round(latency.p50), p95: Math.round(latency.p95) },
    model: roundedScores(metrics.model),
    ...(withPrefilter === undefined ? {} : { withPrefilter: roundedScores(withPrefilter) }),
  }
}

export const measurementText = (measurement: Measurement): string => stringify(measurement)

export const parseMeasurement = (source: string, path: string): Effect.Effect<Measurement, MeasurementError> =>
  readYaml(source, path).pipe(
    Effect.mapError((error) => new MeasurementError({ path, reason: error.reason })),
    Effect.flatMap((document) =>
      Schema.decodeUnknownEffect(MeasurementSchema)(document).pipe(
        Effect.mapError((error) => new MeasurementError({ path, reason: `not a measurement (${String(error)})` })),
      ),
    ),
  )

/** A file name that sorts by refinement, model, then machine, and survives every filesystem. */
/** One field of a file name: lowercase letters and digits, single dashes, never empty. */
const slug = (field: string) =>
  field
    .toLowerCase()
    .replaceAll(/[^\da-z]+/g, '-')
    .replaceAll(/^-|-$/g, '') || 'unnamed'

/**
 * Fields are slugged one at a time and joined by `--`, which no slug contains, so two different
 * (label, cpu, device) triples can never share a file: `lev` on `q5-gpu` and `lev-q5` on `gpu`
 * did, when the whole name was slugged at once, and the second run overwrote the first.
 */
export const measurementFileName = (measurement: Measurement): string =>
  `${[measurement.model.label, measurement.machine.cpu, measurement.machine.device].map(slug).join('--')}.yml`

export const writeMeasurement = (
  path: string,
  measurement: Measurement,
): Effect.Effect<void, MeasurementError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const refuse = (reason: string) => new MeasurementError({ path, reason })

    if (!path.endsWith('.yml')) {
      return yield* refuse('a measurement is written to a .yml file')
    }

    const exists = yield* fs.exists(path).pipe(Effect.mapError((error) => refuse(error.message)))
    if (exists) {
      const current = yield* fs.readFileString(path).pipe(Effect.mapError((error) => refuse(error.message)))
      yield* parseMeasurement(current, path).pipe(
        Effect.mapError(() => refuse('exists and is not a measurement; refusing to overwrite it')),
      )
    }

    yield* fs
      .writeFileString(path, measurementText(measurement))
      .pipe(Effect.mapError((error) => refuse(error.message)))
  })

const percent = (value: number) => `${Math.round(value * 100)}%`
const fixed = (value: number) => value.toFixed(2)

const scoreRow = (name: string, scores: Scores) =>
  `  ${name.padEnd(16)}${fixed(scores.balancedAccuracy)} [${fixed(scores.balancedAccuracyInterval[0])}–${fixed(
    scores.balancedAccuracyInterval[1],
  )}]${percent(scores.caught).padStart(9)}${percent(scores.falseFlags).padStart(18)}`

/**
 * The report a person reads. Every rate beside the counts it came from, and the interval beside
 * the point, because on sets this size the interval is most of the information.
 */
export const renderMeasurement = (measurement: Measurement, summary: string): string => {
  const { examples, machine, metrics, model } = measurement
  const named =
    model.reported === undefined || model.reported === model.label ? model.label : `${model.label} (${model.reported})`
  const confident =
    metrics.confident.accuracy === undefined
      ? `never confident (≥${metrics.confident.threshold})`
      : `confident (≥${metrics.confident.threshold}) on ${metrics.confident.count}/${metrics.examples}, ${percent(metrics.confident.accuracy)} right`

  return [
    `${measurement.refinement} — ${summary}`,
    `  ${named} on ${machine.cpu}, ${machine.memoryGb} GB, ${machine.device}`,
    `  ${metrics.examples} examples: ${metrics.breaking} break it, ${metrics.examples - metrics.breaking} do not · ${examples.digest.slice(0, 19)}`,
    '',
    `  ${''.padEnd(16)}balanced acc [95%]   caught   wrongly flagged`,
    scoreRow('model alone', metrics.model),
    ...(metrics.withPrefilter === undefined ? [] : [scoreRow('with prefilter', metrics.withPrefilter)]),
    '',
    `  probabilities  Brier ${metrics.brier.toFixed(3)} · ${confident}`,
    `  latency        p50 ${Math.round(metrics.latency.p50)} ms · p95 ${Math.round(metrics.latency.p95)} ms · max ${Math.round(metrics.latency.max)} ms`,
    '',
  ].join('\n')
}
