import test from 'node:test';
import assert from 'node:assert/strict';
import { stripAnsi, estimateTokens, byteSize } from '../src/tokens.js';

test('stripAnsi removes color and CSI escape codes', () => {
  const colored = '\u001b[31mFAIL\u001b[0m \u001b[1;32mok\u001b[0m \u001b[2Kclean';
  assert.equal(stripAnsi(colored), 'FAIL ok clean');
  assert.equal(stripAnsi('plain text'), 'plain text');
  assert.equal(stripAnsi(null), '');
  assert.equal(stripAnsi(undefined), '');
});

test('estimateTokens is ceil(chars / 4)', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);
  assert.equal(estimateTokens('a'.repeat(4000)), 1000);
  assert.equal(estimateTokens(null), 0);
});

test('byteSize returns UTF-8 byte length', () => {
  assert.equal(byteSize('abc'), 3);
  assert.equal(byteSize('é'), 2);
  assert.equal(byteSize(''), 0);
});
