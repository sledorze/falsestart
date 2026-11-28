# falsestart — summary

Blocks risky code patterns the instant an AI writes them, as a `PreToolUse` hook for Claude Code or
— with `--agent copilot` — for GitHub Copilot CLI: the tool call arrives on stdin, falsestart answers
with a decision, and code breaking a rule never reaches the file.

Install with `pnpm add -D @sledorze/falsestart` — the whole install for the hook, whose binary
inlines what it needs and never loads yours. The library entry point needs `pnpm add effect
@effect/platform-node` first: `effect` is an OPTIONAL peer, so nothing installs it for you and the
library loads it at runtime. The same command is what lets you import `effect` in your own code,
because pnpm's isolated `node_modules` holds nothing your own `package.json` did not ask for —
`picomatch`, an ordinary dependency, is absent the same way — so declare what you import.

Register it in `.claude/settings.json` (strict JSON) with an `Edit|Write|NotebookEdit` matcher and
the CLI invoked by path — `node "$CLAUDE_PROJECT_DIR/node_modules/@sledorze/falsestart/dist/cli.js"`.
A bare `falsestart` exits 127 while the hook still shows as registered. Copilot registers elsewhere
— `.github/hooks/*.json` — and needs `--agent copilot`; see `docs/using-the-hook.md`, which also
carries the check for the two registrations drifting apart, since falsestart reads neither of them.
Choose the preset
deliberately: `clean-code` assumes no framework and reaches JavaScript as well as TypeScript, `all` includes the Effect set.
Rules are ast-grep documents, so the same file stays readable by the upstream CLI. A rule acts on a
file only when its own `files`/`ignores` globs admit the path — matching content is never on its own
a reason to touch a file. Each rule is evaluated against one file's syntax tree, so a rule cannot ask
a question about the rest of the repository.

Comments are nodes too: `kind: comment` with a `regex` forbids a suppression directive an agent
writes to silence another tool, and never fires on a string carrying the same text — which is what a
grep-based hook cannot manage.

Rules come from three places: `--preset all|clean-code|effect` for the shipped corpus, `--rules
<dir>` for your own, and `--rules pkg:<name>` for another package's. A preset COMBINES with a
`--rules` source in one invocation — `--preset clean-code --rules ./.falsestart/rules` loads both —
and an id defined by both is refused rather than silently shadowed. Where each rule applies is
re-scopable per repo through a typed `falsestart.config.ts`.

Both are read from `HEAD` rather than from the working tree by default, so a session that can write
files cannot disarm its own guard by editing a rule or adding a config the repository never
committed. `--doctor` prints what is frozen and what is not in effect; `--freeze off` reads the
working tree while you iterate.

A failure of falsestart itself is reported and the write proceeds, which `--fail closed` inverts for
the failures the repository owns — a rule tree, rules package or config that will not load, and a
rule that cannot run. A malformed hook payload and a refused command line are never denied.

Refinements are judgements a pattern cannot make — the shipped `events-not-crud` asks whether an
event names a business fact or a storage operation — asked of a local decision model over
`/v1/systemone`. `falsestart calibrate --endpoint <url>` scores a model on a refinement's labelled
examples (balanced accuracy with an interval, caught, wrongly flagged, Brier, latency), `--write`
stores the numbers beside it per model, machine and device, and `--list` prints them. The example
downloads lev Q8_0 with `llama-server -hf ggml-org/lev-GGUF:Q8_0`, quant pinned so the label is
true (unpinned loads Q4_K_M); `-ngl 0` is the CPU, since the default is `auto`. A table gives the
shipped measurements — lev Q8_0, lev Q5_K_M (made with `llama-quantize`, not published) and OpenJev
Q4_K_M (CC-BY-NC-4.0, 19.4 GB, `--no-mmproj`) — with licence, size, accuracy and p50. To keep your
own numbers, `cp -R` the refinements out of `node_modules` (where `--write` is refused) and pass
`--refinements`; the copy does not follow upgrades. Optional and, so far, measured only: neither
the hook nor `scan` reads a refinement, and no config key names one. It invites writing your own refinement, in your repository, for a convention reviewers keep
explaining that no pattern can check, pointing at `docs/writing-a-refinement.md`, which is also in the Docs list.

Development is `pnpm install` then `pnpm verify` (lint, format:check, typecheck, coverage:ci, build, docs check, mutation:changed).

Also linked from the README: [CONTRIBUTING](./CONTRIBUTING.md) (how to run the checks and the three
gates a new rule passes), [SECURITY](./SECURITY.md) (what the tool executes on your behalf — a
TypeScript config is imported, so it runs — and what it cannot see), and the reference doc.

The tarball carries README, LICENSE, CHANGELOG, CONTRIBUTING, SECURITY, CODE_OF_CONDUCT, `docs/`,
`refinements/`, `rules/` and `dist/`; a test asserts every relative README link resolves to something in that list,
because a link that works in a checkout can still be dead on npmjs.com. A second test packs a real
tarball and lists it, because the `files` array is only the input to a question npm answers.
