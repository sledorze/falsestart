# Writing a refinement

Some conventions in your codebase need judgement: someone has to read the code to know whether it
holds. "An event names a business fact", "an error message says what to do next" and "a test title
describes behaviour" are three. A rule cannot check them, because the same syntax can be right or
wrong depending on what the words mean. A **refinement** is how you write such a convention down in
your repository, as a question and the labelled cases that show what you mean. falsestart then
measures how well a local decision model answers it.

**Write one for every convention your reviewers keep explaining.** The question and its examples
are worth having even before a model is good at them: they are the convention, written down
precisely enough to be tested.

<!--
  Hashed, not followed — see the note at the top of `reference.md`. These files decide what this
  guide describes, so a change to one of them marks the page stale.
-->

What this guide describes is decided by [the refinement format](../src/refining/refinement.ts),
[the examples format](../src/refining/examples.ts), [the measures](../src/refining/measure.ts) and
[the catalogue loader](../src/refining/catalogue.ts).

**What it does today, and what it does not:** `falsestart calibrate` measures a refinement. Neither
the hook nor `scan` blocks on one yet. That comes once there are measurements to decide when a model
may block, and the measurements are what you produce here.

## Rule or refinement?

Ask whether a pattern could decide the case without reading the words for their meaning.

| If the convention is…                                                                                  | Write                           |
| ------------------------------------------------------------------------------------------------------ | ------------------------------- |
| decided by syntax: `as any`, `try`/`catch`, `process.exit`                                             | a [rule](./using-the-hook.md)   |
| decided by meaning: names, messages, titles, what a type models                                        | a refinement                    |
| partly both: a storage verb in an event name is almost always wrong, but not every wrong event has one | a refinement with a `prefilter` |

The prefilter is a regular expression for the part a pattern does decide. On `events-not-crud` it
caught cases every model missed, and the two together beat either one alone. The report scores the
model with and without it, so you can see whether it helps.

## Where it lives

One directory per refinement, under a `refinements/` directory in your repository:

```
refinements/
  actionable-errors/
    refinement.yml   the question
    examples.yml     the labelled cases
    measurements/    written by calibrate --write
```

To start from the shipped `events-not-crud`, copy it next to your own:
`cp -R node_modules/@sledorze/falsestart/refinements/. ./refinements`. The `/.` copies the contents,
so it merges into a `refinements/` that already holds your own rather than nesting inside it. Point
every command at the directory with `--refinements ./refinements`.

## A worked example: error messages that say what to do

```yaml
# refinements/actionable-errors/refinement.yml
id: actionable-errors
summary: An error message tells the reader what to do next, not only that something failed.
question:
  type: choice
  instructions: Classify the message this error is constructed with.
  criteria:
    vague: >-
      states only that something failed or is invalid ("invalid config", "operation failed", "bad
      input"), without naming what was wrong or what to change
    actionable: >-
      names the specific thing that was wrong and either what to change or what was expected
      instead, so the reader can fix it without reading the code
flag: vague
prefilter:
  # Messages that are nothing but a failure word, with at most one word before it.
  pattern: "\\(['\"`](\\w+ )?(error|failed|invalid|bad input|something went wrong)['\"`]"
```

```yaml
# refinements/actionable-errors/examples.yml
- state: "new ConfigError('invalid')"
  expect: vague
- state: "new ConfigError('invalid config')"
  expect: vague
- state: "throw new Error('operation failed')"
  expect: vague
- state: "new ParseError('bad input')"
  expect: vague
- state: "throw new Error('something went wrong')"
  expect: vague
- state: 'new HttpError(`request failed`)'
  expect: vague
- state: "new ValidationError('validation error in user')"
  expect: vague
- state: "throw new Error('could not load the rules')"
  expect: vague
- state: "new ConfigError('files is required in an override; add files: [...] next to ignores')"
  expect: actionable
- state: 'throw new Error(`--write needs --device: pass --device gpu or --device cpu`)'
  expect: actionable
- state: 'new ParseError(`line ${line}: expected a closing ] after the list started on line ${start}`)'
  expect: actionable
- state: 'new HttpError(`${url} answered 404; check --endpoint points at the server root`)'
  expect: actionable
- state: "throw new Error('the lockfile is older than package.json; run pnpm install')"
  expect: actionable
- state: 'new ValidationError(`email must contain @; got ${value}`)'
  expect: actionable
- state: 'new ConfigError(`unknown preset ${name}; the presets are clean-code, effect and all`)'
  expect: actionable
- state: "throw new Error('invalid port 99999: ports run from 1 to 65535')"
  expect: actionable
```

Copy both into place, start a model, and measure:

```bash
llama-server -hf ggml-org/lev-GGUF:Q8_0 -ngl 99 --port 8080
falsestart calibrate --refinements ./refinements --only actionable-errors \
  --endpoint http://127.0.0.1:8080 --label lev-Q8_0 --device gpu
```

Two of these cases are there on purpose to be hard. `'could not load the rules'` reads like an
explanation but names nothing to change. `'invalid port 99999: …'` starts with the failure word and
then gives the fix. A model that has only learned to look for "invalid" gets both wrong.

**This set shows the format; it is not a finished measurement.** Sixteen cases written and labelled
by one person will give a number that looks better than the model is (see below): lev Q5_K_M scores
1.00 [1.00–1.00] on it, a model that scores 0.93 on the 63 agreed cases of `events-not-crud`. It
is the right size to start from.

## Writing the question

- **`instructions` says what the model is looking at**: "Classify the message this error is
  constructed with", not "Is this good code?".
- **Describe every option you can.** `criteria` maps each option to a description, or `null`. The
  descriptions do real work: on a held-out half of `events-not-crud`, lev Q5_K_M scored 0.97 with
  them and 0.73 with bare option names.
- **`flag` is the option that breaks the convention.** Only `choice` questions with at least two
  options are accepted, and `flag` must be one of them.
- **Make the options cover every case, without overlap.** If a reviewer would answer "it depends",
  the question is not finished yet, or the case does not belong in the set.

## Writing the examples

- **`state` is what the model is shown.** Keep it to the one thing being judged, in the same compact
  shape every time: the declaration, the constructor call, the test title. Leave out the file around
  it.
- **Both kinds are required**, and the set is refused otherwise. Aim for similar numbers of each.
- **Collect the near-misses.** The cases that teach the most look like the other kind:
  `ItemRemovedFromCart` is a business fact despite its verb. A set without near-misses measures how
  well the model spots keywords.
- **Take cases from your own code**, and say where each came from with `source:`. Cases written for
  the set are easier than real ones.
- **Have two people label the set separately, and keep only the cases they agree on.** One
  person's cases share that person's blind spots, so the model is scored on what that person found
  easy to decide. Building `events-not-crud`, the two readers split on five names, and ten more, such
  as `UserCreated`, neither could settle without knowing the project. Leave out both kinds: a
  model cannot be scored on a question with no answer.
- **Do not tune the question on the cases you score.** Rewording `criteria` until the numbers rise
  fits the question to those cases. Keep some cases back, and check the final wording on them.

## Reading the result

Read the measures in this order. The [reference](./reference.md#falsestart-calibrate) defines each
one.

1. **Wrongly flagged** is the share of correct code the model would block. A hook that blocks
   correct code gets turned off, so this matters most.
2. **Caught** is the share of the violations it finds.
3. **The interval on balanced accuracy.** With a few dozen cases it is wide. If it spans 0.6 to 0.9,
   you have learned that you need more cases.
4. **Brier and "confident"** show whether the probabilities mean anything. A model that is 90% sure
   and right 98% of the time can be trusted to act alone on those cases, and asked again on the
   rest.
5. **Latency at p95**, on the device you will actually use. A hook waits for every write.

Then `--write` stores the result in `measurements/`, one file per model, machine and device. Commit
it: it is the evidence for whether a model is good enough at this question to act on.
