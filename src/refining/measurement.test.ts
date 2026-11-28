/**
 * The stored record: that it round-trips, what it is called, how it reads — and, above all, that
 * writing one cannot clobber a file that is not one.
 */
import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { describe, expect, it, layer } from '@effect/vitest'
import type { Path } from 'effect'
import { Effect, FileSystem, Layer } from 'effect'
import type { Metrics } from './measure.ts'
import type { Measurement } from './measurement.ts'
import {
  measurementFileName,
  measurementText,
  parseMeasurement,
  renderMeasurement,
  storedMetrics,
  writeMeasurement,
} from './measurement.ts'

const metrics = (overrides: Partial<Metrics> = {}): Metrics => ({
  breaking: 34,
  brier: 0.0539812604,
  confident: { accuracy: 0.9787234042, count: 47, threshold: 0.9 },
  examples: 63,
  latency: { max: 489.4, p50: 266.5, p95: 305.2 },
  model: {
    balancedAccuracy: 0.9335699797,
    balancedAccuracyInterval: [0.86714, 0.98529],
    caught: 0.970588,
    falseFlags: 0.103448,
  },
  withPrefilter: {
    balancedAccuracy: 0.948275,
    balancedAccuracyInterval: [0.89655, 1],
    caught: 1,
    falseFlags: 0.103448,
  },
  ...overrides,
})

const measurement = (overrides: Partial<Measurement> = {}): Measurement => ({
  examples: { count: 63, digest: `sha256:${'ab'.repeat(32)}` },
  falsestart: '0.4.0',
  machine: { arch: 'arm64', cpu: 'Apple M4 Max', device: 'gpu', memoryGb: 64, platform: 'darwin' },
  measuredAt: '2026-11-28T20:04:03.860Z',
  metrics: storedMetrics(metrics()),
  model: { label: 'lev-Q5_K_M', reported: 'lev-Q5_K_M.gguf' },
  refinement: 'events-not-crud',
  ...overrides,
})

describe('the stored figures', () => {
  it('rounds rates to four places and latency to whole milliseconds', () => {
    const stored = storedMetrics(metrics())

    expect(stored.brier).toBe(0.054)
    expect(stored.model.balancedAccuracy).toBe(0.9336)
    expect(stored.model.balancedAccuracyInterval).toEqual([0.8671, 0.9853])
    expect(stored.withPrefilter?.caught).toBe(1)
    expect(stored.confident.accuracy).toBe(0.9787)
    expect(stored.latency).toEqual({ max: 489, p50: 267, p95: 305 })
  })

  it('omits what was never measured rather than writing an undefined', () => {
    const stored = storedMetrics(
      metrics({ confident: { accuracy: undefined, count: 0, threshold: 0.9 }, withPrefilter: undefined }),
    )

    expect(Object.keys(stored)).not.toContain('withPrefilter')
    expect(Object.keys(stored.confident)).not.toContain('accuracy')
  })
})

describe('the record', () => {
  it.effect('round-trips through YAML', () =>
    Effect.gen(function* () {
      const original = measurement()

      expect(yield* parseMeasurement(measurementText(original), 'm.yml')).toEqual(original)
    }),
  )

  it.effect('refuses a YAML file that is not a measurement, naming the path', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(parseMeasurement('rules: {}', 'falsestart.config.yml'))

      expect(error.message).toMatch(/^falsestart\.config\.yml: not a measurement/)
    }),
  )

  it.effect('refuses a record missing any part of its shape, at every level', () =>
    Effect.gen(function* () {
      const original = measurement()
      for (const path of [
        ['metrics', 'model', 'caught'],
        ['metrics', 'confident', 'threshold'],
        ['metrics', 'latency', 'p95'],
        ['machine', 'cpu'],
        ['examples', 'digest'],
        ['model', 'label'],
      ]) {
        const text = measurementText(original).replace(new RegExp(`^(\\s*)${path.at(-1)}:.*$`, 'm'), '$1removed: 0')
        const error = yield* Effect.flip(parseMeasurement(text, 'm.yml'))
        expect({ path, refused: error.reason.startsWith('not a measurement') }).toEqual({ path, refused: true })
      }
    }),
  )

  it.effect('refuses text that is not YAML', () =>
    Effect.gen(function* () {
      expect((yield* Effect.flip(parseMeasurement('a: [', 'm.yml'))).reason).toContain('invalid YAML')
    }),
  )

  it('is named by model, machine and device, in characters every filesystem keeps', () => {
    expect(measurementFileName(measurement())).toBe('lev-q5-k-m--apple-m4-max--gpu.yml')
    const odd = measurement({
      machine: { ...measurement().machine, device: 'CPU' },
      model: { label: '  Odd/Name: v2 ' },
    })
    expect(measurementFileName(odd)).toBe('odd-name-v2--apple-m4-max--cpu.yml')
  })

  it('gives two different (label, device) pairs two different files, however their dashes fall', () => {
    const named = (label: string, device: string) =>
      measurementFileName(measurement({ machine: { ...measurement().machine, device }, model: { label } }))

    expect(named('lev', 'q5-gpu')).not.toBe(named('lev-q5', 'gpu'))
  })

  it('never produces a nameless file, and cannot climb out of the directory', () => {
    const named = measurementFileName(
      measurement({ machine: { ...measurement().machine, cpu: '', device: 'Ⅻ' }, model: { label: '../../etc' } }),
    )

    expect(named).toBe('etc--unnamed--unnamed.yml')
  })
})

describe('the printed report', () => {
  const text = renderMeasurement(measurement(), 'Events name a fact.')

  it('leads with the refinement, the model and where it ran', () => {
    expect(text.split('\n').slice(0, 3)).toEqual([
      'events-not-crud — Events name a fact.',
      '  lev-Q5_K_M (lev-Q5_K_M.gguf) on Apple M4 Max, 64 GB, gpu',
      '  63 examples: 34 break it, 29 do not · sha256:abababababab',
    ])
  })

  it('prints exactly this report, line for line', () => {
    expect(text).toBe(
      [
        'events-not-crud — Events name a fact.',
        '  lev-Q5_K_M (lev-Q5_K_M.gguf) on Apple M4 Max, 64 GB, gpu',
        '  63 examples: 34 break it, 29 do not · sha256:abababababab',
        '',
        '                  balanced acc [95%]   caught   wrongly flagged',
        '  model alone     0.93 [0.87–0.99]      97%               10%',
        '  with prefilter  0.95 [0.90–1.00]     100%               10%',
        '',
        '  probabilities  Brier 0.054 · confident (≥0.9) on 47/63, 98% right',
        '  latency        p50 267 ms · p95 305 ms · max 489 ms',
        '',
      ].join('\n'),
    )
  })

  it('prints each score with its interval, caught and wrongly flagged', () => {
    expect(text).toContain('  model alone     0.93 [0.87–0.99]      97%               10%')
    expect(text).toContain('  with prefilter  0.95 [0.90–1.00]     100%               10%')
  })

  it('prints probability quality and latency', () => {
    expect(text).toContain('  probabilities  Brier 0.054 · confident (≥0.9) on 47/63, 98% right')
    expect(text).toContain('  latency        p50 267 ms · p95 305 ms · max 489 ms')
  })

  it('names the model once when the server reported nothing different, and drops the prefilter row without one', () => {
    const unconfident = metrics({
      confident: { accuracy: undefined, count: 0, threshold: 0.9 },
      withPrefilter: undefined,
    })
    const plain = renderMeasurement(measurement({ metrics: storedMetrics(unconfident), model: { label: 'lev' } }), 's')

    expect(plain).toContain('  lev on Apple M4 Max')
    expect(plain).not.toContain('with prefilter')
    expect(plain).toContain('never confident (≥0.9)')
    expect(renderMeasurement(measurement({ model: { label: 'lev', reported: 'lev' } }), 's')).toContain('  lev on ')
  })
})

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)

const inTemporaryDirectory = <A, E>(use: (root: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* use(yield* fs.makeTempDirectoryScoped({ prefix: 'falsestart-measurement-' }))
  }).pipe(Effect.scoped)

layer(platform)('writing a measurement', (scoped) => {
  scoped.effect('writes a new file, and replaces one that is already a measurement', () =>
    inTemporaryDirectory((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const target = `${root}/m.yml`

        yield* writeMeasurement(target, measurement())
        yield* writeMeasurement(target, measurement({ measuredAt: 'later' }))

        expect((yield* parseMeasurement(yield* fs.readFileString(target), target)).measuredAt).toBe('later')
      }),
    ),
  )

  scoped.effect('refuses to overwrite a file that is not a measurement, and leaves it byte-for-byte alone', () =>
    inTemporaryDirectory((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        // The adjacent, superficially similar file AGENTS.md asks a write path to be tested against:
        // valid YAML, a .yml name, sitting where a measurement could go.
        const config = `${root}/settings.yml`
        const original = 'rules:\n  no-as-any: { files: ["src/**"] }\n'
        yield* fs.writeFileString(config, original)

        const error = yield* Effect.flip(writeMeasurement(config, measurement()))

        expect(error.reason).toBe('exists and is not a measurement; refusing to overwrite it')
        expect(yield* fs.readFileString(config)).toBe(original)
      }),
    ),
  )

  scoped.effect('refuses a target that is not a .yml file, without creating it', () =>
    inTemporaryDirectory((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const error = yield* Effect.flip(writeMeasurement(`${root}/m.json`, measurement()))

        expect(error.reason).toBe('a measurement is written to a .yml file')
        expect(yield* fs.exists(`${root}/m.json`)).toBeFalsy()
      }),
    ),
  )

  scoped.effect('reports a directory that cannot be written to as a MeasurementError, not a defect', () =>
    inTemporaryDirectory((root) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(writeMeasurement(`${root}/missing/m.yml`, measurement()))

        expect(error._tag).toBe('MeasurementError')
      }),
    ),
  )

  scoped.effect('reports a target under a file, which cannot even be checked for, as a MeasurementError', () =>
    inTemporaryDirectory((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.writeFileString(`${root}/plain.txt`, 'a file, not a directory')

        const error = yield* Effect.flip(writeMeasurement(`${root}/plain.txt/m.yml`, measurement()))
        expect(error._tag).toBe('MeasurementError')
      }),
    ),
  )

  scoped.effect('reports an existing target it cannot read as a MeasurementError', () =>
    inTemporaryDirectory((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        // A directory named like the file: it exists, and reading it as text fails.
        yield* fs.makeDirectory(`${root}/m.yml`)

        const error = yield* Effect.flip(writeMeasurement(`${root}/m.yml`, measurement()))
        expect(error._tag).toBe('MeasurementError')
      }),
    ),
  )
})
