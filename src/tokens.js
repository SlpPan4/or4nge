// Token and ANSI helpers.

// Matches CSI, OSC, and other common ANSI escape sequences.
const ANSI_PATTERN =
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

/**
 * Remove ANSI escape sequences (colors, cursor movement, etc.) from text.
 * @param {unknown} value
 * @returns {string}
 */
export function stripAnsi(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(ANSI_PATTERN, '');
}

/**
 * Approximate token estimate: Math.ceil(characters / 4).
 * This is a rough heuristic (about 4 characters per token), NOT a real tokenizer.
 * @param {unknown} text
 * @returns {number}
 */
export function estimateTokens(text) {
  if (text === null || text === undefined) return 0;
  return Math.ceil(String(text).length / 4);
}

/**
 * UTF-8 byte length of text.
 * @param {unknown} text
 * @returns {number}
 */
export function byteSize(text) {
  if (text === null || text === undefined) return 0;
  return Buffer.byteLength(String(text), 'utf8');
}
