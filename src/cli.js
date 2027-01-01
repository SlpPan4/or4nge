import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { initCommand } from './commands/init.js';
import { runCommand } from './commands/run.js';
import { readCommand } from './commands/read.js';
import { mapCommand } from './commands/map.js';
import { packCommand } from './commands/pack.js';
import { normalizePathEntry } from './scan.js';
import { estimateTokens } from './tokens.js';

const HELP_TEXT = `or4nge 0.3.0 — compact context for AI coding agents

Usage:
  or4nge [global options] <command> [options]

Commands:
  init [--force]                  Create .or4nge.json, .or4nge/.gitignore and AGENTS.md block
  init --remove                   Remove only the managed or4nge block from AGENTS.md
  run [options] -- <command...>   Run a command, save the full log, print a compact summary
  run [options] "<command>"       Same, with a single command string
  test [--filter <text>]          Run the configured test.command
  read <file> [options]           Read a file with UNCHANGED/diff deduplication
  map [options]                   Print a compact project map within a token budget
  pack "<query>" [options]        Print ranked code slices and related tests within a budget

Global options:
  -C, --dir <path>   Project directory (default: current directory)
  -h, --help         Show this help
  -V, --version      Show version

Options:
  init:  --force     Regenerate .or4nge.json even if it already exists
         --remove    Remove the marked or4nge rules block from AGENTS.md; keeps config/cache
         --exclude <path>  Add persistent scan.excludePaths entries (repeatable/comma-separated)
  run:   --max-chars <n>   Max summary body characters (default from .or4nge.json: 4000)
         --timeout <sec>   Command timeout in seconds (default: 600)
  test:  --filter <text>   Substitute {filter} in test.filterCommandTemplate
  read:  --lines A-B       Read an inclusive 1-based line range
         --max-lines <n>   Max lines served on first/full read (default from config: 400)
         --full            Force full content, ignoring snapshot and line limit
  map:   --budget-tokens <n>  Max estimated tokens (default from .or4nge.json: 1500)
         --in <path>          Restrict search scope to subdir/file (repeatable/comma-separated)
         --exclude <path>     Exclude folder/path for this call (repeatable/comma-separated)
         --out <file>         Write full output to <file>; print only a short confirmation
  pack:  --budget-tokens <n>  Max estimated tokens (default from .or4nge.json: 12000)
         --max-files <m>      Primary ranked files to prefer (default from .or4nge.json: 10)
         --hard-max-files <h> Max files total contributing slices (default: 16)
         --in <path>          Restrict search scope to subdir/file (repeatable/comma-separated)
         --exclude <path>     Exclude folder/path for this call (repeatable/comma-separated)
         --out <file>         Write full output to <file>; print only a short confirmation

Notes:
  .or4nge.json is a normal project config (commit it or ignore it as you prefer).
  .or4nge/ cache/state is self-ignored via the generated .or4nge/.gitignore.
  --out <file> resolves relative to the shell working directory (not -C/--dir).

Examples:
  or4nge init
  or4nge init --remove
  or4nge run -- npm test
  or4nge run "pytest -q"
  or4nge test --filter LoginTests
  or4nge read src/app.js
  or4nge read src/app.js --lines 40-80
  or4nge map --budget-tokens 1500
  or4nge map -C ./project --out map.txt
  or4nge pack "snapshot diff read" --budget-tokens 12000
  or4nge pack "snapshot diff" --out pack.txt
  or4nge pack strats --in Back/MapifyBackend
  or4nge pack strats --exclude Front/Discord --exclude Front/Telegram
  or4nge init --exclude Front/Discord
  or4nge --dir ./project read README.md
`;

const NO_TEST_COMMAND_MESSAGE =
  "No test.command configured. Run 'or4nge init' or pass a command explicitly.";

function readVersion() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pkgPath = path.resolve(here, '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return pkg.version;
}

function extractGlobalDir(argv) {
  const rest = [];
  let dir = null;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      rest.push(...argv.slice(i));
      break;
    }
    if (token === '-C' || token === '--dir') {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${token}`);
      }
      dir = argv[i + 1];
      i += 1;
      continue;
    }
    if (token.startsWith('--dir=')) {
      dir = token.slice('--dir='.length);
      if (!dir) throw new Error('Missing value for --dir');
      continue;
    }
    rest.push(token);
  }

  return { dir, rest };
}

function ensureProjectDir(cwd) {
  let stat;
  try {
    stat = fs.statSync(cwd);
  } catch {
    throw new Error(`Project directory does not exist: ${cwd}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Project directory is not a directory: ${cwd}`);
  }
}

function parsePositiveInt(value, label) {
  if (!/^\d+$/.test(String(value))) {
    throw new Error(`${label} must be a positive integer, got: ${value}`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${label} must be a positive integer, got: ${value}`);
  }
  return parsed;
}

function parsePositiveSeconds(value, label) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive number of seconds, got: ${value}`);
  }
  return parsed;
}

function splitCommaPathList(value) {
  const parts = String(value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length > 0 ? parts : [''];
}

function normalizeCliExcludePaths(rawExcludePaths) {
  const result = [];
  const seen = new Set();
  for (const raw of Array.isArray(rawExcludePaths) ? rawExcludePaths : []) {
    const normalized = normalizePathEntry(raw);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  return result;
}

function writeOutFile(fullText, outArg) {
  const absOut = path.resolve(process.cwd(), outArg);
  try {
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(absOut, fullText, 'utf8');
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    process.stderr.write(
      `or4nge: failed to write --out file ${absOut}: ${message}\n`,
    );
    return 1;
  }
  process.stdout.write(
    `Wrote ${fullText.length} chars (~${estimateTokens(fullText)} est. tokens) to ${absOut}\n`,
  );
  return 0;
}

function validateOnlyPaths(cwd, rawOnlyPaths) {
  const result = [];
  const seen = new Set();
  for (const raw of Array.isArray(rawOnlyPaths) ? rawOnlyPaths : []) {
    const display = String(raw ?? '').trim();
    const normalized = normalizePathEntry(raw);
    if (!normalized) continue;
    const absPath = path.resolve(cwd, normalized);
    const rel = path.relative(cwd, absPath);
    const outside =
      rel === '..' ||
      rel.startsWith(`..${path.sep}`) ||
      rel.startsWith('../') ||
      path.isAbsolute(rel);
    if (outside) {
      throw new Error(`Invalid --in path outside project: ${normalized}`);
    }
    if (!fs.existsSync(absPath)) {
      throw new Error(`Path for --in not found: ${display || normalized}`);
    }
    const canonical = rel.split(path.sep).join('/');
    if (!canonical) continue;
    const key = canonical.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(canonical);
  }
  return result;
}

function shellQuoteToken(token) {
  if (token === '') return '""';
  if (/^["'].*["']$/.test(token)) return token;
  if (/^(?:\d?>>?|\d?<|&&|\|\||\||;|&|2>&1)$/.test(token)) return token;
  if (/^[A-Za-z0-9_@%+=:,./\\*?\[\]~-]+$/.test(token)) return token;
  if (process.platform === 'win32') {
    return `"${token.replace(/"/g, '\\"')}"`;
  }
  if (!token.includes("'")) return `'${token}'`;
  if (!/["$`\\]/.test(token)) return `"${token}"`;
  return `'${token.replace(/'/g, "'\\''")}'`;
}

function formatTailCommand(tail) {
  if (tail.length <= 1) return tail.join(' ');
  return tail.map(shellQuoteToken).join(' ');
}

function parseInitArgs(args) {
  let force = false;
  let remove = false;
  const excludePaths = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--force') {
      force = true;
    } else if (arg === '--remove') {
      remove = true;
    } else if (arg === '--exclude' || arg.startsWith('--exclude=')) {
      const value = arg === '--exclude' ? args[++i] : arg.slice('--exclude='.length);
      if (value === undefined) throw new Error('Missing value for --exclude');
      excludePaths.push(...splitCommaPathList(value));
    } else if (arg === '--help' || arg === '-h') {
      return { help: true };
    } else {
      throw new Error(`Unknown option for init: ${arg}`);
    }
  }
  return { force, remove, help: false, excludePaths };
}

function parseRunOptions(args, { allowFilter = false } = {}) {
  const separatorIndex = args.indexOf('--');
  const head = separatorIndex === -1 ? args : args.slice(0, separatorIndex);
  const tail = separatorIndex === -1 ? [] : args.slice(separatorIndex + 1);

  const positionals = [];
  let maxChars;
  let timeout;
  let filter = null;
  let help = false;

  for (let i = 0; i < head.length; i += 1) {
    const arg = head[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--max-chars' || arg.startsWith('--max-chars=')) {
      const value = arg === '--max-chars' ? head[++i] : arg.slice('--max-chars='.length);
      if (value === undefined) throw new Error('Missing value for --max-chars');
      maxChars = parsePositiveInt(value, '--max-chars');
      continue;
    }
    if (arg === '--timeout' || arg.startsWith('--timeout=')) {
      const value = arg === '--timeout' ? head[++i] : arg.slice('--timeout='.length);
      if (value === undefined) throw new Error('Missing value for --timeout');
      timeout = parsePositiveSeconds(value, '--timeout');
      continue;
    }
    if (allowFilter && (arg === '--filter' || arg.startsWith('--filter='))) {
      const value = arg === '--filter' ? head[++i] : arg.slice('--filter='.length);
      if (value === undefined) throw new Error('Missing value for --filter');
      filter = value;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') {
      throw new Error(`Unknown option: ${arg}`);
    }
    positionals.push(arg);
  }

  return { positionals, tail, maxChars, timeout, filter, help, hasSeparator: separatorIndex !== -1 };
}

function parseMapArgs(args) {
  let budgetTokens = null;
  let outPath = null;
  const onlyPaths = [];
  const excludePaths = [];
  let help = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--budget-tokens' || arg.startsWith('--budget-tokens=')) {
      const value =
        arg === '--budget-tokens' ? args[++i] : arg.slice('--budget-tokens='.length);
      if (value === undefined) throw new Error('Missing value for --budget-tokens');
      budgetTokens = parsePositiveInt(value, '--budget-tokens');
      continue;
    }
    if (arg === '--in' || arg.startsWith('--in=')) {
      const value = arg === '--in' ? args[++i] : arg.slice('--in='.length);
      if (value === undefined) throw new Error('Missing value for --in');
      onlyPaths.push(...splitCommaPathList(value));
      continue;
    }
    if (arg === '--exclude' || arg.startsWith('--exclude=')) {
      const value = arg === '--exclude' ? args[++i] : arg.slice('--exclude='.length);
      if (value === undefined) throw new Error('Missing value for --exclude');
      excludePaths.push(...splitCommaPathList(value));
      continue;
    }
    if (arg === '--out' || arg.startsWith('--out=')) {
      const value = arg === '--out' ? args[++i] : arg.slice('--out='.length);
      if (value === undefined || value === '') {
        throw new Error('Missing value for --out');
      }
      outPath = value;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') {
      throw new Error(`Unknown option for map: ${arg}`);
    }
    throw new Error(`Unexpected argument for map: ${arg}`);
  }

  return { help, budgetTokens, onlyPaths, excludePaths, outPath };
}

function parsePackArgs(args) {
  const positionals = [];
  const onlyPaths = [];
  const excludePaths = [];
  let budgetTokens = null;
  let maxFiles = null;
  let hardMaxFiles = null;
  let outPath = null;
  let help = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--budget-tokens' || arg.startsWith('--budget-tokens=')) {
      const value =
        arg === '--budget-tokens' ? args[++i] : arg.slice('--budget-tokens='.length);
      if (value === undefined) throw new Error('Missing value for --budget-tokens');
      budgetTokens = parsePositiveInt(value, '--budget-tokens');
      continue;
    }
    if (arg === '--max-files' || arg.startsWith('--max-files=')) {
      const value =
        arg === '--max-files' ? args[++i] : arg.slice('--max-files='.length);
      if (value === undefined) throw new Error('Missing value for --max-files');
      maxFiles = parsePositiveInt(value, '--max-files');
      continue;
    }
    if (arg === '--hard-max-files' || arg.startsWith('--hard-max-files=')) {
      const value =
        arg === '--hard-max-files'
          ? args[++i]
          : arg.slice('--hard-max-files='.length);
      if (value === undefined) {
        throw new Error('Missing value for --hard-max-files');
      }
      hardMaxFiles = parsePositiveInt(value, '--hard-max-files');
      continue;
    }
    if (arg === '--in' || arg.startsWith('--in=')) {
      const value = arg === '--in' ? args[++i] : arg.slice('--in='.length);
      if (value === undefined) throw new Error('Missing value for --in');
      onlyPaths.push(...splitCommaPathList(value));
      continue;
    }
    if (arg === '--exclude' || arg.startsWith('--exclude=')) {
      const value = arg === '--exclude' ? args[++i] : arg.slice('--exclude='.length);
      if (value === undefined) throw new Error('Missing value for --exclude');
      excludePaths.push(...splitCommaPathList(value));
      continue;
    }
    if (arg === '--out' || arg.startsWith('--out=')) {
      const value = arg === '--out' ? args[++i] : arg.slice('--out='.length);
      if (value === undefined || value === '') {
        throw new Error('Missing value for --out');
      }
      outPath = value;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') {
      throw new Error(`Unknown option for pack: ${arg}`);
    }
    positionals.push(arg);
  }

  return {
    help,
    query: positionals.join(' '),
    budgetTokens,
    maxFiles,
    hardMaxFiles,
    onlyPaths,
    excludePaths,
    outPath,
  };
}

function parseReadArgs(args) {
  const positionals = [];
  let lines = null;
  let maxLines = null;
  let full = false;
  let help = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--lines' || arg.startsWith('--lines=')) {
      const value = arg === '--lines' ? args[++i] : arg.slice('--lines='.length);
      if (value === undefined) throw new Error('Missing value for --lines');
      lines = value;
      continue;
    }
    if (arg === '--max-lines' || arg.startsWith('--max-lines=')) {
      const value = arg === '--max-lines' ? args[++i] : arg.slice('--max-lines='.length);
      if (value === undefined) throw new Error('Missing value for --max-lines');
      maxLines = parsePositiveInt(value, '--max-lines');
      continue;
    }
    if (arg === '--full') {
      full = true;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') {
      throw new Error(`Unknown option for read: ${arg}`);
    }
    positionals.push(arg);
  }

  if (help) return { help: true };
  if (positionals.length === 0) throw new Error('Missing file path for read');
  if (positionals.length > 1) {
    throw new Error(`Unexpected extra argument for read: ${positionals[1]}`);
  }

  return { help: false, fileArg: positionals[0], lines, maxLines, full };
}

export async function main(argv = process.argv.slice(2)) {
  const { dir, rest } = extractGlobalDir(argv);

  if (rest.length === 0) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }
  if (rest[0] === '--help' || rest[0] === '-h' || rest[0] === 'help') {
    process.stdout.write(HELP_TEXT);
    return 0;
  }
  if (rest[0] === '--version' || rest[0] === '-V') {
    process.stdout.write(`${readVersion()}\n`);
    return 0;
  }

  const cwd = dir ? path.resolve(process.cwd(), dir) : process.cwd();
  const [command, ...args] = rest;

  switch (command) {
    case 'init': {
      ensureProjectDir(cwd);
      const parsed = parseInitArgs(args);
      if (parsed.help) {
        process.stdout.write(HELP_TEXT);
        return 0;
      }
      return initCommand({
        cwd,
        force: parsed.force,
        remove: parsed.remove,
        excludePaths: parsed.excludePaths,
      });
    }

    case 'run': {
      ensureProjectDir(cwd);
      const parsed = parseRunOptions(args);
      if (parsed.help) {
        process.stdout.write(HELP_TEXT);
        return 0;
      }
      if (parsed.hasSeparator && parsed.positionals.length > 0) {
        throw new Error('Pass the command either as a quoted string or after --, not both');
      }
      let runTarget =
        parsed.tail.length > 0 ? formatTailCommand(parsed.tail) : parsed.positionals.join(' ');
      if (!runTarget.trim()) {
        const config = loadConfig(cwd);
        runTarget = config.test.command ?? '';
      }
      if (!runTarget.trim()) {
        process.stderr.write(`${NO_TEST_COMMAND_MESSAGE}\n`);
        return 1;
      }
      return runCommand({
        cwd,
        command: runTarget,
        maxChars: parsed.maxChars,
        timeoutSeconds: parsed.timeout,
      });
    }

    case 'test': {
      ensureProjectDir(cwd);
      const parsed = parseRunOptions(args, { allowFilter: true });
      if (parsed.help) {
        process.stdout.write(HELP_TEXT);
        return 0;
      }
      if (parsed.hasSeparator || parsed.positionals.length > 0) {
        throw new Error("The 'test' command does not accept a command argument; configure test.command instead");
      }
      const config = loadConfig(cwd);
      let testCommand = config.test.command;
      if (parsed.filter !== null && config.test.filterCommandTemplate) {
        testCommand = config.test.filterCommandTemplate
          .split('{filter}')
          .join(parsed.filter);
      }
      if (!testCommand || !testCommand.trim()) {
        process.stderr.write(`${NO_TEST_COMMAND_MESSAGE}\n`);
        return 1;
      }
      return runCommand({
        cwd,
        command: testCommand,
        commandName: 'test',
        maxChars: parsed.maxChars,
        timeoutSeconds: parsed.timeout,
      });
    }

    case 'read': {
      ensureProjectDir(cwd);
      const parsed = parseReadArgs(args);
      if (parsed.help) {
        process.stdout.write(HELP_TEXT);
        return 0;
      }
      return readCommand({
        cwd,
        fileArg: parsed.fileArg,
        lines: parsed.lines,
        maxLines: parsed.maxLines,
        full: parsed.full,
      });
    }

    case 'map': {
      ensureProjectDir(cwd);
      const parsed = parseMapArgs(args);
      if (parsed.help) {
        process.stdout.write(HELP_TEXT);
        return 0;
      }
      const onlyPaths = validateOnlyPaths(cwd, parsed.onlyPaths);
      const excludePaths = normalizeCliExcludePaths(parsed.excludePaths);
      if (parsed.outPath === null) {
        return mapCommand({
          cwd,
          budgetTokens: parsed.budgetTokens,
          onlyPaths,
          excludePaths,
        });
      }
      let fullText = '';
      const status = mapCommand({
        cwd,
        budgetTokens: parsed.budgetTokens,
        onlyPaths,
        excludePaths,
        out: (text) => {
          fullText += text;
        },
      });
      if (status !== 0) return status;
      return writeOutFile(fullText, parsed.outPath);
    }

    case 'pack': {
      ensureProjectDir(cwd);
      const parsed = parsePackArgs(args);
      if (parsed.help) {
        process.stdout.write(HELP_TEXT);
        return 0;
      }
      const onlyPaths = validateOnlyPaths(cwd, parsed.onlyPaths);
      const excludePaths = normalizeCliExcludePaths(parsed.excludePaths);
      if (parsed.outPath === null) {
        return packCommand({
          cwd,
          query: parsed.query,
          budgetTokens: parsed.budgetTokens,
          maxFiles: parsed.maxFiles,
          hardMaxFiles: parsed.hardMaxFiles,
          onlyPaths,
          excludePaths,
        });
      }
      let fullText = '';
      const status = packCommand({
        cwd,
        query: parsed.query,
        budgetTokens: parsed.budgetTokens,
        maxFiles: parsed.maxFiles,
        hardMaxFiles: parsed.hardMaxFiles,
        onlyPaths,
        excludePaths,
        out: (text) => {
          fullText += text;
        },
      });
      if (status !== 0) return status;
      return writeOutFile(fullText, parsed.outPath);
    }

    default:
      throw new Error(`Unknown command: ${command}. Run 'or4nge --help' for usage.`);
  }
}

export { parsePositiveInt, parsePositiveSeconds };
