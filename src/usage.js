import fs from 'node:fs';
import path from 'node:path';
import { cacheDir, ensureDir } from './state.js';

export function appendUsage(cwd, entry) {
  if (process.env.OR4NGE_NO_LOG === '1') return;

  try {
    const dir = ensureDir(cacheDir(cwd));
    const record = { ts: new Date().toISOString(), ...entry };
    fs.appendFileSync(path.join(dir, 'usage.jsonl'), `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    // Usage logging must never affect command behavior.
  }
}
