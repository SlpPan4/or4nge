import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempDir, cleanupDir, writeFile, runCli } from '../test-utils/helpers.js';

test('init detects nested .sln, ignores node_modules, and writes config + .or4nge/.gitignore', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  writeFile(dir, 'Back/App.sln', 'solution');
  writeFile(dir, 'node_modules/Shallow.sln', 'ignored');
  writeFile(dir, 'A/Other.csproj', '<Project />');

  const result = runCli(['init', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Detected test\.command: dotnet test Back\/App\.sln -c Release/);
  assert.match(result.stdout, /\.gitignore/);

  const configText = fs.readFileSync(path.join(dir, '.or4nge.json'), 'utf8');
  assert.ok(configText.endsWith('\n'), 'config should end with a newline');
  assert.match(configText, /\n  "tokenBudget": \{/);
  const config = JSON.parse(configText);
  assert.equal(config.version, 1);
  assert.equal(config.tokenBudget.runSummaryChars, 4000);
  assert.equal(config.tokenBudget.readMaxLines, 400);
  assert.equal(config.tokenBudget.mapBudgetTokens, 1500);
  assert.equal(config.tokenBudget.packBudgetTokens, 12000);
  assert.equal(config.tokenBudget.packMaxFiles, 10);
  assert.deepEqual(config.scan.excludePathParts, [
    'design/',
    'zip_extracted/',
    'storybook-static/',
    '.storybook-static/',
  ]);
  assert.deepEqual(config.scan.excludePaths, []);
  assert.deepEqual(config.scan.ignoreDirs, [
    'node_modules',
    '.git',
    'bin',
    'obj',
    'dist',
    'build',
    '.next',
    '.nuxt',
    '.or4nge',
    'coverage',
    '.venv',
    'venv',
    '__pycache__',
  ]);
  assert.deepEqual(config.scan.sourceExtensions, [
    '.cs',
    '.js',
    '.jsx',
    '.ts',
    '.tsx',
    '.mjs',
    '.cjs',
    '.vue',
    '.py',
  ]);
  assert.deepEqual(config.scan.testPathPatterns, [
    'test',
    'tests',
    'integrationtests',
    '__tests__',
    'e2e',
  ]);
  assert.equal(config.test.command, 'dotnet test Back/App.sln -c Release');
  assert.equal(
    config.test.filterCommandTemplate,
    'dotnet test Back/App.sln -c Release --filter "{filter}"',
  );

  const ignore = fs.readFileSync(path.join(dir, '.or4nge', '.gitignore'), 'utf8');
  assert.equal(ignore, '*\n!.gitignore\n');
  assert.equal(fs.existsSync(path.join(dir, '.gitignore')), false, 'root .gitignore must not be created');
});

test('init prefers shallowest .sln and then alphabetical order, falling back to .csproj', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  writeFile(dir, 'Zeta/Deep/App.sln', 'deep');
  writeFile(dir, 'Beta/App.csproj', '<Project />');
  writeFile(dir, 'Alpha/App.csproj', '<Project />');

  const result = runCli(['init', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(fs.readFileSync(path.join(dir, '.or4nge.json'), 'utf8'));
  assert.equal(config.test.command, 'dotnet test Zeta/Deep/App.sln -c Release');

  const csDir = makeTempDir();
  t.after(() => cleanupDir(csDir));
  writeFile(csDir, 'Beta/App.csproj', '<Project />');
  writeFile(csDir, 'Alpha/App.csproj', '<Project />');
  const csResult = runCli(['init', '--dir', csDir]);
  assert.equal(csResult.status, 0, csResult.stderr);
  const csConfig = JSON.parse(fs.readFileSync(path.join(csDir, '.or4nge.json'), 'utf8'));
  assert.equal(csConfig.test.command, 'dotnet test Alpha/App.csproj -c Release');
});

test('init keeps existing config without --force and regenerates with --force', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  writeFile(dir, 'Back/App.sln', 'solution');
  const first = runCli(['init', '--dir', dir]);
  assert.equal(first.status, 0, first.stderr);

  const configFile = path.join(dir, '.or4nge.json');
  const custom = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  custom.test.command = 'echo custom-edited';
  custom.tokenBudget.runSummaryChars = 1234;
  fs.writeFileSync(configFile, `${JSON.stringify(custom, null, 2)}\n`, 'utf8');

  const second = runCli(['init', '--dir', dir]);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /already exists/i);
  const kept = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  assert.equal(kept.test.command, 'echo custom-edited');
  assert.equal(kept.tokenBudget.runSummaryChars, 1234);

  fs.rmSync(path.join(dir, '.or4nge'), { recursive: true, force: true });
  const forced = runCli(['init', '--dir', dir, '--force']);
  assert.equal(forced.status, 0, forced.stderr);
  const regenerated = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  assert.equal(regenerated.test.command, 'dotnet test Back/App.sln -c Release');
  assert.equal(regenerated.tokenBudget.runSummaryChars, 4000);
  assert.equal(fs.readFileSync(path.join(dir, '.or4nge', '.gitignore'), 'utf8'), '*\n!.gitignore\n');
});

test('init detects npm test script and python projects and handles no detection', (t) => {
  const npmDir = makeTempDir();
  t.after(() => cleanupDir(npmDir));
  writeFile(npmDir, 'package.json', JSON.stringify({ scripts: { test: 'node --test' } }));
  const npmResult = runCli(['init', '--dir', npmDir]);
  assert.equal(npmResult.status, 0, npmResult.stderr);
  const npmConfig = JSON.parse(fs.readFileSync(path.join(npmDir, '.or4nge.json'), 'utf8'));
  assert.equal(npmConfig.test.command, 'npm test');
  assert.equal(npmConfig.test.filterCommandTemplate, 'npm test -- {filter}');

  const pyDir = makeTempDir();
  t.after(() => cleanupDir(pyDir));
  writeFile(pyDir, 'pyproject.toml', '[project]\nname = "x"\n');
  const pyResult = runCli(['init', '--dir', pyDir]);
  assert.equal(pyResult.status, 0, pyResult.stderr);
  const pyConfig = JSON.parse(fs.readFileSync(path.join(pyDir, '.or4nge.json'), 'utf8'));
  assert.equal(pyConfig.test.command, 'python -m pytest');
  assert.equal(pyConfig.test.filterCommandTemplate, 'python -m pytest -k {filter}');

  const emptyDir = makeTempDir();
  t.after(() => cleanupDir(emptyDir));
  const emptyResult = runCli(['init', '--dir', emptyDir]);
  assert.equal(emptyResult.status, 0, emptyResult.stderr);
  assert.match(emptyResult.stdout, /No test command detected/i);
  const emptyConfig = JSON.parse(fs.readFileSync(path.join(emptyDir, '.or4nge.json'), 'utf8'));
  assert.equal(emptyConfig.test.command, null);
  assert.equal(emptyConfig.test.filterCommandTemplate, null);
});

test('init --exclude normalizes repeated, comma-separated and backslash paths', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const result = runCli([
    'init',
    '--dir',
    dir,
    '--exclude',
    'Front/Discord,Front\\Telegram',
    '--exclude',
    './Back/Legacy/',
    '--exclude',
    '.',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Warning: ignoring empty or project-root --exclude path/);
  const config = JSON.parse(
    fs.readFileSync(path.join(dir, '.or4nge.json'), 'utf8'),
  );
  assert.deepEqual(config.scan.excludePaths, [
    'Front/Discord',
    'Front/Telegram',
    'Back/Legacy',
  ]);
  assert.ok(Array.isArray(config.scan.excludePathParts));
  assert.ok(Array.isArray(config.scan.ignoreDirs));
});

test('init --exclude merges into an existing UTF-8 BOM config without losing settings', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  const configFile = path.join(dir, '.or4nge.json');
  const custom = {
    version: 1,
    tokenBudget: { runSummaryChars: 2222 },
    test: { command: 'echo bom-custom' },
    scan: { excludePaths: ['Front/Discord'] },
  };
  fs.writeFileSync(
    configFile,
    `\uFEFF${JSON.stringify(custom, null, 2)}\n`,
    'utf8',
  );

  const merged = runCli([
    'init',
    '--dir',
    dir,
    '--exclude',
    'Front/Telegram',
    '--exclude',
    'front/discord',
  ]);
  assert.equal(merged.status, 0, merged.stderr);
  assert.doesNotMatch(merged.stdout, /could not update/i);
  const updated = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  assert.deepEqual(updated.scan.excludePaths, [
    'Front/Discord',
    'Front/Telegram',
  ]);
  assert.equal(updated.tokenBudget.runSummaryChars, 2222);
  assert.equal(updated.test.command, 'echo bom-custom');
});

test('init --exclude merges into existing config while no-exclude runs stay byte-identical', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  const initial = runCli(['init', '--dir', dir]);
  assert.equal(initial.status, 0, initial.stderr);
  const configFile = path.join(dir, '.or4nge.json');
  const custom = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  custom.tokenBudget.runSummaryChars = 1234;
  custom.test.command = 'echo custom-tested';
  custom.customKey = 'keep-me';
  custom.scan.excludePaths = ['Front/Discord'];
  fs.writeFileSync(configFile, `${JSON.stringify(custom, null, 2)}\n`, 'utf8');
  const originalBytes = fs.readFileSync(configFile);

  const noExclude = runCli(['init', '--dir', dir]);
  assert.equal(noExclude.status, 0, noExclude.stderr);
  assert.match(noExclude.stdout, /already exists/i);
  assert.deepEqual(fs.readFileSync(configFile), originalBytes);

  const merged = runCli([
    'init',
    '--dir',
    dir,
    '--exclude',
    'Back/Legacy',
    '--exclude',
    'front/discord',
  ]);
  assert.equal(merged.status, 0, merged.stderr);
  const updated = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  assert.deepEqual(updated.scan.excludePaths, [
    'Front/Discord',
    'Back/Legacy',
  ]);
  assert.equal(updated.tokenBudget.runSummaryChars, 1234);
  assert.equal(updated.test.command, 'echo custom-tested');
  assert.equal(updated.customKey, 'keep-me');
});
