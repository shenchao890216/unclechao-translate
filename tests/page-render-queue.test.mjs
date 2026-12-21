import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PageRenderQueue } from '../content/page-translate/render-queue.ts';

function makeBlock(id, rect, options = {}) {
  let currentRect = { width: 600, height: 40, ...rect };
  return {
    id,
    hold: false,
    fixed: Boolean(options.fixed),
    host: {
      isConnected: true,
      getBoundingClientRect: () => currentRect,
      shift(delta) {
        currentRect = { ...currentRect, top: currentRect.top + delta, bottom: currentRect.bottom + delta };
      },
    },
  };
}

function makeEnv(initial = {}) {
  let scrollY = initial.scrollY ?? 0;
  let overflowAnchor = initial.overflowAnchor ?? '';
  const scrollCalls = [];
  const overflowAnchorHistory = [];
  const env = {
    getScrollY: () => scrollY,
    getViewportHeight: () => initial.viewportHeight ?? 800,
    scrollBy: (x, y) => {
      scrollCalls.push({ x, y });
      scrollY += y;
    },
    getOverflowAnchor: () => overflowAnchor,
    setOverflowAnchor: (value) => {
      overflowAnchor = value;
      overflowAnchorHistory.push(value);
    },
    isFixedOrSticky: (host) => Boolean(initial.fixedHosts?.has(host)),
    schedule: (task) => queueMicrotask(task),
  };
  return { env, scrollCalls, overflowAnchorHistory, getScrollY: () => scrollY };
}

test('视口内段落从「翻译中」变为译文后无需滚动即自动渲染，且不误滚动页面', async () => {
  const visible = makeBlock(1, { top: 120, bottom: 160 });
  const rendered = [];
  const { env, scrollCalls } = makeEnv({ scrollY: 0, viewportHeight: 800 });
  const queue = new PageRenderQueue({
    isActive: () => true,
    getBlocks: () => [visible],
    renderNow: (block, render) => rendered.push({ id: block.id, ...render }),
    env,
  });

  queue.queue(visible, { kind: 'pending' });
  await Promise.resolve();
  assert.deepEqual(rendered, [{ id: 1, kind: 'pending' }]);

  queue.queue(visible, { kind: 'translation', text: '译文结果' });
  await Promise.resolve();
  assert.deepEqual(rendered, [
    { id: 1, kind: 'pending' },
    { id: 1, kind: 'translation', text: '译文结果' },
  ]);
  assert.deepEqual(scrollCalls, []);
});

test('同一微任务轮次内的多条结果合并渲染，后者覆盖同块的 pending', async () => {
  const first = makeBlock(1, { top: 40, bottom: 80 });
  const second = makeBlock(2, { top: 100, bottom: 140 });
  const rendered = [];
  const { env } = makeEnv({ scrollY: 200 });
  const queue = new PageRenderQueue({
    isActive: () => true,
    getBlocks: () => [first, second],
    renderNow: (block, render) => rendered.push({ id: block.id, ...render }),
    env,
  });

  queue.queue(first, { kind: 'pending' });
  queue.queue(second, { kind: 'pending' });
  queue.queue(first, { kind: 'translation', text: '第一段译文' });
  await Promise.resolve();

  assert.deepEqual(rendered, [
    { id: 1, kind: 'translation', text: '第一段译文' },
    { id: 2, kind: 'pending' },
  ]);
});

test('cancel 与 clear 后不会再把过时渲染落到页面', async () => {
  const first = makeBlock(1, { top: 40, bottom: 80 });
  const second = makeBlock(2, { top: 100, bottom: 140 });
  const rendered = [];
  const { env } = makeEnv();
  const queue = new PageRenderQueue({
    isActive: () => true,
    getBlocks: () => [first, second],
    renderNow: (block, render) => rendered.push({ id: block.id, ...render }),
    env,
  });

  queue.queue(first, { kind: 'pending' });
  queue.queue(second, { kind: 'pending' });
  queue.cancel(first);
  await Promise.resolve();
  assert.deepEqual(rendered, [{ id: 2, kind: 'pending' }]);

  queue.queue(second, { kind: 'translation', text: '不应写入' });
  queue.clear();
  await Promise.resolve();
  assert.deepEqual(rendered, [{ id: 2, kind: 'pending' }]);
});

test('向下滚动后仅视口内段落渲染不会触发锚点滚动补偿', async () => {
  const topVisible = makeBlock(1, { top: 20, bottom: 60 });
  const midVisible = makeBlock(2, { top: 260, bottom: 300 });
  const { env, scrollCalls } = makeEnv({ scrollY: 600, viewportHeight: 800 });
  const queue = new PageRenderQueue({
    isActive: () => true,
    getBlocks: () => [topVisible, midVisible],
    renderNow: (block) => {
      if (block === topVisible) midVisible.host.shift(50);
    },
    env,
  });

  queue.queue(topVisible, { kind: 'translation', text: '视口顶部段落译文' });
  await Promise.resolve();
  assert.deepEqual(scrollCalls, []);
});

test('向下滚动后视口上方段落补译回填会按非固定阅读锚点补偿滚动位置', async () => {
  const above = makeBlock(1, { top: -240, bottom: -180 });
  const wrapper = makeBlock(2, { top: -900, bottom: 2000 });
  const stickyHeader = makeBlock(3, { top: 0, bottom: 48 }, { fixed: true });
  const readingAnchor = makeBlock(4, { top: 80, bottom: 130 });
  const belowAnchor = makeBlock(5, { top: 200, bottom: 250 });

  const { env, scrollCalls, overflowAnchorHistory, getScrollY } = makeEnv({
    scrollY: 1000,
    viewportHeight: 800,
    overflowAnchor: 'auto',
    fixedHosts: new Set([stickyHeader.host]),
  });

  const queue = new PageRenderQueue({
    isActive: () => true,
    getBlocks: () => [above, wrapper, stickyHeader, readingAnchor, belowAnchor],
    renderNow: (block) => {
      if (block === above) {
        readingAnchor.host.shift(96);
        belowAnchor.host.shift(96);
      }
    },
    env,
  });

  queue.queue(above, { kind: 'translation', text: '视口上方补译结果' });
  await Promise.resolve();

  assert.deepEqual(scrollCalls, [{ x: 0, y: 96 }]);
  assert.equal(getScrollY(), 1096);
  assert.deepEqual(overflowAnchorHistory, ['none', 'auto']);
});
