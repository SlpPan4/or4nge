<p align="center"><img src="assets/banner.svg" alt="or4nge" width="100%"></p>

<p align="center"><strong>Give your AI coding agent the right slice of code — not the whole repo.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/or4nge"><img src="https://img.shields.io/npm/v/or4nge?color=f4641e&label=npm" alt="npm version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-source--available-f4641e.svg" alt="License: Source Available"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-339933" alt="Node >= 20">
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="Zero dependencies">
  <a href="https://github.com/SlpPan4/or4nge/actions/workflows/ci.yml"><img src="https://github.com/SlpPan4/or4nge/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
</p>

Coding agents burn context by running grep/read rounds and pulling whole test logs. `or4nge`
is a tiny zero-dependency local CLI that packs relevant code slices into a hard token budget,
prints compact project maps, and compresses command output. It uses plain string and block
slicing — never an LLM summarizer that can rewrite or drop code — so it works just as well
with cheap models as with big frontier models.

## Quickstart

1. **Install** (either option works):

   ```bash
   # Latest published npm release:
   npm install -g or4nge

   # Latest main branch, straight from GitHub:
   npm install -g github:SlpPan4/or4nge
   ```

2. **Initialize in any project:** run `or4nge init` in the project root. It creates
   `.or4nge.json` and adds a small marked rules block to `AGENTS.md` that tells your agent to
   use `or4nge`.

3. **Use it by working normally:** open your coding agent and ask for a change in plain words
   — it calls `or4nge` itself via your project's `AGENTS.md`.

## See it in action

```text
$ or4nge pack "snapshot diff" --budget-tokens 2000
Pack for: snapshot diff (budget ~2000 tok, files shown: 3/12)
Use 'or4nge read <file> --lines A-B' to read a wider range around any slice below.
---
### src/commands/read.js lines 43-58
function readSnapshot(cwd, absFilePath) {
  try {
    const raw = JSON.parse(fs.readFileSync(snapshotPath(cwd, absFilePath), 'utf8'));
    ...
  }
  return null;
}

### src/commands/read.js lines 89-131
function computeGitDiff(cwd, prevContent, currentContent, absFilePath) {
  const dir = ensureDir(cacheDir(cwd));
  ...
}

Related tests:
  - test/read.test.js lines 7-9
Run tests: npm test
Slices included: 7/22 (est. ~1960 tokens)
```

Shortened here for readability: the real `pack` prints every line from `A` to `B` verbatim,
with up to 5 related test locations in the footer. Without `or4nge`, the agent would instead
read whole files repeatedly into context, paying for hundreds of irrelevant lines each time.

## Commands at a glance

| Command | What it does |
| --- | --- |
| `or4nge init` | Create config and wire up `AGENTS.md` |
| `or4nge pack "<query>"` | Pack task-relevant code slices within budget |
| `or4nge map` | Print compact project map and symbols |
| `or4nge run` / `or4nge test` | Run commands/tests with compact summary |
| `or4nge read <file>` | Read files with `UNCHANGED`/diff deduplication |

See the full [Command Reference](docs/COMMANDS.md) for flags, budgets, and config fields.

## Scoping & exclusions

Skip legacy or unfinished folders once with `or4nge init --exclude Front/Discord` (persisted
in `.or4nge.json`), or narrow a single search to one part of a monorepo with
`or4nge pack strats --in Back`. One-off `--exclude` flags merge with project exclusions
instead of replacing them, so unrelated sub-projects stop flooding your context.

## Honest by design

- **Deterministic.** String slicing only: no LLM rewrites of code or logs.
- **Zero runtime dependencies.** No build step, no install scripts, no background daemons.
- **Hard caps.** Token budgets on `map`/`pack` and character caps on `run`/`test` are enforced.
- **Self-check built in.** `npm test` (unit suite) and `npm run qa` (golden smoke checks
  against real repos, no LLM calls needed) let anyone verify from a checkout:
  `git clone https://github.com/SlpPan4/or4nge.git && cd or4nge && npm test && npm run qa`.
- **Honest alpha note.** Keyword ranking is heuristic (`pack` works best with domain keywords
  matching code identifiers), and brace/indent slicing is not a full compiler AST. GitHub
  installs get the latest commit of `main`; npm releases are versioned.

## For AI agents

- **Using `or4nge` with your own coding agent:** read [`docs/FOR_AGENTS.md`](docs/FOR_AGENTS.md)
  for how `or4nge init` auto-wires `AGENTS.md`, recommended prompts/keywords for `pack`, and
  the output format. You can also let an agent run `npx github:SlpPan4/or4nge init` or a
  local CLI to bootstrap a project itself.
- **Developing `or4nge` itself (contributors & dev agents):** read [`AGENTS.md`](AGENTS.md).

## License

**or4nge by Dmytro Osipov.** See [`LICENSE`](LICENSE) for the full or4nge Source-Available
License. Noncommercial distribution and modification, and internal commercial use, are
permitted. Paid copies or paid access, commercial redistribution, commercial bundles, and
paid hosting require prior written permission from the copyright holder.

Versions through 0.2.0 were released under the MIT License. Starting with 0.3.0, new releases
use the or4nge Source-Available License.
