# ctxpack

**Status: alpha — Stage 1.**

`ctxpack` is a small zero-dependency Node.js CLI that helps AI coding agents spend fewer
context tokens. It does two things well:

1. **Compact command logs** — `run` / `test` execute commands, keep the full log on disk,
   and print only a hard-capped error/summary/tail digest to stdout.
2. **Incremental file reads** — `read` remembers what it already served for a project and
   returns either one short `UNCHANGED` line or only a unified diff for modified files.

Stage 1 uses plain ESM JavaScript and only Node built-in modules. There are no parsers,
AI calls, build steps, or dependencies.

## Requirements

- Node.js **20 or newer**
- `git` on `PATH` for diffing modified files (if missing, `read` falls back to full content)

## Usage

Run directly from a checkout:

```bash
node bin/ctxpack.js --help
node bin/ctxpack.js init
node bin/ctxpack.js run -- npm test
node bin/ctxpack.js read src/app.js
```

Once published, the same commands work through `npx ctxpack ...` or a global `ctxpack`
install.

Every command accepts the global `-C <path>` / `--dir <path>` option (similar to
`git -C`) anywhere before a `--` separator. It defaults to the current directory.

### `init`

```bash
node bin/ctxpack.js init [--force]
```

- Creates `.ctxpack.json` with token budgets and a detected test command.
- Detects `.sln` / `.csproj` (prefers a solution file), the `package.json` `scripts.test`
  entry, or Python test markers (`pyproject.toml`, `pytest.ini`, `requirements.txt`).
- Creates `.ctxpack/.gitignore` containing:

  ```gitignore
  *
  !.gitignore
  ```

  This ignores all ctxpack cache/state files inside `.ctxpack/` **without modifying your
  project's root `.gitignore`**.
- Without `--force`, an existing `.ctxpack.json` is left untouched. `--force` regenerates it.

### `run` and `test`

```bash
node bin/ctxpack.js run -- npm test
node bin/ctxpack.js run "pytest -q"
node bin/ctxpack.js test --filter LoginTests
```

- `run -- <command...>` joins everything after `--` with spaces.
- `run "<command>"` runs one command string.
- Optional flags: `--max-chars <n>` and `--timeout <seconds>` (default 600).
- `test` runs the configured `test.command`; with `--filter <text>` it substitutes
  `{filter}` into `test.filterCommandTemplate` when present.
- The full ANSI-stripped output is saved to `.ctxpack/cache/logs/last-run.log`.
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
node bin/ctxpack.js read src/app.js
node bin/ctxpack.js read src/app.js --lines 40-80
node bin/ctxpack.js read src/app.js --max-lines 120
node bin/ctxpack.js read src/app.js --full
```

**How deduplication works**

- Each file's snapshot is stored in
  `<project>/.ctxpack/cache/snapshots/<sha256-of-absolute-path>.json` with the last served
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

## Cache location

All state lives inside the project under `.ctxpack/cache/`:

- `.ctxpack/cache/logs/last-run.log` — latest full run log (overwritten each run)
- `.ctxpack/cache/snapshots/` — per-file read snapshots
- `.ctxpack/.gitignore` — keeps the whole `.ctxpack/` directory out of git

## Tests

```bash
npm test
```

Tests use `node:test`, temporary directories, and require no network access.

## Stage 1 limitations / ideas for Stage 2

- Token estimates are heuristic (chars/4), not model-specific tokenizers.
- Summarization is regex/line-based, not AST- or language-aware.
- `read` diffs rely on an external `git` binary and cap diffs at 30,000 characters.
- No project-wide context packing, symbol extraction, or AI-assisted summaries yet.
