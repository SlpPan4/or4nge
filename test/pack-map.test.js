import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildPack } from '../src/commands/pack.js';
import { loadConfig } from '../src/config.js';
import { estimateTokens } from '../src/tokens.js';
import { makeTempDir, cleanupDir, writeFile, runCli } from '../test-utils/helpers.js';

function makeFixture() {
  const files = [
    {
      relPath: 'src/read.js',
      content: [
        'export function readSnapshotDiff(previous, current) {',
        '  const snapshot = previous.snapshot;',
        "  const diff = snapshot === current ? '' : 'changed';",
        '  return { snapshot, diff };',
        '}',
        '',
        'export function loadSnapshot(path) {',
        '  return path;',
        '}',
      ].join('\n'),
    },
    {
      relPath: 'src/diff.js',
      content: [
        'export function buildSnapshotDiff(snapshot, next) {',
        '  const diff = snapshot.value !== next.value;',
        '  return diff ? snapshot.value : null;',
        '}',
        '',
        'export function summarizeDiff(diff) {',
        '  return diff;',
        '}',
      ].join('\n'),
    },
    {
      relPath: 'src/snapshot.js',
      content: [
        'export function saveSnapshot(snapshot) {',
        '  return { snapshot };',
        '}',
        '',
        'export function diffSnapshots(a, b) {',
        '  return a !== b;',
        '}',
      ].join('\n'),
    },
    {
      relPath: 'test/read.test.js',
      content: [
        "import test from 'node:test';",
        "import { readSnapshotDiff } from '../src/read.js';",
        '',
        "test('readSnapshotDiff detects snapshot diff changes', () => {",
        '  const snapshot = { value: 1 };',
        '  const diff = readSnapshotDiff(snapshot, { value: 2 });',
        "  if (!diff) throw new Error('missing diff');",
        '});',
      ].join('\n'),
    },
    {
      relPath: 'test/diff.test.js',
      content: [
        "import test from 'node:test';",
        '',
        "test('diff snapshots', () => {",
        '  const snapshot = { a: 1 };',
        '  const diff = snapshot.a !== 2;',
        "  if (!diff) throw new Error('bad diff');",
        '});',
      ].join('\n'),
    },
  ];
  for (let i = 0; i < 15; i += 1) {
    files.push({
      relPath: `src/pizza${i}.js`,
      content: [
        `export function bakePizza${i}() {`,
        `  const cheese = 'pizza ${i}';`,
        '  return cheese;',
        '}',
      ].join('\n'),
    });
  }
  return files;
}

function fixtureMap(files) {
  return new Map(files.map((file) => [file.relPath, file.content]));
}

function parseSlices(output, contents) {
  const lines = output.split('\n');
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
    const body = [];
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
      body.push(line);
      i += 1;
    }
    if (body.length > 0 && body[body.length - 1] === '') body.pop();
    assert.equal(
      body.length,
      endLine - startLine + 1,
      `${relPath} lines ${startLine}-${endLine} must have exact body line count`,
    );
    const content = contents.get(relPath);
    if (content !== undefined) {
      const expected = content
        .replace(/\r\n/g, '\n')
        .split('\n')
        .slice(startLine - 1, endLine)
        .join('\n');
      assert.equal(
        body.join('\n'),
        expected,
        `${relPath} lines ${startLine}-${endLine} must match real file lines`,
      );
    }
    slices.push({ relPath, startLine, endLine, lineCount: body.length });
  }
  return slices;
}

test('buildPack ranks relevant snapshot/diff files ahead of irrelevant pizza files', () => {
  const files = makeFixture();
  const contents = fixtureMap(files);
  const output = buildPack('snapshot diff reading', files, null, {
    budgetTokens: 4000,
    maxFiles: 6,
    testCommand: 'npm test',
  });
  assert.ok(output.includes('src/read.js') || output.includes('src/diff.js'));
  assert.ok(!output.includes('pizza'), 'irrelevant files must not be packed');
  assert.ok(output.includes('Related tests:'));
  assert.ok(output.includes('test/read.test.js'));
  assert.ok(output.includes('Run tests: npm test'));

  const slices = parseSlices(output, contents);
  assert.ok(slices.length > 0);
  for (const slice of slices) {
    assert.ok(!slice.relPath.includes('pizza'));
  }
});

test('buildPack respects hard token and character budgets and exact slice line counts', () => {
  const files = makeFixture();
  const contents = fixtureMap(files);
  for (const budget of [300, 1000, 4000]) {
    const output = buildPack('snapshot diff reading', files, null, {
      budgetTokens: budget,
      maxFiles: 6,
      testCommand: 'npm test',
    });
    assert.ok(
      estimateTokens(output) <= budget,
      `estimateTokens(${estimateTokens(output)}) must be <= ${budget}`,
    );
    assert.ok(
      output.length <= budget * 4,
      `output.length (${output.length}) must be <= ${budget * 4}`,
    );
    assert.ok(output.endsWith('\n'));
    assert.ok(!output.endsWith('\n\n'));
    const slices = parseSlices(output, contents);
    if (budget >= 1000) {
      assert.ok(slices.length > 0, `expected slices at budget ${budget}`);
    }
  }
});

test('buildPack output is byte-for-byte deterministic for identical input', () => {
  const files = makeFixture();
  const first = buildPack('snapshot diff reading', files, null, {
    budgetTokens: 1500,
    maxFiles: 6,
    testCommand: 'npm test',
  });
  const second = buildPack('snapshot diff reading', files, null, {
    budgetTokens: 1500,
    maxFiles: 6,
    testCommand: 'npm test',
  });
  assert.equal(second, first);
});

test('buildPack reports no matches within budget and CLI rejects empty queries', (t) => {
  const files = makeFixture();
  const noMatch = buildPack('zzzznotfound', files, null, {
    budgetTokens: 1000,
    maxFiles: 6,
    testCommand: 'npm test',
  });
  assert.ok(noMatch.includes('No code slices matched keywords above threshold'));
  assert.ok(estimateTokens(noMatch) <= 1000);
  assert.ok(noMatch.length <= 4000);

  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  writeFile(dir, 'src/read.js', files[0].content);

  const empty = runCli(['pack', '--dir', dir]);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /Provide a task description or keywords/);
  assert.equal(empty.stdout.trim(), '');

  const stopwordsOnly = runCli(['pack', 'the', 'to', '--dir', dir]);
  assert.equal(stopwordsOnly.status, 1);
  assert.match(stopwordsOnly.stderr, /Provide a task description or keywords/);
  assert.equal(stopwordsOnly.stdout.trim(), '');
});

test('map fits hard budgets, hides node_modules and reports project/test command', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  writeFile(
    dir,
    '.or4nge.json',
    JSON.stringify({
      version: 1,
      tokenBudget: { runSummaryChars: 1234 },
      test: { command: 'npm test' },
    }),
  );
  for (let i = 0; i < 80; i += 1) {
    writeFile(
      dir,
      `src/mod${i % 5}/file${i}.js`,
      `export function handler${i}() {\n  return ${i};\n}\n`,
    );
  }
  for (let i = 0; i < 20; i += 1) {
    writeFile(
      dir,
      `tests/mod${i % 4}/file${i}.test.js`,
      `test('case ${i}', () => {\n  return ${i};\n});\n`,
    );
  }
  for (let i = 0; i < 50; i += 1) {
    writeFile(
      dir,
      `node_modules/pkg/junk${i}.js`,
      `export function junk${i}() { return ${i}; }\n`,
    );
  }

  const defaultMap = runCli(['map', '--dir', dir]);
  assert.equal(defaultMap.status, 0, defaultMap.stderr);
  assert.match(defaultMap.stdout, /Project map: /);
  assert.match(defaultMap.stdout, /Test command: npm test/);
  assert.ok(defaultMap.stdout.includes('src/mod0/file0.js'));
  assert.ok(!defaultMap.stdout.includes('node_modules'));
  assert.ok(!defaultMap.stdout.includes('junk'));
  assert.ok(estimateTokens(defaultMap.stdout) <= 1500);
  assert.ok(defaultMap.stdout.length <= 1500 * 4);
  assert.ok(defaultMap.stdout.endsWith('\n'));

  const tinyMap = runCli(['map', '--dir', dir, '--budget-tokens', '200']);
  assert.equal(tinyMap.status, 0, tinyMap.stderr);
  assert.match(tinyMap.stdout, /Project map: /);
  assert.match(tinyMap.stdout, /Test command: npm test/);
  assert.ok(!tinyMap.stdout.includes('node_modules'));
  assert.ok(estimateTokens(tinyMap.stdout) <= 200);
  assert.ok(tinyMap.stdout.length <= 200 * 4);
  assert.ok(tinyMap.stdout.endsWith('\n'));

  assert.equal(fs.existsSync(path.join(dir, '.or4nge')), false);
});

test('loadConfig merges Stage 2 defaults without losing old custom fields', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  writeFile(
    dir,
    '.or4nge.json',
    JSON.stringify({
      version: 1,
      tokenBudget: { runSummaryChars: 1234 },
      test: { command: 'npm test' },
    }),
  );
  const config = loadConfig(dir);
  assert.equal(config.tokenBudget.runSummaryChars, 1234);
  assert.equal(config.tokenBudget.readMaxLines, 400);
  assert.equal(config.tokenBudget.mapBudgetTokens, 1500);
  assert.equal(config.tokenBudget.packBudgetTokens, 12000);
  assert.equal(config.tokenBudget.packMaxFiles, 6);
  assert.ok(config.scan.ignoreDirs.includes('.or4nge'));
  assert.ok(config.scan.ignoreDirs.includes('packages') === false);
  assert.deepEqual(config.scan.testPathPatterns, [
    'test',
    'tests',
    'integrationtests',
    '__tests__',
    'e2e',
  ]);
  assert.equal(config.test.command, 'npm test');
});

test('CLI map and pack work end-to-end and remain read-only', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  const files = makeFixture().filter(
    (file) =>
      file.relPath === 'src/read.js' ||
      file.relPath === 'src/diff.js' ||
      file.relPath === 'test/read.test.js',
  );
  const contents = fixtureMap(files);
  for (const file of files) writeFile(dir, file.relPath, file.content);
  writeFile(dir, 'package.json', JSON.stringify({ scripts: { test: 'node --test' } }));

  const mapResult = runCli(['map', '--dir', dir, '--budget-tokens', '800']);
  assert.equal(mapResult.status, 0, mapResult.stderr);
  assert.match(mapResult.stdout, /Project map: /);
  assert.ok(mapResult.stdout.includes('src/read.js'));
  assert.ok(estimateTokens(mapResult.stdout) <= 800);
  assert.ok(mapResult.stdout.length <= 800 * 4);

  const packResult = runCli([
    'pack',
    'snapshot diff',
    '--dir',
    dir,
    '--budget-tokens',
    '1500',
  ]);
  assert.equal(packResult.status, 0, packResult.stderr);
  assert.ok(packResult.stdout.includes('### src/read.js lines'));
  assert.ok(packResult.stdout.includes('Related tests:'));
  assert.ok(packResult.stdout.includes('test/read.test.js'));
  assert.ok(estimateTokens(packResult.stdout) <= 1500);
  assert.ok(packResult.stdout.length <= 1500 * 4);
  const slices = parseSlices(packResult.stdout, contents);
  assert.ok(slices.length > 0);

  const unquoted = runCli([
    'pack',
    'snapshot',
    'diff',
    '--dir',
    dir,
    '--budget-tokens',
    '1000',
  ]);
  assert.equal(unquoted.status, 0, unquoted.stderr);
  assert.ok(unquoted.stdout.includes('### src/read.js lines'));
  assert.ok(estimateTokens(unquoted.stdout) <= 1000);

  assert.equal(fs.existsSync(path.join(dir, '.or4nge')), false);
});
