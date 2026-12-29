import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempDir, cleanupDir, writeFile, runCli } from '../test-utils/helpers.js';

function sampleLines(count) {
  return Array.from({ length: count }, (_, i) => `code-line-${i + 1}`).join('\n') + '\n';
}

test('read serves full content, then UNCHANGED, then diff, then UNCHANGED again', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const file = path.join(dir, 'sample.txt');
  const original = [
    'alpha-1',
    'line2 original',
    'alpha-3',
    'alpha-4',
    'line5 original',
    'alpha-6',
    'alpha-7',
    'alpha-8',
    'alpha-9',
    'alpha-10',
    '',
  ].join('\n');
  fs.writeFileSync(file, original, 'utf8');

  const first = runCli(['read', '--dir', dir, 'sample.txt']);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^File: sample\.txt \(10 lines\)/);
  assert.match(first.stdout, /line2 original/);
  assert.match(first.stdout, /line5 original/);

  const snapshotDir = path.join(dir, '.ctxpack', 'cache', 'snapshots');
  const snapshots = fs.readdirSync(snapshotDir);
  assert.equal(snapshots.length, 1);
  const snapshot = JSON.parse(fs.readFileSync(path.join(snapshotDir, snapshots[0]), 'utf8'));
  assert.equal(snapshot.path, path.resolve(file));
  assert.equal(typeof snapshot.sha256, 'string');
  assert.equal(snapshot.sha256.length, 64);
  assert.equal(snapshot.content, original);

  const second = runCli(['read', '--dir', dir, 'sample.txt']);
  assert.equal(second.status, 0, second.stderr);
  const secondTrimmed = second.stdout.trimEnd();
  assert.equal(secondTrimmed.split('\n').length, 1, 'UNCHANGED should be exactly one line');
  assert.ok(secondTrimmed.startsWith('UNCHANGED: sample.txt ('), secondTrimmed);
  assert.ok(secondTrimmed.includes('10 lines'));
  assert.ok(secondTrimmed.includes('sha256 '));
  assert.ok(secondTrimmed.endsWith('already served'));
  assert.ok(secondTrimmed.length < 200, `UNCHANGED line too long: ${secondTrimmed.length}`);
  assert.ok(!second.stdout.includes('line2 original'));
  assert.ok(!second.stdout.includes('alpha-1'));

  const edited = original
    .replace('line2 original', 'line2 changed')
    .replace('line5 original', 'line5 changed');
  fs.writeFileSync(file, edited, 'utf8');

  const third = runCli(['read', '--dir', dir, 'sample.txt']);
  assert.equal(third.status, 0, third.stderr);
  assert.match(third.stdout, /^MODIFIED since last read: sample\.txt \(~\d+ est\. diff tokens vs ~\d+ full\)/);
  assert.match(third.stdout, /^-line2 original$/m);
  assert.match(third.stdout, /^\+line2 changed$/m);
  assert.match(third.stdout, /^-line5 original$/m);
  assert.match(third.stdout, /^\+line5 changed$/m);

  const fourth = runCli(['read', '--dir', dir, 'sample.txt']);
  assert.equal(fourth.status, 0, fourth.stderr);
  assert.match(fourth.stdout.trimEnd(), /^UNCHANGED: sample\.txt /);
  assert.ok(fourth.stdout.length < 200);
  assert.ok(!fourth.stdout.includes('code-line'));

  const updatedSnapshot = JSON.parse(fs.readFileSync(path.join(snapshotDir, snapshots[0]), 'utf8'));
  assert.equal(updatedSnapshot.content, edited);
  assert.notEqual(updatedSnapshot.sha256, snapshot.sha256);
});

test('read --lines serves only the requested slice and works repeatedly', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const file = writeFile(dir, 'slice.txt', sampleLines(10));

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = runCli(['read', '--dir', dir, 'slice.txt', '--lines', '2-4']);
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.trimEnd().split('\n');
    assert.equal(lines[0], 'File: slice.txt lines 2-4 of 10');
    assert.equal(lines.length, 4, 'header + exactly 3 code lines');
    assert.deepEqual(lines.slice(1), ['code-line-2', 'code-line-3', 'code-line-4']);
  }

  const clamped = runCli(['read', '--dir', dir, 'slice.txt', '--lines', '9-50']);
  assert.equal(clamped.status, 0, clamped.stderr);
  const clampedLines = clamped.stdout.trimEnd().split('\n');
  assert.equal(clampedLines[0], 'File: slice.txt lines 9-10 of 10');
  assert.deepEqual(clampedLines.slice(1), ['code-line-9', 'code-line-10']);

  const outOfRange = runCli(['read', '--dir', dir, 'slice.txt', '--lines', '11-12']);
  assert.equal(outOfRange.status, 1);
  assert.match(outOfRange.stderr, /starts at 11/);

  const invalidA = runCli(['read', '--dir', dir, 'slice.txt', '--lines', '0-2']);
  assert.equal(invalidA.status, 1);

  const invalidB = runCli(['read', '--dir', dir, 'slice.txt', '--lines', '5-3']);
  assert.equal(invalidB.status, 1);

  void file;
});

test('read rejects binary files, large files, missing files and directories gracefully', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const binary = path.join(dir, 'binary.bin');
  fs.writeFileSync(binary, Buffer.from([0x61, 0x62, 0x00, 0x63, 0x64]));
  const binaryResult = runCli(['read', '--dir', dir, 'binary.bin']);
  assert.equal(binaryResult.status, 1);
  assert.match(binaryResult.stderr, /Binary or large file — not reading into context/);

  const large = path.join(dir, 'large.txt');
  fs.writeFileSync(large, Buffer.alloc(5 * 1024 * 1024 + 10, 0x61));
  const largeResult = runCli(['read', '--dir', dir, 'large.txt']);
  assert.equal(largeResult.status, 1);
  assert.match(largeResult.stderr, /Binary or large file — not reading into context/);

  const missing = runCli(['read', '--dir', dir, 'nope.txt']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /not found/i);

  fs.mkdirSync(path.join(dir, 'subdir'));
  const directory = runCli(['read', '--dir', dir, 'subdir']);
  assert.equal(directory.status, 1);
  assert.match(directory.stderr, /directory/i);
});

test('read normalizes CRLF so line-ending-only changes are UNCHANGED', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const file = path.join(dir, 'crlf.txt');
  fs.writeFileSync(file, 'one\r\ntwo\r\nthree\r\n', 'utf8');

  const first = runCli(['read', '--dir', dir, 'crlf.txt']);
  assert.equal(first.status, 0, first.stderr);
  assert.ok(!first.stdout.includes('\r'));
  assert.match(first.stdout, /^one$/m);
  assert.match(first.stdout, /^two$/m);

  fs.writeFileSync(file, 'one\r\ntwo\r\nthree\r\n', 'utf8');
  const second = runCli(['read', '--dir', dir, 'crlf.txt']);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout.trimEnd(), /^UNCHANGED: crlf\.txt \(3 lines, sha256 /);
});

test('read respects max-lines for first serve, --full forces full content', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  writeFile(dir, 'big.txt', sampleLines(450));

  const first = runCli(['read', '--dir', dir, 'big.txt']);
  assert.equal(first.status, 0, first.stderr);
  const firstLines = first.stdout.trimEnd().split('\n');
  assert.equal(firstLines[0], 'File: big.txt (showing first 400 of 450 lines; use --lines A-B or --full)');
  assert.equal(firstLines.length, 401);
  assert.equal(firstLines[400], 'code-line-400');

  writeFile(dir, 'big2.txt', sampleLines(450));
  const capped = runCli(['read', '--dir', dir, 'big2.txt', '--max-lines', '5']);
  assert.equal(capped.status, 0, capped.stderr);
  const cappedLines = capped.stdout.trimEnd().split('\n');
  assert.equal(cappedLines[0], 'File: big2.txt (showing first 5 of 450 lines; use --lines A-B or --full)');
  assert.equal(cappedLines.length, 6);

  const unchanged = runCli(['read', '--dir', dir, 'big.txt']);
  assert.equal(unchanged.status, 0, unchanged.stderr);
  assert.match(unchanged.stdout.trimEnd(), /^UNCHANGED: big\.txt /);

  const full = runCli(['read', '--dir', dir, 'big.txt', '--full']);
  assert.equal(full.status, 0, full.stderr);
  const fullLines = full.stdout.trimEnd().split('\n');
  assert.equal(fullLines[0], 'File: big.txt (450 lines)');
  assert.equal(fullLines.length, 451);
  assert.equal(fullLines[450], 'code-line-450');
});
