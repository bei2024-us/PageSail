import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldDeferReaderBlock } from './readerBlockDefer';

test('the first eight reader blocks always render eagerly', () => {
  for (let index = 0; index < 8; index++) {
    assert.equal(shouldDeferReaderBlock(index, false), false);
  }
});

test('inactive blocks can be deferred starting at index eight', () => {
  for (const index of [8, 9, 500]) {
    assert.equal(shouldDeferReaderBlock(index, false), true);
  }
});

test('active RAG paragraphs and wormhole targets always render eagerly', () => {
  for (const index of [0, 7, 8, 9, 500]) {
    assert.equal(shouldDeferReaderBlock(index, true), false);
  }
});
