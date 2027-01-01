// Offline, LLM-free golden QA smoke suite for `or4nge pack` / `or4nge map`.
// Uses only Node built-ins and never modifies target repositories.
//
// Usage:
//   npm run qa
//   npm run qa -- --target C:\path\to\Mapify
//   OR4NGE_QA_TARGET=C:\path\to\Mapify npm run qa
//
// Target-agnostic cases run against the `or4nge` repo itself plus temporary
// fixtures. Cases marked "Mapify-dependent" run only when a Mapify repo is
// found (auto-detected at C:\prog\Mapify or ../Mapify, or passed explicitly).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Avoid importing node:url so this script uses only the four built-ins above.
function fileUrlToPath(urlString) {
  const raw = decodeURIComponent(new URL(urlString).pathname);
  if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(raw)) {
    return raw.slice(1);
  }
  return raw;
}

const SCRIPT_DIR = path.dirname(fileUrlToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'or4nge.js');
const FAILURES_DIR = path.join(process.cwd(), 'qa-failures');

const yellow = (text) =>
  process.stdout.isTTY ? `\x1b[33m${text}\x1b[0m` : text;

function parseCliArgs(argv) {
  let target = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target' || arg.startsWith('--target=')) {
      const value =
        arg === '--target' ? argv[++i] : arg.slice('--target='.length);
      if (!value) {
        throw new Error('Missing value for --target');
      }
      target = value;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: npm run qa [-- --target <Mapify repo path>]\n' +
          'Environment: OR4NGE_QA_TARGET=<Mapify repo path>',
      );
      process.exit(0);
    }
    throw new Error(`Unknown argument for qa: ${arg}`);
  }
  return { target };
}

function hasRepoMarker(dir) {
  return (
    fs.existsSync(path.join(dir, 'package.json')) ||
    fs.existsSync(path.join(dir, 'Back'))
  );
}

function resolveMapifyTarget(explicitTarget) {
  if (explicitTarget) {
    const abs = path.resolve(process.cwd(), explicitTarget);
    if (fs.existsSync(abs) && hasRepoMarker(abs)) {
      return { path: abs, explicit: true, valid: true };
    }
    return { path: null, explicit: true, valid: false, attempted: abs };
  }
  const candidates = [
    path.resolve('C:\\prog\\Mapify'),
    path.resolve(REPO_ROOT, '..', 'Mapify'),
  ];
  const seen = new Set();
  for (const candidate of candidates) {
    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (fs.existsSync(candidate) && hasRepoMarker(candidate)) {
      return { path: candidate, explicit: false, valid: true };
    }
  }
  return { path: null, explicit: false, valid: true };
}

function estimateTokens(text) {
  return Math.ceil(String(text).length / 4);
}

function runCliCommand(ctx, args, { cwd = REPO_ROOT } = {}) {
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  const record = {
    args,
    cwd,
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? String(result.error.message) : null,
  };
  ctx.commands.push(record);
  if (result.error) {
    throw new Error(`CLI spawn failed: ${result.error.message}`);
  }
  return record;
}

function expectStatus(result, expected, label) {
  if (result.status !== expected) {
    const stderr = (result.stderr || '').trim().split('\n')[0] || '(no stderr)';
    throw new Error(
      `${label}: expected exit ${expected}, got ${result.status} (${stderr})`,
    );
  }
}

function assertBudget(stdout, budgetTokens, label) {
  const est = estimateTokens(stdout);
  if (est > budgetTokens) {
    throw new Error(
      `${label}: estimated ${est} tokens exceeds budget ${budgetTokens}`,
    );
  }
  if (stdout.length > budgetTokens * 4) {
    throw new Error(
      `${label}: ${stdout.length} chars exceeds hard cap ${budgetTokens * 4}`,
    );
  }
}

// Lightweight mask of string literals and comments for brace counting.
function maskForBraces(text) {
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'lineComment';
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'blockComment';
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === "'") {
        state = 'single';
        out += ' ';
        i += 1;
        continue;
      }
      if (ch === '"') {
        state = 'double';
        out += ' ';
        i += 1;
        continue;
      }
      if (ch === '`') {
        state = 'template';
        out += ' ';
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }
    if (state === 'lineComment') {
      if (ch === '\n') {
        state = 'code';
        out += '\n';
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }
    if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        state = 'code';
        out += '  ';
        i += 2;
        continue;
      }
      out += ch === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    // String states: single, double, template.
    if (ch === '\\') {
      out += '  ';
      i += 2;
      continue;
    }
    const quote = state === 'single' ? "'" : state === 'double' ? '"' : '`';
    if (ch === quote) {
      state = 'code';
      out += ' ';
      i += 1;
      continue;
    }
    out += ch === '\n' ? '\n' : ' ';
    i += 1;
  }
  return out;
}

function parsePackOutput(stdout) {
  const lines = stdout.split('\n');
  const slices = [];
  let i = 0;
  while (i < lines.length) {
    const match = /^### (.+) lines (\d+)-(\d+)$/.exec(lines[i]);
    if (!match) {
      i += 1;
      continue;
    }
    const relPath = match[1];
    const startLine = Number(match[2]);
    const endLine = Number(match[3]);
    i += 1;
    const bodyLines = [];
    while (i < lines.length) {
      const line = lines[i];
      if (/^### .+ lines \d+-\d+$/.test(line)) break;
      if (
        line === 'Related tests:' ||
        line.startsWith('Run tests:') ||
        line.startsWith('Slices included:')
      ) {
        break;
      }
      bodyLines.push(line);
      i += 1;
    }
    if (bodyLines.length > 0 && bodyLines[bodyLines.length - 1] === '') {
      bodyLines.pop();
    }
    slices.push({
      relPath,
      startLine,
      endLine,
      lineCount: bodyLines.length,
      body: bodyLines.join('\n'),
    });
  }
  return slices;
}

function parseRelatedTests(stdout) {
  const lines = stdout.split('\n');
  const related = [];
  let inSection = false;
  for (const line of lines) {
    if (line === 'Related tests:') {
      inSection = true;
      continue;
    }
    if (!inSection) continue;
    if (line.startsWith('Run tests:') || line.startsWith('Slices included:')) {
      break;
    }
    const match = /^  - (.+?)(?: lines \d+-\d+)?$/.exec(line);
    if (match) related.push(match[1]);
  }
  return related;
}

function assertSliceInvariants(stdout, label) {
  const slices = parsePackOutput(stdout);
  for (const slice of slices) {
    const expectedLines = slice.endLine - slice.startLine + 1;
    if (slice.lineCount !== expectedLines) {
      throw new Error(
        `${label}: ${slice.relPath} lines ${slice.startLine}-${slice.endLine} has ${slice.lineCount} body lines, expected ${expectedLines}`,
      );
    }
    const masked = maskForBraces(slice.body);
    const openCount = (masked.match(/\{/g) || []).length;
    const closeCount = (masked.match(/\}/g) || []).length;
    const nonEmptyLines = masked
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const loneSignature =
      nonEmptyLines.length === 1 && /\{\s*$/.test(nonEmptyLines[0]);
    if (loneSignature) {
      throw new Error(
        `${label}: ${slice.relPath} lines ${slice.startLine}-${slice.endLine} is a lone signature stub`,
      );
    }
    if (slice.lineCount <= 3 && openCount > closeCount) {
      throw new Error(
        `${label}: ${slice.relPath} lines ${slice.startLine}-${slice.endLine} is a short unbalanced brace stub`,
      );
    }
  }
  return slices;
}

function writeFailureArtifact(slug, name, error, ctx) {
  fs.mkdirSync(FAILURES_DIR, { recursive: true });
  const file = path.join(FAILURES_DIR, `${slug}.txt`);
  const lines = [
    `Case: ${name}`,
    `Reason: ${error && error.message ? error.message : String(error)}`,
    '',
  ];
  for (const command of ctx.commands) {
    const displayArgs = command.args.map((arg) =>
      /\s/.test(arg) ? JSON.stringify(arg) : arg,
    );
    lines.push(
      `Command: ${process.execPath} ${CLI_PATH} ${displayArgs.join(' ')}`,
    );
    lines.push(`CWD: ${command.cwd}`);
    lines.push(`Exit: ${command.status}`);
    if (command.error) lines.push(`Spawn error: ${command.error}`);
    lines.push('--- stdout ---');
    lines.push(command.stdout);
    lines.push('--- stderr ---');
    lines.push(command.stderr);
    lines.push('');
  }
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  return file;
}

function writeFixtureFile(root, relPath, content) {
  const file = path.join(root, relPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

function main() {
  const { target } = parseCliArgs(process.argv.slice(2));
  const explicitTarget = target || process.env.OR4NGE_QA_TARGET || null;
  const mapify = resolveMapifyTarget(explicitTarget);
  if (mapify.explicit && !mapify.valid) {
    process.stderr.write(
      `or4nge QA: target repo not found or missing package.json/Back: ${mapify.attempted}\n`,
    );
    process.exit(1);
  }

  // Keep only failures from this run, and leave no stale artifacts on a pass.
  fs.rmSync(FAILURES_DIR, { recursive: true, force: true });

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'or4nge-qa-'));
  const failureFiles = [];
  let passed = 0;
  let failed = 0;
  let skipped = 0;

  const runCase = (name, slug, fn, { mapifyDependent = false } = {}) => {
    if (mapifyDependent && !mapify.path) {
      skipped += 1;
      process.stdout.write(
        `${yellow('SKIP')} ${name} — Mapify target not found (pass --target <path>)\n`,
      );
      return;
    }
    const ctx = { commands: [] };
    try {
      fn(ctx);
      passed += 1;
      process.stdout.write(`✔ ${name}\n`);
    } catch (error) {
      failed += 1;
      const reason = (error && error.message ? error.message : String(error))
        .split('\n')[0]
        .replace(/\s+/g, ' ');
      process.stdout.write(`✖ ${name} — ${reason}\n`);
      failureFiles.push(writeFailureArtifact(slug, name, error, ctx));
    }
  };

  try {
    // Target-agnostic cases (or4nge repo + temp fixture).
    runCase(
      'pack on or4nge repo finds snapshot/diff logic & obeys budget',
      'pack-or4nge-snapshot',
      (ctx) => {
        const result = runCliCommand(ctx, [
          'pack',
          'snapshot diff UNCHANGED',
          '-C',
          REPO_ROOT,
          '--budget-tokens',
          '3000',
        ]);
        expectStatus(result, 0, 'pack');
        assertBudget(result.stdout, 3000, 'pack');
        const slices = assertSliceInvariants(result.stdout, 'pack');
        if (!slices.some((slice) => slice.relPath === 'src/commands/read.js')) {
          throw new Error('missing ### src/commands/read.js slice header');
        }
      },
    );

    runCase(
      'pack --in scopes strictly to src/scan.js',
      'pack-in-scope',
      (ctx) => {
        const result = runCliCommand(ctx, [
          'pack',
          'extractBlocks maskCode',
          '-C',
          REPO_ROOT,
          '--in',
          'src',
          '--budget-tokens',
          '2500',
        ]);
        expectStatus(result, 0, 'pack --in');
        assertBudget(result.stdout, 2500, 'pack --in');
        const slices = assertSliceInvariants(result.stdout, 'pack --in');
        if (!slices.some((slice) => slice.relPath === 'src/scan.js')) {
          throw new Error('missing src/scan.js slice header');
        }
        const testSlice = slices.find((slice) =>
          slice.relPath.startsWith('test/'),
        );
        if (testSlice) {
          throw new Error(`out-of-scope test slice: ${testSlice.relPath}`);
        }
      },
    );

    runCase(
      'pack --exclude skips commands segment, keeps lookalikes',
      'pack-exclude-segment',
      (ctx) => {
        const result = runCliCommand(ctx, [
          'pack',
          'snapshot diff',
          '-C',
          REPO_ROOT,
          '--exclude',
          'commands',
          '--budget-tokens',
          '2000',
        ]);
        expectStatus(result, 0, 'pack --exclude');
        assertBudget(result.stdout, 2000, 'pack --exclude');
        const slices = assertSliceInvariants(result.stdout, 'pack --exclude');
        if (slices.some((slice) => slice.relPath.startsWith('src/commands/'))) {
          throw new Error('excluded src/commands/ slice appeared');
        }
      },
    );

    runCase(
      '--out writes exact full text and prints short confirmation',
      'out-flag',
      (ctx) => {
        const baseArgs = [
          'pack',
          'snapshot diff',
          '-C',
          REPO_ROOT,
          '--budget-tokens',
          '1500',
        ];
        const normal = runCliCommand(ctx, baseArgs);
        expectStatus(normal, 0, 'pack normal');

        const absOut = path.join(tmpRoot, 'pack-out.txt');
        const written = runCliCommand(ctx, [...baseArgs, '--out', absOut]);
        expectStatus(written, 0, 'pack --out');
        if (!fs.existsSync(absOut)) {
          throw new Error('absolute --out file was not created');
        }
        const fileText = fs.readFileSync(absOut, 'utf8');
        if (fileText !== normal.stdout) {
          throw new Error('--out file contents differ from normal stdout');
        }
        if (!/^Wrote \d+ chars \(/.test(written.stdout)) {
          throw new Error(`unexpected confirmation: ${written.stdout.trim()}`);
        }
        if (written.stdout.length >= 200) {
          throw new Error('confirmation stdout is not short');
        }
        const reported = /to (.+?)\s*$/.exec(written.stdout);
        if (!reported || path.resolve(reported[1]) !== path.resolve(absOut)) {
          throw new Error('confirmation does not report the absolute path');
        }
        if (!fs.existsSync(reported[1])) {
          throw new Error('reported absolute path does not exist');
        }
        if (estimateTokens(fileText) > 1500 || fileText.length > 1500 * 4) {
          throw new Error('--out file exceeded token budget invariants');
        }

        // Relative --out must resolve against process cwd, not -C target.
        const relOut = 'relative-out.md';
        const targetRelOut = path.join(REPO_ROOT, relOut);
        if (fs.existsSync(targetRelOut)) {
          throw new Error(`${targetRelOut} unexpectedly exists before test`);
        }
        const relative = runCliCommand(
          ctx,
          [...baseArgs, '--out', relOut],
          { cwd: tmpRoot },
        );
        expectStatus(relative, 0, 'pack relative --out');
        const expectedPath = path.join(tmpRoot, relOut);
        if (!fs.existsSync(expectedPath)) {
          throw new Error('relative --out was not created in process cwd');
        }
        if (fs.existsSync(targetRelOut)) {
          throw new Error('relative --out leaked into -C target repo');
        }
        if (fs.readFileSync(expectedPath, 'utf8') !== normal.stdout) {
          throw new Error('relative --out contents differ from normal stdout');
        }
      },
    );

    runCase(
      'map respects budget and skips junk dirs',
      'map-budget-junk',
      (ctx) => {
        const result = runCliCommand(ctx, [
          'map',
          '-C',
          REPO_ROOT,
          '--budget-tokens',
          '800',
        ]);
        expectStatus(result, 0, 'map');
        assertBudget(result.stdout, 800, 'map');
        if (!result.stdout.includes('src/')) {
          throw new Error('map output does not list src entries');
        }
        if (result.stdout.includes('node_modules/')) {
          throw new Error('map output contains node_modules/');
        }
      },
    );

    // Mapify-dependent cases (read-only; outputs go into tmpRoot).
    runCase(
      'Mapify backend strats pack excludes bots/frontend, finds StratsController.cs',
      'mapify-backend-strats',
      (ctx) => {
        const result = runCliCommand(ctx, [
          'pack',
          'GetStratsByMap GetStratsByCategory',
          '-C',
          mapify.path,
          '--in',
          'Back',
          '--exclude',
          'Discord',
          '--exclude',
          'Telegram',
          '--budget-tokens',
          '5000',
        ]);
        expectStatus(result, 0, 'mapify backend pack');
        assertBudget(result.stdout, 5000, 'mapify backend pack');
        const slices = assertSliceInvariants(
          result.stdout,
          'mapify backend pack',
        );
        if (
          !slices.some((slice) =>
            slice.relPath.endsWith('StratsController.cs'),
          )
        ) {
          throw new Error('missing StratsController.cs slice header');
        }
        const related = parseRelatedTests(result.stdout);
        for (const relPath of [...slices.map((s) => s.relPath), ...related]) {
          if (relPath.startsWith('Front/')) {
            throw new Error(`unexpected Front/ path: ${relPath}`);
          }
          if (/Discord|Telegram/.test(relPath)) {
            throw new Error(`excluded bot path appeared: ${relPath}`);
          }
        }
      },
      { mapifyDependent: true },
    );

    runCase(
      'mini monorepo config scan.excludePaths excludes Front/Discord',
      'mini-mono-config-exclude',
      (ctx) => {
        const miniMono = path.join(tmpRoot, 'mini-mono');
        writeFixtureFile(
          miniMono,
          'Back/src/foo.js',
          "export function getStrats() {\n  return 'strats';\n}\n",
        );
        writeFixtureFile(
          miniMono,
          'Front/Discord/foo.js',
          "export function getStrats() {\n  return 'strats strats strats';\n}\n",
        );
        // Write with a UTF-8 BOM (as PowerShell/Mapify does on disk) to ensure the
        // real CLI config loader parses .or4nge.json instead of silently falling
        // back to defaults.
        writeFixtureFile(
          miniMono,
          '.or4nge.json',
          '\uFEFF' +
            JSON.stringify(
              {
                version: 1,
                scan: { excludePaths: ['Front/Discord'] },
              },
              null,
              2,
            ) +
            '\n',
        );
        const result = runCliCommand(ctx, [
          'pack',
          'strats',
          '-C',
          miniMono,
          '--budget-tokens',
          '2000',
        ]);
        expectStatus(result, 0, 'mini mono pack');
        assertBudget(result.stdout, 2000, 'mini mono pack');
        if (result.stdout.includes('Front/Discord')) {
          throw new Error('Front/Discord appeared despite scan.excludePaths');
        }
        if (!result.stdout.includes('Back/src/foo.js')) {
          throw new Error('expected Back/src/foo.js slice missing');
        }
        assertSliceInvariants(result.stdout, 'mini mono pack');

        // One-off --exclude must merge with config exclusions, not replace them.
        const merged = runCliCommand(ctx, [
          'pack',
          'strats',
          '-C',
          miniMono,
          '--exclude',
          'Back',
          '--budget-tokens',
          '2000',
        ]);
        expectStatus(merged, 0, 'mini mono pack --exclude Back');
        assertBudget(merged.stdout, 2000, 'mini mono pack --exclude Back');
        if (merged.stdout.includes('Front/Discord')) {
          throw new Error('CLI --exclude replaced config scan.excludePaths');
        }
        if (
          parsePackOutput(merged.stdout).some((slice) =>
            slice.relPath.startsWith('Back/'),
          )
        ) {
          throw new Error('CLI --exclude Back did not exclude Back slices');
        }
      },
    );

    runCase(
      'Mapify frontend VideoPlayer pack with one-off bot excludes',
      'mapify-frontend-videoplayer',
      (ctx) => {
        const result = runCliCommand(ctx, [
          'pack',
          'VideoPlayer startSec endSec fragment',
          '-C',
          mapify.path,
          '--exclude',
          'Front/Discord',
          '--exclude',
          'Front/Telegram',
          '--budget-tokens',
          '4000',
        ]);
        expectStatus(result, 0, 'mapify frontend pack');
        assertBudget(result.stdout, 4000, 'mapify frontend pack');
        const slices = assertSliceInvariants(
          result.stdout,
          'mapify frontend pack',
        );
        if (
          !slices.some(
            (slice) =>
              slice.relPath.includes('VideoPlayer') ||
              slice.relPath.endsWith('video.js'),
          )
        ) {
          throw new Error('missing VideoPlayer/video.js slice header');
        }
        for (const slice of slices) {
          if (
            slice.relPath.startsWith('Front/Discord') ||
            slice.relPath.startsWith('Front/Telegram')
          ) {
            throw new Error(`excluded bot slice appeared: ${slice.relPath}`);
          }
        }
      },
      { mapifyDependent: true },
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  if (failed > 0) {
    if (failureFiles.length > 0) {
      process.stdout.write('\nSaved failure artifacts:\n');
      for (const file of failureFiles) {
        process.stdout.write(`  ${file}\n`);
      }
    }
    process.stdout.write(
      `QA FAILED: ${passed}/${passed + failed} passed, ${failed} failed (${skipped} skipped)\n`,
    );
    process.exitCode = 1;
    return;
  }

  // Nothing extra should stay in the repo on a passing run.
  fs.rmSync(FAILURES_DIR, { recursive: true, force: true });
  process.stdout.write(
    `QA PASSED: ${passed}/${passed + failed} (${skipped} skipped)\n`,
  );
  process.exitCode = 0;
}

main();
