import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { loadConfig } from '../config.js';
import { ensureLogsDir, lastRunLogPath } from '../state.js';
import { estimateTokens, stripAnsi } from '../tokens.js';
import { appendUsage } from '../usage.js';

const SUMMARY_PATTERN =
  /\b(?:passed|failed|skipped|total)\b|Tests:|Test Files|Build succeeded|Build FAILED/i;
const ERROR_PATTERN =
  /\berror\b|\bfailed\b|\bfailure\b|\bexception\b|\bfailing\b|\bpanic\b|\bFAIL\b|✕|×|AssertionError/i;
const BENIGN_ERROR_PATTERN = /\b(0 failed|0 errors|errorlevel 0)\b/i;
const MAX_LINE_CHARS = 300;
const TRUNCATION_MARKER = '\n[summary truncated to budget; see full log above]';

function splitLines(text) {
  if (!text) return [];
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function truncateLine(line, maxChars = MAX_LINE_CHARS) {
  if (line.length <= maxChars) return line;
  return `${line.slice(0, maxChars)}…`;
}

function collectSummaryLines(lines) {
  const matches = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (SUMMARY_PATTERN.test(line)) matches.push(truncateLine(line));
  }
  const seen = new Set();
  const picked = [];
  for (let i = matches.length - 1; i >= 0 && picked.length < 10; i -= 1) {
    const line = matches[i];
    if (seen.has(line)) continue;
    seen.add(line);
    picked.push(line);
  }
  picked.reverse();
  return picked;
}

function collectErrorLines(lines) {
  const matches = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (!ERROR_PATTERN.test(line)) continue;
    if (BENIGN_ERROR_PATTERN.test(line)) continue;
    matches.push(truncateLine(line));
  }
  if (matches.length <= 25) return matches;
  const omitted = matches.length - 25;
  return [
    ...matches.slice(0, 15),
    `... (${omitted} more error lines omitted) ...`,
    ...matches.slice(-10),
  ];
}

function fitSectionsToBudget(sections, maxChars) {
  const body = sections.map((section) => section.text).join('\n');
  if (body.length <= maxChars) return body;

  if (maxChars <= TRUNCATION_MARKER.length) {
    return TRUNCATION_MARKER.slice(0, maxChars);
  }

  let remaining = maxChars - TRUNCATION_MARKER.length;
  const parts = [];

  for (const section of sections) {
    if (remaining <= 0) break;
    const separatorLength = parts.length > 0 ? 1 : 0;
    if (remaining <= separatorLength) break;
    const available = remaining - separatorLength;
    const text = section.text;

    if (text.length <= available) {
      parts.push(text);
      remaining -= separatorLength + text.length;
      continue;
    }

    let cut = text.slice(0, available);
    const lastNewline = cut.lastIndexOf('\n');
    if (lastNewline > 0) cut = cut.slice(0, lastNewline);
    if (cut.length > 0) parts.push(cut);
    remaining = 0;
    break;
  }

  const prefix = parts.join('\n');
  if (!prefix) return TRUNCATION_MARKER;
  return `${prefix}${TRUNCATION_MARKER}`;
}

/**
 * Build a compact, hard-capped summary from full command log text.
 * Pure function exported for unit tests.
 * @param {string} logText
 * @param {number} exitCode
 * @param {{ maxChars?: number }} [options]
 * @returns {string} summary body (never longer than maxChars)
 */
export function summarizeLog(logText, exitCode, { maxChars = 4000 } = {}) {
  const cap =
    typeof maxChars === 'number' && Number.isFinite(maxChars) && maxChars >= 1
      ? Math.floor(maxChars)
      : 4000;

  const clean = stripAnsi(logText ?? '');
  const lines = splitLines(clean);
  const summaryLines = collectSummaryLines(lines);
  const errorLines = collectErrorLines(lines);

  const sections = [];

  if (errorLines.length > 0) {
    sections.push({
      name: 'errors',
      text: `--- errors / failures ---\n${errorLines.join('\n')}`,
    });
  }

  if (summaryLines.length > 0) {
    sections.push({
      name: 'summary',
      text: `--- summary ---\n${summaryLines.join('\n')}`,
    });
  }

  if (exitCode !== 0) {
    const tail = lines.slice(-20);
    sections.push({
      name: 'tail',
      text: `--- tail (last 20 lines) ---\n${tail.join('\n')}`,
    });
  } else if (summaryLines.length === 0) {
    const tail = lines.slice(-5);
    sections.push({
      name: 'tail',
      text: `--- tail ---\n${tail.join('\n')}`,
    });
  }

  return fitSectionsToBudget(sections, cap);
}

function countLines(text) {
  return splitLines(text).length;
}

const defaultOut = (text) => process.stdout.write(text);

/**
 * Execute a command, persist the full ANSI-stripped log, and print a compact summary.
 * @param {{
 *   cwd: string,
 *   command: string,
 *   commandName?: "run" | "test",
 *   maxChars?: number,
 *   timeoutSeconds?: number,
 *   out?: (text: string) => void
 * }} options
 * @returns {number} child process exit code (or 1 on spawn/timeout/signal failure)
 */
export function runCommand({
  cwd,
  command,
  commandName = 'run',
  maxChars,
  timeoutSeconds,
  out = defaultOut,
}) {
  const config = loadConfig(cwd);
  const effectiveMaxChars = maxChars ?? config.tokenBudget.runSummaryChars;
  const timeout = timeoutSeconds ?? 600;

  ensureLogsDir(cwd);
  const logPath = lastRunLogPath(cwd);

  const startedAt = Date.now();
  const result = spawnSync(command, {
    cwd,
    shell: true,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeout * 1000,
    windowsHide: true,
  });
  const durationSeconds = ((Date.now() - startedAt) / 1000).toFixed(2);

  let exitCode;
  if (result.error) {
    exitCode = 1;
  } else if (Number.isInteger(result.status)) {
    exitCode = result.status;
  } else {
    exitCode = 1;
  }

  let fullLog = stripAnsi(`${result.stdout ?? ''}${result.stderr ?? ''}`);

  const extraNotes = [];
  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') {
      extraNotes.push(`[or4nge] Command timed out after ${timeout}s`);
    } else {
      extraNotes.push(`[or4nge] Failed to execute command: ${result.error.message}`);
    }
  }
  if (result.signal) {
    extraNotes.push(`[or4nge] Command terminated by signal ${result.signal}`);
  }
  if (extraNotes.length > 0) {
    if (fullLog.length > 0 && !fullLog.endsWith('\n')) fullLog += '\n';
    fullLog += `${extraNotes.join('\n')}\n`;
  }

  fs.writeFileSync(logPath, fullLog, 'utf8');

  const totalLines = countLines(fullLog);
  const rawTokens = estimateTokens(fullLog);
  const body = summarizeLog(fullLog, exitCode, { maxChars: effectiveMaxChars });

  const output =
    `Command: ${command}\n` +
    `Exit code: ${exitCode} (${durationSeconds}s)\n` +
    `Full log: ${logPath} (${totalLines} lines, ~${rawTokens} est. tokens)\n` +
    `---\n` +
    `${body}\n`;
  out(output);
  appendUsage(cwd, {
    command: commandName,
    submittedChars: fullLog.length,
    servedChars: output.length,
    exitCode,
  });

  return exitCode;
}
