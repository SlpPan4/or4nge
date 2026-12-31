import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { loadConfig } from '../config.js';
import {
  cacheDir,
  ensureDir,
  ensureSnapshotsDir,
  snapshotPath,
} from '../state.js';
import { estimateTokens, stripAnsi } from '../tokens.js';
import { appendUsage } from '../usage.js';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const BINARY_PROBE_BYTES = 8 * 1024;
const MAX_DIFF_CHARS = 30000;
const BINARY_OR_LARGE_MESSAGE = 'Binary or large file — not reading into context';

const defaultOut = (text) => process.stdout.write(text);
const defaultErr = (text) => process.stderr.write(text);

function normalizeContent(text) {
  return text.replace(/\r\n/g, '\n');
}

function splitLines(normalizedContent) {
  if (normalizedContent === '') return [];
  const lines = normalizedContent.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function relativePosix(cwd, absPath) {
  const rel = path.relative(cwd, absPath) || path.basename(absPath);
  return rel.split(path.sep).join('/');
}

function readSnapshot(cwd, absFilePath) {
  try {
    const raw = JSON.parse(fs.readFileSync(snapshotPath(cwd, absFilePath), 'utf8'));
    if (
      raw &&
      typeof raw === 'object' &&
      typeof raw.content === 'string' &&
      typeof raw.sha256 === 'string'
    ) {
      return raw;
    }
  } catch {
    // Missing or corrupt snapshot behaves like a first read.
  }
  return null;
}

function writeSnapshot(cwd, absFilePath, content, hash) {
  ensureSnapshotsDir(cwd);
  const file = snapshotPath(cwd, absFilePath);
  fs.writeFileSync(
    file,
    `${JSON.stringify({ path: absFilePath, sha256: hash, content }, null, 2)}\n`,
    'utf8',
  );
}

export function parseLineRange(raw) {
  const match = /^(\d+)-(\d+)$/.exec(String(raw));
  if (!match) {
    throw new Error(`Invalid --lines range "${raw}"; expected A-B with positive integers`);
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    throw new Error(`Invalid --lines range "${raw}"; expected A-B with positive integers`);
  }
  if (start < 1) {
    throw new Error(`Invalid --lines range "${raw}"; A must be >= 1`);
  }
  if (end < start) {
    throw new Error(`Invalid --lines range "${raw}"; B must be >= A`);
  }
  return { start, end };
}

function computeGitDiff(cwd, prevContent, currentContent, absFilePath) {
  const dir = ensureDir(cacheDir(cwd));
  const token = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const base = path.basename(absFilePath).replace(/[^a-zA-Z0-9._-]/g, '_');
  const prevFile = path.join(dir, `.diff-prev-${base}-${token}.txt`);
  const curFile = path.join(dir, `.diff-cur-${base}-${token}.txt`);

  fs.writeFileSync(prevFile, prevContent, 'utf8');
  fs.writeFileSync(curFile, currentContent, 'utf8');

  try {
    const result = spawnSync(
      'git',
      [
        '-c',
        'core.autocrlf=false',
        'diff',
        '--no-index',
        '--unified=3',
        '--no-color',
        '--',
        prevFile,
        curFile,
      ],
      {
        cwd,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      },
    );

    if (result.error || !Number.isInteger(result.status) || result.status > 1) {
      return { ok: false };
    }

    const diff = stripAnsi(result.stdout ?? '').replace(/\r\n/g, '\n');
    return { ok: true, status: result.status, diff };
  } finally {
    fs.rmSync(prevFile, { force: true });
    fs.rmSync(curFile, { force: true });
  }
}

function appendTrailingNewline(text) {
  if (text.length === 0) return '';
  return text.endsWith('\n') ? text : `${text}\n`;
}

/**
 * Read a file slice with snapshot deduplication and unified diff on changes.
 * @param {{
 *   cwd: string,
 *   fileArg: string,
 *   lines?: string | null,
 *   maxLines?: number | null,
 *   full?: boolean,
 *   out?: (text: string) => void,
 *   err?: (text: string) => void
 * }} options
 * @returns {number} exit code
 */
export function readCommand({
  cwd,
  fileArg,
  lines = null,
  maxLines = null,
  full = false,
  out = defaultOut,
  err = defaultErr,
}) {
  const absPath = path.resolve(cwd, fileArg);

  let stat;
  try {
    stat = fs.statSync(absPath);
  } catch {
    err(`File not found: ${fileArg}\n`);
    return 1;
  }
  if (!stat.isFile()) {
    err(`Path is a directory or not a regular file: ${fileArg}\n`);
    return 1;
  }
  if (stat.size > MAX_FILE_BYTES) {
    err(`${BINARY_OR_LARGE_MESSAGE}\n`);
    return 1;
  }

  let buffer;
  try {
    buffer = fs.readFileSync(absPath);
  } catch (error) {
    err(`Unable to read ${fileArg}: ${error.message}\n`);
    return 1;
  }

  if (
    buffer.length > MAX_FILE_BYTES ||
    buffer.subarray(0, BINARY_PROBE_BYTES).includes(0)
  ) {
    err(`${BINARY_OR_LARGE_MESSAGE}\n`);
    return 1;
  }

  const rel = relativePosix(cwd, absPath);
  const normalized = normalizeContent(buffer.toString('utf8'));
  const hash = sha256Hex(normalized);
  const allLines = splitLines(normalized);
  const totalLines = allLines.length;
  const serve = (output, mode) => {
    out(output);
    appendUsage(cwd, {
      command: 'read',
      mode,
      submittedChars: normalized.length,
      servedChars: output.length,
      exitCode: 0,
    });
  };

  if (lines !== null && lines !== undefined) {
    const { start, end } = parseLineRange(lines);
    if (start > totalLines) {
      err(`Line range starts at ${start}, but ${rel} only has ${totalLines} lines\n`);
      return 1;
    }
    const actualEnd = Math.min(end, totalLines);
    const slice = allLines.slice(start - 1, actualEnd).join('\n');
    serve(`File: ${rel} lines ${start}-${actualEnd} of ${totalLines}\n${slice}\n`, 'range');
    writeSnapshot(cwd, absPath, normalized, hash);
    return 0;
  }

  const previous = readSnapshot(cwd, absPath);

  if (previous && previous.sha256 === hash && !full) {
    serve(
      `UNCHANGED: ${rel} (${totalLines} lines, sha256 ${hash.slice(0, 12)}…) already served\n`,
      'unchanged',
    );
    return 0;
  }

  if (!previous || full) {
    const config = loadConfig(cwd);
    const lineLimit = maxLines ?? config.tokenBudget.readMaxLines;

    if (!full && totalLines > lineLimit) {
      const slice = allLines.slice(0, lineLimit).join('\n');
      serve(
        `File: ${rel} (showing first ${lineLimit} of ${totalLines} lines; use --lines A-B or --full)\n` +
          `${appendTrailingNewline(slice)}`,
        'full',
      );
    } else {
      const header = `File: ${rel} (${totalLines} lines)\n`;
      serve(`${header}${appendTrailingNewline(normalized)}`, 'full');
    }

    writeSnapshot(cwd, absPath, normalized, hash);
    return 0;
  }

  // Snapshot exists and the file content changed.
  const diffResult = computeGitDiff(cwd, previous.content, normalized, absPath);

  if (!diffResult.ok) {
    serve(
      `MODIFIED since last read: ${rel}\n` +
        `Full content (git diff unavailable)\n` +
        `${appendTrailingNewline(normalized)}`,
      'diff',
    );
    writeSnapshot(cwd, absPath, normalized, hash);
    return 0;
  }

  if (diffResult.status === 0 || diffResult.diff.length === 0) {
    serve(`MODIFIED since last read: ${rel}\n(no textual diff)\n`, 'diff');
    writeSnapshot(cwd, absPath, normalized, hash);
    return 0;
  }

  let diffText = diffResult.diff;
  if (diffText.length > MAX_DIFF_CHARS) {
    let clipped = diffText.slice(0, MAX_DIFF_CHARS);
    const lastNewline = clipped.lastIndexOf('\n');
    if (lastNewline > 0) clipped = clipped.slice(0, lastNewline);
    diffText =
      `${clipped}\n` +
      `... (diff truncated to ${MAX_DIFF_CHARS} chars; see the file for complete content)\n`;
  }

  const diffEstTokens = estimateTokens(diffText);
  const fullEstTokens = estimateTokens(normalized);
  serve(
    `MODIFIED since last read: ${rel} (~${diffEstTokens} est. diff tokens vs ~${fullEstTokens} full)\n` +
      `${appendTrailingNewline(diffText)}`,
    'diff',
  );

  writeSnapshot(cwd, absPath, normalized, hash);
  return 0;
}
