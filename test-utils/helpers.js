import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const CLI_PATH = fileURLToPath(new URL('../bin/or4nge.js', import.meta.url));

export function makeTempDir(prefix = 'or4nge-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function cleanupDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

export function writeFile(dir, relPath, content) {
  const file = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

export function runCli(args, { cwd, timeout = 30000, env } = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    env: env ? { ...process.env, ...env } : process.env,
  });
}
