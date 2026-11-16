# x402-warden-doctor

Offline, heuristic review of buyer-side x402 source, configuration and dependency posture. It makes no network calls and does not install dependencies, import target modules or execute project code.

Not affiliated with the `x402-doctor` package on npm.

## Usage

Requires Node.js 20 or newer. From the package directory:

```sh
npm run build
node bin/x402-warden-doctor.mjs /path/to/project
node bin/x402-warden-doctor.mjs /path/to/project --json --output report.json
node bin/x402-warden-doctor.mjs /path/to/project --sarif --output report.sarif
node bin/x402-warden-doctor.mjs /path/to/project --badge --output badge.svg
```

The installed executable is `x402-warden-doctor`. Reports go to stdout unless `--output <file>` writes UTF-8 directly. `--help` lists options; `--version` prints the version.

## Checks

The rule IDs below are generated from `finding(...)` and `add(...)` calls in `src/*.ts`; descriptions summarize those implementations.

| Rule | What it checks |
| --- | --- |
| BUDGET001 | No visible cumulative spending budget on the payment client or attached policy. |
| CFG001 | Client spending controls explicitly disabled. |
| CFG002 | All assets enabled without a visible positive payment cap. |
| CUSTOM001 | Custom payment signing bypasses SDK hooks: HTTP 402 handling, a recognized signer and a written payment header in the same JavaScript, TypeScript or Python file, without a recognized SDK import, hook or guard call. |
| DEP001 | Dependency version below a recorded patched floor, or a constraint without a verified patched lower bound. |
| DEP002 | Dependency identity or version has unknown advisory coverage. |
| FAC001 | Facilitator base URL or network shape needs review; capability coverage remains unknown. |
| GUARD001 | Warden guard configuration: positive per-call and daily caps produce a pass; unresolved configuration prompts review. |
| HOOK001 | Lifecycle hook registration on the payment wrapper client; reports missing wiring or visible registration. |
| HTTP001 | Non-loopback HTTP buyer target. |
| LEDGER001 | Multiple independent ledgers visibly associated with the same payer or wallet symbol. |
| LOOP001 | Payment loop or retry helper without a visible attempt bound. |
| PIN001 | Missing visible expected-price or payee restrictions. |
| SCAN001 | Incomplete inspection due to unreadable, malformed, omitted or oversized supported inputs. |
| SECRET001 | Possible embedded signing key or mnemonic; reports redact the value. |
| SIWX001 | SIWx payload creation without a response URL argument. |
| SIWX002 | SIWx origin and resource restrictions need review. |
| SIWX003 | Authentication challenge with empty accepts: schema compatibility review. |
| TOOL001 | Raw signing, approval or transaction methods appear exposed through an agent tool. |
| TYPES001 | Installed HTTP package lacks an existing local top-level declaration target. |
| UPSTREAM001 | Dated upstream issue context; a fix in the installed release has not been established. |
| URL001 | Transport-observed URL absent or explicitly disabled at a policy evaluation point. |

Dependency floors in the dated snapshot (2026-11-12) are npm/Go 2.23.0 and Python 2.20.0. The npm mapping covers `@x402/core`, `@x402/evm`, `@x402/fetch`, `@x402/axios`, `@x402/extensions` and `@x402/svm` in major version 2. Legacy packages, forks, other major versions and unmapped identities retain unknown coverage. These floors are not a complete vulnerability database.

DEP001 emits one finding per package per file. Evidence points to the earliest matching line and includes `matchingLines`, a count of distinct lines contributing to that finding. The group retains its strongest severity and confidence. Human output prints the count; JSON evidence and SARIF result properties carry it.

## Formats, scoring and exit codes

Human text is the default. `--json` emits the report object, `--sarif` emits SARIF 2.1.0, and `--badge` emits SVG. Findings carry rule, severity, confidence, status, location and remediation. Status values are `fail`, `review`, `pass` and `suppressed`.

When no supported buyer integration is detected, human output shows `n/a`; JSON has `score: null` and `grade: "n/a"`; SARIF run properties use the same values. The badge says `not detected`. Absence of detection does not establish absence of payment code. Other findings can still affect the exit status.

Applicable reports start at 100 and deduct the largest penalty per rule, excluding pass and suppressed findings. Severity weights are critical 35, high 20, medium 10, low 4 and info 0; confidence multipliers are high 1, medium 0.65 and low 0.35. Scores round to an integer with a lower bound of zero. Grades are A at 90, B at 80, C at 70, D at 60 and F below 60. Scores and grades are heuristic review aids, not certification or proof of runtime enforcement. A medium CUSTOM001 review can coexist with an A grade.

| Exit | Meaning |
| --- | --- |
| 0 | Complete scan with no active finding at or above the threshold. |
| 1 | A fail or review finding reaches the threshold. |
| 2 | Invalid invocation, read error or incomplete scan. |

The default threshold is high. Set `--fail-on critical`, `high`, `medium`, `low` or `info` to change it. Confidence does not filter exit status. Incomplete scans take exit-code precedence.

## Scope and limitations

Reads JavaScript/TypeScript, Python, Go, dependency manifests and lockfiles, plus `.env*` files. Supported dependency inputs include npm JSON, pnpm, Yarn, Bun, requirements, pyproject, Poetry, uv, Pipfile and go.mod. Recognized installed npm package metadata and declaration targets can be inspected without importing packages.

Tests and fixtures are excluded by default; use `--include-tests` to include them. Generated output, virtual environments, caches, vendor directories and ordinary dependency contents are excluded. Symlinks and junctions are skipped. Use repeatable `--ignore <glob>` options or root-relative patterns in `.x402doctorignore`; blank lines and comment lines are ignored. A `x402-warden-doctor-ignore RULE: reason` comment can suppress the named rule on its line; a standalone comment can also cover the immediately following line. Evidence and justification remain in reports. SCAN001 cannot be suppressed.

Default limits are 20,000 supported files, 2 MiB per file, 32 MiB total and 80 directory levels. Limits, read failures and malformed supported inputs can produce SCAN001 and an incomplete report. Intentional directory exclusions contribute to skipped counts.

Lexical checks recognize direct calls, selected aliases and simple local bindings. Dynamic factories, namespace imports, complex scope semantics and policy wiring across files may be missed. CUSTOM001 requires handling, signing and header evidence together in one file; delegation across files may escape detection. Hook registration and configured property names do not prove enforcement. Facilitator checks do not validate reachability, authentication or settlement. Upstream notes reflect the recorded snapshot, without checking current issue status. Secret detection is contextual and may miss obfuscated or unconventional values.

## Library and development

`scanProject(directory, options)` reads a local tree; `analyzeFiles([{ file, text }])` analyzes in-memory text. Exports include `shouldFail`, `formatHuman`, `formatSarif`, `formatBadge` and TypeScript report/finding types. Scan options include `includeTests`, `ignore`, `maxFiles` and `maxFileBytes`.

Run `npm run build` and `npm test` to build and run the two test files. On PowerShell systems that restrict script launchers, use `npm.cmd`.
