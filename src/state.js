import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function or4ngeDir(cwd) {
  return path.join(cwd, '.or4nge');
}

export function cacheDir(cwd) {
  return path.join(or4ngeDir(cwd), 'cache');
}

export function logsDir(cwd) {
  return path.join(cacheDir(cwd), 'logs');
}

export function snapshotsDir(cwd) {
  return path.join(cacheDir(cwd), 'snapshots');
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function ensureLogsDir(cwd) {
  return ensureDir(logsDir(cwd));
}

export function ensureSnapshotsDir(cwd) {
  return ensureDir(snapshotsDir(cwd));
}

export function lastRunLogPath(cwd) {
  return path.join(logsDir(cwd), 'last-run.log');
}

export function snapshotPath(cwd, absFilePath) {
  const key = crypto
    .createHash('sha256')
    .update(path.resolve(absFilePath))
    .digest('hex');
  return path.join(snapshotsDir(cwd), `${key}.json`);
}

/**
 * Creates <cwd>/.or4nge/.gitignore so that all cache/state files inside
 * .or4nge/ are ignored without modifying the project's root .gitignore.
 * @param {string} cwd
 * @returns {string} path to the .or4nge/.gitignore file
 */
export function ensureOr4ngeGitignore(cwd) {
  const dir = ensureDir(or4ngeDir(cwd));
  const ignorePath = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignorePath)) {
    fs.writeFileSync(ignorePath, '*\n!.gitignore\n', 'utf8');
  }
  return ignorePath;
}
