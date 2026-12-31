import { loadConfig } from '../config.js';
import {
  walkSourceFiles,
  extractBlocks,
  tokenizeQuery,
  scoreFile,
  mergeRanges,
  splitContentLines,
  splitIdentifierWords,
  isTestPath,
} from '../scan.js';
import { estimateTokens } from '../tokens.js';

const NO_MATCH_MESSAGE =
  'No code slices matched keywords above threshold; try different keywords or use grep';
const MAX_SLICE_LINES = 120;
const MAX_SLICES_PER_FILE = 3;
const MAX_RELATED_TESTS = 5;
const TYPE_KINDS = new Set(['class', 'interface', 'record', 'struct', 'enum']);
const EMPTY_QUERY_MESSAGE =
  'Provide a task description or keywords, e.g. or4nge pack "read snapshot diff"';

const defaultOut = (text) => process.stdout.write(text);
const defaultErr = (text) => process.stderr.write(text);

function normalizeText(content) {
  if (content === null || content === undefined) return '';
  return String(content).replace(/\r\n/g, '\n');
}

function normalizeEnd(text) {
  if (!text) return '';
  return `${text.replace(/\n+$/, '')}\n`;
}

function formatQueryForHeader(query) {
  const compact = String(query ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (compact.length <= 100) return compact;
  return `${compact.slice(0, 97)}...`;
}

function fitTinyText(text, maxChars) {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return normalizeEnd(text);
  const lines = text.replace(/\n+$/, '').split('\n');
  const kept = [];
  for (const line of lines) {
    const candidate = normalizeEnd([...kept, line].join('\n'));
    if (candidate.length > maxChars) break;
    kept.push(line);
  }
  if (kept.length > 0) return normalizeEnd(kept.join('\n'));
  const raw = text.slice(0, Math.max(0, maxChars - 1)).replace(/\s+$/, '');
  return raw ? `${raw}\n` : '\n';
}

function buildCompactSummary(query, budgetTokens, totalCandidates) {
  const maxChars = Math.max(1, budgetTokens * 4);
  const q = formatQueryForHeader(query);
  const text =
    `Pack: ${q} (~${budgetTokens} tok, ${totalCandidates} candidate files)\n` +
    'Budget too small for code slices; raise --budget-tokens.\n';
  return fitTinyText(text, maxChars);
}

function collectHitLines(lines, keywords) {
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    const lower = lines[i].toLowerCase();
    let count = 0;
    for (const keyword of keywords) {
      if (lower.includes(keyword)) count += 1;
    }
    if (count > 0) hits.push({ line: i + 1, count });
  }
  return hits;
}

function textHasKeyword(text, keywords) {
  const lower = text.toLowerCase();
  return keywords.some((keyword) => lower.includes(keyword));
}

function blockMatchesKeywords(block, lines, keywords) {
  if (block.name && textHasKeyword(block.name, keywords)) return true;
  const start = Math.max(1, block.startLine);
  const end = Math.min(lines.length, block.endLine);
  if (end < start) return false;
  return textHasKeyword(lines.slice(start - 1, end).join('\n'), keywords);
}

function hitsInsideRange(hits, startLine, endLine) {
  let count = 0;
  for (const hit of hits) {
    if (hit.line >= startLine && hit.line <= endLine) count += hit.count;
  }
  return count;
}

function splitLongRange(range, maxLines) {
  const chunks = [];
  let current = range.startLine;
  while (current <= range.endLine) {
    const end = Math.min(range.endLine, current + maxLines - 1);
    chunks.push({ startLine: current, endLine: end });
    current = end + 1;
  }
  return chunks;
}

function windowsAroundHits(hits, startLine, endLine, pad = 20) {
  const hitLines = hits
    .map((hit) => hit.line)
    .filter((line) => line >= startLine && line <= endLine);
  if (hitLines.length === 0) {
    return [{ startLine, endLine: Math.min(endLine, startLine + 59) }];
  }
  const windows = hitLines.map((line) => ({
    startLine: Math.max(startLine, line - pad),
    endLine: Math.min(endLine, line + pad),
  }));
  const merged = mergeRanges(windows);
  const chunks = [];
  for (const range of merged) {
    chunks.push(...splitLongRange(range, MAX_SLICE_LINES));
  }
  return chunks;
}

function selectSlicesForFile(record, keywords) {
  const { lines } = record;
  if (lines.length === 0) return [];
  const hits = collectHitLines(lines, keywords);
  const validBlocks = record.blocks.filter(
    (block) =>
      block.startLine >= 1 &&
      block.endLine <= lines.length &&
      block.endLine >= block.startLine,
  );

  const anchorMap = new Map();
  const addAnchor = (block) => {
    anchorMap.set(`${block.startLine}:${block.endLine}`, block);
  };

  for (const block of validBlocks) {
    if (blockMatchesKeywords(block, lines, keywords)) addAnchor(block);
  }

  for (const hit of hits) {
    const covering = validBlocks.filter(
      (block) => hit.line >= block.startLine && hit.line <= block.endLine,
    );
    if (covering.length === 0) continue;
    covering.sort((a, b) => {
      const spanA = a.endLine - a.startLine;
      const spanB = b.endLine - b.startLine;
      if (spanA !== spanB) return spanA - spanB;
      const typeA = TYPE_KINDS.has(a.kind) ? 1 : 0;
      const typeB = TYPE_KINDS.has(b.kind) ? 1 : 0;
      if (typeA !== typeB) return typeA - typeB;
      return a.startLine - b.startLine;
    });
    addAnchor(covering[0]);
  }

  let anchors = [...anchorMap.values()];
  // Drop an enclosing class/type block when a smaller method/function anchor sits inside it.
  anchors = anchors.filter((anchor) => {
    if (!TYPE_KINDS.has(anchor.kind)) return true;
    return !anchors.some(
      (other) =>
        other !== anchor &&
        !TYPE_KINDS.has(other.kind) &&
        other.startLine >= anchor.startLine &&
        other.endLine <= anchor.endLine &&
        (other.startLine > anchor.startLine || other.endLine < anchor.endLine),
    );
  });

  let rawRanges = [];
  if (anchors.length > 0) {
    for (const anchor of anchors) {
      const span = anchor.endLine - anchor.startLine + 1;
      if (span <= MAX_SLICE_LINES) {
        rawRanges.push({ startLine: anchor.startLine, endLine: anchor.endLine });
      } else {
        rawRanges.push(
          ...windowsAroundHits(hits, anchor.startLine, anchor.endLine, 20),
        );
      }
    }
  } else if (hits.length > 0) {
    const rankedHits = [...hits]
      .sort((a, b) => b.count - a.count || a.line - b.line)
      .slice(0, 4);
    rawRanges = rankedHits.map((hit) => ({
      startLine: Math.max(1, hit.line - 15),
      endLine: Math.min(lines.length, hit.line + 20),
    }));
  } else {
    const firstBlock = validBlocks.find((block) => !TYPE_KINDS.has(block.kind));
    if (firstBlock && firstBlock.endLine - firstBlock.startLine + 1 <= MAX_SLICE_LINES) {
      rawRanges = [{ startLine: firstBlock.startLine, endLine: firstBlock.endLine }];
    } else {
      rawRanges = [{ startLine: 1, endLine: Math.min(lines.length, 60) }];
    }
  }

  const merged = mergeRanges(rawRanges);
  const finalRanges = [];
  for (const range of merged) {
    const clampedStart = Math.max(1, range.startLine);
    const clampedEnd = Math.min(lines.length, range.endLine);
    if (clampedEnd < clampedStart) continue;
    const clamped = { startLine: clampedStart, endLine: clampedEnd };
    if (clamped.endLine - clamped.startLine + 1 <= MAX_SLICE_LINES) {
      finalRanges.push(clamped);
    } else {
      const windows = mergeRanges(
        windowsAroundHits(hits, clamped.startLine, clamped.endLine, 20),
      );
      for (const window of windows) {
        finalRanges.push(...splitLongRange(window, MAX_SLICE_LINES));
      }
    }
  }

  const seenRanges = new Set();
  const uniqueRanges = [];
  for (const range of finalRanges) {
    const key = `${range.startLine}:${range.endLine}`;
    if (seenRanges.has(key)) continue;
    seenRanges.add(key);
    uniqueRanges.push(range);
  }

  const scored = uniqueRanges.map((range) => ({
    ...range,
    hitCount: hitsInsideRange(hits, range.startLine, range.endLine),
  }));
  scored.sort(
    (a, b) =>
      b.hitCount - a.hitCount ||
      a.endLine - a.startLine - (b.endLine - b.startLine) ||
      a.startLine - b.startLine,
  );
  const picked = scored.slice(0, MAX_SLICES_PER_FILE);
  picked.sort((a, b) => a.startLine - b.startLine);

  return picked.map((range) => ({
    relPath: record.relPath,
    startLine: range.startLine,
    endLine: range.endLine,
    hitCount: range.hitCount,
    text: lines.slice(range.startLine - 1, range.endLine).join('\n'),
  }));
}

function stemWordsOf(relPath) {
  const filename = String(relPath).split('/').pop() || '';
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  return splitIdentifierWords(stem).filter(
    (word) => word !== 'test' && word !== 'tests' && word !== 'spec' && word !== 'specs',
  );
}

function findRelatedTests(records, scores, chosenFiles, keywords) {
  const chosenSourceStems = chosenFiles
    .filter((file) => !file.isTest)
    .map((file) => new Set(stemWordsOf(file.relPath)));
  const sourceStemWords = new Set();
  for (const words of chosenSourceStems) {
    for (const word of words) sourceStemWords.add(word);
  }

  const related = [];
  for (const record of records) {
    if (!record.isTest) continue;
    const testStemWords = stemWordsOf(record.relPath);
    const sharesStem = testStemWords.some((word) => sourceStemWords.has(word));
    const score = scores.get(record.relPath) ?? 0;
    if (score <= 0 && !sharesStem) continue;

    const hits = collectHitLines(record.lines, keywords);
    const validBlocks = record.blocks.filter(
      (block) =>
        block.startLine >= 1 &&
        block.endLine <= record.lines.length &&
        block.endLine >= block.startLine,
    );
    const matchingBlocks = validBlocks.filter(
      (block) =>
        blockMatchesKeywords(block, record.lines, keywords) ||
        hitsInsideRange(hits, block.startLine, block.endLine) > 0,
    );
    const candidateBlocks = (
      matchingBlocks.length > 0
        ? matchingBlocks
        : validBlocks.filter((block) => !TYPE_KINDS.has(block.kind))
    ).slice();
    candidateBlocks.sort((a, b) => {
      const hitsA = hitsInsideRange(hits, a.startLine, a.endLine);
      const hitsB = hitsInsideRange(hits, b.startLine, b.endLine);
      if (hitsA !== hitsB) return hitsB - hitsA;
      const typeA = TYPE_KINDS.has(a.kind) ? 1 : 0;
      const typeB = TYPE_KINDS.has(b.kind) ? 1 : 0;
      if (typeA !== typeB) return typeA - typeB;
      const spanA = a.endLine - a.startLine;
      const spanB = b.endLine - b.startLine;
      if (spanA !== spanB) return spanA - spanB;
      return a.startLine - b.startLine;
    });

    let startLine = null;
    let endLine = null;
    if (candidateBlocks.length > 0) {
      startLine = candidateBlocks[0].startLine;
      endLine = candidateBlocks[0].endLine;
    } else if (hits.length > 0) {
      startLine = Math.max(1, hits[0].line - 5);
      endLine = Math.min(record.lines.length, hits[0].line + 5);
    }

    related.push({
      relPath: record.relPath,
      startLine,
      endLine,
      score,
      sharesStem: sharesStem ? 1 : 0,
    });
  }

  related.sort((a, b) => {
    if (a.sharesStem !== b.sharesStem) return b.sharesStem - a.sharesStem;
    if (a.score !== b.score) return b.score - a.score;
    return a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0;
  });
  return related.slice(0, MAX_RELATED_TESTS);
}

function renderUnit(unit) {
  return `### ${unit.relPath} lines ${unit.startLine}-${unit.endLine}\n${unit.text}\n\n`;
}

function buildHeader(query, budgetTokens, filesShown, totalCandidates) {
  return (
    `Pack for: ${formatQueryForHeader(query)} (budget ~${budgetTokens} tok, files shown: ${filesShown}/${totalCandidates})\n` +
    "Use 'or4nge read <file> --lines A-B' to read a wider range around any slice below.\n" +
    '---\n'
  );
}

function relatedTestLine(test) {
  if (
    Number.isInteger(test.startLine) &&
    Number.isInteger(test.endLine) &&
    test.endLine >= test.startLine
  ) {
    return `  - ${test.relPath} lines ${test.startLine}-${test.endLine}`;
  }
  return `  - ${test.relPath}`;
}

function buildFooter(includedCount, totalSlices, estTokens, relatedTests, testCommand) {
  const lines = ['Related tests:'];
  if (relatedTests.length === 0) {
    lines.push('  (none)');
  } else {
    for (const test of relatedTests) lines.push(relatedTestLine(test));
  }
  lines.push(
    `Run tests: ${testCommand || 'configure test.command in .or4nge.json'}`,
  );
  lines.push(
    `Slices included: ${includedCount}/${totalSlices} (est. ~${estTokens} tokens)`,
  );
  return `${lines.join('\n')}\n`;
}

function buildMinimalFooter(includedCount, totalSlices, estTokens, testCommand) {
  return (
    `Run tests: ${testCommand || 'configure test.command in .or4nge.json'}\n` +
    `Slices included: ${includedCount}/${totalSlices} (est. ~${estTokens} tokens)\n`
  );
}

function assembleText({
  query,
  budgetTokens,
  totalCandidates,
  includedUnits,
  totalSlices,
  relatedTests,
  testCommand,
  footerMode,
  noMatch,
}) {
  const filesShown = new Set(includedUnits.map((unit) => unit.relPath)).size;
  const header = buildHeader(query, budgetTokens, filesShown, totalCandidates);
  const bodyPrefix =
    noMatch && includedUnits.length === 0 ? `${NO_MATCH_MESSAGE}\n\n` : '';
  const blocks = includedUnits.map(renderUnit).join('');
  const base = `${header}${bodyPrefix}${blocks}`;

  let est = estimateTokens(base);
  let text = base;
  for (let i = 0; i < 8; i += 1) {
    let footer = '';
    if (footerMode === 'full') {
      footer = buildFooter(
        includedUnits.length,
        totalSlices,
        est,
        relatedTests,
        testCommand,
      );
    } else if (footerMode === 'minimal') {
      footer = buildMinimalFooter(
        includedUnits.length,
        totalSlices,
        est,
        testCommand,
      );
    } else if (footerMode === 'summary') {
      footer = `Slices included: ${includedUnits.length}/${totalSlices} (est. ~${est} tokens)\n`;
    }
    text = normalizeEnd(`${base}${footer}`);
    const nextEst = estimateTokens(text);
    if (nextEst === est) break;
    est = nextEst;
  }
  return text;
}

/**
 * Pure pack builder. Deterministic for identical input. Slice candidate order:
 * files ranked by score desc (shorter file then relPath tie-break), and within each
 * file slices in ascending reading order (startLine asc).
 * @param {string} query
 * @param {Array<any>} fileEntries
 * @param {Map<string, any[]> | Record<string, any[]> | null | undefined} blocksByPath
 * @param {{ budgetTokens?: number, maxFiles?: number, testCommand?: string | null }} [options]
 * @returns {string}
 */
export function buildPack(
  query,
  fileEntries,
  blocksByPath,
  options = {},
) {
  const budgetTokens =
    Number.isInteger(options.budgetTokens) && options.budgetTokens >= 1
      ? options.budgetTokens
      : 12000;
  const maxFiles =
    Number.isInteger(options.maxFiles) && options.maxFiles >= 1
      ? options.maxFiles
      : 6;
  const testCommand = options.testCommand ?? null;
  const keywords = tokenizeQuery(query);
  const maxChars = Math.max(1, budgetTokens * 4);

  const records = (Array.isArray(fileEntries) ? fileEntries : []).map((entry) => {
    const relPath = String(entry.relPath);
    const content = normalizeText(entry.content);
    const lines = splitContentLines(content);
    let blocks;
    if (blocksByPath instanceof Map && blocksByPath.has(relPath)) {
      blocks = blocksByPath.get(relPath);
    } else if (
      blocksByPath &&
      !(blocksByPath instanceof Map) &&
      Array.isArray(blocksByPath[relPath])
    ) {
      blocks = blocksByPath[relPath];
    } else if (Array.isArray(entry.blocks)) {
      blocks = entry.blocks;
    } else {
      blocks = extractBlocks(relPath, content);
    }
    return {
      relPath,
      content,
      lines,
      lineCount: Number.isFinite(entry.lineCount) ? entry.lineCount : lines.length,
      isTest:
        typeof entry.isTest === 'boolean'
          ? entry.isTest
          : isTestPath(relPath),
      blocks: Array.isArray(blocks) ? blocks : [],
    };
  });

  if (keywords.length === 0) {
    return buildCompactSummary(query, budgetTokens, 0);
  }

  const scores = new Map();
  for (const record of records) {
    scores.set(
      record.relPath,
      scoreFile(record.relPath, record.content, keywords, {
        blocks: record.blocks,
        isTest: record.isTest,
      }),
    );
  }

  const candidates = records
    .filter((record) => (scores.get(record.relPath) ?? 0) > 0)
    .map((record) => ({ record, score: scores.get(record.relPath) ?? 0 }))
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score;
      if (a.record.content.length !== b.record.content.length) {
        return a.record.content.length - b.record.content.length;
      }
      return a.record.relPath < b.record.relPath
        ? -1
        : a.record.relPath > b.record.relPath
          ? 1
          : 0;
    });

  const totalCandidates = candidates.length;
  const chosen = candidates.slice(0, maxFiles).map((item) => item.record);

  if (budgetTokens < 50) {
    return buildCompactSummary(query, budgetTokens, totalCandidates);
  }

  const units = [];
  for (const record of chosen) {
    const slices = selectSlicesForFile(record, keywords);
    for (const slice of slices) units.push(slice);
  }
  const totalSlices = units.length;

  const relatedTests = findRelatedTests(records, scores, chosen, keywords);

  const headerPlaceholder = buildHeader(query, budgetTokens, 0, totalCandidates);
  if (headerPlaceholder.length > maxChars) {
    return buildCompactSummary(query, budgetTokens, totalCandidates);
  }

  const noMatch = units.length === 0;
  const maxFooterLength = buildFooter(
    units.length,
    totalSlices,
    0,
    relatedTests,
    testCommand,
  ).length;
  const minimalFooterLength = buildMinimalFooter(
    units.length,
    totalSlices,
    0,
    testCommand,
  ).length;

  let reserve = Math.min(
    maxFooterLength + 32,
    Math.max(0, maxChars - headerPlaceholder.length - 200),
  );
  if (reserve < minimalFooterLength) {
    reserve = Math.min(
      minimalFooterLength + 16,
      Math.max(0, maxChars - headerPlaceholder.length),
    );
  }

  const included = [];
  let current = headerPlaceholder;
  for (const unit of units) {
    const blockText = renderUnit(unit);
    const candidate = current + blockText;
    if (
      candidate.length + reserve <= maxChars &&
      estimateTokens(candidate) <= budgetTokens
    ) {
      included.push(unit);
      current = candidate;
    }
  }

  let relatedList = [...relatedTests];
  let includedList = [...included];
  let footerMode = 'full';

  const assembleCurrent = () =>
    assembleText({
      query,
      budgetTokens,
      totalCandidates,
      includedUnits: includedList,
      totalSlices,
      relatedTests: relatedList,
      testCommand,
      footerMode,
      noMatch,
    });

  let text = assembleCurrent();
  let guard = 0;
  while (
    (text.length > maxChars || estimateTokens(text) > budgetTokens) &&
    guard < 1000
  ) {
    guard += 1;
    if (footerMode === 'full' && relatedList.length > 0) {
      relatedList = relatedList.slice(0, -1);
      text = assembleCurrent();
      continue;
    }
    if (footerMode === 'full') {
      footerMode = 'minimal';
      text = assembleCurrent();
      continue;
    }
    if (includedList.length > 0) {
      includedList = includedList.slice(0, -1);
      text = assembleCurrent();
      continue;
    }
    if (footerMode === 'minimal') {
      footerMode = 'summary';
      text = assembleCurrent();
      continue;
    }
    if (footerMode === 'summary') {
      footerMode = 'none';
      text = assembleCurrent();
      continue;
    }
    break;
  }

  if (text.length > maxChars || estimateTokens(text) > budgetTokens) {
    return fitTinyText(text, maxChars);
  }
  return text;
}

/**
 * Run the read-only pack command.
 * @param {{
 *   cwd: string,
 *   query: string,
 *   budgetTokens?: number | null,
 *   maxFiles?: number | null,
 *   out?: (text: string) => void,
 *   err?: (text: string) => void
 * }} options
 * @returns {number}
 */
export function packCommand({
  cwd,
  query,
  budgetTokens = null,
  maxFiles = null,
  out = defaultOut,
  err = defaultErr,
}) {
  const trimmedQuery = String(query ?? '').trim();
  if (trimmedQuery === '' || tokenizeQuery(trimmedQuery).length === 0) {
    err(`${EMPTY_QUERY_MESSAGE}\n`);
    return 1;
  }

  const config = loadConfig(cwd);
  const files = walkSourceFiles(cwd, config);
  const effectiveBudget =
    Number.isInteger(budgetTokens) && budgetTokens >= 1
      ? budgetTokens
      : config.tokenBudget.packBudgetTokens;
  const effectiveMaxFiles =
    Number.isInteger(maxFiles) && maxFiles >= 1
      ? maxFiles
      : config.tokenBudget.packMaxFiles;

  const blocksByPath = new Map();
  for (const file of files) {
    blocksByPath.set(file.relPath, extractBlocks(file.relPath, file.content));
  }

  const text = buildPack(trimmedQuery, files, blocksByPath, {
    budgetTokens: effectiveBudget,
    maxFiles: effectiveMaxFiles,
    testCommand: config.test.command,
  });
  out(text);
  return 0;
}

export { EMPTY_QUERY_MESSAGE, NO_MATCH_MESSAGE };
