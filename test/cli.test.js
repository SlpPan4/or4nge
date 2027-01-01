import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTempDir, cleanupDir, writeFile, runCli } from '../test-utils/helpers.js';

test('help and version output work', () => {
  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  for (const text of ['init', 'run', 'test', 'read', '-C', '--dir', 'Examples:']) {
    assert.ok(help.stdout.includes(text), `help should mention ${text}`);
  }

  const noArgs = runCli([]);
  assert.equal(noArgs.status, 0);
  assert.match(noArgs.stdout, /Usage:/);

  const version = runCli(['--version']);
  assert.equal(version.status, 0);
  assert.equal(version.stdout.trim(), '0.3.0');
});

test('global -C / --dir works anywhere in argv and unknown commands fail cleanly', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  writeFile(dir, 'note.txt', 'hello\n');

  const before = runCli(['--dir', dir, 'read', 'note.txt']);
  assert.equal(before.status, 0, before.stderr);
  assert.match(before.stdout, /hello/);

  const dir2 = makeTempDir();
  t.after(() => cleanupDir(dir2));
  writeFile(dir2, 'other.txt', 'world\n');
  const after = runCli(['read', 'other.txt', '-C', dir2]);
  assert.equal(after.status, 0, after.stderr);
  assert.match(after.stdout, /world/);

  const bad = runCli(['nope']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Unknown command: nope/);
});

test('run -- with separate tokens executes a quoted command with spaces in node path', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const result = runCli([
    'run',
    '--dir',
    dir,
    '--',
    process.execPath,
    '-e',
    "console.log('hello from smoke')",
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Exit code: 0/);
  assert.match(result.stdout, /hello from smoke/);
});
