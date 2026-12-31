import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  AGENTS_BLOCK,
  AGENTS_START_MARKER,
  AGENTS_END_MARKER,
  getAgentsMarkerState,
  upsertAgentsBlock,
  removeAgentsBlock,
} from '../src/agents.js';
import { makeTempDir, cleanupDir, writeFile, runCli } from '../test-utils/helpers.js';

const EXPECTED_BLOCK = [
  '<!-- or4nge:start -->',
  '## Token-saving commands (or4nge)',
  '`or4nge` is available in this project. Run these from the project root (or pass `-C <project-root>`):',
  '- Before broad code exploration for a task, try `or4nge pack "<short task or keywords>" --budget-tokens 12000`. It returns ranked code slices with `path lines A-B` headers plus related test locations. Open specific ranges around those slices only if you need more context. For a compact project layout overview use `or4nge map`.',
  '- For tests and builds, use `or4nge test [--filter "<filter>"]` or `or4nge run "<command>"` instead of bare test/build commands. They print a compact summary and write the full log to `.or4nge/cache/logs/last-run.log` (read specific line ranges of that file only if the summary is insufficient).',
  '- To re-read a file after editing it or to check current state, use `or4nge read <file>`: unchanged files return only a short `UNCHANGED` line; edited files return only a unified diff. For large files (>300 lines), read targeted ranges with `or4nge read <file> --lines A-B`.',
  '- If a task targets only specific parts of a monorepo, pass --in <dir> (or --exclude <dir>) to pack/map to avoid unrelated code.',
  '- Do not modify `.or4nge.json` or files inside `.or4nge/` unless explicitly asked.',
  '<!-- or4nge:end -->',
].join('\n');

function quotedCommand(scriptPath) {
  return `"${process.execPath}" "${scriptPath}"`;
}

test('AGENTS block text is exact and marker detection classifies states', () => {
  assert.equal(AGENTS_BLOCK, EXPECTED_BLOCK);
  assert.equal(getAgentsMarkerState('').state, 'none');
  assert.equal(getAgentsMarkerState('# rules\n').state, 'none');
  assert.equal(getAgentsMarkerState(AGENTS_BLOCK).state, 'valid');
  assert.equal(getAgentsMarkerState('<!-- or4nge:start -->\nno end\n').state, 'corrupt');
  assert.equal(getAgentsMarkerState('no start\n<!-- or4nge:end -->\n').state, 'corrupt');
  assert.equal(
    getAgentsMarkerState('<!-- or4nge:end -->\ntext\n<!-- or4nge:start -->\n').state,
    'corrupt',
  );
});

test('init creates exact AGENTS.md block and is byte-for-byte idempotent', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const first = runCli(['init', '--dir', dir]);
  assert.equal(first.status, 0, first.stderr);
  const agentsPath = path.join(dir, 'AGENTS.md');
  const firstContent = fs.readFileSync(agentsPath, 'utf8');
  assert.equal(firstContent, `${EXPECTED_BLOCK}\n`);
  assert.equal(upsertAgentsBlock(''), `${EXPECTED_BLOCK}\n`);
  assert.equal(upsertAgentsBlock('   \n\n'), `${EXPECTED_BLOCK}\n`);

  const second = runCli(['init', '--dir', dir]);
  assert.equal(second.status, 0, second.stderr);
  const secondContent = fs.readFileSync(agentsPath, 'utf8');
  assert.equal(secondContent, firstContent);
});

test('init appends block to existing AGENTS.md with one blank line and preserves text', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  writeFile(dir, 'AGENTS.md', '# My project rules\n\nKeep this.');
  const first = runCli(['init', '--dir', dir]);
  assert.equal(first.status, 0, first.stderr);
  const agentsPath = path.join(dir, 'AGENTS.md');
  const content = fs.readFileSync(agentsPath, 'utf8');
  assert.equal(content, `# My project rules\n\nKeep this.\n\n${EXPECTED_BLOCK}\n`);
  assert.match(content, /Keep this\.\n\n<!-- or4nge:start -->/);
  assert.ok(content.endsWith(`${AGENTS_END_MARKER}\n`));
  assert.ok(!content.endsWith('\n\n'));

  const second = runCli(['init', '--dir', dir]);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.readFileSync(agentsPath, 'utf8'), content);
});

test('init overwrites edits inside markers while preserving custom surrounding text', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const before = '# Custom top\n\nSome rules.\n';
  const after = '## Custom bottom\nLeave me alone.\n';
  const hacked = `${before}\n${AGENTS_START_MARKER}\nHACKED\n${AGENTS_END_MARKER}\n\n${after}`;
  writeFile(dir, 'AGENTS.md', hacked);

  const result = runCli(['init', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  const content = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
  assert.equal(content, `${before}\n${EXPECTED_BLOCK}\n\n${after}`);
  assert.ok(!content.includes('HACKED'));
  assert.ok(content.startsWith(before));
  assert.ok(content.endsWith(after));

  const second = runCli(['init', '--dir', dir]);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), content);
});

test('init preserves CRLF line endings when updating AGENTS.md', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  writeFile(dir, 'AGENTS.md', '# Rules\r\n\r\nLine 1\r\n');
  const result = runCli(['init', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  const agentsPath = path.join(dir, 'AGENTS.md');
  const content = fs.readFileSync(agentsPath, 'utf8');

  assert.ok(content.startsWith('# Rules\r\n\r\nLine 1\r\n\r\n'));
  assert.ok(content.includes(`${AGENTS_START_MARKER}\r\n## Token-saving commands (or4nge)\r\n`));
  assert.ok(content.endsWith(`${AGENTS_END_MARKER}\r\n`));
  assert.ok(!content.replace(/\r\n/g, '').includes('\n'), 'no bare LF should be introduced');
  assert.ok(!content.replace(/\r\n/g, '').includes('\r'), 'no bare CR should be introduced');

  const second = runCli(['init', '--dir', dir]);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.readFileSync(agentsPath, 'utf8'), content);
});

test('init --remove removes only the block, cleans gaps, and does not create config/cache', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const withBlock = `# Rules\n\n${EXPECTED_BLOCK}\n\nKeep this.\n`;
  writeFile(dir, 'AGENTS.md', withBlock);

  const first = runCli(['init', '--remove', '--dir', dir]);
  assert.equal(first.status, 0, first.stderr);
  const agentsPath = path.join(dir, 'AGENTS.md');
  const afterRemove = fs.readFileSync(agentsPath, 'utf8');
  assert.equal(afterRemove, '# Rules\n\nKeep this.\n');
  assert.ok(!afterRemove.includes(AGENTS_START_MARKER));
  assert.ok(!afterRemove.includes(AGENTS_END_MARKER));
  assert.equal(fs.existsSync(path.join(dir, '.or4nge.json')), false);
  assert.equal(fs.existsSync(path.join(dir, '.or4nge')), false);
  assert.match(first.stdout, /Removed the managed or4nge rules block/);
  assert.match(first.stdout, /Config \(\.or4nge\.json\) and cache \(\.or4nge\/\) were kept untouched/);

  const second = runCli(['init', '--remove', '--dir', dir]);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.readFileSync(agentsPath, 'utf8'), afterRemove);
  assert.match(second.stdout, /nothing removed/i);

  const forcedRemove = runCli(['init', '--remove', '--force', '--dir', dir]);
  assert.equal(forcedRemove.status, 0, forcedRemove.stderr);
  assert.equal(fs.readFileSync(agentsPath, 'utf8'), afterRemove);
  assert.equal(fs.existsSync(path.join(dir, '.or4nge.json')), false);
  assert.equal(fs.existsSync(path.join(dir, '.or4nge')), false);
});

test('removeAgentsBlock handles leading/trailing blocks without blank-line leftovers', () => {
  assert.equal(removeAgentsBlock(`${EXPECTED_BLOCK}\n`), '');
  assert.equal(removeAgentsBlock(`${EXPECTED_BLOCK}\n\nAfter\n`), 'After\n');
  assert.equal(removeAgentsBlock(`Before\n\n${EXPECTED_BLOCK}\n`), 'Before\n');
  assert.equal(
    removeAgentsBlock(`Before\n\n${EXPECTED_BLOCK}\n\nAfter\n`),
    'Before\n\nAfter\n',
  );
  assert.equal(
    removeAgentsBlock(`Before\n${EXPECTED_BLOCK}\nAfter\n`),
    'Before\nAfter\n',
  );
  assert.equal(removeAgentsBlock('no markers here\n'), 'no markers here\n');
});

test('corrupted markers leave AGENTS.md untouched with a warning and exit code 0', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const agentsPath = path.join(dir, 'AGENTS.md');
  const corruptContent = 'Keep this user text\n<!-- or4nge:start -->\nStill user text\n';
  fs.writeFileSync(agentsPath, corruptContent, 'utf8');

  const result = runCli(['init', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    `${result.stdout}\n${result.stderr}`,
    /AGENTS\.md contains incomplete or4nge markers; left AGENTS\.md untouched/,
  );
  assert.equal(fs.readFileSync(agentsPath, 'utf8'), corruptContent);

  const removeResult = runCli(['init', '--remove', '--dir', dir]);
  assert.equal(removeResult.status, 0, removeResult.stderr);
  assert.match(
    `${removeResult.stdout}\n${removeResult.stderr}`,
    /AGENTS\.md contains incomplete or4nge markers; left AGENTS\.md untouched/,
  );
  assert.equal(fs.readFileSync(agentsPath, 'utf8'), corruptContent);
});

test('full project flow uses .or4nge paths for config, logs, snapshots and AGENTS.md', (t) => {
  const dir = makeTempDir();
  t.after(() => cleanupDir(dir));

  const script = writeFile(dir, 'pass.mjs', "console.log('Tests: 7 passed');\n");
  writeFile(dir, 'sample.txt', 'alpha\nbeta\ngamma\n');

  const init = runCli(['init', '--dir', dir]);
  assert.equal(init.status, 0, init.stderr);

  assert.equal(fs.existsSync(path.join(dir, '.or4nge.json')), true);
  assert.equal(fs.readFileSync(path.join(dir, '.or4nge', '.gitignore'), 'utf8'), '*\n!.gitignore\n');
  assert.equal(fs.existsSync(path.join(dir, '.or4nge', '.gitignore')), true);
  assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), true);
  assert.match(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /<!-- or4nge:start -->/);
  const config = JSON.parse(fs.readFileSync(path.join(dir, '.or4nge.json'), 'utf8'));
  assert.equal(config.version, 1);

  const run = runCli(['run', '--dir', dir, '--', quotedCommand(script)]);
  assert.equal(run.status, 0, run.stderr);
  const logPath = path.join(dir, '.or4nge', 'cache', 'logs', 'last-run.log');
  assert.equal(fs.existsSync(logPath), true);
  assert.match(fs.readFileSync(logPath, 'utf8'), /Tests: 7 passed/);

  const read = runCli(['read', '--dir', dir, 'sample.txt']);
  assert.equal(read.status, 0, read.stderr);
  const snapshotDir = path.join(dir, '.or4nge', 'cache', 'snapshots');
  assert.equal(fs.existsSync(snapshotDir), true);
  assert.equal(fs.readdirSync(snapshotDir).length, 1);
});
