import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeTempDir,
  cleanupDir,
  writeFile,
  runCli,
} from '../test-utils/helpers.js';

function makeSampleProject(dir) {
  writeFile(
    dir,
    'src/app.js',
    [
      'export function snapshotDiff(prev, next) {',
      '  const snapshot = prev.snapshot;',
      "  return snapshot === next ? '' : 'changed';",
      '}',
      '',
      'export function readSnapshot() {',
      "  return 'snapshot diff';",
      '}',
      '',
    ].join('\n'),
  );
}

test('pack --out writes exact normal stdout to an absolute file and prints short confirmation', (t) => {
  const root = makeTempDir();
  t.after(() => cleanupDir(root));
  const project = path.join(root, 'project');
  makeSampleProject(project);

  const normal = runCli([
    'pack',
    'snapshot diff',
    '--dir',
    project,
    '--budget-tokens',
    '500',
  ]);
  assert.equal(normal.status, 0, normal.stderr);

  const outFile = path.join(root, 'nested', 'out', 'pack.txt');
  const written = runCli([
    'pack',
    'snapshot diff',
    '--dir',
    project,
    '--budget-tokens',
    '500',
    '--out',
    outFile,
  ]);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(fs.readFileSync(outFile, 'utf8'), normal.stdout);
  assert.match(
    written.stdout,
    /^Wrote \d+ chars \(~\d+ est\. tokens\) to .+\n$/,
  );
  assert.ok(written.stdout.length < 200);
  const reportedPath = /to (.+?)\s*$/.exec(written.stdout)?.[1];
  assert.equal(path.resolve(reportedPath), path.resolve(outFile));
  assert.ok(fs.existsSync(reportedPath));

  const fileText = fs.readFileSync(outFile, 'utf8');
  assert.ok(Math.ceil(fileText.length / 4) <= 500);
  assert.ok(fileText.length <= 500 * 4);
});

test('map --out writes exact normal stdout to an absolute file and prints short confirmation', (t) => {
  const root = makeTempDir();
  t.after(() => cleanupDir(root));
  const project = path.join(root, 'project');
  makeSampleProject(project);

  const normal = runCli([
    'map',
    '--dir',
    project,
    '--budget-tokens',
    '500',
  ]);
  assert.equal(normal.status, 0, normal.stderr);

  const outFile = path.join(root, 'nested', 'map.txt');
  const written = runCli([
    'map',
    '--dir',
    project,
    '--budget-tokens',
    '500',
    '--out',
    outFile,
  ]);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(fs.readFileSync(outFile, 'utf8'), normal.stdout);
  assert.match(
    written.stdout,
    /^Wrote \d+ chars \(~\d+ est\. tokens\) to .+\n$/,
  );
  assert.ok(written.stdout.length < 200);
  const reportedPath = /to (.+?)\s*$/.exec(written.stdout)?.[1];
  assert.equal(path.resolve(reportedPath), path.resolve(outFile));
  assert.ok(fs.existsSync(reportedPath));
});

test('relative --out resolves against process cwd, not -C target repo', (t) => {
  const root = makeTempDir();
  t.after(() => cleanupDir(root));
  const project = path.join(root, 'project');
  const shellCwd = path.join(root, 'shell');
  fs.mkdirSync(shellCwd, { recursive: true });
  makeSampleProject(project);

  const normal = runCli(
    ['pack', 'snapshot diff', '-C', project, '--budget-tokens', '500'],
    { cwd: shellCwd },
  );
  assert.equal(normal.status, 0, normal.stderr);

  const written = runCli(
    [
      'pack',
      'snapshot diff',
      '-C',
      project,
      '--budget-tokens',
      '500',
      '--out',
      'relative-out.md',
    ],
    { cwd: shellCwd },
  );
  assert.equal(written.status, 0, written.stderr);
  const expectedFile = path.join(shellCwd, 'relative-out.md');
  assert.ok(fs.existsSync(expectedFile));
  assert.equal(fs.readFileSync(expectedFile, 'utf8'), normal.stdout);
  assert.equal(fs.existsSync(path.join(project, 'relative-out.md')), false);
});

test('unwritable --out path fails cleanly with exit code 1 for pack and map', (t) => {
  const root = makeTempDir();
  t.after(() => cleanupDir(root));
  const project = path.join(root, 'project');
  makeSampleProject(project);
  const blocker = writeFile(root, 'blocker.txt', 'not a directory\n');
  const badOut = path.join(blocker, 'sub', 'out.txt');

  const packResult = runCli([
    'pack',
    'snapshot diff',
    '--dir',
    project,
    '--out',
    badOut,
  ]);
  assert.equal(packResult.status, 1);
  assert.equal(packResult.stdout, '');
  assert.match(packResult.stderr, /failed to write --out file/);
  assert.doesNotMatch(packResult.stderr, /\n\s+at /);

  const mapResult = runCli([
    'map',
    '--dir',
    project,
    '--out',
    badOut,
  ]);
  assert.equal(mapResult.status, 1);
  assert.equal(mapResult.stdout, '');
  assert.match(mapResult.stderr, /failed to write --out file/);
  assert.doesNotMatch(mapResult.stderr, /\n\s+at /);
});

test('pack --out still exits 0 on no-match output and writes the normal text', (t) => {
  const root = makeTempDir();
  t.after(() => cleanupDir(root));
  const project = path.join(root, 'project');
  makeSampleProject(project);

  const normal = runCli([
    'pack',
    'zzzznotfoundterm',
    '--dir',
    project,
    '--budget-tokens',
    '500',
  ]);
  assert.equal(normal.status, 0, normal.stderr);

  const outFile = path.join(root, 'no-match.txt');
  const written = runCli([
    'pack',
    'zzzznotfoundterm',
    '--dir',
    project,
    '--budget-tokens',
    '500',
    '--out',
    outFile,
  ]);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(fs.readFileSync(outFile, 'utf8'), normal.stdout);
  assert.match(written.stdout, /^Wrote \d+ chars \(/);
});
