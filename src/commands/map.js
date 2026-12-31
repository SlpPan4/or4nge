import path from 'node:path';
import { loadConfig } from '../config.js';
import { walkSourceFiles, extractBlocks, splitIdentifierWords } from '../scan.js';
import { estimateTokens } from '../tokens.js';

const ENTRY_WORDS = new Set([
  'service',
  'controller',
  'cli',
  'index',
  'program',
  'main',
]);

const TRUNCATION_LINE =
  '... truncated to budget; use --budget-tokens to raise or run pack for specific code';

const defaultOut = (text) => process.stdout.write(text);
const defaultErr = (text) => process.stderr.write(text);

function withTrailingNewline(lines) {
  if (lines.length === 0) return '';
  return `${lines.join('\n')}\n`;
}

function fitLine(lines, line, maxChars) {
  const candidate = withTrailingNewline([...lines, line]);
  return candidate.length <= maxChars;
}

function entryBoost(relPath) {
  const filename = String(relPath).split('/').pop() || '';
  const words = splitIdentifierWords(filename);
  return words.some((word) => ENTRY_WORDS.has(word)) ? 1 : 0;
}

function compareFiles(a, b) {
  if (a.isTest !== b.isTest) return a.isTest ? 1 : -1;
  const boostDiff = entryBoost(b.relPath) - entryBoost(a.relPath);
  if (boostDiff !== 0) return boostDiff;
  return a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0;
}

function directoryCounts(files) {
  const counts = new Map();
  for (const file of files) {
    const slash = file.relPath.lastIndexOf('/');
    const dir = slash === -1 ? '(root)' : file.relPath.slice(0, slash + 1);
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => {
    if (a[1] !== b[1]) return b[1] - a[1];
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });
  return sorted;
}

function formatDirectoryLines(files, maxDirs = 25) {
  const sorted = directoryCounts(files);
  const lines = ['Directories:'];
  const shown = sorted.slice(0, maxDirs);
  for (const [dir, count] of shown) {
    lines.push(`  ${dir} (${count} files)`);
  }
  if (sorted.length > maxDirs) {
    const omittedDirs = sorted.length - maxDirs;
    const omittedFiles = sorted
      .slice(maxDirs)
      .reduce((sum, [, count]) => sum + count, 0);
    lines.push(`  ... (+${omittedDirs} more dirs, ${omittedFiles} files total)`);
  }
  return lines;
}

function symbolNames(blocks, maxNames = 3) {
  const seen = new Set();
  const names = [];
  const ordered = [...blocks].sort((a, b) => {
    const aType = a.kind === 'class' || a.kind === 'interface' ? 1 : 0;
    const bType = b.kind === 'class' || b.kind === 'interface' ? 1 : 0;
    if (aType !== bType) return aType - bType;
    if (a.startLine !== b.startLine) return a.startLine - b.startLine;
    return a.endLine - b.endLine;
  });
  for (const block of ordered) {
    if (!block.name || seen.has(block.name)) continue;
    seen.add(block.name);
    names.push(block.name);
    if (names.length >= maxNames) break;
  }
  return names;
}

function buildHeaderLines(projectName, testCommand, files, onlyPaths = []) {
  const topDirs = [
    ...new Set(
      files
        .filter((file) => file.relPath.includes('/'))
        .map((file) => file.relPath.split('/')[0]),
    ),
  ].sort();
  const shownDirs = topDirs.slice(0, 8);
  const dirSummary =
    topDirs.length === 0
      ? '(none)'
      : shownDirs.join(', ') +
        (topDirs.length > shownDirs.length
          ? ` ... (+${topDirs.length - shownDirs.length} more)`
          : '');
  const lines = [
    `Project map: ${projectName}`,
    `Test command: ${testCommand || 'not configured'}`,
    `Top-level source dirs: ${dirSummary}`,
  ];
  const scopeEntries = (Array.isArray(onlyPaths) ? onlyPaths : []).filter(
    (entry) => typeof entry === 'string' && entry.trim().length > 0,
  );
  if (scopeEntries.length > 0) {
    lines.push(`Scope: --in ${scopeEntries.join(', ')}`);
  }
  return lines;
}

function enforceMapBudget(text, budgetTokens) {
  const maxChars = Math.max(1, budgetTokens * 4);
  const normalized = text.endsWith('\n') ? text : `${text}\n`;
  if (normalized.length <= maxChars && estimateTokens(normalized) <= budgetTokens) {
    return normalized;
  }

  const lines = normalized.replace(/\n+$/, '').split('\n');
  const truncFits = TRUNCATION_LINE.length + 1 <= maxChars;
  const reserve = truncFits ? TRUNCATION_LINE.length + 1 : 0;

  const kept = [];
  for (const line of lines) {
    const next = [...kept, line];
    const candidateLength = withTrailingNewline(next).length + reserve;
    if (candidateLength > maxChars) break;
    kept.push(line);
  }

  if (kept.length > 0) {
    if (truncFits) kept.push(TRUNCATION_LINE);
    return withTrailingNewline(kept);
  }

  const raw = normalized.slice(0, Math.max(0, maxChars - 1)).replace(/\s+$/, '');
  return raw ? `${raw}\n` : '\n';
}

/**
 * Pure map builder for tests. files entries need relPath, lineCount, isTest and
 * optionally content/blocks.
 * @param {{
 *   projectName: string,
 *   files: Array<any>,
 *   testCommand?: string | null,
 *   budgetTokens?: number,
 *   onlyPaths?: string[]
 * }} options
 * @returns {string}
 */
export function buildMap({
  projectName,
  files,
  testCommand = null,
  budgetTokens = 1500,
  onlyPaths = [],
}) {
  const budget = Number.isFinite(budgetTokens) && budgetTokens >= 1
    ? Math.floor(budgetTokens)
    : 1500;
  const maxChars = budget * 4;
  const normalizedFiles = (Array.isArray(files) ? files : []).map((file) => {
    const content = file.content ?? '';
    const blocks = Array.isArray(file.blocks)
      ? file.blocks
      : extractBlocks(file.relPath, content);
    const lineCount =
      Number.isFinite(file.lineCount)
        ? file.lineCount
        : content
          ? content.replace(/\r\n/g, '\n').split('\n').filter((_, i, arr) => !(i === arr.length - 1 && arr[i] === '')).length
          : 0;
    return {
      relPath: String(file.relPath),
      lineCount,
      isTest: Boolean(file.isTest),
      blocks,
    };
  });

  const sortedFiles = [...normalizedFiles].sort(compareFiles);
  const sourceCount = sortedFiles.filter((file) => !file.isTest).length;
  const testCount = sortedFiles.length - sourceCount;
  const headerLines = buildHeaderLines(
    projectName,
    testCommand,
    sortedFiles,
    onlyPaths,
  );

  if (sortedFiles.length === 0) {
    const emptyText = withTrailingNewline([
      ...headerLines,
      'No source files found (check scan.sourceExtensions in .or4nge.json).',
    ]);
    return enforceMapBudget(emptyText, budget);
  }

  const dirLines = formatDirectoryLines(sortedFiles, 25);
  const totalsLine = `Totals: ${sourceCount} source files (${testCount} test files)`;

  const richFileLines = ['Files:'];
  for (const file of sortedFiles) {
    const names = symbolNames(file.blocks, 3);
    const suffix = names.length > 0 ? `: ${names.join(', ')}` : '';
    richFileLines.push(`  ${file.relPath} (${file.lineCount} lines)${suffix}`);
  }

  const mediumFileLines = ['Files:'];
  for (const file of sortedFiles) {
    mediumFileLines.push(`  ${file.relPath} (${file.lineCount} lines)`);
  }

  const richLines = [...headerLines, ...dirLines, ...richFileLines, totalsLine];
  if (budget >= 1000) {
    const richText = withTrailingNewline(richLines);
    if (richText.length <= maxChars) return richText;
  }

  const mediumLines = [...headerLines, ...dirLines, ...mediumFileLines, totalsLine];
  const mediumText = withTrailingNewline(mediumLines);
  if (mediumText.length <= maxChars) return mediumText;

  const compactDirLines = formatDirectoryLines(sortedFiles, 6);
  const entryFiles = sortedFiles.filter((file) => !file.isTest && entryBoost(file.relPath) === 1);
  const compactFiles = (entryFiles.length > 0 ? entryFiles : sortedFiles).slice(0, 6);
  const compactLines = [
    ...headerLines,
    ...compactDirLines,
    'Entry points:',
    ...compactFiles.map((file) => `  ${file.relPath} (${file.lineCount} lines)`),
    totalsLine,
  ];
  const compactText = withTrailingNewline(compactLines);
  if (compactText.length <= maxChars) return compactText;

  // Greedy whole-line fallback.
  const greedy = [];
  for (const line of headerLines) {
    if (fitLine(greedy, line, maxChars)) greedy.push(line);
  }
  for (const line of dirLines) {
    if (fitLine(greedy, line, maxChars)) greedy.push(line);
  }
  for (const line of mediumFileLines) {
    if (fitLine(greedy, line, maxChars)) greedy.push(line);
  }
  if (fitLine(greedy, totalsLine, maxChars)) greedy.push(totalsLine);

  const greedyText = withTrailingNewline(greedy);
  return enforceMapBudget(greedyText, budget);
}

/**
 * Run the read-only map command.
 * @param {{ cwd: string, budgetTokens?: number | null, onlyPaths?: string[], excludePaths?: string[], out?: (text: string) => void, err?: (text: string) => void }} options
 * @returns {number}
 */
export function mapCommand({
  cwd,
  budgetTokens = null,
  onlyPaths = [],
  excludePaths = [],
  out = defaultOut,
  err = defaultErr,
}) {
  const config = loadConfig(cwd);
  const files = walkSourceFiles(cwd, config, { onlyPaths, excludePaths });
  const effectiveBudget =
    Number.isInteger(budgetTokens) && budgetTokens >= 1
      ? budgetTokens
      : config.tokenBudget.mapBudgetTokens;
  const text = buildMap({
    projectName: path.basename(cwd) || cwd,
    files,
    testCommand: config.test.command,
    budgetTokens: effectiveBudget,
    onlyPaths,
  });
  out(text);
  return 0;
}
