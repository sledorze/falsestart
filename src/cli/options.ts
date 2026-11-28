/**
 * Reading the command line.
 *
 * Separate from `cli.ts` so it can be tested directly. Argument handling is exactly the sort of
 * code that looks obviously correct and is not, and it decides WHICH rules run — a mistake here
 * substitutes one rule set for another while everything continues to look healthy.
 *
 * Nothing is accepted silently. An unrecognised flag or a `--rules` with no directory is refused
 * rather than degraded to the default, because a misconfiguration that still runs is a guard whose
 * author believes it is enforcing something it is not.
 */

import type { FreezeMode } from '../freezing/index.ts'
import { FREEZE_MODES } from '../freezing/index.ts'
import type { AgentId, FailurePolicy } from '../hook/index.ts'
import { AGENTS, FAILURE_POLICIES } from '../hook/index.ts'
import type { CalibrateOptions } from './calibrate.ts'
import { parseCalibrateArguments } from './calibrate.ts'

/** Where rules live when the caller does not say. */
export const DEFAULT_RULES_DIRECTORY = '.falsestart/rules'

/**
 * Absent means "look for the default names next to the rules". Optional, unlike the rule tree: a
 * repo with nothing to re-scope needs no config file at all.
 */
export const NO_EXPLICIT_CONFIG = undefined

/**
 * The rule sets falsestart ships, addressable without knowing where npm put them.
 *
 * Without this the only way to use the packaged rules is to write
 * `--rules node_modules/@sledorze/falsestart/rules` by hand — a path that appears in no
 * documentation, breaks under pnpm's layout, and is nobody's idea of getting started.
 */
export const PRESETS = ['all', 'clean-code', 'effect'] as const

/**
 * Marks a `--rules` value as a package rather than a directory.
 *
 * A prefix rather than a guess: `--rules rules` has always meant the `rules/` directory here, and
 * quietly reinterpreting a bare name as a package would change what an existing invocation loads.
 * Rule sets are the thing this tool enforces — resolving a different one than the caller named is
 * the worst failure available to it.
 */
export const PACKAGE_PREFIX = 'pkg:'

/**
 * What the freeze reads when the caller does not name a ref.
 *
 * `HEAD` is mutable state an agent can move without committing anything — `symbolic-ref`,
 * `reset --soft`, `checkout` — so `--freeze-ref refs/remotes/origin/main` is the stronger setting.
 * It is not the DEFAULT because a remote-tracking ref does not exist in every repository, and a
 * default that fails in a fresh clone is a default nobody keeps.
 */
export const DEFAULT_FREEZE_REF = 'HEAD'

export type Preset = (typeof PRESETS)[number]

/** Every mode that resolves a rule set carries the freeze, because every one of them can be lied to. */
interface Freezing {
  readonly freeze: FreezeMode
  readonly freezeRef: string
}

export type Options =
  | CalibrateOptions
  | { readonly _tag: 'Help'; readonly text: string }
  | { readonly _tag: 'Invalid'; readonly problem: string }
  | { readonly _tag: 'Version' }
  | (Freezing & {
      /** Same resolution as `Run`, but reports what it resolved instead of judging a payload. */
      readonly _tag: 'Doctor'
      /** Which contract the hook will run under. Reported unconditionally, so never `undefined`. */
      readonly agent: AgentId
      readonly configPath: string | undefined
      /**
       * `undefined` means nobody named one, exactly as `configPath` and `preset` do here. It is
       * what lets `--doctor` say nothing about a policy the caller never chose.
       */
      readonly failure: FailurePolicy | undefined
      readonly preset: Preset | undefined
      /**
       * Real paths to probe, on top of the built-in ones. Empty when nobody named any.
       *
       * Naming one is an ASSERTION that it should be in scope, which is what makes `--doctor` usable
       * as a CI check. The built-in probes can never carry that meaning: they are all under `src/`,
       * so a rule set scoped to a monorepo layout reports zero against every one of them while
       * guarding perfectly well.
       */
      readonly probePaths: readonly string[]
      readonly rulesPackage: string | undefined
      readonly rulesDirectory: string | undefined
    })
  | (Freezing & {
      /**
       * Same resolution as `Run`, reported as a document rather than used to judge one. Reads no
       * stdin, for the same reason `--doctor` does not: it is a question about the installation.
       */
      readonly _tag: 'ListRules'
      readonly configPath: string | undefined
      readonly preset: Preset | undefined
      readonly rulesPackage: string | undefined
      readonly rulesDirectory: string | undefined
    })
  | (Freezing & {
      /**
       * Judge files already on disk. A different contract in and out: paths in, a report out, and
       * exit codes a shell can read rather than the hook protocol's.
       */
      readonly _tag: 'Scan'
      readonly baselinePath: string | undefined
      readonly configPath: string | undefined
      /** `Argv` when paths were given as arguments; the delimiter when they arrive on stdin. */
      readonly exclude: readonly string[]
      readonly pathSource: 'Argv' | 'Newline' | 'Nul'
      readonly paths: readonly string[]
      readonly preset: Preset | undefined
      readonly rulesPackage: string | undefined
      readonly rulesDirectory: string | undefined
      readonly writeBaseline: boolean
    })
  | (Freezing & {
      readonly _tag: 'Run'
      /**
       * Which agent runtime is on the other end: the payload shape read, and how a deny is
       * expressed. Defaulted HERE rather than left `undefined`, unlike `failure`, because every
       * consumer needs an answer; whether the flag was NAMED is tracked separately, which is what
       * keeps `scan --agent claude-code` a refusal rather than a flag taken and dropped.
       */
      readonly agent: AgentId
      readonly configPath: string | undefined
      /** What a failure of the guard itself costs. `undefined` means nobody named one. */
      readonly failure: FailurePolicy | undefined
      /** Set when `--preset` was used; the caller resolves it against the installed package. */
      readonly preset: Preset | undefined
      /** Set when `--rules pkg:<name>` was used; the caller resolves it against the project. */
      readonly rulesPackage: string | undefined
      readonly rulesDirectory: string | undefined
      /** Report judged writes that land where no rule is scoped. See `DecideOptions`. */
      readonly warnUnscoped: boolean
    })

const USAGE = `falsestart — block risky code patterns as they are written

Reads an agent's PreToolUse hook payload on stdin and answers with a decision.
Claude Code by default; see --agent.

Usage:
  falsestart [--rules <dir>]
  falsestart scan [options] <path>...    see falsestart scan --help
  falsestart calibrate [options]         see falsestart calibrate --help

Options:
  --rules <dir>   Directory of ast-grep rule documents, searched recursively.
                  Defaults to ${DEFAULT_RULES_DIRECTORY}, unless --preset
                  names a rule set, in which case there is no default.
  --preset <name> Use rules shipped with falsestart: all, clean-code, effect.
                  Combines with --rules: both rule sets are loaded into one
                  invocation, so a repo gets the shipped rules plus its own
                  from a single hook entry. A rule id defined by both is
                  refused rather than resolved by precedence.
  --rules pkg:<n> Use rules from an installed package, e.g.
                  --rules pkg:@acme/falsestart-rules, or a subdirectory of
                  its rules with pkg:@acme/falsestart-rules/strict. The
                  package is expected to keep them in a rules/ directory,
                  as this one does. Combines with --preset the same way;
                  given twice, or alongside the directory form, it is refused.
  --config <file> Per-repo scope overrides (.ts, .mts, .js, .mjs or .json).
                  Optional; without it falsestart looks for
                  falsestart.config.{ts,mts,js,mjs,json} and proceeds with no
                  overrides if none is present.
  --doctor        Report what falsestart resolved — rules, config, per-path
                  rule counts — then send a real violation through the
                  decision path. Reads no stdin. Exits 1 when a step did not
                  resolve or the sample could not be judged. Use this to
                  check a hook is actually guarding something.
  --path <p>      A real path to probe, with --doctor. Repeatable. Reported
                  beside the built-in probes, and naming one ASSERTS it should
                  be in scope: --doctor exits 1 when no rule applies to a path
                  you named. That is the difference between it and the built-in
                  probes, which are all under src/ and stay non-fatal — a rule
                  set scoped to lib/** or packages/*/src/** reports zero against
                  every one of them and is not broken. Use it to gate a hook in
                  CI on a path you know your rules should cover.
  --list-rules    Print the resolved rule set as JSON on stdout and exit —
                  after --preset/pkg: resolution and after config scope
                  overrides, so the globs are the ones that will really
                  decide what gets judged. One rule per line, sorted by id.
                  Reads no stdin. The output is JSON and only JSON; there is
                  no --json flag. Refused with scan, --doctor, --version and
                  --warn-unscoped. It does NOT report anything that narrows
                  a scan without touching a rule: the config's top-level
                  \`exclude\`, --exclude globs, or your .gitignore.
  --freeze <mode> Where rules and config are read from: auto, off, require.
                  Defaults to auto — resolve both from a git ref, so an
                  uncommitted edit to a rule, or a config file the repository
                  never committed, stops changing what is enforced. Where
                  there is nothing to freeze (no repository, no commit yet,
                  a rules tree git does not track, which includes --preset
                  and pkg:) auto reads the working tree and --doctor says so;
                  require refuses to judge instead. off restores the 0.2.0
                  behaviour. Command line only, deliberately: the thing being
                  frozen must not carry its own off switch.
  --freeze-ref <ref>
                  Which ref to freeze against. Defaults to HEAD. HEAD is
                  mutable state an agent moves without committing anything,
                  so refs/remotes/origin/main is the stronger setting — no
                  reset, amend or checkout touches it, and a fetch puts it
                  back.
  --fail <policy> What happens when falsestart itself cannot do its job:
                  closed, open. Defaults to open — the failure is reported on
                  stderr, exit 1, and the write proceeds. closed denies the
                  write instead, for a repo where an edit that cannot be
                  verified must not land. It covers a rule tree or rules
                  package that will not load, a config that will not load,
                  and a rule that cannot run at match time. An override naming
                  a rule this invocation did not load is NOT covered: the rules
                  loaded and the config loaded, so the write can be checked. It does NOT cover a malformed
                  hook payload or a refused command line: neither is a fact
                  about your repository, and neither is fixable from inside
                  it. Nor is it a claim that any rule COVERS what you write —
                  see --doctor's scope block and --warn-unscoped for that. A
                  frozen source that cannot be read denies in either policy;
                  --fail open does not re-open it. Command line only,
                  deliberately: the thing that denies must not carry its own
                  off switch. Refused with scan and --list-rules, which
                  already exit 2 when they cannot run.
  --agent <name>  Which agent runtime is on the other end:
                  claude-code, copilot. Defaults to claude-code. It decides
                  both the payload shape falsestart reads and how a deny is
                  expressed: claude-code denies with exit 0 and a JSON
                  document on stdout, copilot with exit 2 and the reason on
                  stderr. Declared rather than detected, deliberately: a
                  payload says nothing about how the runtime reads the
                  answer, and guessing that wrong turns a deny into an
                  allow. Under copilot there is no exit 1 — every non-zero
                  exit other than 2 denies there — so a failure falsestart
                  reports exits 0. copilot support is PROVISIONAL: the tool
                  argument names it reads are not documented by GitHub. Run
                  --doctor to see them. Command line only. Refused with scan
                  and --list-rules, which read no hook payload.
  --warn-unscoped Report a judged write that lands on a path no rule is
                  scoped to, instead of passing it in silence. Non-blocking.
                  Off by default: with the shipped rules it fires on every
                  .md, .json and .yml write, and under clean-code on every
                  test file too, and a warning you see on most writes is one
                  you stop reading. Turn it on when a
                  write you expected to be blocked was not. Refused with
                  --doctor, which reads no payload to report on and whose
                  scope block already gives a rule count per probed path.
  --version       Print the version.
  -h, --help      Show this message.

Config format (falsestart.config.ts):
  import type { FalsestartConfig } from '@sledorze/falsestart'

  export default {
    rules: { 'no-as-any': { files: ['src/domain/**/*.ts'] } },
  } satisfies FalsestartConfig

  files is required; ignores is optional and, when omitted, the rule
  keeps its own.

Exit codes:
  0  Decision made (JSON on stdout to block) or nothing to say.
  1  falsestart could not do its job, or the command line was refused.
     Reported, and the write proceeds.

  --list-rules answers a script rather than the hook protocol, so once it is
  running it uses \`scan\`'s codes:
  0  The rule set is on stdout.
  2  It could not be produced — unreadable rule tree, a config that would not
     load, a rules package that would not resolve.

  A REFUSED hook command line still exits 1, not 2, whatever flags it named:
  exit 2 from a PreToolUse hook blocks the write, and an argument error must
  never be able to do that. \`scan\` is the exception and earns it — a
  subcommand at argv[0] cannot be a stray flag on a hook command line — so a
  refused \`scan\` exits 2, as it always has.`

const SCAN_USAGE = `falsestart scan — judge files that are already on disk

For a git hook or CI, where the write-time hook cannot reach: a Bash heredoc,
a shell redirect, git checkout/merge/revert, an editor, another agent, and
every file that predates the hook being installed.

Usage:
  falsestart scan [options] <path>...
  <producer> | falsestart scan [options] -0

Paths come from you. Your hook runner already computes the list:
  lefthook:  run: falsestart scan --preset all {push_files}
  husky:     git diff --cached --name-only --diff-filter=ACM -z |
               falsestart scan --preset all -0

Options:
  <path>...            Files to judge.
  -0                   Read NUL-delimited paths from stdin. Pair with git -z:
                       git quotes non-ASCII paths, and a quoted path opens as
                       ENOENT and is silently skipped by the gate.
  -                    Read newline-delimited paths from stdin.
  --baseline <file>    Findings already accepted. A missing file means none are;
                       an unreadable one is an error, not an empty baseline.
  --exclude <glob>     Leave these paths alone. Repeatable. node_modules and
                       .git are always excluded; dist/ and build/ are NOT,
                       because plenty of repos author real source there.
  --update-baseline    Write every current finding to --baseline and exit 0
                       without failing. A maintenance step, not a gate.
  --preset <name>      all, clean-code, effect.
  --rules <dir>        Your own rule directory, or pkg:<name>.
  --config <file>      Per-repo scope overrides.
  --freeze <mode>      auto, off, require. Same meaning and same default as
                       the hook's; see falsestart --help.
  --freeze-ref <ref>   Which ref to freeze against. Defaults to HEAD.

Exit codes:
  0  No findings.
  1  Findings. The commit or push should stop.
  2  falsestart could not run — broken rules, unreadable path, bad flag.

  1 and 2 are distinct on purpose: a gate that cannot tell "your code has
  violations" from "the linter is broken" is one people learn to bypass.

Every run ends with: scanned N file(s), M in scope, K finding(s)
Read M. A run that examined nothing otherwise looks exactly like a clean one.

Judging whole files makes this STRICTER than the hook, which only sees the
text a change introduces. Use --update-baseline once to accept what is
already there.`

// `PRESETS.includes(value)` needs the tuple widened to `readonly string[]`, and widening by
// assertion is exactly what `no-type-assertion` objects to. A comparison needs no widening.
const isPreset = (value: string): value is Preset => PRESETS.some((preset) => preset === value)

const isFreezeMode = (value: string): value is FreezeMode => FREEZE_MODES.some((mode) => mode === value)

const isFailurePolicy = (value: string): value is FailurePolicy => FAILURE_POLICIES.some((policy) => policy === value)

const isAgent = (value: string): value is AgentId => AGENTS.some((id) => id === value)

export const parseArguments = (args: readonly string[]): Options => {
  // Ahead of the help check, so `calibrate --help` prints calibrate's usage rather than the hook's,
  // and ahead of everything else, so none of the hook's flags leak into a command that reads none.
  if (args[0] === 'calibrate') {
    return parseCalibrateArguments(args.slice(1))
  }

  if (args.includes('--help') || args.includes('-h')) {
    // `scan` has its own flags and its own exit codes, and printing the hook's usage for it
    // documented neither. A reader asking a command for its usage and being handed a different
    // command's is worse than terse help.
    return { _tag: 'Help', text: args[0] === 'scan' ? SCAN_USAGE : USAGE }
  }

  // `args[0]` and nowhere else. "Positionals are allowed once `scan` is seen" would admit
  // `falsestart my-rules scan`, and this module's whole argument is that a misconfiguration which
  // still runs is worse than one that refuses.
  const scanning = args[0] === 'scan'
  const rest = scanning ? args.slice(1) : args

  let namedDirectory: string | undefined
  let configPath: string | undefined = NO_EXPLICIT_CONFIG
  let preset: Preset | undefined
  let rulesPackage: string | undefined
  let doctor = false
  let listRules = false
  let version = false
  let warnUnscoped = false

  let freeze: FreezeMode = 'auto'
  let freezeRef: string = DEFAULT_FREEZE_REF
  let failure: FailurePolicy | undefined
  let agent: AgentId = 'claude-code'
  // Named, as opposed to defaulted. `--fail` keeps `undefined` for exactly this reason; the agent
  // cannot, because `--doctor` reports the active contract on every run, so the two facts are
  // tracked separately rather than folded into one nullable.
  let sawAgent = false

  let baselinePath: string | undefined
  const probePaths: string[] = []
  const exclude: string[] = []
  let writeBaseline = false
  let pathSource: 'Argv' | 'Newline' | 'Nul' = 'Argv'
  const paths: string[] = []

  // `entries()` rather than an index loop: it yields a defined element, so there is no
  // possibly-undefined fallback branch that no input can ever reach.
  let consumedValue = false

  for (const [index, argument] of rest.entries()) {
    if (consumedValue) {
      consumedValue = false
      continue
    }

    // Valueless flags, handled before a value is read. `--version` is NOT short-circuited ahead of
    // the loop: doing that made `--rules --version` print a version for a command whose value was
    // forgotten, and `--bogus --version` exit 0 on an unrecognised flag.
    if (argument === '--doctor') {
      doctor = true
      continue
    }

    // Anywhere above the unrecognised-argument guard at the bottom of this loop, and nowhere else:
    // that guard is what would otherwise refuse `--list-rules` generically, in every mode. The
    // `if (scanning)` block in between cannot swallow it — its only catch-all takes arguments that
    // do NOT start with `-` — so the position beside `--doctor` is for reading, not for behaviour.
    if (argument === '--list-rules') {
      listRules = true
      continue
    }

    if (argument === '--version') {
      version = true
      continue
    }

    if (argument === '--warn-unscoped') {
      warnUnscoped = true
      continue
    }

    if (scanning) {
      // Paths on stdin, delimited. `-0` is what the documented recipe uses, because
      // `git diff --name-only` C-quotes any non-ASCII path — `src/café.ts` arrives as the literal
      // bytes `"src/caf\303\251.ts"` and opens as ENOENT. `-z` on the git side and `-0` here is
      // the only pairing that survives a filename someone actually has.
      if (argument === '-0' || argument === '-') {
        pathSource = argument === '-0' ? 'Nul' : 'Newline'
        continue
      }

      if (argument === '--update-baseline') {
        writeBaseline = true
        continue
      }

      // A bare word is a path to judge. Only in scan, and only after `scan` was `args[0]`.
      if (!argument.startsWith('-')) {
        paths.push(argument)
        continue
      }
    }

    if (
      argument !== '--rules' &&
      argument !== '--config' &&
      argument !== '--preset' &&
      argument !== '--baseline' &&
      argument !== '--exclude' &&
      argument !== '--path' &&
      argument !== '--freeze' &&
      argument !== '--freeze-ref' &&
      argument !== '--fail' &&
      argument !== '--agent'
    ) {
      return { _tag: 'Invalid', problem: `unrecognised argument: ${argument}` }
    }

    const value = rest[index + 1]
    // A flag-shaped value means the real value was forgotten. Swallowing it silently ran the
    // judging path with the default rule set AND consumed the next flag, so `--rules --doctor`
    // waited on a payload that was never coming — a hang with no output at all. Single dash counts:
    // `-h` is a documented flag, and `--rules -x` hung exactly the same way.
    if (value === undefined || value.startsWith('-')) {
      return { _tag: 'Invalid', problem: `${argument} needs a value` }
    }

    if (argument === '--rules') {
      // Refused rather than ranked, for the reason `--preset` and `--rules` were refused together
      // before they could combine: silently keeping one runs a different rule set than the caller
      // named, which is the worst failure available to this tool. "Keeps the last directory given"
      // was not even accurate — the package form won whichever was written first — and `--doctor`
      // printed one row, so the discarded source left no trace anywhere.
      if (namedDirectory !== undefined || rulesPackage !== undefined) {
        return {
          _tag: 'Invalid',
          problem: '--rules can be given once; name one directory or one pkg: specifier, not two',
        }
      }
      if (value.startsWith(PACKAGE_PREFIX)) {
        const specifier = value.slice(PACKAGE_PREFIX.length)
        if (specifier.length === 0) {
          return { _tag: 'Invalid', problem: `${PACKAGE_PREFIX} needs a package name` }
        }
        rulesPackage = specifier
      } else {
        namedDirectory = value
      }
    } else if (argument === '--config') {
      configPath = value
    } else if (argument === '--baseline') {
      baselinePath = value
    } else if (argument === '--exclude') {
      exclude.push(value)
    } else if (argument === '--path') {
      // The empty string passes the flag-shaped-value guard and then reads as a path, producing
      // `0 rule(s) apply to ` and a failure naming nothing at all.
      if (value.trim().length === 0) {
        return { _tag: 'Invalid', problem: '--path needs a path' }
      }
      probePaths.push(value)
    } else if (argument === '--freeze-ref') {
      freezeRef = value
    } else if (argument === '--freeze') {
      if (!isFreezeMode(value)) {
        return { _tag: 'Invalid', problem: `unknown freeze mode: ${value} (expected ${FREEZE_MODES.join(', ')})` }
      }
      freeze = value
    } else if (argument === '--fail') {
      if (!isFailurePolicy(value)) {
        return {
          _tag: 'Invalid',
          problem: `unknown failure policy: ${value} (expected ${FAILURE_POLICIES.join(', ')})`,
        }
      }
      failure = value
    } else if (argument === '--agent') {
      if (!isAgent(value)) {
        return { _tag: 'Invalid', problem: `unknown agent: ${value} (expected ${AGENTS.join(', ')})` }
      }
      agent = value
      sawAgent = true
    } else if (isPreset(value)) {
      if (preset !== undefined) {
        return { _tag: 'Invalid', problem: '--preset can be given once; use `all` to take every shipped rule set' }
      }
      preset = value
    } else {
      return { _tag: 'Invalid', problem: `unknown preset: ${value} (expected ${PRESETS.join(', ')})` }
    }
    consumedValue = true
  }

  // Refused for the same reason, one step milder. `--warn-unscoped` reports on the path a real
  // payload carries, and `--doctor` reads no payload — so accepting both meant taking a flag and
  // doing nothing with it, which this file's own opening paragraph forbids. The information is not
  // missing from `--doctor`: its scope block already prints a rule count per probed path, and `0`
  // there is the same fact this flag reports at write time.
  // Every flag that means nothing in the mode it was given is refused rather than ignored. A flag
  // accepted and dropped is the failure this file's opening paragraph exists to prevent, and one of
  // them shipped once already.
  if (!scanning && (baselinePath !== undefined || writeBaseline || exclude.length > 0 || paths.length > 0)) {
    return {
      _tag: 'Invalid',
      problem: '--baseline, --update-baseline, --exclude and file paths require the `scan` command',
    }
  }

  if (scanning && (doctor || listRules || version)) {
    return { _tag: 'Invalid', problem: '`scan` cannot be combined with --doctor, --list-rules or --version' }
  }

  if (scanning && warnUnscoped) {
    // Every path a caller hands over is passed whether or not a rule covers it — a commit includes
    // `.md` and lockfiles — so per-file "nothing is scoped here" would fire on most of them. The
    // aggregate is the number that matters and the report always prints it.
    return {
      _tag: 'Invalid',
      problem: '--warn-unscoped has no effect with `scan`; its report always states how many files were in scope',
    }
  }

  // Both already fail closed on every path — `scan` exits 2 on a broken rule tree, an unreadable
  // baseline, an unreadable file and a rule that cannot run, and `--list-rules` exits 2 too. A flag
  // whose only meaningful value is the one already in force is a flag taken and dropped, and
  // `--fail open` there would WEAKEN a guarantee this tool shipped rather than choose a policy.
  // `--doctor` accepts it, because it reports the policy the hook will run under.
  if ((scanning || listRules) && failure !== undefined) {
    return {
      _tag: 'Invalid',
      problem: '--fail has no effect with `scan` or --list-rules; both already exit 2 when they cannot run',
    }
  }

  // Refused for the reason `--fail` is: neither mode reads a hook payload, and neither emits a hook
  // decision, so the flag would decide nothing. Keyed on `sawAgent` rather than on the value, or
  // `scan --agent claude-code` would be silently accepted — the flag taken and dropped.
  if ((scanning || listRules) && sawAgent) {
    return {
      _tag: 'Invalid',
      problem:
        '--agent has no effect with `scan` or --list-rules; neither reads a hook payload nor emits a hook decision',
    }
  }

  if (writeBaseline && baselinePath === undefined) {
    return { _tag: 'Invalid', problem: '--update-baseline needs --baseline <file> to write to' }
  }

  // Refused rather than ignored, like every other flag that means nothing in the mode it was given.
  // On a judging run the payload already carries a real path, so there is nothing here to answer;
  // `scan` is handed its paths as arguments; `--list-rules` states every rule's globs outright.
  if (probePaths.length > 0 && !doctor) {
    return {
      _tag: 'Invalid',
      problem: '--path requires --doctor; every other mode already has a real path to work with',
    }
  }

  if (doctor && warnUnscoped) {
    return {
      _tag: 'Invalid',
      problem: '--warn-unscoped has no effect with --doctor; its scope block already reports per-path rule counts',
    }
  }

  // Two report modes in one process: whichever won, the other flag would have been taken and
  // dropped. `--doctor --version` predates this and is deliberately left alone — changing an
  // existing flag's behaviour is a separate change.
  if (listRules && (doctor || version)) {
    return { _tag: 'Invalid', problem: '--list-rules cannot be combined with --doctor or --version' }
  }

  // Refused for the reason `--doctor` refuses it: there is no payload to report an unscoped write
  // for. The information is not missing — the listing states every rule's effective files and
  // ignores, which is the same fact in a stronger form.
  if (listRules && warnUnscoped) {
    return {
      _tag: 'Invalid',
      problem: "--warn-unscoped has no effect with --list-rules; the listing states every rule's files and ignores",
    }
  }

  if (version) {
    return { _tag: 'Version' }
  }

  /**
   * The local directory that is a rule SOURCE, as opposed to the fallback nobody asked for.
   *
   * `undefined` in two cases, and the distinction matters because sources are now unioned rather
   * than ranked. A `pkg:` specifier is the `--rules` source, so the directory form loses to it
   * exactly as it always did — that ordering-independent precedence is documented behaviour, and
   * turning it into a union here would silently load a second rule set from a path the caller
   * mentioned only to be overridden. And with a preset named and no `--rules` given at all, there
   * is nothing to add: `--preset all` has always loaded precisely the preset, so quietly folding in
   * `.falsestart/rules` would enforce rules nobody asked this invocation for.
   */
  const rulesDirectory =
    rulesPackage !== undefined
      ? undefined
      : (namedDirectory ?? (preset === undefined ? DEFAULT_RULES_DIRECTORY : undefined))

  if (scanning) {
    return {
      _tag: 'Scan',
      baselinePath,
      configPath,
      exclude,
      freeze,
      freezeRef,
      pathSource,
      paths,
      preset,
      rulesDirectory,
      rulesPackage,
      writeBaseline,
    }
  }

  if (listRules) {
    return { _tag: 'ListRules', configPath, freeze, freezeRef, preset, rulesDirectory, rulesPackage }
  }

  return doctor
    ? {
        _tag: 'Doctor',
        agent,
        configPath,
        failure,
        freeze,
        freezeRef,
        preset,
        probePaths,
        rulesDirectory,
        rulesPackage,
      }
    : {
        _tag: 'Run',
        agent,
        configPath,
        failure,
        freeze,
        freezeRef,
        preset,
        rulesDirectory,
        rulesPackage,
        warnUnscoped,
      }
}
