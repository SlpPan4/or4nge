import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { summarizeLog } from '../src/commands/run.js';
import { makeTempDir, cleanupDir, writeFile, runCli } from '../test-utils/helpers.js';

function quotedCommand(scriptPath) {
  return `"${process.execPath}" "${scriptPath}"`;
}

function splitHeaderAndBody(stdout) {
  const marker = '\n---\n';
  const index = stdout.indexOf(marker);
  assert.notEqual(index, -1, `expected header separator in stdout:\n${stdout}`);
  const header = stdout.slice(0, index);
  let body = stdout.slice(index + marker.length);
  if (body.endsWith('\n')) body = body.slice(0, -1);
  return { header, body };
}

test('summarizeLog keeps errors first, excludes benign lines, and hard-caps output', () => {
  const log = [
    'Starting suite',
    'Tests: 5 passed, 0 failed',
    'Build succeeded',
    'Tests: 5 passed, 0 failed',
    'foo error 0 errors',
    'Error: real problem',
    'AssertionError: boom',
  ].join('\n');

  const body = summarizeLog(log, 1, { maxChars: 4000 });
  assert.ok(body.startsWith('--- errors / failures ---\n'));
  const errorsSection = body.slice(0, body.indexOf('--- summary ---'));
  assert.match(errorsSection, /Error: real problem/);
  assert.match(errorsSection, /AssertionError: boom/);
  assert.doesNotMatch(errorsSection, /0 failed/);
  assert.doesNotMatch(errorsSection, /0 errors/);
  assert.match(body, /--- summary ---/);
  assert.match(body, /Tests: 5 passed, 0 failed/);
  assert.match(body, /--- tail \(last 20 lines\) ---/);

  const tiny = summarizeLog(log, 1, { maxChars: 120 });
  assert.ok(tiny.length <= 120, `expected <= 120, got ${tiny.length}`);
  assert.match(tiny, /summary truncated to budget/);
});

test('run failing command returns non-zero, saves full log, and prints compact summary', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const script = writeFile(
    dir,
    'fail.mjs',
    "console.error('FAIL test A\\nAssertionError: expected 1 to be 2');\nprocess.exitCode = 1;\n",
  );

  const result = runCli(['run', '--dir', dir, '--', quotedCommand(script)]);
  assert.equal(result.status, 1, result.stderr);

  const logPath = path.join(dir, '.or4nge', 'cache', 'logs', 'last-run.log');
  assert.ok(fs.existsSync(logPath));
  const fullLog = fs.readFileSync(logPath, 'utf8');
  assert.match(fullLog, /FAIL test A/);
  assert.match(fullLog, /AssertionError: expected 1 to be 2/);

  const { header, body } = splitHeaderAndBody(result.stdout);
  assert.match(header, /^Command: /m);
  assert.match(header, /^Exit code: 1 \(/m);
  assert.ok(header.includes(`Full log: ${logPath}`), 'Full log header should contain absolute path');
  assert.match(header, /est\. tokens\)/);
  assert.match(body, /AssertionError: expected 1 to be 2/);
  assert.match(body, /FAIL test A/);
  assert.ok(body.length <= 4000, `summary body too long: ${body.length}`);
  assert.ok(body.length < 1000, `summary should be compact, got ${body.length}`);
});

test('run caps huge noisy output at maxChars while full log keeps every line', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const script = writeFile(
    dir,
    'noisy.mjs',
    [
      "const noise = 'ok noise line\\n';",
      "for (let i = 0; i < 10000; i += 1) process.stdout.write(noise);",
      "for (let i = 0; i < 50; i += 1) {",
      "  process.stdout.write('Error something went wrong on line ' + i + ' ' + 'x'.repeat(50) + '\\n');",
      '}',
      'process.exitCode = 1;',
      '',
    ].join('\n'),
  );

  const command = quotedCommand(script);
  const logPath = path.join(dir, '.or4nge', 'cache', 'logs', 'last-run.log');

  const small = runCli(['run', '--dir', dir, '--max-chars', '800', '--', command]);
  assert.equal(small.status, 1, small.stderr);
  const smallParsed = splitHeaderAndBody(small.stdout);
  assert.ok(smallParsed.body.length <= 800, `body ${smallParsed.body.length} > 800`);
  assert.match(smallParsed.body, /Error something went wrong/);

  const fullLog = fs.readFileSync(logPath, 'utf8');
  const lineCount = fullLog.split('\n').length - 1;
  assert.ok(lineCount >= 10050, `expected at least 10050 log lines, got ${lineCount}`);
  assert.ok(fullLog.includes('Error something went wrong on line 49'));
  assert.ok(fullLog.startsWith('ok noise line\n'));

  const normal = runCli(['run', '--dir', dir, '--', command]);
  assert.equal(normal.status, 1, normal.stderr);
  const normalParsed = splitHeaderAndBody(normal.stdout);
  assert.ok(normalParsed.body.length <= 4000, `body ${normalParsed.body.length} > 4000`);
  assert.match(normalParsed.body, /Error something went wrong/);
  assert.match(normalParsed.body, /\(\d+ more error lines omitted\)/);

  const rawLog = fs.readFileSync(logPath, 'utf8');
  assert.ok(rawLog.split('\n').length - 1 >= 10050);
});

test('run passing command exits 0 and mentions passed summary', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const script = writeFile(dir, 'pass.mjs', "console.log('Tests: 12 passed');\n");
  const result = runCli(['run', '--dir', dir, '--', quotedCommand(script)]);
  assert.equal(result.status, 0, result.stderr);

  const { header, body } = splitHeaderAndBody(result.stdout);
  assert.match(header, /Exit code: 0/);
  assert.match(body, /--- summary ---/);
  assert.match(body, /Tests: 12 passed/);
  assert.doesNotMatch(body, /--- tail/);
});

test('ANSI colors are stripped from the saved log and summary', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const script = writeFile(
    dir,
    'color.mjs',
    [
      "console.log('\\u001b[31mFAIL colored test\\u001b[0m');",
      "console.log('\\u001b[32mTests: 3 passed\\u001b[0m');",
      '',
    ].join('\n'),
  );

  const result = runCli(['run', '--dir', dir, '--', quotedCommand(script)]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes('\u001b'), 'stdout must not contain ANSI escapes');
  assert.ok(!result.stderr.includes('\u001b'), 'stderr must not contain ANSI escapes');

  const logPath = path.join(dir, '.or4nge', 'cache', 'logs', 'last-run.log');
  const log = fs.readFileSync(logPath, 'utf8');
  assert.ok(!log.includes('\u001b'), 'log must not contain ANSI escapes');
  assert.match(log, /FAIL colored test/);
  assert.match(log, /Tests: 3 passed/);

  const { body } = splitHeaderAndBody(result.stdout);
  assert.match(body, /FAIL colored test/);
  assert.match(body, /Tests: 3 passed/);
});

test('test command substitutes {filter} from filterCommandTemplate', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const script = writeFile(
    dir,
    'args.mjs',
    "console.log('Tests: 1 passed args=' + process.argv.slice(2).join(','));\n",
  );

  const base = quotedCommand(script);
  const config = {
    version: 1,
    tokenBudget: { runSummaryChars: 4000, readMaxLines: 400 },
    test: {
      command: base,
      filterCommandTemplate: `${base} {filter}`,
    },
  };
  writeFile(dir, '.or4nge.json', `${JSON.stringify(config, null, 2)}\n`);

  const result = runCli(['test', '--dir', dir, '--filter', 'ABC']);
  assert.equal(result.status, 0, result.stderr);
  const { header, body } = splitHeaderAndBody(result.stdout);
  assert.match(header, /^Command: .* ABC$/m);
  assert.doesNotMatch(header, /\{filter\}/);
  assert.match(body, /Tests: 1 passed args=ABC/);

  const noFilter = runCli(['test', '--dir', dir]);
  assert.equal(noFilter.status, 0, noFilter.stderr);
  const noFilterParsed = splitHeaderAndBody(noFilter.stdout);
  assert.match(noFilterParsed.body, /Tests: 1 passed args=$/m);

  const emptyDir = makeTempDir();
  t.after(() => cleanupDir(emptyDir));
  const missing = runCli(['test', '--dir', emptyDir]);
  assert.equal(missing.status, 1);
  assert.match(
    missing.stderr,
    /No test\.command configured\. Run 'or4nge init' or pass a command explicitly\./,
  );
});
