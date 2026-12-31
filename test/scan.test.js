import test from 'node:test';
import assert from 'node:assert/strict';
import {
  maskCode,
  extractBlocks,
  mergeRanges,
  tokenizeQuery,
  scoreFile,
  walkSourceFiles,
  isTestPath,
  isExcludedSourcePath,
  isPathIncluded,
  normalizePathEntry,
} from '../src/scan.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { makeTempDir, cleanupDir, writeFile } from '../test-utils/helpers.js';

test('maskCode blanks comments and strings while preserving length and newlines', () => {
  const source = [
    'function alpha() {',
    '  const fake = "const fake = { not: \'code\' }";',
    '  // }',
    '  /* { multi',
    '     line } */',
    '  const tpl = `hello ${name} { brace`;',
    '  return 1;',
    '}',
  ].join('\n');
  const masked = maskCode(source);
  assert.equal(masked.length, source.length);
  assert.equal(
    masked.split('\n').length,
    source.split('\n').length,
  );
  assert.ok(!masked.includes('not:'), 'string content should be masked');
  assert.ok(!masked.includes('multi'), 'block comment should be masked');
  assert.ok(!masked.includes('brace'), 'template string should be masked');
  assert.ok(!masked.includes('// }'), 'line comment should be masked');
});

test('extractBlocks handles JS strings/comments/templates without swallowing next function', () => {
  const js = [
    'function alpha() {',
    '  const fake = "const fake = { not: \'code\' }";',
    '  // }',
    '  const tpl = `hello ${name} { brace`;',
    '  if (true) {',
    '    return 1;',
    '  }',
    '}',
    '',
    'function beta(x) {',
    '  return x + 1;',
    '}',
  ].join('\n');
  const blocks = extractBlocks('src/example.js', js);
  const alpha = blocks.find((block) => block.name === 'alpha');
  const beta = blocks.find((block) => block.name === 'beta');
  assert.deepEqual(
    { name: alpha.name, startLine: alpha.startLine, endLine: alpha.endLine },
    { name: 'alpha', startLine: 1, endLine: 8 },
  );
  assert.deepEqual(
    { name: beta.name, startLine: beta.startLine, endLine: beta.endLine },
    { name: 'beta', startLine: 10, endLine: 12 },
  );
  assert.equal(beta.startLine, 10, 'alpha must not swallow beta');
});

test('extractBlocks handles C# class and methods with braces in strings', () => {
  const cs = [
    'public class Sample {',
    '    public void First() {',
    '        var s = "{ }";',
    '        if (true) { }',
    '    }',
    '',
    '    public int Second(int x) {',
    '        return x + 1;',
    '    }',
    '}',
  ].join('\n');
  const blocks = extractBlocks('Sample.cs', cs);
  const byName = new Map(blocks.map((block) => [block.name, block]));
  assert.ok(byName.has('Sample'));
  assert.ok(byName.has('First'));
  assert.ok(byName.has('Second'));
  assert.deepEqual(
    [byName.get('Sample').startLine, byName.get('Sample').endLine],
    [1, 10],
  );
  assert.deepEqual(
    [byName.get('First').startLine, byName.get('First').endLine],
    [2, 5],
  );
  assert.deepEqual(
    [byName.get('Second').startLine, byName.get('Second').endLine],
    [7, 9],
  );
});

test('extractBlocks handles Python indentation blocks and stops before next def', () => {
  const py = [
    'def foo():',
    '    if True:',
    '        print("x")',
    '',
    '    return 1',
    '',
    'def bar():',
    '    return 2',
  ].join('\n');
  const blocks = extractBlocks('module.py', py);
  const byName = new Map(blocks.map((block) => [block.name, block]));
  assert.deepEqual(
    [byName.get('foo').startLine, byName.get('foo').endLine],
    [1, 5],
  );
  assert.deepEqual(
    [byName.get('bar').startLine, byName.get('bar').endLine],
    [7, 8],
  );
});

test('mergeRanges merges overlapping and adjacent ranges deterministically', () => {
  assert.deepEqual(
    mergeRanges([
      { startLine: 12, endLine: 12 },
      { startLine: 7, endLine: 8 },
      { startLine: 9, endLine: 10 },
      { startLine: 3, endLine: 5 },
      { startLine: 1, endLine: 3 },
    ]),
    [
      { startLine: 1, endLine: 5 },
      { startLine: 7, endLine: 10 },
      { startLine: 12, endLine: 12 },
    ],
  );
  assert.deepEqual(mergeRanges([]), []);
});

test('tokenizeQuery lowercases, drops stopwords and splits identifiers', () => {
  const tokens = tokenizeQuery('ReadSnapshotDiff the file_url to read');
  assert.ok(tokens.includes('read'));
  assert.ok(tokens.includes('snapshot'));
  assert.ok(tokens.includes('diff'));
  assert.ok(tokens.includes('file'));
  assert.ok(tokens.includes('url'));
  assert.ok(!tokens.includes('the'));
  assert.ok(!tokens.includes('to'));
  assert.equal(new Set(tokens).size, tokens.length, 'tokens must be unique');
});

test('scoreFile rewards relevant names/content and penalizes test files', () => {
  const content = [
    'export function readSnapshotDiff(prev, next) {',
    '  const snapshot = prev;',
    '  const diff = snapshot !== next;',
    '  return diff;',
    '}',
  ].join('\n');
  const relevant = scoreFile('src/read.js', content, ['snapshot', 'diff']);
  const irrelevant = scoreFile('src/pizza.js', 'export function bakePizza() { return 1; }', [
    'snapshot',
    'diff',
  ]);
  assert.ok(relevant > irrelevant);
  assert.equal(irrelevant, 0);

  const nonTest = scoreFile('src/read.js', content, ['snapshot', 'diff'], {
    isTest: false,
  });
  const test = scoreFile('test/read.test.js', content, ['snapshot', 'diff'], {
    isTest: true,
  });
  assert.ok(test < nonTest);
});

test('walkSourceFiles sorts relPath, classifies tests and ignores ignored dirs', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  writeFile(dir, 'src/b.js', 'export const b = 1;\n');
  writeFile(dir, 'src/a.ts', 'export const a = 1;\n');
  writeFile(dir, 'test/a.test.js', 'test();\n');
  writeFile(dir, 'node_modules/pkg/x.js', 'export const junk = 1;\n');
  writeFile(dir, '.or4nge/cache/x.js', 'export const cache = 1;\n');
  writeFile(dir, 'notes.txt', 'not source\n');

  const files = walkSourceFiles(dir, DEFAULT_CONFIG);
  assert.deepEqual(
    files.map((file) => file.relPath),
    ['src/a.ts', 'src/b.js', 'test/a.test.js'],
  );
  assert.equal(files.find((file) => file.relPath === 'test/a.test.js').isTest, true);
  assert.equal(files.find((file) => file.relPath === 'src/a.ts').isTest, false);
  assert.equal(isTestPath('tests/FooTests.cs'), true);
  assert.equal(isTestPath('src/foo.js'), false);
});

test('walkSourceFiles excludes design archives, nested dist/build and node_modules', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  writeFile(dir, 'src/keep.ts', 'export const keep = 1;\n');
  writeFile(
    dir,
    'Front/Admin-panel/admin-panel/design/zip_extracted/src/pages/StratsPage.tsx',
    'export const StratsPage = () => strats;\n',
  );
  writeFile(dir, 'Front/design/StratsMock.tsx', 'export const mock = strats;\n');
  writeFile(dir, 'foo/dist/bar.js', 'export const bar = strats;\n');
  writeFile(dir, 'foo/build/baz.js', 'export const baz = strats;\n');
  writeFile(dir, 'pkg/node_modules/x.js', 'export const x = strats;\n');

  const files = walkSourceFiles(dir, DEFAULT_CONFIG);
  assert.deepEqual(
    files.map((file) => file.relPath),
    ['src/keep.ts'],
  );
  assert.equal(isExcludedSourcePath('foo/dist/bar.js', DEFAULT_CONFIG.scan), true);
  assert.equal(
    isExcludedSourcePath('Front/design/zip_extracted/src/pages/StratsPage.tsx', DEFAULT_CONFIG.scan),
    true,
  );
  assert.equal(isExcludedSourcePath('src/designHelpers.ts', DEFAULT_CONFIG.scan), false);
});

test('isPathIncluded enforces segment boundaries, scope, exclusions and path normalization', () => {
  assert.equal(isPathIncluded('Front/Discord/src/a.js', { excludePaths: ['Discord'] }), false);
  assert.equal(isPathIncluded('Front/Discord', { excludePaths: ['Discord'] }), false);
  assert.equal(
    isPathIncluded('Front\\Discord\\src\\a.js', { excludePaths: ['Front\\Discord'] }),
    false,
  );
  assert.equal(isPathIncluded('Front/MyDiscord/server.js', { excludePaths: ['Discord'] }), true);
  assert.equal(
    isPathIncluded('src/discord-client-log.js', { excludePaths: ['Discord'] }),
    true,
  );
  assert.equal(isPathIncluded('src/bots/foo.js', { excludePaths: ['bots'] }), false);

  assert.equal(isPathIncluded('Back/src/Strats.cs', { onlyPaths: ['Back'] }), true);
  assert.equal(
    isPathIncluded('Back/src/Strats.cs', { onlyPaths: ['Back/src/Strats.cs'] }),
    true,
  );
  assert.equal(isPathIncluded('Front/src/app.ts', { onlyPaths: ['Back'] }), false);
  assert.equal(isPathIncluded('Backend/src/a.cs', { onlyPaths: ['Back'] }), false);

  assert.equal(
    isPathIncluded('Back/src/a.cs', {
      onlyPaths: ['Back'],
      excludePaths: ['Back/Legacy'],
    }),
    true,
  );
  assert.equal(
    isPathIncluded('Back/Legacy/a.cs', {
      onlyPaths: ['Back'],
      excludePaths: ['Back/Legacy'],
    }),
    false,
  );
  assert.equal(
    isPathIncluded('.\\Front\\Discord\\x.js', { excludePaths: ['./front/discord/'] }),
    false,
  );
  assert.equal(normalizePathEntry('./Front/Discord/'), 'Front/Discord');
  assert.equal(normalizePathEntry('.'), '');
  assert.equal(normalizePathEntry('./'), '');
});

test('walkSourceFiles merges config and CLI exclusions and applies onlyPaths scope', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  writeFile(dir, 'Back/src/a.cs', 'public class A {}\n');
  writeFile(dir, 'Back/Legacy/b.cs', 'public class B {}\n');
  writeFile(dir, 'Front/Discord/x.js', 'export const x = 1;\n');
  writeFile(dir, 'Front/Telegram/y.js', 'export const y = 1;\n');
  writeFile(dir, 'Front/MyDiscord/z.js', 'export const z = 1;\n');

  const config = {
    scan: {
      ...DEFAULT_CONFIG.scan,
      excludePaths: ['Front/Discord'],
    },
  };

  assert.deepEqual(
    walkSourceFiles(dir, config).map((file) => file.relPath),
    [
      'Back/Legacy/b.cs',
      'Back/src/a.cs',
      'Front/MyDiscord/z.js',
      'Front/Telegram/y.js',
    ],
  );

  assert.deepEqual(
    walkSourceFiles(dir, config, { excludePaths: ['Telegram'] }).map(
      (file) => file.relPath,
    ),
    ['Back/Legacy/b.cs', 'Back/src/a.cs', 'Front/MyDiscord/z.js'],
  );

  assert.deepEqual(
    walkSourceFiles(dir, config, { onlyPaths: ['Back'] }).map(
      (file) => file.relPath,
    ),
    ['Back/Legacy/b.cs', 'Back/src/a.cs'],
  );

  assert.deepEqual(
    walkSourceFiles(dir, config, {
      onlyPaths: ['Back'],
      excludePaths: ['Legacy'],
    }).map((file) => file.relPath),
    ['Back/src/a.cs'],
  );

  assert.deepEqual(
    walkSourceFiles(dir, config, {
      onlyPaths: ['Front/MyDiscord/z.js'],
    }).map((file) => file.relPath),
    ['Front/MyDiscord/z.js'],
  );
});
