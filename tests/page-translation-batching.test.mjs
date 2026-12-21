import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTranslationBatches } from '../content/page-translate/batching.ts';

const block = (id, sourceText) => ({ id, sourceText, state: 'pending', host: {} });

test('整页翻译首批只包含五段，后续批次按 20 段上限分组', () => {
  const blocks = Array.from({ length: 26 }, (_, index) => block(index, `paragraph-${index}`));
  const batches = makeTranslationBatches(blocks);

  assert.deepEqual(batches.map((batch) => batch.length), [5, 20, 1]);
  assert.deepEqual(
    batches.flat().map((item) => item.id),
    blocks.map((item) => item.id),
  );
});

test('批次同时遵守字符上限，且不会改变输入数组', () => {
  const blocks = Array.from({ length: 6 }, (_, index) => block(index, 'x'.repeat(700)));
  const original = [...blocks];
  const batches = makeTranslationBatches(blocks);

  assert.deepEqual(batches.map((batch) => batch.length), [4, 2]);
  assert.ok(batches.every((batch) => batch.reduce((sum, item) => sum + item.sourceText.length, 0) <= 3000));
  assert.deepEqual(blocks, original);
});

test('超长段落独立成批，前后段落仍保持阅读顺序', () => {
  const blocks = [
    block('before', 'before'),
    block('long', 'x'.repeat(2001)),
    block('after-1', 'after one'),
    block('after-2', 'after two'),
  ];
  const batches = makeTranslationBatches(blocks);

  assert.deepEqual(batches.map((batch) => batch.map((item) => item.id)), [
    ['before'],
    ['long'],
    ['after-1', 'after-2'],
  ]);
});
