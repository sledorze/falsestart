/**
 * The calibration run: every refinement, one model, one report — and optionally a stored record.
 *
 * Here rather than in `cli.ts` because it decides things — which refinements run, what a stored
 * file is called, where writing is refused — and `cli.ts` is excluded from coverage and mutation
 * testing. The shell hands in what only a process knows (the machine, the clock, the version) and
 * prints what comes back.
 */
import { Data, Effect, FileSystem, Path } from 'effect'
import type { HttpClient } from 'effect/unstable/http'
import type { Catalogued } from './catalogue.ts'
import { loadRefinements, MEASUREMENTS_DIRECTORY } from './catalogue.ts'
import { systemOneJudge } from './judge.ts'
import { judgeAll, summarise } from './measure.ts'
import type { Machine } from './measurement.ts'
import { measurementFileName, renderMeasurement, storedMetrics, writeMeasurement } from './measurement.ts'

export class CalibrationError extends Data.TaggedError('CalibrationError')<{ readonly reason: string }> {
  override get message(): string {
    return this.reason
  }
}

export interface CalibrationRequest {
  readonly device: string | undefined
  readonly endpoint: string | undefined
  readonly falsestart: string
  readonly label: string | undefined
  readonly list: boolean
  /** Everything about the machine except the device, which the caller declares. */
  readonly machine: Omit<Machine, 'device'>
  readonly measuredAt: string
  readonly only: string | undefined
  readonly root: string
  readonly write: boolean
}

const UNDECLARED_DEVICE = 'undeclared'

/**
 * The name a server reports, without its directories. llama-server reports the model's full local
 * path, and a stored measurement is meant to be committed — a path would publish the measuring
 * machine's directory layout and make two identical runs on different machines differ.
 */
export const reportedName = (model: string): string =>
  model.slice(Math.max(model.lastIndexOf('/'), model.lastIndexOf('\\')) + 1)

const select = (catalogue: readonly Catalogued[], only: string | undefined) => {
  if (only === undefined) {
    return Effect.succeed(catalogue)
  }
  const chosen = catalogue.filter((entry) => entry.refinement.id === only)
  const available = catalogue.map((entry) => entry.refinement.id).join(', ') || 'none'
  return chosen.length > 0
    ? Effect.succeed(chosen)
    : Effect.fail(new CalibrationError({ reason: `no refinement named "${only}" (available: ${available})` }))
}

/**
 * A refinement directory a write must not touch: anything inside `node_modules`, where the next
 * install replaces it. Matched on a path SEGMENT, so a directory merely named `node_modules-tools`
 * is not caught by it.
 */
const isInstalled = (directory: string, separator: string) => directory.split(separator).includes('node_modules')

const listingOf = (entry: Catalogued) => {
  if (entry.measurements.length === 0) {
    return `${entry.refinement.id} — no measurements stored\n`
  }
  const rendered = entry.measurements.map(({ measurement }) => {
    const stale =
      measurement.examples.digest === entry.examples.digest ? '' : '  ⚠ measured on a different example set\n'
    return `${renderMeasurement(measurement, entry.refinement.summary)}${stale}`
  })
  return rendered.join('\n')
}

export const runCalibration = (
  request: CalibrationRequest,
): Effect.Effect<string, CalibrationError, FileSystem.FileSystem | Path.Path | HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const fail = (error: { readonly message: string }) => new CalibrationError({ reason: error.message })

    const loaded = yield* loadRefinements(request.root).pipe(Effect.mapError(fail))
    const catalogue = yield* select(loaded, request.only)

    if (request.list || request.endpoint === undefined) {
      return catalogue.map(listingOf).join('\n')
    }

    // On the REAL path: a relative `--refinements` run from inside a package, or a symlink to one,
    // names the same directory without the segment in it — both wrote into node_modules before this.
    const resolving = request.write ? catalogue.map((entry) => fs.realPath(entry.directory)) : []
    const real = yield* Effect.all(resolving).pipe(Effect.mapError(fail))
    const installed = real.find((directory) => isInstalled(directory, path.sep))
    if (installed !== undefined) {
      return yield* new CalibrationError({
        // A refinement is a direct child of its root, so the parent is what to copy — its CONTENTS
        // (`/.`): `cp -R dir ./refinements` nests `dir` inside a `./refinements` that already holds
        // your own, where the catalogue never looks.
        reason: `${installed} is inside node_modules, which the next install replaces; copy them out with cp -R '${path.dirname(installed)}/.' ./refinements, then pass --refinements ./refinements`,
      })
    }

    const judge = yield* systemOneJudge(request.endpoint)
    const reports: string[] = []

    for (const entry of catalogue) {
      const { judged, model: rawModel } = yield* judgeAll(entry.refinement, entry.examples.examples, judge).pipe(
        Effect.mapError(fail),
      )
      const model = rawModel === undefined ? undefined : reportedName(rawModel)
      const measurement = {
        examples: { count: entry.examples.examples.length, digest: entry.examples.digest },
        falsestart: request.falsestart,
        machine: { ...request.machine, device: request.device ?? UNDECLARED_DEVICE },
        measuredAt: request.measuredAt,
        metrics: storedMetrics(summarise(judged, entry.refinement.prefilter !== undefined)),
        model: {
          label: request.label ?? model ?? 'unnamed model',
          ...(model === undefined ? {} : { reported: model }),
        },
        refinement: entry.refinement.id,
      }
      reports.push(renderMeasurement(measurement, entry.refinement.summary))

      if (request.write) {
        const directory = path.join(entry.directory, MEASUREMENTS_DIRECTORY)
        const target = path.join(directory, measurementFileName(measurement))
        yield* fs.makeDirectory(directory, { recursive: true }).pipe(Effect.mapError(fail))
        yield* writeMeasurement(target, measurement).pipe(Effect.mapError(fail))
        reports.push(`  stored ${target}\n`)
      }
    }

    return reports.join('\n')
  })
