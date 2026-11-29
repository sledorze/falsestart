/**
 * `falsestart calibrate`: what a decision model is worth on each refinement, on this machine.
 *
 * A subcommand at `args[0]`, like `scan`, and parsed here rather than inside the hook's parser:
 * none of the hook's flags mean anything to it, and folding it in would add a mode to a loop that
 * already refuses a dozen combinations. Kept out of the judging path entirely — the hook never
 * reaches this module — which is the whole of the "costs nothing when unused" claim for the parser.
 */

export interface CalibrateOptions {
  readonly _tag: 'Calibrate'
  /** Recorded, never inferred: the server knows whether it offloaded to a GPU, this process does not. */
  readonly device: string | undefined
  /** Base URL of a `/v1/systemone` server. Absent only with `--list`. */
  readonly endpoint: string | undefined
  readonly label: string | undefined
  readonly list: boolean
  /** Measure just this refinement id. */
  readonly only: string | undefined
  /** Where refinements are read from. Absent means the ones falsestart ships. */
  readonly refinements: string | undefined
  readonly write: boolean
}

export type CalibrateParse =
  | CalibrateOptions
  | { readonly _tag: 'Help'; readonly text: string }
  | { readonly _tag: 'Invalid'; readonly problem: string }

export const CALIBRATE_USAGE = `falsestart calibrate — measure a decision model on each refinement

A refinement is a judgement a pattern cannot make ("an event names a business
fact, not a storage operation"), asked of a decision model over /v1/systemone
— the TypeSafe System One API, which llama-server also serves (llama.cpp 1.1.0
or later). calibrate asks the model every labelled example a refinement ships
and reports what it is worth: accuracy with an interval, the share of good code
it would wrongly flag, whether its probabilities mean anything, and latency.

Have a convention that needs judgement to check? Write your own refinement for
it, in your repository: docs/writing-a-refinement.md, in this package, walks
through one from the question to the numbers.

Usage:
  falsestart calibrate --endpoint <url> [options]
  falsestart calibrate --list [--refinements <dir>] [--only <id>]

Example:
  llama-server -hf ggml-org/lev-GGUF:Q8_0 -ngl 99 --port 8080
  falsestart calibrate --endpoint http://127.0.0.1:8080 --label lev-Q8_0 --device gpu

  Name the quantisation after the colon: without one, llama-server loads
  Q4_K_M, and the label would record a model that did not run.

Options:
  --endpoint <url>     Base URL of the /v1/systemone server.
  --label <name>       What to call the model in the report, e.g. the GGUF file
                       name. Defaults to the name the server reports.
  --device <name>      Where the model ran, e.g. gpu or cpu. Recorded with the
                       numbers, since latency depends on it more than on
                       anything else. Required with --write.
  --refinements <dir>  Read refinements from <dir> rather than the ones
                       falsestart ships. Each sub-directory holding a
                       refinement.yml is one refinement.
  --only <id>          Measure one refinement.
  --write              Also store each measurement under the refinement's
                       measurements/ directory, one .yml per model, machine and
                       device. Refused for refinements inside node_modules,
                       which the next install would delete.
  --list               Print the measurements already stored, and exit.
  -h, --help           Show this help.

Exit codes:
  0  measured (or listed)
  2  could not measure: bad arguments, an unreadable refinement, or a server
     that does not answer /v1/systemone`

const VALUED = ['--endpoint', '--label', '--device', '--refinements', '--only'] as const

const isValued = (flag: string): flag is (typeof VALUED)[number] => VALUED.some((name) => name === flag)

/** Parses the arguments AFTER `calibrate`. */
export const parseCalibrateArguments = (args: readonly string[]): CalibrateParse => {
  if (args.includes('--help') || args.includes('-h')) {
    return { _tag: 'Help', text: CALIBRATE_USAGE }
  }

  const values = new Map<string, string>()
  let list = false
  let write = false
  let skip = false

  for (const [index, argument] of args.entries()) {
    if (skip) {
      skip = false
      continue
    }
    if (argument === '--list') {
      list = true
      continue
    }
    if (argument === '--write') {
      write = true
      continue
    }
    if (!isValued(argument)) {
      return { _tag: 'Invalid', problem: `unrecognised argument to calibrate: ${argument}` }
    }

    const value = args[index + 1]
    // A flag-shaped value means the real one was forgotten, for the reason the hook parser gives:
    // swallowing it runs with the wrong input and eats the next flag.
    if (value === undefined || value.startsWith('-')) {
      return { _tag: 'Invalid', problem: `${argument} needs a value` }
    }
    if (values.has(argument)) {
      return { _tag: 'Invalid', problem: `${argument} can be given once` }
    }
    values.set(argument, value)
    skip = true
  }

  const endpoint = values.get('--endpoint')
  const measuringOnly = ['--endpoint', '--label', '--device'].filter((flag) => values.has(flag))
  if (list && (measuringOnly.length > 0 || write)) {
    return {
      _tag: 'Invalid',
      problem: `--list reads stored measurements; it takes no ${[...measuringOnly, ...(write ? ['--write'] : [])].join(', ')}`,
    }
  }
  if (!list && endpoint === undefined) {
    return { _tag: 'Invalid', problem: 'calibrate needs --endpoint <url> (or --list)' }
  }
  const device = values.get('--device')
  if (write && device === undefined) {
    return {
      _tag: 'Invalid',
      problem: '--write needs --device: a stored latency without the hardware it ran on is not reusable',
    }
  }

  return {
    _tag: 'Calibrate',
    device,
    endpoint,
    label: values.get('--label'),
    list,
    only: values.get('--only'),
    refinements: values.get('--refinements'),
    write,
  }
}
