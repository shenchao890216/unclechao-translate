import test from 'node:test';
import assert from 'node:assert/strict';
import {
  joinLongTextTranslations,
  makeLongTextBatches,
  splitLongText,
} from '../content/page-translate/long-text.ts';

test('long text splits without truncation and keeps order', () => {
  const text = `${'A'.repeat(1800)}. ${'B'.repeat(1800)}! ${'C'.repeat(1800)}? ${'D'.repeat(1800)}`;
  const segments = splitLongText(text, 1500);
  assert.ok(segments.length > 2);
  assert.equal(segments.join(''), text);
  assert.ok(segments.every((segment) => segment.length <= 1500));
});

test('long text request groups stay under the character budget', () => {
  const segments = ['a'.repeat(1500), 'b'.repeat(1500), 'c'.repeat(1500), 'd'.repeat(1500)];
  const batches = makeLongTextBatches(segments, 3000, 20);
  assert.deepEqual(batches.map((batch) => batch.length), [2, 2]);
  assert.ok(batches.every((batch) => batch.flat().join('').length <= 3000));
});

test('long text joins translated segments with original whitespace', () => {
  const source = ['First sentence. ', 'Second sentence. ', 'Third sentence.'];
  const translated = ['第一句。', '第二句。', '第三句。'];
  assert.equal(joinLongTextTranslations(source, translated), '第一句。 第二句。 第三句。');
});
