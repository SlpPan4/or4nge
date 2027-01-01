# AGENTS.md — Developing `or4nge`

This guide is for contributors and coding agents working **on this repository**. It is
separate from the managed block in `src/agents.js` that `or4nge init` writes into end-user
projects; do not edit that template unless the task explicitly requires it and update
`test/agents-md.test.js` accordingly.

## Project summary

- Zero-dependency Node.js >= 20 CLI written in plain ESM JavaScript (`.js`).
- Relative imports include the `.js` extension; there is no TypeScript or build step.
- Zero runtime and dev dependencies is a hard policy. Do not add npm packages without
  strong justification.
- Package version and license metadata live in `package.json`; the license text is in
  `LICENSE` (or4nge Source-Available License; keep it verbatim).

## Verification commands

Run these from the repo root (offline, no LLM calls needed):

```bash
npm test
npm run qa
npm run qa -- --target <external-repo-path>
```

- `npm test` — `node:test` unit/integration suite using temp dirs; must stay green.
- `npm run qa` — golden smoke checks against this repo, a temp mini-monorepo, and
  optionally a Mapify checkout (auto-detected or via `--target`). External repos are
  read-only: `--out` files go to one temp dir that is removed afterwards.
- Do not leave `qa-failures/` or temp files behind; passing QA runs leave no artifacts.

## Code layout

- `bin/or4nge.js` — CLI entry point; catches errors and sets exit code.
- `src/cli.js` — argument parsing (`-C`/`--dir`, command flags), help text, `--out` writing.
- `src/config.js` — default config, `loadConfig`/`saveConfig`/normalization (UTF-8 BOM safe).
- `src/scan.js` — file walk, exclusions/scope (`isPathIncluded`), test detection,
  tokenization, code masking, declaration block extraction.
- `src/tokens.js` — ANSI stripping, approximate token estimate (`ceil(chars/4)`), byte size.
- `src/state.js` — project cache/config path helpers and `.or4nge/.gitignore` creation.
- `src/usage.js` — append-only `.or4nge/cache/usage.jsonl` logging.
- `src/agents.js` — managed `AGENTS.md` block template for END-USER projects (update
  `test/agents-md.test.js` if changed).
- `src/commands/*.js` — command implementations: `init`, `run` (and `test`), `read`, `map`,
  `pack`.
- `scripts/qa-pack-map.mjs` — offline golden QA smoke runner (`npm run qa`).
- `test/`, `test-utils/` — `node:test` suites and shared temp-dir/CLI helpers.
- `docs/` — `COMMANDS.md` (full reference) and `FOR_AGENTS.md` (end-user agents).

## Rules for contributors

- **No dependencies** unless unavoidable and discussed; keep all imports Node built-ins.
- **Accept `cwd`**: every command/file operation must honor the project directory from
  `-C`/`--dir` (or passed `cwd`), never rely only on `process.cwd()` except `--out`, which
  intentionally resolves relative to the shell cwd.
- **Never write cache into the repository root during tests**: use temp dirs; tests must
  not create `.or4nge/`, `.or4nge.json`, or `qa-failures/` in this repo.
- **Windows compatibility is required**: handle CRLF safely, PowerShell UTF-8 BOM JSON
  configs (`.replace(/^\uFEFF/, '')` before `JSON.parse`), and PowerShell array/flag forms
  for `--exclude`/`--in` (repeatable and comma-separated).
- **Budgets are hard caps**: `map`/`pack` must satisfy `estimateTokens(stdout) <= budget`
  and `stdout.length <= budget * 4`; slice bodies must contain exactly `B - A + 1` lines.
- **Keep tests offline** and deterministic; add regression tests for every bug fix,
  especially config loading through CLI paths.
- **Commit messages in English**, concise and focused. Never commit `.or4nge/`,
  `.or4nge.json`, or `qa-failures/` (all are in `.gitignore`).
- Do not run `npm publish`, `git push`, or external LLM calls unless explicitly asked.
