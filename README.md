# falsestart

[![CI](https://github.com/sledorze/falsestart/actions/workflows/ci.yml/badge.svg)](https://github.com/sledorze/falsestart/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

Blocks risky code patterns the instant an AI writes them — before the file lands, not
just at CI. Can also be used to enforce structure/architecture conventions.

falsestart runs as a `PreToolUse` hook for Claude Code, or with `--agent copilot` for GitHub Copilot
CLI. The tool call arrives on stdin, falsestart answers with a decision, and code that breaks a rule
never reaches the file. Registering it for Copilot is a different file and one extra flag — see
[Using the hook](./docs/using-the-hook.md). Two registrations is two chances to drift, and falsestart
reads neither of them, so
[check them against each other](./docs/using-the-hook.md#check-both-runtimes-enforce-the-same-thing).

## Install

```bash
pnpm add -D @sledorze/falsestart
```

That is the whole install for the hook: the binary inlines what it needs and never loads yours.

Importing falsestart as a **library** needs one thing more. `effect` is an OPTIONAL peer, so no
package manager installs it for you, and the library entry point genuinely loads it at runtime —
`import '@sledorze/falsestart'` fails with `Cannot find package 'effect'` until you add it:

```bash
pnpm add effect @effect/platform-node
```

Optional because the two entry points differ: the binary inlines `effect` and never touches yours,
so a hook-only install should not acquire a framework it cannot use. Measured — 5 packages against 14. The same command is what makes `import 'effect'` work in your own code, which pnpm's isolated
`node_modules` otherwise refuses.

Being a peer is not the reason. pnpm puts nothing in your project that your own `package.json` did
not ask for, so `picomatch` — an ordinary dependency of falsestart, not a peer — is equally absent.
npm's flat layout leaves both importable, and `node-linker=hoisted` makes pnpm do the same, but
neither is a guarantee to build on: depend on what you import.

## Wire it up

`.claude/settings.json` — strict JSON, no comments and no trailing commas. An unparseable settings
file discards **every** hook and permission rule in it, not just this one:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write|NotebookEdit",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR/node_modules/@sledorze/falsestart/dist/cli.js\" --preset clean-code"
          }
        ]
      }
    ]
  }
}
```

Invoke it by path, not as a bare `falsestart`: `node_modules/.bin` is not on `PATH` for a hook
command, so a bare name exits 127 and the hook silently does nothing while still showing as
registered. `npx falsestart --preset clean-code` also works.

**Pick the preset deliberately.** `clean-code` is six rules and assumes nothing else.
`effect` is seventeen rules that assume an Effect codebase — they forbid `await`, `try/catch`,
`new Promise`, `.then`, `JSON.parse`, `fetch` and `process.env`. An eight-line function that
awaits a `fetch`, `JSON.parse`s the body inside `try`/`catch` and throws an `Error` trips **five**
of them:

```
no-await, no-json-global, no-raw-error, no-raw-fetch, no-try-catch
```

That is intended in an Effect repo and wrong everywhere else. `--rules
<dir>` points at your own directory, and `--rules pkg:@acme/falsestart-rules` at another package's.

Seventeen of the twenty-three rules match JavaScript as well as TypeScript — `try`, `await`, `process.env`,
`fetch` and the rest are the same construct in both. The six that key on TypeScript syntax
(`no-as-any`, `no-as-never`, `no-double-cast`, `no-effect-assertion`, `no-type-assertion`,
`prefer-smart-constructor`) stay `**/*.{ts,tsx,mts,cts}`, because valid JavaScript has nothing for
them to find.

### Check it works

Blocking is exit **0 with JSON on stdout**; allowed is exit 0 and silence; exit **1** means
falsestart could not run and the write proceeded (or, with `--fail closed`, is denied — see the
[reference](./docs/reference.md#when-falsestart-itself-cannot-run)). So `echo $?` alone cannot tell
you the difference between "allowed" and "blocked" — look at stdout:

```bash
echo '{"tool_name":"Write","cwd":"'"$PWD"'","tool_input":{"file_path":"'"$PWD"'/src/a.ts","content":"const x = v as any"}}' \
  | node node_modules/@sledorze/falsestart/dist/cli.js --preset clean-code
```

That must print a `permissionDecision: "deny"` object. Change `as any` to `as Widget` and it must
print nothing.

Rules and config are read from `HEAD` by default, not from your working tree, so a session that can
write files cannot disarm its own guard by editing a rule or adding a config file. `--doctor` prints
what is frozen and what is not in effect; `--freeze off` reads the working tree while you iterate.

```
freeze   ref     HEAD
         rules   frozen — 23 document(s) from rules/
         config  frozen — falsestart.config.ts
         1 working-tree change(s) are NOT in effect — commit them, or pass --freeze off:
           changed  clean-code/no-as-any.yml
```

Rules are [ast-grep](https://ast-grep.github.io) documents, so the same file stays readable by the
upstream CLI:

```yaml
id: no-as-any
language: tsx
severity: error
message: '`as any` erases the type rather than establishing it.'
rule:
  pattern: $X as any
files:
  - '**/*.{ts,tsx}'
ignores:
  - '**/*.test.{ts,tsx}'
```

A rule only ever acts on files its own `files`/`ignores` globs admit. Matching content is never on its own a reason to touch a file. Each rule is evaluated against one file's syntax tree, so a rule cannot ask a question about the rest of the repository.

Comments are nodes too, so `kind: comment` with a `regex` forbids a suppression directive an agent writes to silence another tool — and never fires on a string carrying the same text, which is what a grep-based hook cannot manage. See [Matching a comment](./docs/using-the-hook.md#matching-a-comment).

A starter corpus ships in [`rules/`](./rules): `clean-code/` is generic TypeScript, `effect/`
assumes an Effect codebase. Reach them with `--preset`, or copy the ones you want into your own
directory and use `--rules` — what is enforced is a directory listing, not a config file.

The two combine: `--preset clean-code --rules ./.falsestart/rules` loads the shipped set and your
own from one hook entry. A rule id defined by both is refused rather than silently shadowed.

Where each rule applies is yours to set, without editing any rule:

```ts
// falsestart.config.ts
import type { FalsestartConfig } from '@sledorze/falsestart'

export default {
  rules: { 'prefer-smart-constructor': { files: ['src/domain/**/*.ts'] } },
} satisfies FalsestartConfig
```

## Refinements: judgements a pattern cannot make

Some conventions are about meaning. `CustomerUpdated { customer: Customer }` records that a row
changed; `CustomerRelocated` records what happened — and no pattern separates the two without also
refusing `ItemRemovedFromCart`. A **refinement** asks that question of a local decision model over
`/v1/systemone` (the TypeSafe System One API, which `llama-server` serves), and ships the labelled
examples that measure how well a given model answers it:

```bash
# llama.cpp 1.1.0 or later (brew install llama.cpp). Downloads lev Q8_0, 4.5 GB, Apache-2.0.
llama-server -hf ggml-org/lev-GGUF:Q8_0 -ngl 99 --port 8080
npx falsestart calibrate --endpoint http://127.0.0.1:8080 --label lev-Q8_0 --device gpu
```

Name the quantisation after the colon: without one `llama-server` loads Q4_K_M, and `--label` would
record a model that did not run. `-ngl 99` puts every layer on the GPU; `-ngl 0` runs on the CPU
(leaving it out is not the CPU: the default is `auto`), and then pass `--device cpu`.

```
events-not-crud — Event-sourcing events name a business fact, not a storage operation.
  lev-Q8_0 (lev-Q8_0.gguf) on Apple M4 Max, 64 GB, gpu
  63 examples: 34 break it, 29 do not · sha256:cadbe5830628

                  balanced acc [95%]   caught   wrongly flagged
  model alone     0.90 [0.83–0.97]      91%               10%
  with prefilter  0.93 [0.87–0.99]      97%               10%

  probabilities  Brier 0.055 · confident (≥0.9) on 42/63, 100% right
  latency        p50 241 ms · p95 281 ms · max 433 ms
```

Optional, and so far **measured only**: neither the hook nor `scan` reads a refinement yet, and
there is no configuration for one — no setting says which files a refinement judges, because
nothing judges them yet. A repository that never runs `calibrate` pays nothing for them.

`falsestart calibrate --list` prints the measurements falsestart ships, all on an Apple M4 Max GPU:

| Model                                                                                                           | Licence      | Size    | Balanced acc     | Wrongly flagged | p50    |
| --------------------------------------------------------------------------------------------------------------- | ------------ | ------- | ---------------- | --------------- | ------ |
| [lev](https://huggingface.co/ggml-org/lev-GGUF) Q8_0 (`-hf ggml-org/lev-GGUF:Q8_0`)                             | Apache-2.0   | 4.5 GB  | 0.90 [0.83–0.97] | 10%             | 241 ms |
| lev Q5_K_M, quantised from the published BF16 with `llama-quantize lev-BF16.gguf lev-Q5_K_M.gguf Q5_K_M`        | Apache-2.0   | 3.1 GB  | 0.93 [0.87–0.99] | 10%             | 260 ms |
| [OpenJev](https://huggingface.co/ggml-org/OpenJev-GGUF) Q4_K_M (`-hf ggml-org/OpenJev-GGUF:Q4_K_M --no-mmproj`) | CC-BY-NC-4.0 | 19.4 GB | 0.99 [0.96–1.00] | 0%              | 665 ms |

Q5_K_M scoring above Q8_0 is inside both intervals, not evidence that the smaller file is better.
Which model to run, and under which licence, is yours to decide, which is why falsestart speaks the
protocol rather than shipping one.

**To keep your own numbers**, copy the refinements out of the package first: `--write` refuses to
store anything inside `node_modules`, which the next install replaces.

```bash
cp -R node_modules/@sledorze/falsestart/refinements/. ./refinements
npx falsestart calibrate --refinements ./refinements --endpoint http://127.0.0.1:8080 \
  --label lev-Q8_0 --device gpu --write
npx falsestart calibrate --refinements ./refinements --list
```

The `/.` copies the contents, so refinements you already keep in `./refinements` stay where they
are. The copy is yours from then on: a later falsestart that improves the shipped examples does not
update it. After upgrading,
`diff node_modules/@sledorze/falsestart/refinements/events-not-crud/examples.yml refinements/events-not-crud/examples.yml`
shows whether the shipped set has moved on. See the [reference](./docs/reference.md#refinements).

**Your own conventions belong here too.** If reviewers on your team keep explaining a convention
that no pattern can check, such as "an error message says what to do next" or "a test title
describes behaviour", write it down as a refinement in your repository: a question and the cases
that show what you mean. [Writing a refinement](./docs/writing-a-refinement.md) walks through a
complete one, and tells you when a rule is the better tool.

## Docs

- [Overview](./docs/overview.md) — what it does.
- [Using the hook](./docs/using-the-hook.md) — setup, choosing rules, writing one.
- [Writing a refinement](./docs/writing-a-refinement.md) — conventions that need judgement: the question, the examples, the numbers.
- [Architecture](./docs/architecture.md) — how the pieces fit, and why.
- [Reference](./docs/reference.md) — flags, exit codes, rule format, config, exports.
- [Contributing](./CONTRIBUTING.md) — the three gates a new rule has to pass.
- [Security](./SECURITY.md) — what this tool executes, and what it cannot see.

## Development

```bash
pnpm install
pnpm verify   # lint + format + typecheck + coverage + build + docs + mutation
```

See [AGENTS.md](https://github.com/sledorze/falsestart/blob/main/AGENTS.md) for the documentation, release, and shipping conventions
this repo follows.
