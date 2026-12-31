export const AGENTS_START_MARKER = '<!-- or4nge:start -->';
export const AGENTS_END_MARKER = '<!-- or4nge:end -->';

export const AGENTS_BLOCK = [
  AGENTS_START_MARKER,
  '## Token-saving commands (or4nge)',
  '`or4nge` is available in this project. Run these from the project root (or pass `-C <project-root>`):',
  '- Before broad code exploration for a task, try `or4nge pack "<short task or keywords>" --budget-tokens 12000`. It returns ranked code slices with `path lines A-B` headers plus related test locations. Open specific ranges around those slices only if you need more context. For a compact project layout overview use `or4nge map`.',
  '- For tests and builds, use `or4nge test [--filter "<filter>"]` or `or4nge run "<command>"` instead of bare test/build commands. They print a compact summary and write the full log to `.or4nge/cache/logs/last-run.log` (read specific line ranges of that file only if the summary is insufficient).',
  '- To re-read a file after editing it or to check current state, use `or4nge read <file>`: unchanged files return only a short `UNCHANGED` line; edited files return only a unified diff. For large files (>300 lines), read targeted ranges with `or4nge read <file> --lines A-B`.',
  '- If a task targets only specific parts of a monorepo, pass --in <dir> (or --exclude <dir>) to pack/map to avoid unrelated code.',
  '- Do not modify `.or4nge.json` or files inside `.or4nge/` unless explicitly asked.',
  AGENTS_END_MARKER,
].join('\n');

function detectEol(content) {
  return content.includes('\r\n') ? '\r\n' : '\n';
}

function blockForEol(eol) {
  return eol === '\n' ? AGENTS_BLOCK : AGENTS_BLOCK.split('\n').join(eol);
}

function countLineBreaks(text) {
  const matches = text.match(/\r\n|\n/g);
  return matches ? matches.length : 0;
}

/**
 * Inspect the state of the managed or4nge markers in AGENTS.md content.
 * @param {string | null | undefined} content
 * @returns {{ state: 'none' | 'valid' | 'corrupt', startIndex?: number, endIndex?: number }}
 */
export function getAgentsMarkerState(content) {
  const text = content === null || content === undefined ? '' : String(content);
  const start = text.indexOf(AGENTS_START_MARKER);
  const end = text.indexOf(AGENTS_END_MARKER);

  if (start === -1 && end === -1) return { state: 'none' };
  if (start === -1 || end === -1) return { state: 'corrupt' };

  const endAfterStart = text.indexOf(
    AGENTS_END_MARKER,
    start + AGENTS_START_MARKER.length,
  );
  if (endAfterStart === -1) return { state: 'corrupt' };

  return { state: 'valid', startIndex: start, endIndex: endAfterStart };
}

/**
 * Insert or update the managed or4nge rules block in AGENTS.md content.
 * Pure string -> string function. Corrupted markers leave content untouched.
 * @param {string | null | undefined} agentsMdContent
 * @returns {string}
 */
export function upsertAgentsBlock(agentsMdContent) {
  const original =
    agentsMdContent === null || agentsMdContent === undefined
      ? ''
      : String(agentsMdContent);

  if (original.trim() === '') {
    const eol = detectEol(original);
    return `${blockForEol(eol)}${eol}`;
  }

  const info = getAgentsMarkerState(original);
  if (info.state === 'corrupt') return original;

  const eol = detectEol(original);
  const block = blockForEol(eol);

  if (info.state === 'none') {
    const trimmed = original.replace(/[ \t\r\n]+$/, '');
    return `${trimmed}${eol}${eol}${block}${eol}`;
  }

  const { startIndex, endIndex } = info;
  const lineStart = original.lastIndexOf('\n', startIndex) + 1;
  const beforeRaw = original.slice(0, lineStart);

  const afterTokenPos = endIndex + AGENTS_END_MARKER.length;
  const newlineAfterEnd = original.indexOf('\n', afterTokenPos);
  const afterRaw =
    newlineAfterEnd === -1 ? '' : original.slice(newlineAfterEnd + 1);

  let beforePart = '';
  if (beforeRaw.length > 0) {
    const trailingMatch = beforeRaw.match(/(?:\r\n|\n)+$/);
    if (trailingMatch) {
      const core = beforeRaw.slice(0, trailingMatch.index);
      if (core.trim() !== '') {
        const breaks = Math.min(countLineBreaks(trailingMatch[0]), 2);
        beforePart = core + eol.repeat(breaks);
      }
    } else {
      beforePart = beforeRaw;
    }
  }

  let afterPart;
  if (afterRaw.length === 0) {
    afterPart = eol;
  } else {
    const leadingMatch = afterRaw.match(/^(?:\r\n|\n)+/);
    const leadingBreaks = leadingMatch ? countLineBreaks(leadingMatch[0]) : 0;
    const core = afterRaw.slice(leadingMatch ? leadingMatch[0].length : 0);
    if (core.trim() === '') {
      afterPart = eol;
    } else {
      const blankBreaks = Math.min(leadingBreaks, 1);
      afterPart = `${eol.repeat(1 + blankBreaks)}${core}`;
    }
  }

  return `${beforePart}${block}${afterPart}`;
}

/**
 * Remove the managed or4nge rules block from AGENTS.md content.
 * Pure string -> string function. Missing or corrupted markers leave content untouched.
 * @param {string | null | undefined} agentsMdContent
 * @returns {string}
 */
export function removeAgentsBlock(agentsMdContent) {
  const original =
    agentsMdContent === null || agentsMdContent === undefined
      ? ''
      : String(agentsMdContent);

  const info = getAgentsMarkerState(original);
  if (info.state !== 'valid') return original;

  const eol = detectEol(original);
  const { startIndex, endIndex } = info;
  const lineStart = original.lastIndexOf('\n', startIndex) + 1;
  const beforeRaw = original.slice(0, lineStart);

  const afterTokenPos = endIndex + AGENTS_END_MARKER.length;
  const newlineAfterEnd = original.indexOf('\n', afterTokenPos);
  const afterRaw =
    newlineAfterEnd === -1 ? '' : original.slice(newlineAfterEnd + 1);

  let beforeCore = beforeRaw;
  let beforeBreaks = 0;
  const trailingMatch = beforeRaw.match(/(?:\r\n|\n)+$/);
  if (trailingMatch) {
    beforeCore = beforeRaw.slice(0, trailingMatch.index);
    beforeBreaks = countLineBreaks(trailingMatch[0]);
  }

  let afterCore = afterRaw;
  let afterBreaks = 0;
  const leadingMatch = afterRaw.match(/^(?:\r\n|\n)+/);
  if (leadingMatch) {
    afterCore = afterRaw.slice(leadingMatch[0].length);
    afterBreaks = countLineBreaks(leadingMatch[0]);
  }

  const hasBefore = beforeCore.trim().length > 0;
  const hasAfter = afterCore.trim().length > 0;

  if (!hasBefore && !hasAfter) return '';

  let result;
  if (!hasBefore) {
    result = afterCore;
  } else if (!hasAfter) {
    result = `${beforeCore}${eol}`;
  } else {
    const breaks = Math.min(Math.max(beforeBreaks + afterBreaks, 1), 2);
    result = `${beforeCore}${eol.repeat(breaks)}${afterCore}`;
  }

  const withoutTrailingBlankLines = result.replace(/(?:\r\n|\n)+$/, '');
  if (withoutTrailingBlankLines.trim() === '') return '';
  return `${withoutTrailingBlankLines}${eol}`;
}
