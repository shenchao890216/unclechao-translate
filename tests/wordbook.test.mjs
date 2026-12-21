import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addWord, changeWord, sourceLink, wordsToCsv } from '../utils/wordbook.ts';

const site = new URL('https://user:pass@reader.example/notes?token=private#comment');
const draft = { text: 'saw', context: { text: 'I saw her saw.', start: 2 } };
const now = 10000;
const day = 86400000;

test('来源只保留网页的源和路径，X 只接受本站的帖子路径', () => {
  assert.equal(sourceLink(site, '/member/status/22'), 'https://reader.example/notes');
  const x = new URL('https://x.com/home?private');
  assert.equal(sourceLink(x, '/writer/status/123/photo/1'), 'https://x.com/writer/status/123');
  assert.equal(sourceLink(x, 'https://bad.example/unsafe'), 'https://x.com/home');
  assert.equal(sourceLink(x, '//writer/status/123'), 'https://x.com/home');
  assert.equal(sourceLink(x, '/redirect?url=elsewhere'), 'https://x.com/home');
});

test('同一处收藏去重，但同句不同位置、不同语境和不同来源分别保留', () => {
  let words = addWord([], draft, site, now);
  const original = words[0];
  assert.equal(addWord(words, draft, new URL('https://reader.example/notes?new'), now), words);
  words = addWord(words, { ...draft, context: { ...draft.context, start: 10 } }, site, now);
  words = addWord(words, { ...draft, context: { text: 'I saw that.', start: 2 } }, site, now);
  words = addWord(words, draft, new URL('https://reader.example/post'), now);
  assert.equal(words.length, 4);
  assert.equal(words[3], original);
  assert.equal(new Set(words.map(w => w.id)).size, 4);
});

test('先收藏后解析可以补充语境义，保留手改释义和复习进度', () => {
  let words = addWord([], draft, site, now);
  const { id } = words[0];
  words = addWord(words, { ...draft, meaning: '锯子' }, site, now + 1);
  assert.equal(words.length, 1);
  words = changeWord(words, { type: 'WORD_REVIEW', id, due: now, remembered: true }, now);
  const contextual = { ...draft, meaning: '看见了', contextual: true, notes: '过去式' };
  words = addWord(words, contextual, site, now + 2);
  assert.equal(words[0].meaning, '看见了');
  assert.equal(words[0].due, now + day);
  assert.equal(words[0].id, id);
  words = changeWord(words, { type: 'WORD_EDIT', id, previous: '看见了', meaning: '我看见了' }, now);
  assert.equal(addWord(words, contextual, site, now + 3)[0].meaning, '我看见了');
  assert.throws(() => changeWord(words, { type: 'WORD_EDIT', id, previous: '', meaning: '晚到的译文' }, now));
});

test('复习按 1、3、7、14、30 天递进，忘记则十分钟后再来，拒绝旧的评分', () => {
  let words = addWord([], { ...draft, meaning: '看见了' }, site, now);
  const { id } = words[0];
  for (const days of [1, 3, 7, 14, 30, 30]) {
    const due = words[0].due;
    const action = { type: 'WORD_REVIEW', id, remembered: true, due };
    words = changeWord(words, action, due);
    assert.equal(words[0].due, due + day * days);
    assert.throws(() => changeWord(words, action, due));
  }
  const due = words[0].due;
  words = changeWord(words, { type: 'WORD_REVIEW', id, remembered: false, due }, due);
  assert.equal(words[0].due, due + 600000);
  assert.equal(words[0].stage, 0);
  assert.deepEqual(changeWord(words, { type: 'WORD_REMOVE', id }, due), []);
});

test('CSV 保护公式并保留中文、逗号、引号、换行，排除设置和内部状态', () => {
  const words = addWord([], { text: ' =1+1', meaning: '释义,"示例"\n下一行', notes: '@text' }, site, now);
  const csv = wordsToCsv(words);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes(`"' =1+1"`) && csv.includes(`"'@text"`));
  assert.ok(csv.includes('"释义,""示例""\n下一行"'));
  assert.ok(!csv.includes(words[0].id) && !csv.includes('token=private'));
});
