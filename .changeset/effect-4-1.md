---
'@sledorze/falsestart': minor
---

Effect 4.1, and every other dependency, upgraded.

**Can this flip a passing repository to failing? Yes, in two ways:**

- `no-unsafe-api` now also blocks `ByteSize`, `Rational`, `SemVer` and `SemVerRange` members ending in
  `Unsafe` or `OrThrow`, the four namespaces Effect 4.1 added. Code using them was allowed before.
- Node 22.13 to 22.18 is no longer supported: `engines` is now `>=22.19`, which is what the bundled
  `@effect/platform-node` 4.1 requires.

**If you use falsestart as a library**, its `effect` and `@effect/platform-node` peer ranges are now
`^4.1.7`. It imports `effect/http`, which 4.0 release candidates called `effect/unstable/http`.

Rule messages now name APIs that exist in 4.1:

- `no-process-env` suggests `Config.String`, `Config.Int` and `Config.Redacted`, the 4.1 names for
  what it called `Config.string`, `Config.int` and `Config.redacted`.
- `no-raw-fetch`, `no-then-catch` and `no-unsafe-api` point at `effect/http` and the other subpaths
  instead of `effect/unstable/*`.
