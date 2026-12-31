import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCommand } from '../src/commands/run.js';
import { readCommand } from '../src/commands/read.js';
import { makeTempDir, cleanupDir, writeFile, runCli } from '../test-utils/helpers.js';

function usagePath(dir) {
  return path.join(dir, '.or4nge', 'cache', 'usage.jsonl');
}

function readUsage(dir) {
  return fs
    .readFileSync(usagePath(dir), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

function captureRun(dir, command) {
  let stdout = '';
  const exitCode = runCommand({
    cwd: dir,
    command,
    out: (text) => {
      stdout += text;
    },
  });
  return { exitCode, stdout };
}

function captureRead(dir, fileArg, options = {}) {
  let stdout = '';
  const exitCode = readCommand({
    cwd: dir,
    fileArg,
    ...options,
    out: (text) => {
      stdout += text;
    },
  });
  return { exitCode, stdout };
}

function assertUsageFields(entry, command, stdout) {
  assert.equal(entry.command, command);
  assert.ok(Number.isInteger(entry.submittedChars) && entry.submittedChars > 0);
  assert.equal(entry.servedChars, stdout.length);
  assert.ok(Number.isInteger(entry.servedChars) && entry.servedChars > 0);
  assert.equal(entry.exitCode, 0);
  assert.ok(Number.isFinite(Date.parse(entry.ts)));
}

test('run and test append usage JSONL; OR4NGE_NO_LOG preserves exact run stdout', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  const script = writeFile(dir, 'pass.mjs', "console.log('Tests: 3 passed');\n");
  const command = `"${process.execPath}" "${script}"`;
  const previousNoLog = process.env.OR4NGE_NO_LOG;
  const originalNow = Date.now;
  t.after(() => {
    if (previousNoLog === undefined) delete process.env.OR4NGE_NO_LOG;
    else process.env.OR4NGE_NO_LOG = previousNoLog;
    Date.now = originalNow;
  });
  Date.now = () => 1700000000000;
  delete process.env.OR4NGE_NO_LOG;

  const logged = captureRun(dir, command);
  assert.equal(logged.exitCode, 0);
  const runEntry = readUsage(dir)[0];
  assertUsageFields(runEntry, 'run', logged.stdout);
  const fullLog = fs.readFileSync(
    path.join(dir, '.or4nge', 'cache', 'logs', 'last-run.log'),
    'utf8',
  );
  assert.equal(runEntry.submittedChars, fullLog.length);

  fs.rmSync(usagePath(dir));
  process.env.OR4NGE_NO_LOG = '1';
  const unlogged = captureRun(dir, command);
  assert.equal(unlogged.exitCode, 0);
  assert.equal(unlogged.stdout, logged.stdout);
  assert.equal(fs.existsSync(usagePath(dir)), false);

  delete process.env.OR4NGE_NO_LOG;
  writeFile(dir, '.or4nge.json', `${JSON.stringify({ test: { command } })}\n`);
  const tested = runCli(['test', '--dir', dir]);
  assert.equal(tested.status, 0, tested.stderr);
  const entries = readUsage(dir);
  assert.equal(entries.length, 1);
  assertUsageFields(entries[0], 'test', tested.stdout);
});

test('read logs full, unchanged, diff, and range modes with exact served characters', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  writeFile(dir, 'sample.txt', 'alpha\nbeta\n');
  const previousNoLog = process.env.OR4NGE_NO_LOG;
  t.after(() => {
    if (previousNoLog === undefined) delete process.env.OR4NGE_NO_LOG;
    else process.env.OR4NGE_NO_LOG = previousNoLog;
  });
  delete process.env.OR4NGE_NO_LOG;

  const outputs = [
    captureRead(dir, 'sample.txt'),
    captureRead(dir, 'sample.txt'),
  ];
  fs.writeFileSync(path.join(dir, 'sample.txt'), 'alpha\nchanged\n', 'utf8');
  outputs.push(captureRead(dir, 'sample.txt'));
  outputs.push(captureRead(dir, 'sample.txt', { lines: '1-1' }));

  assert.deepEqual(outputs.map((result) => result.exitCode), [0, 0, 0, 0]);
  const entries = readUsage(dir);
  assert.deepEqual(entries.map((entry) => entry.mode), ['full', 'unchanged', 'diff', 'range']);
  entries.forEach((entry, index) => assertUsageFields(entry, 'read', outputs[index].stdout));
});

test('OR4NGE_NO_LOG produces no read log and identical stdout', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  writeFile(dir, 'sample.txt', 'alpha\nbeta\n');
  const previousNoLog = process.env.OR4NGE_NO_LOG;
  t.after(() => {
    if (previousNoLog === undefined) delete process.env.OR4NGE_NO_LOG;
    else process.env.OR4NGE_NO_LOG = previousNoLog;
  });
  delete process.env.OR4NGE_NO_LOG;

  const logged = captureRead(dir, 'sample.txt');
  assert.equal(logged.exitCode, 0);
  fs.rmSync(path.join(dir, '.or4nge'), { recursive: true, force: true });
  process.env.OR4NGE_NO_LOG = '1';
  const unlogged = captureRead(dir, 'sample.txt');
  assert.equal(unlogged.exitCode, 0);
  assert.equal(unlogged.stdout, logged.stdout);
  assert.equal(fs.existsSync(usagePath(dir)), false);
});

test('an unwritable usage path does not break run or read', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));
  const script = writeFile(dir, 'pass.mjs', "console.log('ok');\n");
  writeFile(dir, 'sample.txt', 'alpha\nbeta\n');
  fs.mkdirSync(usagePath(dir), { recursive: true });

  const run = runCli(['run', '--dir', dir, '--', `"${process.execPath}" "${script}"`]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Exit code: 0/);
  assert.equal(run.stderr, '');

  const read = runCli(['read', '--dir', dir, 'sample.txt']);
  assert.equal(read.status, 0, read.stderr);
  assert.match(read.stdout, /alpha/);
  assert.equal(read.stderr, '');
});
