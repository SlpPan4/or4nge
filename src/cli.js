import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initCommand } from './commands/init.js';

const HELP_TEXT = `ctxpack 0.1.0 — compact context for AI coding agents

Usage:
  ctxpack [global options] <command> [options]

Commands:
  init [--force]                  Create .ctxpack.json and .ctxpack/.gitignore
  run [options] -- <command...>   Run a command, save the full log, print a compact summary
  run [options] "<command>"       Same, with a single command string
  test [--filter <text>]          Run the configured test.command
  read <file> [options]           Read a file with UNCHANGED/diff deduplication

Global options:
  -C, --dir <path>   Project directory (default: current directory)
  -h, --help         Show this help
  -V, --version      Show version

Options:
  run:   --max-chars <n>   Max summary body characters (default from .ctxpack.json: 4000)
         --timeout <sec>   Command timeout in seconds (default: 600)
  test:  --filter <text>   Substitute {filter} in test.filterCommandTemplate
  read:  --lines A-B       Read an inclusive 1-based line range
         --max-lines <n>   Max lines served on first/full read (default from config: 400)
         --full            Force full content, ignoring snapshot and line limit

Examples:
  ctxpack init
  ctxpack run -- npm test
  ctxpack run "pytest -q"
  ctxpack test --filter LoginTests
  ctxpack read src/app.js
  ctxpack read src/app.js --lines 40-80
  ctxpack --dir ./project read README.md
`;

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

function parseInitArgs(args) {
  let force = false;
  for (const arg of args) {
    if (arg === '--force') {
      force = true;
    } else if (arg === '--help' || arg === '-h') {
      return { help: true };
    } else {
      throw new Error(`Unknown option for init: ${arg}`);
    }
  }
  return { force, help: false };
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
      return initCommand({ cwd, force: parsed.force });
    }
    default:
      throw new Error(`Unknown command: ${command}. Run 'ctxpack --help' for usage.`);
  }
}

export { parsePositiveInt, parsePositiveSeconds };
