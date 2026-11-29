/**
 * Finding refinements on disk.
 *
 * Every direct sub-directory holding a `refinement.yml` is one kind. Nothing registers it, so a
 * team adds its own kind by adding a directory, and a directory that is not a refinement — a
 * README, a scratch folder — is left alone rather than refused: the structural marker is the file,
 * never a name or a pattern in its content.
 *
 * A refinement that IS one but will not load fails the whole catalogue. Skipping it would print a
 * clean report for the kinds that loaded, with nothing saying one was missing.
 */
import { Effect, FileSystem, Path } from 'effect'
import type { ExampleSet } from './examples.ts'
import { parseExamples } from './examples.ts'
import type { Measurement } from './measurement.ts'
import { MeasurementError, parseMeasurement } from './measurement.ts'
import type { Refinement } from './refinement.ts'
import { parseRefinement, RefinementError } from './refinement.ts'

export interface Catalogued {
  readonly directory: string
  readonly examples: ExampleSet
  readonly measurements: readonly { readonly measurement: Measurement; readonly path: string }[]
  readonly refinement: Refinement
}

export const REFINEMENT_FILE = 'refinement.yml'
export const EXAMPLES_FILE = 'examples.yml'
export const MEASUREMENTS_DIRECTORY = 'measurements'

export const loadRefinements = (
  root: string,
): Effect.Effect<readonly Catalogued[], RefinementError | MeasurementError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const unreadable = (origin: string) => (error: { readonly message: string }) =>
      new RefinementError({ origin, reason: error.message })

    const entries = yield* fs.readDirectory(root).pipe(Effect.mapError(unreadable(root)))
    const catalogue: Catalogued[] = []

    for (const entry of entries.toSorted()) {
      const directory = path.join(root, entry)
      // A file beside the refinements (a README) is not a refinement, and asking whether
      // `README.md/refinement.yml` exists is not "no" — it is ENOTDIR, which failed the catalogue.
      const info = yield* fs.stat(directory).pipe(Effect.mapError(unreadable(directory)))
      if (info.type !== 'Directory') {
        continue
      }
      const definition = path.join(directory, REFINEMENT_FILE)
      if (!(yield* fs.exists(definition).pipe(Effect.mapError(unreadable(definition))))) {
        continue
      }

      const definitionText = yield* fs.readFileString(definition).pipe(Effect.mapError(unreadable(definition)))
      const refinement = yield* parseRefinement(definitionText, definition)

      const examplesPath = path.join(directory, EXAMPLES_FILE)
      const examplesText = yield* fs.readFileString(examplesPath).pipe(Effect.mapError(unreadable(examplesPath)))
      const examples = yield* parseExamples(examplesText, examplesPath, refinement)

      const measured = path.join(directory, MEASUREMENTS_DIRECTORY)
      const hasMeasurements = yield* fs.exists(measured).pipe(Effect.mapError(unreadable(measured)))
      const listed = hasMeasurements
        ? yield* fs.readDirectory(measured).pipe(Effect.mapError(unreadable(measured)))
        : []
      const files = listed.filter((file) => file.endsWith('.yml')).toSorted()
      const measurements = []
      for (const file of files) {
        const at = path.join(measured, file)
        const text = yield* fs
          .readFileString(at)
          .pipe(Effect.mapError((error) => new MeasurementError({ path: at, reason: error.message })))
        measurements.push({ measurement: yield* parseMeasurement(text, at), path: at })
      }

      catalogue.push({ directory, examples, measurements, refinement })
    }

    return catalogue
  })
