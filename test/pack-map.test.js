import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildPack } from '../src/commands/pack.js';
import { maskCode } from '../src/scan.js';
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
    slices.push({
      relPath,
      startLine,
      endLine,
      lineCount: body.length,
      body: body.join('\n'),
    });
  }
  return slices;
}

function braceBalance(text) {
  let balance = 0;
  for (const ch of maskCode(text)) {
    if (ch === '{') balance += 1;
    else if (ch === '}') balance -= 1;
  }
  return balance;
}

function writeMonorepoFixture(dir) {
  const backendSource = [
    'public class StratsService',
    '{',
    '    public string BuildStrats()',
    '    {',
    '        var strats = "clean";',
    '        return strats;',
    '    }',
    '}',
  ].join('\n');
  const discordBroken = Array.from(
    { length: 200 },
    (_, i) => `export const showStrats${i} = "strats broken ${i}";`,
  ).join('\n');
  const telegramSource = [
    'def get_strats():',
    '    strats = ["strats", "strats"]',
    '    return strats',
  ].join('\n');
  const frontendTest = [
    "test('strats frontend', () => {",
    "  const strats = 'strats strats';",
    '  return strats;',
    '});',
  ].join('\n');
  const backendTest = [
    'public class StratsServiceTests',
    '{',
    '    public void BuildsStrats()',
    '    {',
    '        var strats = new StratsService().BuildStrats();',
    '        Assert.Equal("strats", strats);',
    '    }',
    '}',
  ].join('\n');
  writeFile(dir, 'Back/src/Strats.cs', backendSource);
  writeFile(dir, 'Back/tests/StratsServiceTests.cs', backendTest);
  writeFile(dir, 'Front/Discord/showstrats.js', discordBroken);
  writeFile(dir, 'Front/Telegram/strats.py', telegramSource);
  writeFile(dir, 'Front/Telegram/tests/test_strats.py', frontendTest);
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
  assert.equal(config.tokenBudget.packMaxFiles, 10);
  assert.ok(config.scan.ignoreDirs.includes('.or4nge'));
  assert.ok(config.scan.ignoreDirs.includes('packages') === false);
  assert.deepEqual(config.scan.testPathPatterns, [
    'test',
    'tests',
    'integrationtests',
    '__tests__',
    'e2e',
  ]);
  assert.deepEqual(config.scan.excludePathParts, [
    'design/',
    'zip_extracted/',
    'storybook-static/',
    '.storybook-static/',
  ]);
  assert.deepEqual(config.scan.excludePaths, []);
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

test('pack excludes design archives, nested dist and weakly related tests', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  const source = [
    'public class StratsController',
    '{',
    '    public string GetStrats()',
    '    {',
    '        var strats = "strats";',
    '        var again = strats + "strats";',
    '        return again;',
    '    }',
    '}',
  ].join('\n');
  const designPage = Array.from(
    { length: 40 },
    (_, i) => `export const mock${i} = "strats strats strats ${i}";`,
  ).join('\n');
  const genuineTest = [
    'public class StratsControllerTests',
    '{',
    '    public void HandlesStrats()',
    '    {',
    '        var controller = new StratsController();',
    '        var strats = controller.GetStrats();',
    '        Assert.NotNull(strats);',
    '        Assert.True(strats.Length > 0);',
    '    }',
    '}',
  ].join('\n');
  const weakTest = [
    'public class AdminMapsControllerTests',
    '{',
    '    public void Works()',
    '    {',
    '        // unrelated integration mentions strats once',
    '        var ok = true;',
    '        Assert.True(ok);',
    '    }',
    '}',
  ].join('\n');

  writeFile(dir, 'src/StratsController.cs', source);
  writeFile(
    dir,
    'Front/Admin-panel/admin-panel/design/zip_extracted/src/pages/StratsPage.tsx',
    designPage,
  );
  writeFile(
    dir,
    'Front/Admin-panel/admin-panel/design/zip_extracted/tests/StratsPage.spec.tsx',
    `test('strats mockup', () => {\n${designPage}\n});\n`,
  );
  writeFile(dir, 'foo/dist/strats.js', designPage);
  writeFile(dir, 'tests/StratsControllerTests.cs', genuineTest);
  writeFile(dir, 'tests/AdminMapsControllerTests.cs', weakTest);

  const result = runCli([
    'pack',
    'strats',
    '--dir',
    dir,
    '--budget-tokens',
    '4000',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes('### src/StratsController.cs lines'));
  const relatedStart = result.stdout.indexOf('Related tests:');
  const runTestsStart = result.stdout.indexOf('Run tests:', relatedStart);
  assert.ok(relatedStart >= 0 && runTestsStart > relatedStart);
  const relatedSection = result.stdout.slice(relatedStart, runTestsStart);
  assert.ok(relatedSection.includes('tests/StratsControllerTests.cs'));
  assert.ok(!relatedSection.includes('AdminMapsControllerTests.cs'));
  assert.ok(!result.stdout.includes('AdminMapsControllerTests.cs'));
  assert.ok(!result.stdout.includes('design/'));
  assert.ok(!result.stdout.includes('zip_extracted/'));
  assert.ok(!result.stdout.includes('foo/dist'));
  assert.ok(!result.stdout.includes('StratsPage.spec.tsx'));
  assert.ok(estimateTokens(result.stdout) <= 4000);
  assert.ok(result.stdout.length <= 4000 * 4);

  const direct = buildPack(
    'strats',
    [
      {
        relPath: 'Front/design/zip_extracted/StratsPage.tsx',
        content: designPage,
      },
      { relPath: 'src/StratsController.cs', content: source },
    ],
    null,
    { budgetTokens: 2000 },
  );
  assert.ok(direct.includes('src/StratsController.cs'));
  assert.ok(!direct.includes('design/'));
  assert.ok(!direct.includes('zip_extracted/'));
});

test('pack emits complete multi-line TS component blocks instead of 1-line signature stubs', () => {
  const bodyLines = Array.from(
    { length: 60 },
    (_, i) => `  const stratsValue${i} = strats[${i}];`,
  );
  const content = [
    'export default function StratsPage({',
    '  onToast,',
    '  onView,',
    '}: Props) {',
    ...bodyLines,
    '}',
  ].join('\n');
  const relPath = 'src/pages/StratsPage.tsx';
  const contents = new Map([[relPath, content]]);
  const output = buildPack(
    'strats',
    [{ relPath, content }],
    null,
    { budgetTokens: 4000, testCommand: 'npm test' },
  );
  assert.ok(estimateTokens(output) <= 4000);
  assert.ok(output.length <= 4000 * 4);
  const slices = parseSlices(output, contents);
  assert.ok(slices.length > 0);
  for (const slice of slices) {
    assert.ok(slice.lineCount > 1, 'must not emit a 1-line stub');
  }
  const full = slices.find(
    (slice) => slice.startLine === 1 && slice.endLine === 65,
  );
  assert.ok(full, `expected full function slice, got: ${JSON.stringify(slices)}`);
  assert.ok(full.body.includes('export default function StratsPage({'));
  assert.ok(full.body.trimEnd().endsWith('}'));
  assert.equal(braceBalance(full.body), 0);
});

test('pack guards against orphan 1-line call-sites and keeps fallback windows >= 15 lines', () => {
  const declaredLines = Array.from(
    { length: 140 },
    (_, i) => `const padding${i} = ${i};`,
  );
  declaredLines[9] = 'function loadStrats() {';
  declaredLines[10] = '  return [];';
  declaredLines[11] = '}';
  declaredLines[119] = 'loadStrats();';
  const declaredContent = declaredLines.join('\n');
  const declaredRel = 'src/declared.js';
  const declaredOutput = buildPack(
    'loadStrats',
    [{ relPath: declaredRel, content: declaredContent }],
    null,
    { budgetTokens: 3000 },
  );
  const declaredSlices = parseSlices(
    declaredOutput,
    new Map([[declaredRel, declaredContent]]),
  );
  assert.ok(declaredSlices.some((slice) => slice.startLine === 10 && slice.endLine === 12));
  for (const slice of declaredSlices) {
    assert.ok(
      !(slice.startLine === 120 && slice.endLine === 120),
      'bare call-site line must never be a 1-line slice',
    );
    assert.ok(
      !(slice.lineCount === 1 && slice.body.includes('loadStrats()')),
      'no 1-line call-site stub allowed',
    );
  }

  const fallbackLines = Array.from(
    { length: 60 },
    (_, i) => `const filler${i} = ${i};`,
  );
  fallbackLines[29] = 'loadStrats();';
  const fallbackContent = fallbackLines.join('\n');
  const fallbackRel = 'src/orphan-call.js';
  const fallbackOutput = buildPack(
    'loadStrats',
    [{ relPath: fallbackRel, content: fallbackContent }],
    null,
    { budgetTokens: 3000 },
  );
  const fallbackSlices = parseSlices(
    fallbackOutput,
    new Map([[fallbackRel, fallbackContent]]),
  );
  assert.ok(fallbackSlices.length > 0);
  for (const slice of fallbackSlices) {
    assert.ok(
      slice.lineCount >= 15,
      `fallback window must be >= 15 lines, got ${slice.lineCount}`,
    );
    assert.ok(
      !(slice.lineCount === 1 && slice.body.trim() === 'loadStrats();'),
      'orphan call-site must not become a 1-line slice',
    );
  }
  assert.ok(fallbackSlices.some((slice) => slice.body.includes('loadStrats();')));
});

test('pack emits >= 20-line context windows for blocks larger than 120 lines', () => {
  const lines = Array.from(
    { length: 200 },
    (_, i) => `  const value${i} = ${i};`,
  );
  lines[0] = 'export function hugeHandler(input) {';
  lines[39] = '  const snapshotA = input;';
  lines[149] = '  const snapshotB = input;';
  lines[199] = '}';
  const content = lines.join('\n');
  const relPath = 'src/huge.js';
  const output = buildPack(
    'snapshot',
    [{ relPath, content }],
    null,
    { budgetTokens: 5000 },
  );
  const slices = parseSlices(output, new Map([[relPath, content]]));
  assert.ok(slices.length >= 2);
  for (const slice of slices) {
    assert.ok(slice.lineCount >= 20, `expected >= 20 lines, got ${slice.lineCount}`);
    assert.ok(slice.lineCount <= 120);
    assert.ok(
      !(slice.lineCount === 1 && slice.body.includes('hugeHandler')),
      'must not emit a signature-only fragment',
    );
  }
});

test('pack adaptively fills the budget across more than 6 files and reports truthful counts', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  const contents = new Map();
  for (let i = 0; i < 14; i += 1) {
    const relPath = `src/snapshotFeature${String(i).padStart(2, '0')}.js`;
    const content = [
      `export function snapshotFeature${i}(input) {`,
      `  // snapshot helper ${i}`,
      '  const snapshot = input;',
      '  if (!snapshot) {',
      '    return null;',
      '  }',
      '  const first = snapshot.first;',
      '  const second = snapshot.second;',
      '  if (first === second) {',
      '    return first;',
      '  }',
      '  const combined = first + second;',
      '  const ready = combined !== null;',
      '  return ready ? combined : null;',
      '}',
    ].join('\n');
    contents.set(relPath, content);
    writeFile(dir, relPath, content);
  }

  const result = runCli([
    'pack',
    'snapshot',
    '--dir',
    dir,
    '--budget-tokens',
    '4000',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(estimateTokens(result.stdout) <= 4000);
  assert.ok(result.stdout.length <= 4000 * 4);

  const headerMatch = /files shown: (\d+)\/(\d+)\)/.exec(result.stdout);
  assert.ok(headerMatch, 'header must report files shown');
  const filesShown = Number(headerMatch[1]);
  const distinctFiles = new Set(
    [...result.stdout.matchAll(/^### (.+) lines \d+-\d+$/gm)].map(
      (match) => match[1],
    ),
  );
  assert.equal(filesShown, distinctFiles.size, 'header file count must be truthful');
  assert.ok(filesShown > 6, `expected more than 6 files, got ${filesShown}`);
  assert.ok(filesShown <= 14);
  assert.ok(distinctFiles.size > 6);

  const footerMatch = /Slices included: (\d+)\/(\d+)/.exec(result.stdout);
  assert.ok(footerMatch, 'footer must report slice counts');
  const includedSlices = Number(footerMatch[1]);
  const totalSlices = Number(footerMatch[2]);
  assert.ok(totalSlices >= includedSlices);
  assert.equal(includedSlices, parseSlices(result.stdout, contents).length);
});

test('loadConfig defaults scan.excludePaths to [] and filters non-string values', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  const configFile = path.join(dir, '.or4nge.json');

  writeFile(
    dir,
    '.or4nge.json',
    JSON.stringify({
      version: 1,
      scan: {
        excludePaths: ['Front/Discord', 42, null, { bad: true }, 'Front/Telegram'],
      },
    }),
  );
  assert.deepEqual(loadConfig(dir).scan.excludePaths, [
    'Front/Discord',
    'Front/Telegram',
  ]);

  fs.writeFileSync(
    configFile,
    JSON.stringify({ version: 1, scan: { excludePaths: 'not-an-array' } }),
    'utf8',
  );
  assert.deepEqual(loadConfig(dir).scan.excludePaths, []);

  fs.writeFileSync(configFile, JSON.stringify({ version: 1 }), 'utf8');
  assert.deepEqual(loadConfig(dir).scan.excludePaths, []);
});

test('loadConfig strips UTF-8 BOM and keeps scan.excludePaths and test.command', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  const body = JSON.stringify(
    {
      version: 1,
      tokenBudget: { packMaxFiles: 7 },
      test: { command: 'echo bom-test' },
      scan: { excludePaths: ['Front/Discord', 'Front/Telegram'] },
    },
    null,
    2,
  );
  fs.writeFileSync(path.join(dir, '.or4nge.json'), `\uFEFF${body}\n`, 'utf8');
  const config = loadConfig(dir);
  assert.deepEqual(config.scan.excludePaths, [
    'Front/Discord',
    'Front/Telegram',
  ]);
  assert.equal(config.test.command, 'echo bom-test');
  assert.equal(config.tokenBudget.packMaxFiles, 7);
});

test('pack CLI honors UTF-8 BOM config excludePaths without CLI flags and merges --exclude', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  writeMonorepoFixture(dir);
  const body = JSON.stringify(
    {
      version: 1,
      test: { command: 'echo bom-test' },
      scan: { excludePaths: ['Front/Discord', 'Front/Telegram'] },
    },
    null,
    2,
  );
  fs.writeFileSync(path.join(dir, '.or4nge.json'), `\uFEFF${body}\n`, 'utf8');

  const configExcluded = runCli([
    'pack',
    'strats',
    '--dir',
    dir,
    '--budget-tokens',
    '6000',
  ]);
  assert.equal(configExcluded.status, 0, configExcluded.stderr);
  assert.ok(configExcluded.stdout.includes('Back/src/Strats.cs'));
  assert.match(configExcluded.stdout, /Run tests: echo bom-test/);
  assert.ok(!configExcluded.stdout.includes('Front/Discord'));
  assert.ok(!configExcluded.stdout.includes('Front/Telegram'));
  assert.ok(!configExcluded.stdout.includes('Front/'));

  const merged = runCli([
    'pack',
    'strats',
    '--dir',
    dir,
    '--exclude',
    'Back',
    '--budget-tokens',
    '4000',
  ]);
  assert.equal(merged.status, 0, merged.stderr);
  assert.ok(!merged.stdout.includes('Front/Discord'));
  assert.ok(!merged.stdout.includes('Front/Telegram'));
  assert.ok(!merged.stdout.includes('Front/'));
  assert.ok(!merged.stdout.includes('Back/src/Strats.cs'));
});

test('pack excludes config scan.excludePaths and merges one-off --exclude flags', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  writeMonorepoFixture(dir);
  const configFile = path.join(dir, '.or4nge.json');

  const sanity = runCli([
    'pack',
    'strats',
    '--dir',
    dir,
    '--budget-tokens',
    '6000',
  ]);
  assert.equal(sanity.status, 0, sanity.stderr);
  assert.ok(
    sanity.stdout.includes('Front/Discord/') ||
      sanity.stdout.includes('Front/Telegram/'),
    'sanity fixture should include frontend candidates without excludes',
  );

  writeFile(
    dir,
    '.or4nge.json',
    JSON.stringify({
      version: 1,
      scan: { excludePaths: ['Front/Discord', 'Front/Telegram'] },
    }),
  );
  const configExcluded = runCli([
    'pack',
    'strats',
    '--dir',
    dir,
    '--budget-tokens',
    '6000',
  ]);
  assert.equal(configExcluded.status, 0, configExcluded.stderr);
  assert.ok(configExcluded.stdout.includes('Back/src/Strats.cs'));
  assert.ok(!configExcluded.stdout.includes('Front/Discord'));
  assert.ok(!configExcluded.stdout.includes('Front/Telegram'));
  assert.ok(!configExcluded.stdout.includes('Front/'));

  fs.rmSync(configFile, { force: true });
  const oneOff = runCli([
    'pack',
    'strats',
    '--dir',
    dir,
    '--exclude',
    'Discord',
    '--budget-tokens',
    '6000',
  ]);
  assert.equal(oneOff.status, 0, oneOff.stderr);
  assert.ok(!oneOff.stdout.includes('Front/Discord'));
  assert.ok(oneOff.stdout.includes('Front/Telegram'));

  writeFile(
    dir,
    '.or4nge.json',
    JSON.stringify({ version: 1, scan: { excludePaths: ['Front/Telegram'] } }),
  );
  const merged = runCli([
    'pack',
    'strats',
    '--dir',
    dir,
    '--exclude',
    'Discord',
    '--budget-tokens',
    '6000',
  ]);
  assert.equal(merged.status, 0, merged.stderr);
  assert.ok(!merged.stdout.includes('Front/Discord'));
  assert.ok(!merged.stdout.includes('Front/Telegram'));
  assert.ok(merged.stdout.includes('Back/src/Strats.cs'));
});

test('pack --in scopes code and related tests and validates missing or outside paths', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  writeMonorepoFixture(dir);

  const scoped = runCli([
    'pack',
    'strats',
    '--dir',
    dir,
    '--in',
    'Back',
    '--budget-tokens',
    '4000',
  ]);
  assert.equal(scoped.status, 0, scoped.stderr);
  assert.ok(scoped.stdout.includes('Back/'));
  assert.ok(!scoped.stdout.includes('Front/'));
  assert.ok(scoped.stdout.includes('Back/tests/StratsServiceTests.cs'));

  const commaScoped = runCli([
    'pack',
    'strats',
    '--dir',
    dir,
    '--in',
    'Back,Front/Telegram',
    '--budget-tokens',
    '6000',
  ]);
  assert.equal(commaScoped.status, 0, commaScoped.stderr);
  assert.ok(commaScoped.stdout.includes('Back/src/Strats.cs'));
  assert.ok(commaScoped.stdout.includes('Front/Telegram/strats.py'));
  assert.ok(!commaScoped.stdout.includes('Front/Discord'));

  const combinedFlags = runCli([
    'pack',
    'strats',
    '-C',
    dir,
    '--in',
    'Back',
    '--exclude',
    'Discord',
    '--budget-tokens',
    '2000',
  ]);
  assert.equal(combinedFlags.status, 0, combinedFlags.stderr);
  assert.ok(combinedFlags.stdout.includes('Back/'));
  assert.ok(!combinedFlags.stdout.includes('Front/'));

  const missing = runCli([
    'pack',
    'strats',
    '--dir',
    dir,
    '--in',
    'NonExistentFolder',
  ]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Path for --in not found: NonExistentFolder/);
  assert.equal(missing.stdout.trim(), '');

  const outside = runCli([
    'pack',
    'strats',
    '--dir',
    dir,
    '--in',
    '../outside',
  ]);
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /Invalid --in path outside project/);
  assert.equal(outside.stdout.trim(), '');
});

test('map respects --in, config excludePaths and --exclude within the token budget', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  writeFile(dir, 'Back/src/StratsService.cs', 'public class StratsService {}\n');
  writeFile(dir, 'Back/src/Other.cs', 'public class Other {}\n');
  writeFile(dir, 'Front/Discord/a.js', 'export const a = 1;\n');
  writeFile(dir, 'Front/Discord/b.js', 'export const b = 1;\n');
  writeFile(dir, 'Front/Discord/c.js', 'export const c = 1;\n');
  writeFile(dir, 'Front/Telegram/d.js', 'export const d = 1;\n');
  writeFile(
    dir,
    '.or4nge.json',
    JSON.stringify({ version: 1, scan: { excludePaths: ['Front/Discord'] } }),
  );

  const mapped = runCli(['map', '--dir', dir, '--budget-tokens', '500']);
  assert.equal(mapped.status, 0, mapped.stderr);
  assert.ok(estimateTokens(mapped.stdout) <= 500);
  assert.ok(mapped.stdout.length <= 500 * 4);
  assert.ok(mapped.stdout.includes('Back/src/StratsService.cs'));
  assert.ok(!mapped.stdout.includes('Front/Discord'));
  assert.ok(mapped.stdout.includes('Front/Telegram'));
  assert.match(mapped.stdout, /Totals: 3 source files \(0 test files\)/);

  const scoped = runCli([
    'map',
    '--dir',
    dir,
    '--in',
    'Back',
    '--budget-tokens',
    '500',
  ]);
  assert.equal(scoped.status, 0, scoped.stderr);
  assert.ok(estimateTokens(scoped.stdout) <= 500);
  assert.ok(scoped.stdout.length <= 500 * 4);
  assert.ok(scoped.stdout.includes('Scope: --in Back'));
  assert.ok(scoped.stdout.includes('Back/src/StratsService.cs'));
  assert.ok(!scoped.stdout.includes('Front'));
  assert.match(scoped.stdout, /Totals: 2 source files \(0 test files\)/);

  const excluded = runCli([
    'map',
    '--dir',
    dir,
    '--exclude',
    'Front',
    '--budget-tokens',
    '500',
  ]);
  assert.equal(excluded.status, 0, excluded.stderr);
  assert.ok(estimateTokens(excluded.stdout) <= 500);
  assert.ok(excluded.stdout.length <= 500 * 4);
  assert.ok(!excluded.stdout.includes('Front'));
  assert.match(excluded.stdout, /Totals: 2 source files \(0 test files\)/);
});
