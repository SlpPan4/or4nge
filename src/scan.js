import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SCAN } from './config.js';

const MAX_FILE_BYTES = 300 * 1024;
const MAX_BLOCK_LINES = 400;
const MAX_OCCURRENCES_PER_KEYWORD = 30;

const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'to',
  'in',
  'on',
  'of',
  'for',
  'and',
  'or',
  'with',
  'from',
  'by',
  'is',
  'are',
  'be',
  'it',
  'this',
  'that',
  'add',
  'fix',
  'make',
  'should',
  'when',
  'how',
  'use',
  'into',
]);

const CONTROL_WORDS = new Set([
  'if',
  'else',
  'for',
  'foreach',
  'while',
  'do',
  'switch',
  'case',
  'default',
  'try',
  'catch',
  'finally',
  'using',
  'lock',
  'fixed',
  'checked',
  'unchecked',
  'return',
  'new',
  'throw',
  'await',
  'yield',
  'sizeof',
  'typeof',
  'nameof',
  'delete',
  'super',
  'this',
  'base',
  'import',
  'export',
  'package',
  'namespace',
  'delegate',
  'event',
  'function',
  'const',
  'let',
  'var',
  'class',
  'interface',
  'struct',
  'enum',
  'record',
  'get',
  'set',
  'init',
  'operator',
]);

const TYPE_KINDS = new Set(['class', 'interface', 'record', 'struct', 'enum']);

function normalizeText(content) {
  if (content === null || content === undefined) return '';
  return String(content).replace(/\r\n/g, '\n');
}

function extensionOf(relPath) {
  const base = String(relPath).split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot).toLowerCase() : '';
}

export function splitContentLines(content) {
  const normalized = normalizeText(content);
  if (normalized === '') return [];
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Split an identifier or path fragment into lowercase words (camelCase, snake_case,
 * kebab-case and dotted segments).
 * @param {string} text
 * @returns {string[]}
 */
export function splitIdentifierWords(text) {
  return String(text ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());
}

function indentWidth(whitespace) {
  let width = 0;
  for (const ch of whitespace) {
    width += ch === '\t' ? 4 : 1;
  }
  return width;
}

function isTestPath(relPath, testPathPatterns = DEFAULT_SCAN.testPathPatterns) {
  const posix = String(relPath ?? '').replace(/\\/g, '/').toLowerCase();
  const segments = posix.split('/').filter((segment) => segment.length > 0);
  const filename = segments[segments.length - 1] ?? '';
  if (
    filename.includes('.test.') ||
    filename.includes('.spec.') ||
    filename.includes('tests.cs')
  ) {
    return true;
  }
  const patterns = new Set(
    (Array.isArray(testPathPatterns)
      ? testPathPatterns
      : DEFAULT_SCAN.testPathPatterns
    ).map((pattern) => String(pattern).toLowerCase()),
  );
  return segments.some((segment) => patterns.has(segment));
}

/**
 * Check whether a POSIX relative path should be excluded from scanning/packing.
 * Matches ignoreDirs against directory segments anywhere in the tree and
 * excludePathParts as lowercased path substrings (e.g. design/, zip_extracted/).
 * @param {string} relPath
 * @param {any} [scanConfig]
 * @returns {boolean}
 */
export function isExcludedSourcePath(relPath, scanConfig = DEFAULT_SCAN) {
  const config = scanConfig || DEFAULT_SCAN;
  const posix = String(relPath ?? '').replace(/\\/g, '/').toLowerCase();

  const excludeParts = (
    Array.isArray(config.excludePathParts)
      ? config.excludePathParts
      : DEFAULT_SCAN.excludePathParts
  )
    .map((part) => String(part).toLowerCase())
    .filter((part) => part.length > 0);
  if (excludeParts.some((part) => posix.includes(part))) return true;

  const ignoreDirs = new Set(
    (Array.isArray(config.ignoreDirs)
      ? config.ignoreDirs
      : DEFAULT_SCAN.ignoreDirs
    ).map((dir) => String(dir).toLowerCase()),
  );
  const segments = posix.split('/').filter((segment) => segment.length > 0);
  // The last segment is a file name; only directory segments are compared.
  return segments.slice(0, -1).some((segment) => ignoreDirs.has(segment));
}

/**
 * Normalize a relative path entry for scope/exclusion matching: trim, convert
 * backslashes to POSIX slashes, strip leading "./" and trailing "/". Returns ''
 * for empty values, "." or "./" so callers can reject repo-root exclusions.
 * @param {any} value
 * @returns {string}
 */
export function normalizePathEntry(value) {
  if (value === null || value === undefined) return '';
  let text = String(value).trim().replace(/\\/g, '/');
  while (text.startsWith('./')) text = text.slice(2);
  text = text.replace(/\/+$/, '');
  return text === '.' ? '' : text;
}

/**
 * Pure scope/exclusion filter for POSIX relative paths. Matching is
 * case-insensitive for cross-platform predictability on Windows/Linux/macOS.
 * `onlyPaths` uses exact-file or directory-subtree matches. `excludePaths`
 * matches exact paths, directory subtrees, or complete path-segment boundaries
 * anywhere in the path (so "Discord" matches Front/Discord/... but not
 * Front/MyDiscord/... or discord-client-log.js).
 * @param {string} relPath
 * @param {{ onlyPaths?: string[], excludePaths?: string[] }} [options]
 * @returns {boolean}
 */
export function isPathIncluded(relPath, options = {}) {
  const onlyPaths = Array.isArray(options && options.onlyPaths)
    ? options.onlyPaths
    : [];
  const excludePaths = Array.isArray(options && options.excludePaths)
    ? options.excludePaths
    : [];
  const relLower = normalizePathEntry(relPath).toLowerCase();
  if (!relLower) return false;

  const onlyEntries = onlyPaths
    .map(normalizePathEntry)
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.toLowerCase());
  if (
    onlyEntries.length > 0 &&
    !onlyEntries.some(
      (entry) => relLower === entry || relLower.startsWith(`${entry}/`),
    )
  ) {
    return false;
  }

  const excludeEntries = excludePaths
    .map(normalizePathEntry)
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.toLowerCase());
  const isExcluded = excludeEntries.some(
    (entry) =>
      relLower === entry ||
      relLower.startsWith(`${entry}/`) ||
      relLower.includes(`/${entry}/`) ||
      relLower.endsWith(`/${entry}`),
  );
  return !isExcluded;
}

/**
 * Recursively walk source files under cwd. Skips ignored dirs, hidden symlinks and
 * files >= 300 KB. Returns deterministic alphabetical ordering by POSIX relPath.
 * Optional `options.onlyPaths` scopes to subtrees/files and `options.excludePaths`
 * adds to `config.scan.excludePaths` (never replacing config exclusions).
 * @param {string} cwd
 * @param {any} config
 * @param {{ onlyPaths?: string[], excludePaths?: string[] }} [options]
 * @returns {Array<{relPath: string, absPath: string, ext: string, isTest: boolean, lineCount: number, sizeBytes: number, content: string}>}
 */
export function walkSourceFiles(cwd, config, options = {}) {
  const scanConfig = (config && config.scan) || DEFAULT_SCAN;
  const onlyPaths = Array.isArray(options && options.onlyPaths)
    ? options.onlyPaths
    : [];
  const cliExcludePaths = Array.isArray(options && options.excludePaths)
    ? options.excludePaths
    : [];
  const configExcludePaths = Array.isArray(scanConfig.excludePaths)
    ? scanConfig.excludePaths
    : [];
  const effectiveExcludePaths = [...configExcludePaths, ...cliExcludePaths];
  const ignoreDirs = new Set(
    (Array.isArray(scanConfig.ignoreDirs)
      ? scanConfig.ignoreDirs
      : DEFAULT_SCAN.ignoreDirs
    ).map((dir) => String(dir).toLowerCase()),
  );
  const sourceExtensions = new Set(
    (Array.isArray(scanConfig.sourceExtensions)
      ? scanConfig.sourceExtensions
      : DEFAULT_SCAN.sourceExtensions
    ).map((ext) => String(ext).toLowerCase()),
  );
  const testPathPatterns = Array.isArray(scanConfig.testPathPatterns)
    ? scanConfig.testPathPatterns
    : DEFAULT_SCAN.testPathPatterns;

  const results = [];

  function walk(absDir) {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const absPath = path.join(absDir, entry.name);

      let stat;
      try {
        stat = fs.lstatSync(absPath);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;

      if (stat.isDirectory()) {
        const lowerName = entry.name.toLowerCase();
        if (lowerName === '.git') continue;
        if (ignoreDirs.has(lowerName)) continue;
        walk(absPath);
        continue;
      }
      if (!stat.isFile()) continue;
      if (stat.size >= MAX_FILE_BYTES) continue;

      const ext = path.extname(entry.name).toLowerCase();
      if (!sourceExtensions.has(ext)) continue;

      const relPath = path.relative(cwd, absPath).split(path.sep).join('/');
      if (isExcludedSourcePath(relPath, scanConfig)) continue;
      if (
        !isPathIncluded(relPath, {
          onlyPaths,
          excludePaths: effectiveExcludePaths,
        })
      ) {
        continue;
      }

      let content;
      try {
        content = fs.readFileSync(absPath, 'utf8');
      } catch {
        continue;
      }
      const normalized = normalizeText(content);
      results.push({
        relPath,
        absPath,
        ext,
        isTest: isTestPath(relPath, testPathPatterns),
        lineCount: splitContentLines(normalized).length,
        sizeBytes: stat.size,
        content: normalized,
      });
    }
  }

  walk(cwd);
  results.sort((a, b) => {
    if (a.relPath < b.relPath) return -1;
    if (a.relPath > b.relPath) return 1;
    return 0;
  });
  return results;
}

/**
 * Tokenize a query into unique lowercase keywords, preserving order. Adds camelCase
 * and snake_case identifier parts so `readSnapshotDiff` matches `snapshot`/`diff`.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenizeQuery(text) {
  const rawTokens = String(text ?? '').split(/[^a-zA-Z0-9]+/).filter(Boolean);
  const result = [];
  const seen = new Set();

  function add(token) {
    if (!token || token.length < 2) return;
    if (STOPWORDS.has(token)) return;
    if (seen.has(token)) return;
    seen.add(token);
    result.push(token);
  }

  for (const raw of rawTokens) {
    add(raw.toLowerCase());
    const camelSpaced = raw
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
    for (const part of camelSpaced.split(/[^a-zA-Z0-9]+/)) {
      add(part.toLowerCase());
    }
    for (const part of raw.split('_')) {
      add(part.toLowerCase());
    }
  }

  return result;
}

/**
 * Produce a same-length copy of source text where comments and string literal
 * contents are replaced by spaces. Newlines are preserved so line numbers never
 * shift. This is intentionally approximate (not a real parser).
 * @param {string} text
 * @returns {string}
 */
export function maskCode(text) {
  const src = text === null || text === undefined ? '' : String(text);
  let out = '';
  let state = 'code';
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    if (state === 'code') {
      if (ch === '/' && src[i + 1] === '/') {
        out += '  ';
        i += 2;
        state = 'lineComment';
        continue;
      }
      if (ch === '/' && src[i + 1] === '*') {
        out += '  ';
        i += 2;
        state = 'blockComment';
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        out += ' ';
        i += 1;
        state = ch === '"' ? 'double' : ch === "'" ? 'single' : 'template';
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }

    if (state === 'lineComment') {
      if (ch === '\n') {
        out += '\n';
        state = 'code';
      } else {
        out += ch === '\r' ? '\r' : ' ';
      }
      i += 1;
      continue;
    }

    if (state === 'blockComment') {
      if (ch === '*' && src[i + 1] === '/') {
        out += '  ';
        i += 2;
        state = 'code';
        continue;
      }
      out += ch === '\n' || ch === '\r' ? ch : ' ';
      i += 1;
      continue;
    }

    const quote = state === 'double' ? '"' : state === 'single' ? "'" : '`';
    if (ch === '\\') {
      if (src[i + 1] === '\n' || src[i + 1] === '\r') {
        out += ` ${src[i + 1]}`;
        i += 2;
      } else if (i + 1 < src.length) {
        out += '  ';
        i += 2;
      } else {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === quote) {
      out += ' ';
      i += 1;
      state = 'code';
      continue;
    }
    out += ch === '\n' || ch === '\r' ? ch : ' ';
    i += 1;
  }

  return out;
}

function createLineLocator(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return function lineAt(index) {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

function findMatchingBrace(masked, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function precedingNonWhitespaceChar(text, index) {
  for (let i = index - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') return ch;
  }
  return '';
}

/**
 * Find the opening brace of a declaration body, skipping braces nested inside
 * parameter/type parens (e.g. destructured props `function Foo({ a }) {`) and
 * TypeScript return-type object literals (`): { a: number } {`).
 */
function findDeclarationBodyBrace(masked, startIndex, maxLookahead = 1200) {
  const limit = Math.min(masked.length, startIndex + maxLookahead);
  let parenDepth = 0;
  let bracketDepth = 0;

  for (let i = startIndex; i < limit; i += 1) {
    const ch = masked[i];
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === '{') {
      if (parenDepth > 0 || bracketDepth > 0) continue;
      const prev = precedingNonWhitespaceChar(masked, i);
      if (prev === ':') {
        const closeIndex = findMatchingBrace(masked, i);
        if (closeIndex === -1) return -1;
        i = closeIndex;
        continue;
      }
      return i;
    } else if (ch === ';' && parenDepth === 0 && bracketDepth === 0) {
      return -1;
    }
  }
  return -1;
}

const TYPE_RE =
  /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:(?:public|private|protected|internal|static|final|sealed|partial)\s+)*(class|interface|record|struct|enum)\s+([A-Za-z_$][\w$]*)/;
const FUNCTION_RE = /\b(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)\s*\(/;
const ARROW_RE =
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/;
const JS_METHOD_RE =
  /^\s*(?:(?:public|private|protected|internal|static|async|virtual|override|sealed|abstract|get|set|readonly)\s+)*([A-Za-z_$][\w$]*)\s*\([^;{}]*\)\s*(?::\s*[^{;=]+?)?\s*(?:\{|=>)?\s*$/;
const CSHARP_METHOD_RE =
  /^\s*(?:\[[^\]]+\]\s*)*(?:(?:public|private|protected|internal|static|async|virtual|override|sealed|new|abstract|extern|unsafe|partial)\s+)*(?:[\w<>\[\],.?]+\s+)+([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:where\s+[^{]+)?(?:\{|=>)?\s*$/;

function firstWord(line) {
  const match = /^\s*(?:\[[^\]]+\]\s*)*([A-Za-z_]\w*)/.exec(line);
  return match ? match[1] : '';
}

function extractCFamilyBlocks(text, lines) {
  const masked = maskCode(text);
  const maskedLines = masked.split('\n');
  const lineAt = createLineLocator(masked);
  const lineStarts = [0];
  for (let i = 0; i < masked.length; i += 1) {
    if (masked[i] === '\n') lineStarts.push(i + 1);
  }
  const blocks = [];

  function addBlock(name, startLine, kind, lineIndex) {
    if (!name || CONTROL_WORDS.has(name)) return;
    const lineStart = lineStarts[lineIndex] ?? 0;
    const openIndex = findDeclarationBodyBrace(masked, lineStart);
    if (openIndex === -1) return;

    const closeIndex = findMatchingBrace(masked, openIndex);
    if (closeIndex === -1) return;

    const endLine = lineAt(closeIndex);
    if (endLine < startLine) return;
    if (endLine - startLine + 1 > MAX_BLOCK_LINES) return;
    blocks.push({ name, startLine, endLine, kind });
  }

  for (let i = 0; i < lines.length; i += 1) {
    const maskedLine = maskedLines[i] ?? '';
    if (maskedLine.trim() === '') continue;

    const typeMatch = TYPE_RE.exec(maskedLine);
    if (typeMatch) {
      addBlock(typeMatch[2], i + 1, typeMatch[1], i);
    }

    const functionMatch = FUNCTION_RE.exec(maskedLine);
    if (functionMatch) {
      addBlock(functionMatch[1], i + 1, 'function', i);
    }

    const arrowMatch = ARROW_RE.exec(maskedLine);
    if (arrowMatch) {
      addBlock(arrowMatch[1], i + 1, 'function', i);
    }

    if (!typeMatch) {
      const methodMatch = JS_METHOD_RE.exec(maskedLine);
      if (methodMatch && !CONTROL_WORDS.has(methodMatch[1])) {
        addBlock(methodMatch[1], i + 1, 'method', i);
      }

      const csharpMatch = CSHARP_METHOD_RE.exec(maskedLine);
      if (csharpMatch) {
        const lead = firstWord(maskedLine);
        if (lead && !CONTROL_WORDS.has(lead)) {
          addBlock(csharpMatch[1], i + 1, 'method', i);
        }
      }
    }
  }

  return sortAndDedupeBlocks(blocks);
}

function extractPythonBlocks(lines) {
  const blocks = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const defMatch = /^(\s*)(?:async\s+)?def\s+(\w+)\s*\(/.exec(line);
    const classMatch = defMatch ? null : /^(\s*)class\s+(\w+)/.exec(line);
    const match = defMatch || classMatch;
    if (!match) continue;

    const declIndent = indentWidth(match[1]);
    const name = defMatch ? defMatch[2] : classMatch[2];
    const kind = defMatch ? 'function' : 'class';
    let startLine = i + 1;

    // Include decorator lines immediately above the declaration.
    let decoratorIndex = i - 1;
    while (decoratorIndex >= 0) {
      const candidate = lines[decoratorIndex];
      const trimmed = candidate.trim();
      if (!trimmed.startsWith('@')) break;
      const candidateIndent = indentWidth(
        candidate.slice(0, candidate.length - candidate.trimStart().length),
      );
      if (candidateIndent !== declIndent) break;
      startLine = decoratorIndex + 1;
      decoratorIndex -= 1;
    }

    let lastCodeLine = i + 1;
    for (let j = i + 1; j < lines.length; j += 1) {
      const raw = lines[j];
      const trimmed = raw.trim();
      if (trimmed === '' || trimmed.startsWith('#')) continue;
      const indentation = indentWidth(
        raw.slice(0, raw.length - raw.trimStart().length),
      );
      if (indentation <= declIndent) break;
      lastCodeLine = j + 1;
    }

    const endLine = Math.min(lastCodeLine, lines.length);
    if (endLine < startLine) continue;
    if (endLine - startLine + 1 > MAX_BLOCK_LINES) continue;
    blocks.push({ name, startLine, endLine, kind });
  }

  return sortAndDedupeBlocks(blocks);
}

function sortAndDedupeBlocks(blocks) {
  const sorted = [...blocks].sort((a, b) => {
    if (a.startLine !== b.startLine) return a.startLine - b.startLine;
    const spanDiff = b.endLine - b.startLine - (a.endLine - a.startLine);
    if (spanDiff !== 0) return spanDiff;
    if (a.endLine !== b.endLine) return b.endLine - a.endLine;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  const seen = new Set();
  const result = [];
  for (const block of sorted) {
    if (!block.name) continue;
    if (!Number.isInteger(block.startLine) || !Number.isInteger(block.endLine)) continue;
    if (block.endLine < block.startLine) continue;
    const key = `${block.startLine}:${block.endLine}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(block);
  }
  return result;
}

/**
 * Heuristically extract declaration blocks from a source file.
 * C-family/JS/TS/C# uses a comment/string mask plus brace matching; Python uses
 * indentation. Never throws.
 * @param {string} relPath
 * @param {string} content
 * @returns {Array<{name: string, startLine: number, endLine: number, kind: string}>}
 */
export function extractBlocks(relPath, content) {
  try {
    const text = normalizeText(content);
    const lines = splitContentLines(text);
    if (lines.length === 0) return [];
    const ext = extensionOf(relPath);
    if (ext === '.py') return extractPythonBlocks(lines);
    return extractCFamilyBlocks(text, lines);
  } catch {
    return [];
  }
}

/**
 * Merge overlapping or directly adjacent 1-based inclusive line ranges.
 * @param {Array<{startLine: number, endLine: number}>} ranges
 * @returns {Array<{startLine: number, endLine: number}>}
 */
export function mergeRanges(ranges) {
  if (!Array.isArray(ranges)) return [];
  const normalized = ranges
    .filter(
      (range) =>
        range &&
        Number.isFinite(range.startLine) &&
        Number.isFinite(range.endLine) &&
        range.endLine >= range.startLine,
    )
    .map((range) => ({
      startLine: Math.floor(range.startLine),
      endLine: Math.floor(range.endLine),
    }))
    .sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);

  const merged = [];
  for (const range of normalized) {
    const last = merged[merged.length - 1];
    if (last && range.startLine <= last.endLine + 1) {
      if (range.endLine > last.endLine) last.endLine = range.endLine;
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function countOccurrences(haystackLower, needleLower) {
  if (!needleLower) return 0;
  let count = 0;
  let from = 0;
  while (count < MAX_OCCURRENCES_PER_KEYWORD) {
    const index = haystackLower.indexOf(needleLower, from);
    if (index === -1) break;
    count += 1;
    from = index + needleLower.length;
  }
  return count;
}

function fileStemWords(relPath) {
  const filename = String(relPath ?? '').split('/').pop() || '';
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  return splitIdentifierWords(stem).filter(
    (word) => word !== 'test' && word !== 'tests' && word !== 'spec' && word !== 'specs',
  );
}

function blockNameHasKeyword(name, keyword) {
  if (!name) return false;
  const lower = String(name).toLowerCase();
  if (lower.includes(keyword)) return true;
  return splitIdentifierWords(name).includes(keyword);
}

function wordMatchesKeyword(word, keyword) {
  if (!word || !keyword) return false;
  if (word === keyword) return true;
  if (word.startsWith(keyword)) return true;
  if (keyword.startsWith(word) && word.length >= 3) return true;
  return false;
}

/**
 * Score a file for a query. Pure function.
 * @param {string} relPath
 * @param {string} content
 * @param {string[]} keywords
 * @param {{ blocks?: Array<any>, isTest?: boolean, testPathPatterns?: string[] }} [options]
 * @returns {number}
 */
export function scoreFile(relPath, content, keywords, options = {}) {
  if (!Array.isArray(keywords) || keywords.length === 0) return 0;
  const text = normalizeText(content);
  const contentLower = text.toLowerCase();
  const blocks =
    Array.isArray(options.blocks)
      ? options.blocks
      : extractBlocks(relPath, text);
  const isTest =
    typeof options.isTest === 'boolean'
      ? options.isTest
      : isTestPath(relPath, options.testPathPatterns);

  const pathWords = [];
  for (const segment of String(relPath ?? '').split('/')) {
    pathWords.push(...splitIdentifierWords(segment));
  }
  const stemWords = fileStemWords(relPath);

  let score = 0;
  for (const keyword of keywords) {
    const kw = String(keyword).toLowerCase();
    if (!kw) continue;

    const stemMatch = stemWords.some(
      (word) =>
        word === kw ||
        word.includes(kw) ||
        (word.length >= 3 && kw.includes(word)),
    );
    if (stemMatch) score += 12;

    const count = countOccurrences(contentLower, kw);
    score += Math.min(count, 15);

    if (blocks.some((block) => blockNameHasKeyword(block.name, kw))) {
      score += 10;
    }

    if (pathWords.some((word) => wordMatchesKeyword(word, kw))) {
      score += 8;
    }
  }

  if (isTest) score *= 0.4;
  return score;
}

export { isTestPath, TYPE_KINDS };
