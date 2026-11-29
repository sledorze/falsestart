/**
 * What falsestart costs on the path an agent actually walks.
 *
 * This is latency-sensitive in a way most linters are not: it runs before *every* tool call an
 * agent makes, and the cost is paid in a loop someone is watching. A regression here fails no test
 * — the agent just feels slower, and nobody attributes that to the right cause.
 *
 * Measured in-process, deliberately. Timing the binary folds in ~70ms of Node startup and bundle
 * parse that dwarfs everything and moves with the runtime, hiding the part this code controls.
 *
 * `bench` is vitest's own, taken from the test context — vitest 5 registers benchmarks inside a
 * test rather than at module level. There is no Effect-aware benchmark helper, so the Effect has to
 * be run here.
 *
 * `runPromise` throughout, and returned rather than awaited, so vitest owns the scheduling.
 *
 * It used to be `runSync` for the judging benches, on the premise that everything on that path was
 * a synchronous Effect. That stopped being true — matching went async — and the failure was
 * SILENT in the worst way: `runSync` threw `AsyncFiberError` on every iteration, vitest recorded no
 * samples, and the summary printed `NaNx faster than …` for the three benchmarks that measure the
 * actual cost of judging. A benchmark that measures nothing looks exactly like a fast one.
 */
import { NodeFileSystem, NodePath } from '@effect/platform-node'
import type { BenchStorage } from 'vitest'
import { describe, expect, it } from 'vitest'
import { Effect, Layer } from 'effect'
import { checkFile } from './checking/engine.ts'
import { loadRules } from './checking/loader.ts'
import { findViolations } from './checking/matcher.ts'
import type { Rule } from './checking/rule.ts'
import { parseRule } from './checking/rule.ts'
import { appliesTo } from './checking/scope.ts'
import { decide, judgesPayload } from './hook/decide.ts'
import { respond } from './hook/respond.ts'

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)

const corpus: readonly Rule[] = await Effect.runPromise(loadRules('rules').pipe(Effect.provide(platform)))

/** A realistic module rather than a one-liner: agents write files, not expressions. */
const source = [
  "import { Effect, Schema } from 'effect'",
  '',
  'const WidgetSchema = Schema.Struct({ id: Schema.String, size: Schema.Number })',
  '',
  'const findWidget = (id: string) =>',
  '  Effect.gen(function* () {',
  '    const repository = yield* Repository',
  '    return yield* repository.find(id)',
  '  })',
  '',
  'const program = findWidget("w-1").pipe(Effect.map((w) => w.size))',
].join('\n')

const file = { content: source, path: 'src/widget.ts' }

const writePayload = {
  cwd: '/repo',
  tool_input: { content: source, file_path: '/repo/src/widget.ts' },
  tool_name: 'Write',
}

const bashPayload = { cwd: '/repo', tool_input: { command: 'ls' }, tool_name: 'Bash' }

const writeInput = JSON.stringify(writePayload)
const bashInput = JSON.stringify(bashPayload)

const oneRule = Effect.runSync(
  parseRule("id: b\nlanguage: tsx\nrule:\n  pattern: $X as any\nfiles:\n  - '**/*.ts'\n", 'bench.yml'),
)

/**
 * The benchmark names a group registers, each asserted to have produced a finite mean.
 *
 * vitest 5 runs benchmarks from inside a test, which for the first time lets one FAIL — and the
 * failure this file most needs to catch is the silent one in the header above: a benchmark that
 * recorded nothing printed `NaNx faster` and exited 0.
 */
const measured = <Name extends string>(results: BenchStorage<Name>, names: readonly Name[]) => {
  for (const name of names) {
    expect({ finite: Number.isFinite(results.get(name).latency.mean), name }).toStrictEqual({ finite: true, name })
  }
}

describe('the path every tool call takes', () => {
  // Most of an agent's calls are Bash/Read/Grep. They must cost nothing.
  it('judgesPayload and appliesTo', async ({ bench }) => {
    // Bound once, outside the loop. Each access to an imported name goes through a module-export
    // getter, and on a function this cheap vitest warns the getter itself dominates the reading.
    const judges = judgesPayload
    const scopes = appliesTo
    const results = await bench.compare(
      bench('judgesPayload rejects a non-writing tool', () => {
        judges(bashPayload)
      }),
      bench('appliesTo scopes one path', () => {
        scopes({ files: ['**/*.{ts,tsx}'], ignores: ['**/*.test.ts'] }, 'src/widget.ts')
      }),
    )
    measured(results, ['judgesPayload rejects a non-writing tool', 'appliesTo scopes one path'])
  })
})

describe('judging one write', () => {
  it('one rule, the corpus, and the verdict', async ({ bench }) => {
    const results = await bench.compare(
      bench('findViolations, one rule', () => Effect.runPromise(findViolations(oneRule, source).pipe(Effect.asVoid))),
      bench('checkFile, the full shipped corpus', () => Effect.runPromise(checkFile(corpus, file).pipe(Effect.asVoid))),
      bench('decide, payload to verdict', () => Effect.runPromise(decide(corpus, writePayload).pipe(Effect.asVoid))),
    )
    measured(results, ['findViolations, one rule', 'checkFile, the full shipped corpus', 'decide, payload to verdict'])
  })
})

describe('the whole hook, as the binary runs it', () => {
  // Everything the process does after startup: parse the payload, load rules, look for a config,
  // judge, render the response. This is the number a change to falsestart can actually move.
  // The second is the common case: a tool falsestart has no opinion about, which short-circuits
  // before loading rules.
  it('a blocked write and a tool it does not judge', async ({ bench }) => {
    const results = await bench.compare(
      bench('respond, a write that gets blocked', () =>
        Effect.runPromise(
          respond({ input: writeInput, projectDirectory: '.', rulesDirectory: 'rules' }).pipe(
            Effect.asVoid,
            Effect.provide(platform),
          ),
        ),
      ),
      bench('respond, a tool it does not judge', () =>
        Effect.runPromise(
          respond({ input: bashInput, projectDirectory: '.', rulesDirectory: 'rules' }).pipe(
            Effect.asVoid,
            Effect.provide(platform),
          ),
        ),
      ),
    )
    measured(results, ['respond, a write that gets blocked', 'respond, a tool it does not judge'])
  })
})

describe('startup work, paid once per tool call', () => {
  // Re-read every invocation, because the process is new every time. If this ever dominates, it is
  // the argument for caching — and the measurement that would justify the complexity.
  it('loading the rules', async ({ bench }) => {
    const result = await bench('loadRules over the shipped corpus', () =>
      Effect.runPromise(loadRules('rules').pipe(Effect.asVoid, Effect.provide(platform))),
    ).run()
    expect(Number.isFinite(result.latency.mean)).toBeTruthy()
  })
})
