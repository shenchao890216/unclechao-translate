import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getConfigurationReadiness } from '../utils/configuration.ts';

const cloud = {
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  model: 'example-mini',
};

test('配置就绪时所有步骤完成', () => {
  const result = getConfigurationReadiness({ llm: cloud, hasConsent: true, hasPermission: true });
  assert.equal(result.ready, true);
  assert.equal(result.nextStep, undefined);
  assert.deepEqual(result.steps.map((step) => step.complete), [true, true, true, true, true]);
});

test('云端服务按地址、Key、模型、授权、权限顺序指出下一个动作', () => {
  const result = getConfigurationReadiness({
    llm: { baseUrl: 'https://api.example.com/v1', apiKey: '', model: '' },
    hasConsent: false,
    hasPermission: false,
  });
  assert.equal(result.ready, false);
  assert.equal(result.nextStep, 'apiKey');
  assert.deepEqual(result.steps.map((step) => step.complete), [true, false, false, false, false]);
});

test('本机 Ollama 不要求 API Key，但仍需模型和授权流程', () => {
  const result = getConfigurationReadiness({
    llm: { baseUrl: 'http://localhost:11434', apiKey: '', model: 'qwen2.5:7b' },
    hasConsent: true,
    hasPermission: true,
  });
  assert.equal(result.ready, true);
  assert.equal(result.steps[1].hint, '本地服务无需 API Key');
});

test('无效地址时不会把授权或权限误判为完成', () => {
  const result = getConfigurationReadiness({
    llm: { baseUrl: 'api.example.com', apiKey: 'sk-test', model: 'example-mini' },
    hasConsent: true,
    hasPermission: true,
  });
  assert.equal(result.ready, false);
  assert.equal(result.nextStep, 'address');
  assert.equal(result.steps[3].complete, false);
  assert.equal(result.steps[4].complete, false);
});
