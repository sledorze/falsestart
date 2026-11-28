/**
 * Discovery and the whole calibration run, on real directories and a real server.
 *
 * Also the shipped refinements themselves: that they load, and that every measurement stored
 * beside them was taken on the examples they ship NOW — a measurement of a set that has since
 * changed is the stale number this design exists to make visible.
 */
import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import type { Path } from 'effect'
import { Effect, FileSystem, Layer } from 'effect'
import { HttpServerResponse } from 'effect/unstable/http'
import { serverUrl, systemOneServer } from '../testSupport/systemOne.ts'
import { reportedName, runCalibration } from './calibrate.ts'
import { loadRefinements } from './catalogue.ts'
import { digestOf } from './examples.ts'
import { parseMeasurement } from './measurement.ts'

const REFINEMENT = `id: events
summary: Events name a fact.
question:
  type: choice
  instructions: Classify this event.
  criteria: { crud: a storage operation, domain: a business fact }
flag: crud
prefilter: { pattern: 'Updated' }
`

const EXAMPLES = `- { state: 'OrderUpdated { order: Order }', expect: crud }
- { state: 'OrderPlaced { orderId: OrderId }', expect: domain }
`

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)

/** One refinement under `<root>/<name>`, optionally beside a directory that is not one. */
const tree = <A, E, R>(
  use: (root: string) => Effect.Effect<A, E, R | FileSystem.FileSystem | Path.Path>,
  location: (root: string) => string = (root) => root,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const temporary = yield* fs.makeTempDirectoryScoped({ prefix: 'falsestart-refinements-' })
    const root = location(temporary)
    yield* fs.makeDirectory(`${root}/events`, { recursive: true })
    yield* fs.writeFileString(`${root}/events/refinement.yml`, REFINEMENT)
    yield* fs.writeFileString(`${root}/events/examples.yml`, EXAMPLES)
    return yield* use(root)
  }).pipe(Effect.scoped)

const request = (root: string, endpoint: string | undefined, overrides: Record<string, unknown> = {}) => ({
  device: 'gpu',
  endpoint,
  falsestart: '9.9.9',
  label: undefined,
  list: false,
  machine: { arch: 'arm64', cpu: 'Test CPU', memoryGb: 8, platform: 'darwin' },
  measuredAt: '2026-11-28T00:00:00.000Z',
  only: undefined,
  root,
  write: false,
  ...overrides,
})

/** Answers "crud" exactly when the state mentions Updated — a model that is right on this set. */
const rightModel = systemOneServer((body) => {
  const state = typeof body === 'object' && body !== null && 'state' in body ? String(body.state) : ''
  const pCrud = state.includes('Updated') ? 0.75 : 0.25
  return HttpServerResponse.jsonUnsafe({
    answers: { refinement: { probabilities: { crud: pCrud, domain: 1 - pCrud } } },
    model: '/Users/someone/models/tiny.gguf',
  })
})

layer(Layer.mergeAll(platform, rightModel))('runCalibration', (it) => {
  it.effect('measures every refinement and prints the report, naming the model without its directories', () =>
    tree((root) =>
      Effect.gen(function* () {
        const text = yield* runCalibration(request(root, yield* serverUrl))

        expect(text).toContain('events — Events name a fact.')
        expect(text).toContain('  tiny.gguf on Test CPU, 8 GB, gpu')
        expect(text).toContain('  model alone     1.00 [1.00–1.00]     100%                0%')
        expect(text).not.toContain('/Users/someone')
        expect(text).not.toContain('stored')
      }),
    ),
  )

  it.effect(
    'measures several refinements in one run, each in its own report, and scores a prefilter only where declared',
    () =>
      tree((root) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          yield* fs.makeDirectory(`${root}/plain`)
          yield* fs.writeFileString(
            `${root}/plain/refinement.yml`,
            REFINEMENT.replace('id: events', 'id: plain').replace(/prefilter:.*\n/, ''),
          )
          yield* fs.writeFileString(`${root}/plain/examples.yml`, EXAMPLES)

          const text = yield* runCalibration(request(root, yield* serverUrl))
          const [events, plain] = text.split('\nplain — ')

          expect(events).toContain('with prefilter')
          expect(plain).toBeDefined()
          expect(plain).not.toContain('with prefilter')
          expect(plain).toContain('model alone')
        }),
      ),
  )

  it.effect('lists, rather than measures, when asked to list even with an endpoint at hand', () =>
    tree((root) =>
      Effect.gen(function* () {
        expect(yield* runCalibration(request(root, yield* serverUrl, { list: true }))).toBe(
          'events — no measurements stored\n',
        )
      }),
    ),
  )

  it.effect('writes into a measurements/ directory that already exists', () =>
    tree((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* runCalibration(request(root, yield* serverUrl, { label: 'one', write: true }))
        yield* runCalibration(request(root, yield* serverUrl, { label: 'two', write: true }))

        expect((yield* fs.readDirectory(`${root}/events/measurements`)).toSorted()).toEqual([
          'one--test-cpu--gpu.yml',
          'two--test-cpu--gpu.yml',
        ])
      }),
    ),
  )

  it.effect('with --write, stores one record beside the refinement and says where', () =>
    tree((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const text = yield* runCalibration(request(root, yield* serverUrl, { label: 'tiny-Q4', write: true }))
        const target = `${root}/events/measurements/tiny-q4--test-cpu--gpu.yml`

        expect(text).toContain(`  stored ${target}`)
        const stored = yield* parseMeasurement(yield* fs.readFileString(target), target)
        expect(stored.model).toEqual({ label: 'tiny-Q4', reported: 'tiny.gguf' })
        expect(stored.examples).toEqual({ count: 2, digest: digestOf(EXAMPLES) })
        expect(stored.machine.device).toBe('gpu')
        expect(stored.falsestart).toBe('9.9.9')
      }),
    ),
  )

  it.effect('refuses --write for refinements inside node_modules, and writes nothing there', () =>
    tree(
      (root) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const error = yield* Effect.flip(runCalibration(request(root, yield* serverUrl, { write: true })))

          expect(error.reason).toContain('is inside node_modules, which the next install replaces')
          // The way out, as a command to paste: the root to copy, not just the word "copy".
          const real = yield* fs.realPath(root)
          expect(error.reason).toContain(`cp -R '${real}/.' ./refinements, then pass --refinements ./refinements`)
          expect(yield* fs.exists(`${root}/events/measurements`)).toBeFalsy()
        }),
      (temporary) => `${temporary}/node_modules/@sledorze/falsestart/refinements`,
    ),
  )

  it.effect('refuses --write through a symlink that leads into node_modules, judging the real path', () =>
    tree(
      (installedRoot) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          // The same directory, reached by a name with no node_modules in it — which a relative
          // `--refinements` run from inside a package also is.
          const alias = `${installedRoot}/../../../alias`
          yield* fs.symlink(installedRoot, alias)

          const error = yield* Effect.flip(runCalibration(request(alias, yield* serverUrl, { write: true })))

          expect(error.reason).toContain('/node_modules/x/refinements/events is inside node_modules')
          expect(yield* fs.exists(`${installedRoot}/events/measurements`)).toBeFalsy()
        }),
      (temporary) => `${temporary}/node_modules/x/refinements`,
    ),
  )

  it.effect('measures, without writing, refinements inside node_modules', () =>
    tree(
      (root) =>
        Effect.gen(function* () {
          expect(yield* runCalibration(request(root, yield* serverUrl))).toContain('model alone')
        }),
      (temporary) => `${temporary}/node_modules/x/refinements`,
    ),
  )

  it.effect('is not fooled by a directory whose name merely starts with node_modules', () =>
    tree(
      (root) =>
        Effect.gen(function* () {
          expect(yield* runCalibration(request(root, yield* serverUrl, { write: true }))).toContain('stored')
        }),
      (temporary) => `${temporary}/node_modules-tools/refinements`,
    ),
  )

  it.effect('lists stored measurements, and flags one taken on a different example set', () =>
    tree((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* runCalibration(request(root, yield* serverUrl, { label: 'tiny', write: true }))

        const current = yield* runCalibration(request(root, undefined, { list: true }))
        expect(current).toContain('  tiny (tiny.gguf) on Test CPU, 8 GB, gpu')
        expect(current).not.toContain('different example set')

        yield* fs.writeFileString(`${root}/events/examples.yml`, `${EXAMPLES}- { state: 'X { }', expect: domain }\n`)
        expect(yield* runCalibration(request(root, undefined, { list: true }))).toContain(
          '⚠ measured on a different example set',
        )
      }),
    ),
  )

  it.effect('names no alternatives when the root holds no refinement at all', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const empty = yield* fs.makeTempDirectoryScoped({ prefix: 'falsestart-empty-' })
      const error = yield* Effect.flip(runCalibration(request(empty, undefined, { list: true, only: 'events' })))

      expect(error.reason).toBe('no refinement named "events" (available: none)')
    }).pipe(Effect.scoped),
  )

  it.effect('says so when a refinement has nothing stored', () =>
    tree((root) =>
      Effect.gen(function* () {
        expect(yield* runCalibration(request(root, undefined, { list: true }))).toBe(
          'events — no measurements stored\n',
        )
      }),
    ),
  )

  it.effect('measures only the refinement named, and refuses a name that is not there', () =>
    tree((root) =>
      Effect.gen(function* () {
        expect(yield* runCalibration(request(root, yield* serverUrl, { only: 'events' }))).toContain('events —')

        const error = yield* Effect.flip(runCalibration(request(root, yield* serverUrl, { only: 'evnets' })))
        expect(error.message).toBe('no refinement named "evnets" (available: events)')
      }),
    ),
  )
})

/** A server that names no model, as a hosted endpoint may not. */
const anonymousModel = systemOneServer(() =>
  HttpServerResponse.jsonUnsafe({ answers: { refinement: { probabilities: { crud: 0.75, domain: 0.25 } } } }),
)

layer(Layer.mergeAll(platform, anonymousModel))('runCalibration against a server that names no model', (it) => {
  it.effect('calls the model "unnamed model" and the device "undeclared" rather than inventing either', () =>
    tree((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const text = yield* runCalibration(request(root, yield* serverUrl, { device: undefined }))
        expect(text).toContain('  unnamed model on Test CPU, 8 GB, undeclared')

        yield* runCalibration(request(root, yield* serverUrl, { write: true }))
        const target = `${root}/events/measurements/unnamed-model--test-cpu--gpu.yml`
        const stored = yield* parseMeasurement(yield* fs.readFileString(target), target)
        // No `reported` key at all, rather than one holding nothing.
        expect(stored.model).toStrictEqual({ label: 'unnamed model' })
      }),
    ),
  )
})

layer(
  Layer.mergeAll(
    platform,
    systemOneServer(() => HttpServerResponse.text('down', { status: 500 })),
  ),
)('runCalibration against a failing server', (it) => {
  it.effect('fails with the server named, rather than printing a partial report', () =>
    tree((root) =>
      Effect.gen(function* () {
        const url = yield* serverUrl
        const error = yield* Effect.flip(runCalibration(request(root, url)))

        expect(error._tag).toBe('CalibrationError')
        expect(error.reason).toContain(url)
      }),
    ),
  )
})

layer(platform)('loadRefinements', (it) => {
  it.effect('takes every directory holding a refinement.yml, and ignores the ones that do not', () =>
    tree((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.makeDirectory(`${root}/notes`)
        yield* fs.writeFileString(`${root}/notes/README.md`, '# not a refinement\n')
        yield* fs.writeFileString(`${root}/README.md`, '# the tree\n')

        const catalogue = yield* loadRefinements(root)

        expect(catalogue.map((entry) => entry.refinement.id)).toEqual(['events'])
        expect(catalogue[0]?.measurements).toEqual([])
      }),
    ),
  )

  it.effect('ignores non-.yml files under measurements/', () =>
    tree((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.makeDirectory(`${root}/events/measurements`)
        yield* fs.writeFileString(`${root}/events/measurements/notes.txt`, 'scratch')

        expect((yield* loadRefinements(root))[0]?.measurements).toEqual([])
      }),
    ),
  )

  it.effect('fails the whole catalogue on a refinement that will not load, rather than skipping it', () =>
    tree((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.makeDirectory(`${root}/broken`)
        yield* fs.writeFileString(`${root}/broken/refinement.yml`, REFINEMENT.replace('flag: crud', 'flag: nope'))

        expect((yield* Effect.flip(loadRefinements(root))).message).toContain('flag "nope" is not one of the options')
      }),
    ),
  )

  it.effect('fails on a refinement whose examples are missing', () =>
    tree((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.remove(`${root}/events/examples.yml`)

        expect((yield* Effect.flip(loadRefinements(root))).message).toContain('examples.yml')
      }),
    ),
  )

  it.effect('fails on a stored measurement that does not parse', () =>
    tree((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.makeDirectory(`${root}/events/measurements`)
        yield* fs.writeFileString(`${root}/events/measurements/bad.yml`, 'refinement: events\n')

        expect((yield* Effect.flip(loadRefinements(root)))._tag).toBe('MeasurementError')
      }),
    ),
  )

  it.effect('fails on a stored measurement it cannot read', () =>
    tree((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        // A directory named like a measurement: listed as one, and unreadable as text.
        yield* fs.makeDirectory(`${root}/events/measurements/dir.yml`, { recursive: true })

        const error = yield* Effect.flip(loadRefinements(root))
        expect(error._tag).toBe('MeasurementError')
        expect(error.message).toContain('dir.yml')
      }),
    ),
  )

  it.effect('fails on a root that does not exist', () =>
    Effect.gen(function* () {
      expect((yield* Effect.flip(loadRefinements('/definitely/not/here')))._tag).toBe('RefinementError')
    }),
  )

  it.effect('loads the refinements falsestart ships, with every stored measurement current', () =>
    Effect.gen(function* () {
      const catalogue = yield* loadRefinements('refinements')

      expect(catalogue.map((entry) => entry.refinement.id)).toContain('events-not-crud')
      // Non-empty first: a loop over nothing asserts nothing, and deleting every stored number
      // would otherwise leave this green.
      expect(catalogue.flatMap((entry) => entry.measurements).length).toBeGreaterThan(0)
      for (const entry of catalogue) {
        for (const { measurement, path } of entry.measurements) {
          // Re-measure after changing examples.yml: a stored number for a set that no longer exists
          // is exactly what a reader cannot tell from a current one.
          expect({ digest: measurement.examples.digest, path }).toEqual({ digest: entry.examples.digest, path })
          expect(measurement.examples.count).toBe(entry.examples.examples.length)
        }
      }
    }),
  )
})

layer(platform)('reportedName', (it) => {
  it.effect('keeps the file name from either kind of separator, and a bare name as it is', () =>
    Effect.sync(() => {
      expect(reportedName('/a/b/lev.gguf')).toBe('lev.gguf')
      expect(reportedName(String.raw`C:\models\lev.gguf`)).toBe('lev.gguf')
      expect(reportedName('lev')).toBe('lev')
    }),
  )
})
