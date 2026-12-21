import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTranslationCache } from '../utils/translation-cache.ts';

const site = 'https://reader.example';
const settings = {
  llm: { baseUrl: 'https://model.example', model: 'model-a' },
  targetLang: '中文',
  consent: { id: 'consent-a' },
};
const allowed = async () => {};

test('只发送不重复的未命中项，结果逐项对齐，保留原文空格差异', async () => {
  const cache = createTranslationCache();
  const calls = [];
  const translate = (items) => cache.translate(items, settings, site, allowed, async (missing) => {
    calls.push(missing);
    return missing.map((s) => '译' + s);
  });
  assert.deepEqual(await translate(['a', 'b', 'a']), ['译a', '译b', '译a']);
  assert.deepEqual(await translate(['b', 'c', 'a', 'c', ' a']), ['译b', '译c', '译a', '译c', '译 a']);
  assert.deepEqual(await translate(['c', 'b']), ['译c', '译b']);
  assert.deepEqual(calls, [['a', 'b'], ['c', ' a']]);
});

test('来源、端点、模型、同意 ID、目标语言相互隔离，未提供来源时跳过复用', async () => {
  const cache = createTranslationCache();
  let requests = 0;
  const translate = (origin, patch = {}) =>
    cache.translate(['a'], { ...settings, ...patch }, origin, allowed, async () => [String(++requests)]);
  assert.deepEqual(await translate(site), ['1']);
  assert.deepEqual(await translate('https://other.example'), ['2']);
  assert.deepEqual(await translate(site, { llm: { ...settings.llm, baseUrl: 'https://other.example' } }), ['3']);
  assert.deepEqual(await translate(site, { llm: { ...settings.llm, model: 'model-b' } }), ['4']);
  assert.deepEqual(await translate(site, { consent: { id: 'consent-b' } }), ['5']);
  assert.deepEqual(await translate(site, { targetLang: '德语' }), ['6']);
  assert.deepEqual(await translate(undefined), ['7']);
  assert.deepEqual(await translate(undefined), ['8']);
  assert.deepEqual(await translate(site), ['1']);
});

test('单项空结果和整批失败均可重试', async () => {
  const cache = createTranslationCache();
  const translate = (fn) => cache.translate(['a', 'b', 'a'], settings, site, allowed, fn);
  assert.deepEqual(await translate(async () => [null, '乙']), [null, '乙', null]);
  await assert.rejects(translate(async () => { throw new Error('超时'); }), /超时/);
  assert.deepEqual(await translate(async (items) => {
    assert.deepEqual(items, ['a']);
    return ['甲'];
  }), ['甲', '乙', '甲']);
});

test('命中时仍校验授权，撤权期间返回的结果无法写回缓存', async () => {
  const cache = createTranslationCache();
  const translate = (request, check = allowed) => cache.translate(['a'], settings, site, check, request);
  const denied = async () => { throw new Error('权限已撤销'); };
  await assert.rejects(translate(async () => ['甲'], denied), /权限已撤销/);
  assert.deepEqual(await translate(async () => ['乙']), ['乙']);
  await assert.rejects(translate(assert.fail, denied), /权限已撤销/);
  cache.clear();
  await translate(async () => {
    cache.clear();
    return ['丙'];
  });
  assert.deepEqual(await translate(async () => ['丁']), ['丁']);
});

test('命中不延长有效期，容量满时淘汰最早写入项，超长结果不保留', async () => {
  let now = 0;
  const cache = createTranslationCache(() => now);
  const translate = (items, result) =>
    cache.translate(items, settings, site, allowed, async (missing) => missing.map(() => result));
  await translate(['a'], '甲');
  now = 299_999;
  assert.deepEqual(await translate(['a'], '乙'), ['甲']);
  now++;
  assert.deepEqual(await translate(['a'], '乙'), ['乙']);
  for (let i = 0; i < 256; i += 16) {
    await translate(Array.from({ length: 16 }, (_, j) => String(i + j)), '丙');
  }
  assert.deepEqual(await translate(['a', '255'], '丁'), ['丁', '丙']);
  await translate(['long'], '词'.repeat(8193));
  assert.deepEqual(await translate(['long'], '戊'), ['戊']);
});
