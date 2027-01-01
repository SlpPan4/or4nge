# or4nge

**Status: alpha — Stage 2 (0.2.0).**

`or4nge` is a small zero-dependency Node.js CLI that helps AI coding agents spend fewer
context tokens. It does four things well:

1. **Project map** — `map` prints a compact project overview (directories, source files,
   key symbols) inside a hard token budget.
2. **Task-scoped code packing** — `pack` ranks files for a task and returns the most
   relevant code slices plus related test locations inside a hard token budget.
3. **Compact command logs** — `run` / `test` execute commands, keep the full log on disk,
   and print only a hard-capped error/summary/tail digest to stdout.
4. **Incremental file reads** — `read` remembers what it already served for a project and
   returns either one short `UNCHANGED` line or only a unified diff for modified files.

or4nge uses plain ESM JavaScript and only Node built-in modules. There are no native
parsers, AI calls, build steps, or dependencies.

## Requirements

- Node.js **20 or newer**
- `git` on `PATH` for diffing modified files (if missing, `read` falls back to full content)

## Usage

Run directly from a checkout:

```bash
node bin/or4nge.js --help
node bin/or4nge.js init
node bin/or4nge.js run -- npm test
node bin/or4nge.js read src/app.js
node bin/or4nge.js map --budget-tokens 1500
node bin/or4nge.js pack "snapshot diff read" --budget-tokens 12000
```

Once published, the same commands work through `npx or4nge ...` or a global `or4nge`
install.

Every command accepts the global `-C <path>` / `--dir <path>` option (similar to
`git -C`) anywhere before a `--` separator. It defaults to the current directory.

### `init`

```bash
node bin/or4nge.js init [--force]
node bin/or4nge.js init --remove
node bin/or4nge.js init --exclude Front/Discord --exclude Front/Telegram
```

Normal `init`:

- Creates `.or4nge.json` with token budgets and a detected test command.
- Detects `.sln` / `.csproj` (prefers a solution file), the `package.json` `scripts.test`
  entry, or Python test markers (`pyproject.toml`, `pytest.ini`, `requirements.txt`).
- Creates `.or4nge/.gitignore` containing:

  ```gitignore
  *
  !.gitignore
  ```

  This ignores all cache/state files inside `.or4nge/` **without modifying your project's
  root `.gitignore`**.
- Upserts the marked rules block into the project's `AGENTS.md` (created if missing).
  The block tells coding agents to prefer `or4nge` commands. It is delimited by
  `<!-- or4nge:start -->` / `<!-- or4nge:end -->` markers and updated idempotently:
  running `init` twice produces byte-for-byte identical `AGENTS.md`, edits inside the
  markers are replaced, and user text outside the markers is preserved. Existing CRLF
  files keep CRLF line endings. If markers are corrupted/incomplete, `AGENTS.md` is left
  untouched with a warning.
- Without `--force`, an existing `.or4nge.json` is left untouched. `--force` regenerates it
  (the `AGENTS.md` block is still upserted). If `--exclude` flags are explicitly passed
  without `--force`, only `scan.excludePaths` is merged (unique normalized entries) into the
  existing config and written back, preserving all other user settings; without `--exclude`
  the existing config file stays byte-for-byte unchanged.

`.or4nge.json` is a normal project config: commit it or add it to your local ignore as you
prefer. The `.or4nge/` cache directory is self-ignored via its own `.or4nge/.gitignore`.

`init --remove` removes only the managed rules block from `AGENTS.md` (collapsing any
extra blank-line gap and keeping a single trailing newline). It never deletes `AGENTS.md`,
`.or4nge.json`, or `.or4nge/`, does not create config/cache, and leaves `AGENTS.md`
byte-for-byte untouched when no markers are present. Combining `--remove` with `--force`
behaves the same as `--remove`.

### `run` and `test`

```bash
node bin/or4nge.js run -- npm test
node bin/or4nge.js run "pytest -q"
node bin/or4nge.js test --filter LoginTests
```

- `run -- <command...>` joins everything after `--` with spaces (quoting tokens that need
  it when multiple tokens are passed).
- `run "<command>"` runs one command string.
- Optional flags: `--max-chars <n>` and `--timeout <seconds>` (default 600).
- `test` runs the configured `test.command`; with `--filter <text>` it substitutes
  `{filter}` into `test.filterCommandTemplate` when present.
- The full ANSI-stripped output is saved to `.or4nge/cache/logs/last-run.log`.
- Stdout contains a compact header (`Command`, `Exit code`, absolute `Full log` path) plus
  an error-first summary body that never exceeds the configured `runSummaryChars`
  (default 4000 characters). The shell exit code comes from the child process.

The summary keeps:

- Last 10 unique summary/tally lines (`passed`, `failed`, `Tests:`, `Build succeeded`, etc.).
- Up to 25 error/failure lines (first 15 + last 10 with an omitted-count marker), skipping
  benign lines such as `0 failed` / `0 errors`.
- The last 20 log lines on failure (or last 5 lines on success when no summary lines exist).

Token counts are an **approximate chars/4 heuristic**, not a real tokenizer.

### `read`

```bash
node bin/or4nge.js read src/app.js
node bin/or4nge.js read src/app.js --lines 40-80
node bin/or4nge.js read src/app.js --max-lines 120
node bin/or4nge.js read src/app.js --full
```

**How deduplication works**

- Each file's snapshot is stored in
  `<project>/.or4nge/cache/snapshots/<sha256-of-absolute-path>.json` with the last served
  full normalized content and its SHA-256 hash. Line endings are normalized (`\r\n` to
  `\n`) before hashing.
- First read (or `--full`): prints file content, respecting `--max-lines` / config
  `readMaxLines` (default 400) unless `--full` is set.
- Re-read when unchanged: prints only one line, e.g.
  `UNCHANGED: src/app.js (12 lines, sha256 abcdef123456…) already served`.
- Re-read when changed: computes a unified diff (`git diff --no-index --unified=3`) against
  the previous snapshot, prints `MODIFIED since last read: ...` with the diff (capped at
  30,000 chars), and updates the snapshot. `read` still exits 0 when differences are found.
  If `git` is unavailable, it falls back to full content with a note.
- `--lines A-B` prints that inclusive 1-based slice (clamping `B` to the last line) and
  refreshes the snapshot to the full current file.
- Files larger than 5 MB or containing NUL bytes are rejected as binary/large.

### `map`

```bash
node bin/or4nge.js map
node bin/or4nge.js map --budget-tokens 800
node bin/or4nge.js map -C ./project --out map.txt
```

`map` prints a compact plain-text overview of the project for an LLM:

- Header with project name, configured test command, and top-level source directories.
- Directory overview with file counts (capped to the top 25 directories).
- Files sorted by importance (non-test files and entry-point-like names such as
  `Service`, `Controller`, `cli`, `index`, `Program`, `main` first, then alphabetical).
  When budget is generous (>= 1000 tokens), each file line includes up to 3 top-level
  symbol names, e.g. `src/cli.js (210 lines): main, parseArgs, help`.
- Scans only files matching `scan.sourceExtensions` under 300 KB, skipping
  `scan.ignoreDirs` by directory name anywhere in the tree (so `node_modules`, `bin`, `obj`,
  `dist`, `build`, `.or4nge`, etc. never appear) and `scan.excludePathParts` path substrings
  (so unpacked design mockups and static archives such as `design/`, `zip_extracted/`,
  `storybook-static/` are skipped).

Default budget is `tokenBudget.mapBudgetTokens` (1500). Output progressively degrades from
rich (symbols + full list) to medium (paths + line counts) to compact (directory summary +
entry points + totals), then to greedy whole-line truncation. The final stdout always
satisfies `estimateTokens(stdout) <= budgetTokens` and
`stdout.length <= budgetTokens * 4`. `map` is read-only and never writes cache files.

Use `--out <file>` with `map` or `pack` to save the exact full normal output to a file and
print only a one-line confirmation (`Wrote <chars> chars (~<est> est. tokens) to <abs path>`)
to stdout. Parent directories are created automatically. Relative `--out` paths resolve
against the shell's current working directory (`process.cwd()`), **not** the `-C`/`--dir`
target repo, so `or4nge map -C C:\prog\Mapify --out map.txt` writes `map.txt` in the directory
where you ran the command. Absolute paths work as expected. Write failures print a clean
error to stderr and exit 1.

### `pack`

```bash
node bin/or4nge.js pack "snapshot diff read"
node bin/or4nge.js pack snapshot diff reading --budget-tokens 2000 --max-files 4 --hard-max-files 12
node bin/or4nge.js pack "snapshot diff" --out pack.txt
```

`pack` returns ranked code slices for a task/query within a hard token budget:

- The query is required (empty query exits 1 with a usage hint instead of dumping the
  repository). Multiple unquoted words are joined with spaces.
- Query keywords are lowercased and tokenized, with camelCase/snake_case splitting, so
  `pack "snapshot diff"` also matches `readSnapshotDiff`.
- Files are scored by filename/stem matches, content occurrences, declaration-name matches
  and path-word matches; test files are down-weighted in the main ranking.
- Files matching `scan.excludePathParts` (`design/`, `zip_extracted/`,
  `storybook-static/`, `.storybook-static/` by default) and ignored directory names anywhere
  in the tree (e.g. nested `dist/`, `build/`, `node_modules/`) are never scanned, ranked, or
  listed as related tests.
- Declaration slices in brace languages come from complete balanced `{ ... }` blocks found by
  `extractBlocks` (including multi-line signatures), so `pack` does not emit 1-line
  signature-only stubs. Blocks larger than 120 lines emit context windows of at least 20
  lines around keyword hits; keyword-line fallback windows are at least 15 lines (or the full
  file when smaller). Overlapping/adjacent ranges are merged and slices stay capped at 120
  lines and 3 per file.
- Within a file, candidate slices are ordered by a gentle substantive score
  (`keywordHits * (lines >= 8 ? 1.25 : 1)` descending) then `startLine` ascending, so complete
  methods beat tiny wrappers without arbitrary complexity.
- `--max-files` (default 10 via `tokenBudget.packMaxFiles`) prioritizes that many primary
  ranked files, then budget-driven adaptive fill continues with lower-ranked files while
  whole slices still fit, up to `--hard-max-files` (default 16) contributing files total.
  The header's `files shown: k/totalCandidates` counts distinct files that actually
  contributed slices.
- Output lists individual slices as:
  ```text
  ### <path> lines <A>-<B>
  <exact lines A..B, unnumbered>
  ```
  Every emitted slice body contains exactly `B - A + 1` lines; `pack` never cuts a line
  or slice mid-way. Slices that do not fit are skipped while smaller later slices may still
  be packed greedily.
- The footer lists up to 5 genuinely related test files (matching meaningful filename/stem
  words with the query or chosen source files, or a content score above a small minimum
  threshold), with matching test block line ranges, the configured `Run tests:` command, and
  `Slices included: k/n (est. ~T tokens)` reflecting actually included vs considered slices.
- Default budget is `tokenBudget.packBudgetTokens` (12000). The final stdout always
  satisfies `estimateTokens(stdout) <= budgetTokens` and
  `stdout.length <= budgetTokens * 4`; if needed, related-test lines are dropped from the
  bottom first, then lowest-priority slices, then footer detail. `pack` is read-only and
  never writes cache files.
- `--out <file>` writes the exact full pack text to `<file>` (resolving relative paths
  against the shell's working directory, not `-C`/`--dir`) and prints only
  `Wrote <totalChars> chars (~<estTokens> est. tokens) to <absOutPath>`. Parent directories
  are created automatically; write errors print to stderr and exit 1. Without `--out`
  stdout is byte-for-byte unchanged.

### Scoping & excluding folders (`--in`, `--exclude`, `scan.excludePaths`)

Use scoped searches to keep monorepos focused and avoid unrelated sub-projects:

```bash
node bin/or4nge.js pack strats --in Back/MapifyBackend
node bin/or4nge.js pack strats --exclude Front/Discord --exclude Front/Telegram
node bin/or4nge.js map --in Back --budget-tokens 800
node bin/or4nge.js init --exclude Front/Discord
```

- `--in <path>` restricts `pack` and `map` (including related tests) to files under that
  directory subtree or exact file. Flags are repeatable and accept comma-separated lists
  (`--in Back,Front/Mapify-pwa`). Each `--in` path must exist inside the project; missing
  paths and traversal outside the project exit with code 1 and an error on stderr.
- `--exclude <path>` skips a folder/path for that call only; repeatable and comma-separated.
  CLI excludes are merged with persistent `scan.excludePaths` from `.or4nge.json` (never
  replacing them), so one-off flags cannot accidentally un-exclude project exclusions.
- `init --exclude <path>` persists normalized entries in `.or4nge.json` under
  `scan.excludePaths` (`\` becomes `/`, leading `./` and trailing `/` are stripped; empty or
  `.` entries are ignored with a warning). On an existing config without `--force`, new
  unique entries are merged into `scan.excludePaths` while preserving all other settings.
- Matching is case-insensitive for cross-platform consistency (Windows/Linux/macOS).
  Exclusions use complete path-segment boundaries: `--exclude Discord` excludes
  `Front/Discord/...` and `Front/Discord`, but not `Front/MyDiscord/a.js` or
  `src/discord-client-log.js`.
- `map` prints a `Scope: --in ...` header line when scoped, and directory counts, file lists
  and totals reflect active `--in`/`--exclude` filters. Built-in design archive exclusions
  (`scan.excludePathParts`) and ignored directory names still apply.

**Honest heuristic limitations (Stage 2):** symbol/block extraction is a **heuristic source
slicer**, not a compiler AST. It uses declaration regexes plus a string/comment mask and
brace matching for C-family/JS/TS/C# files, indentation blocks for Python, and line-window
fallback around keyword hits. Complex generics/macros, unusual template strings, or heavy
`.vue` templates may occasionally produce approximate boundaries or fall back to line
windows. Every slice header reports `lines A-B`, so the agent can verify or widen a range
with `or4nge read <file> --lines A-B`.

## Configuration

`.or4nge.json` stores:

```json
{
  "version": 1,
  "tokenBudget": {
    "runSummaryChars": 4000,
    "readMaxLines": 400,
    "mapBudgetTokens": 1500,
    "packBudgetTokens": 12000,
    "packMaxFiles": 10
  },
  "test": { "command": null, "filterCommandTemplate": null },
  "scan": {
    "ignoreDirs": ["node_modules", ".git", "bin", "obj", "dist", "build", ".next", ".nuxt", ".or4nge", "coverage", ".venv", "venv", "__pycache__"],
    "sourceExtensions": [".cs", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".py"],
    "testPathPatterns": ["test", "tests", "integrationtests", "__tests__", "e2e"],
    "excludePathParts": ["design/", "zip_extracted/", "storybook-static/", ".storybook-static/"],
    "excludePaths": []
  }
}
```

Existing configs missing newer fields keep their custom values and receive the new defaults
at load time (including `tokenBudget.packMaxFiles`, `scan.excludePathParts`, and
`scan.excludePaths: []`). A UTF-8 BOM at the start of `.or4nge.json` is tolerated (for
example configs written by PowerShell), so `test.command` and `scan.excludePaths` still load.
Non-array or non-string `scan.excludePaths` values are ignored safely. Token budgets are
approximate (`Math.ceil(chars / 4)`), with the hard character cap (`budgetTokens * 4`) as a
safety guarantee.

## Cache location

All state lives inside the project under `.or4nge/cache/`:

- `.or4nge/cache/logs/last-run.log` — latest full run log (overwritten each run)
- `.or4nge/cache/snapshots/` — per-file read snapshots
- `.or4nge/cache/usage.jsonl` — append-only local invocation metrics for `run`, `test`, and
  successful `read` commands. Each line records an ISO timestamp, exact served stdout
  characters, full submitted characters, and exit code; reads also record
  `full`/`unchanged`/`diff`/`range` mode. Range-read submitted characters still mean the full
  normalized file length.
- `.or4nge/.gitignore` — keeps the whole `.or4nge/` directory out of git

Set `OR4NGE_NO_LOG=1` to disable usage JSONL writes. Logging failures are ignored and never
change command output or exit codes.

## Tests

```bash
npm test
npm run qa
npm run qa -- --target C:\prog\Mapify
```

Tests use `node:test`, temporary directories, and require no network access.

`npm run qa` runs an offline, LLM-free golden smoke suite (`scripts/qa-pack-map.mjs`) against
the `or4nge` repo plus a temporary mini-monorepo fixture, and optionally against a Mapify
checkout. It auto-detects `C:\prog\Mapify` or `../Mapify`; pass `-- --target <path>` (or set
`OR4NGE_QA_TARGET`) to point at another repo. Mapify cases are only read-only `map`/`pack`
runs with outputs written into one temp directory that is cleaned up afterwards. If no
Mapify target is found, those cases print `SKIP` and the rest still run. On failure, each
failing case's full command/stdout/stderr is saved under `qa-failures/<case-slug>.txt` (ignored
by git) for easy sharing; passing runs leave no artifacts.

## Stage 2 limitations / ideas for Stage 3

- Token estimates are heuristic (chars/4), not model-specific tokenizers.
- Block extraction is a declaration-regex/brace-matching heuristic (no real AST), so exotic
  syntax can produce approximate ranges or fall back to keyword line windows.
- Summarization is regex/line-based, not AST- or language-aware.
- `read` diffs rely on an external `git` binary and cap diffs at 30,000 characters.
- No AI-assisted summaries or semantic embeddings yet.
