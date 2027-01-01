# Using `or4nge` as a Coding Agent

This guide is for AI coding agents working inside a user's project that uses `or4nge`.
`or4nge` gives you compact, budget-capped project context without rewriting code or logs.

## Fast setup

Run this from the project root (or pass `-C <project-root>`):

```bash
or4nge init
```

For a monorepo with unrelated, legacy, or unfinished folders, persist exclusions while
initializing:

```bash
or4nge init --exclude Front/Discord --exclude Front/Telegram
```

`init` creates `.or4nge.json`, creates the self-ignored `.or4nge/` cache directory, and
upserts a small managed block into `AGENTS.md`. To cleanly remove only that block later,
run `or4nge init --remove`; it keeps config and cache untouched.

If the user has not initialized the project yet and asks you to set up `or4nge`, you can
run `npx github:SlpPan4/or4nge init` (or use a locally installed `or4nge` CLI).

## How it wires into your workflow

The managed block in `AGENTS.md` is delimited by `<!-- or4nge:start -->` and
`<!-- or4nge:end -->`. Coding agents read `AGENTS.md` on startup, so the block is how you
discover the preferred commands. Running `init` again is idempotent: it updates only the
marked block, preserves your text outside it, and keeps CRLF line endings. Do not edit
inside the markers unless the user explicitly asks you to change the rules.

## Calling `pack` well

`pack` is **local keyword/token scoring, not an LLM**. It matches query words against file
paths, declarations, and code contents.

- Pass **2–5 concrete code-domain keywords or identifiers**, for example
  `or4nge pack "snapshot diff"` or `or4nge pack "StratsController GetStratsByMap"`.
- Avoid vague prose sentences or questions; extra filler words dilute the ranking.
- Use `--in <dir>` to narrow a monorepo search to one part, for example
  `or4nge pack "strats" --in Back --budget-tokens 4000`.
- Use one-off `--exclude <dir>` to skip unrelated folders for a single call; CLI excludes
  merge with persistent `scan.excludePaths` from `.or4nge.json`.
- `--budget-tokens` defaults to `12000`; lower it for a tight context window. Related tests
  and lower-priority slices are dropped first to stay within budget.
- Use `--out <file>` when you want to hand the full output to another tool or keep it on
  disk; stdout then prints only a short confirmation with the absolute path.

## What `pack` returns and how to act on it

Each slice is printed as a header followed by the exact lines from the source file:

```text
### <relPath> lines A-B
<exact lines A..B, unnumbered>

Related tests:
  - <testRelPath> lines C-D
Run tests: <configured test.command>
Slices included: k/n (est. ~T tokens)
```

- Slice bodies contain exactly `B - A + 1` lines and are never cut mid-line. Headers tell
  you the real file path and inclusive 1-based line range.
- If a slice is enough to understand the code, edit normally. If you need surrounding
  context or the line range is approximate, use `or4nge read <file> --lines A-B` for a wider
  range instead of reading the whole file.
- `Related tests` lists up to 5 relevant test files with matching block ranges;
  `Run tests:` shows the configured test command (or how to configure it).

## When to use `map`, `run`/`test`, and `read`

- `or4nge map [--budget-tokens 1500]` — compact project overview: directories, files, and
  key symbols. Use it at the start of a broad task, or with `--in <dir>` to map one
  monorepo area. It is read-only and never writes cache files.
- `or4nge run -- <command...>` / `or4nge test [--filter <text>]` — run a command or the
  configured test suite and print a compact error/summary/tail digest. The full
  untruncated log is saved to `.or4nge/cache/logs/last-run.log`; open specific line ranges
  of that file only if the summary is insufficient.
- `or4nge read <file> [--lines A-B]` — read a file with deduplication. Unchanged files return
  one `UNCHANGED` line; changed files return a unified diff against the last served
  snapshot. Use it before editing to avoid re-reading whole files.

## Known limitations and troubleshooting

- **Poor or empty slices?** `pack` depends on keywords matching code identifiers and file
  names. Try 2–5 specific identifier-like terms, add `--in`, or fall back to normal search
  tools (ripgrep, IDE search) when the query is vague. `pack` also works best when the query
  is in the same language as the code (English identifiers, etc.).
- **Need the full test failure?** The stdout summary is intentionally capped; the complete
  log is at `.or4nge/cache/logs/last-run.log`.
- **Windows / config issues:** `.or4nge.json` written by PowerShell or Notepad with a UTF-8
  BOM is handled correctly, including `test.command` and `scan.excludePaths`. If you edit
  config, keep valid JSON and prefer UTF-8 without BOM.
- **Cache and repo hygiene:** never commit `.or4nge/`, `.or4nge.json`, or `qa-failures/`
  unless the user asks; do not modify files inside `.or4nge/` cache unless explicitly asked.
- **Not always needed:** for tiny or well-localized tasks where one file is already known,
  normal read/search/edit tools are fine. Use `or4nge` when broad exploration or noisy test
  output would waste context.
- **Exit codes:** `pack`/`map` exit 0 on success even when they find no matches; invalid
  `--in` paths, empty pack queries, and unwritable `--out` paths exit 1 with a stderr message.
