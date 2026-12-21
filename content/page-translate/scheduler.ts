import {
  BLOCK_MAX_LENGTH,
  MAX_CHARS_PER_BATCH,
  MAX_CONCURRENCY,
} from '@/utils/constants';
import { requestTranslateBatch } from '@/utils/messaging';
import {
  hasRenderedTranslation,
  injectFailurePlaceholder,
  injectTranslation,
  showTranslatingPlaceholder,
} from './injector';
import { makeTranslationBatches } from './batching';
import {
  joinLongTextTranslations,
  makeLongTextBatches,
  splitLongText,
} from './long-text';
import type { TextBlock } from '@/utils/types';

export interface TranslationRenderHooks {
  /** 在页面上显示请求中的占位符。 */
  renderPending?: (block: TextBlock) => void;
  /** 在页面上显示成功译文。 */
  renderTranslation?: (block: TextBlock, translated: string) => void;
  /** 在页面上显示失败占位符。 */
  renderFailure?: (block: TextBlock, reason: string) => void;
}

/**
 * 分块翻译：先译当前视口，再译视口下方，最后才补视口上方。
 * 第一批最多 5 条，其余 ≤20 条 / ≤3000 字符，超长块独立成批。
 * 同一轮最多并发两批；后台按模型服务限流，智谱免费接口批与批之间另留空档。
 * isCancelled 为真时不再发送后续批（响应到达的结果仍会渲染）。
 */
export async function scheduleTranslation(
  blocks: TextBlock[],
  consentId: string,
  isCancelled: () => boolean,
  onTranslated?: (sourceText: string, translated: string) => void,
  onFailed?: (sourceText: string, reason?: string) => void,
  renderHooks: TranslationRenderHooks = {},
): Promise<void> {
  const batches = makeTranslationBatches([...blocks].sort(byReadingOrder));
  let index = 0;

  const workerCount = Math.min(MAX_CONCURRENCY, batches.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (index < batches.length) {
        if (isCancelled()) return;
        const batch = batches[index++];
        if (!batch) return;
        await translateOneBatch(batch, consentId, isCancelled, onTranslated, onFailed, renderHooks);
      }
    }),
  );
}

async function translateOneBatch(
  batch: TextBlock[],
  consentId: string,
  isCancelled: () => boolean,
  onTranslated?: (sourceText: string, translated: string) => void,
  onFailed?: (sourceText: string, reason?: string) => void,
  renderHooks: TranslationRenderHooks = {},
): Promise<void> {
  const queued = batch.filter((block) => !block.hold);
  for (const block of batch) {
    if (block.hold) {
      if (block.state !== 'done') block.state = 'pending';
      onFailed?.(block.sourceText);
      continue;
    }
    block.state = 'translating';
    (renderHooks.renderPending ?? showTranslatingPlaceholder)(block);
  }
  if (queued.length === 0) return;
  if (queued.some((block) => block.sourceText.length > BLOCK_MAX_LENGTH)) {
    await translateLongBlocks(queued, consentId, isCancelled, onTranslated, onFailed, renderHooks);
    return;
  }
  const response = await requestTranslateBatch(
    queued.map((block) => block.sourceText), 'page', { source: 'page', consentId }, isCancelled,
  );

  // 请求在途期间用户已关闭/重启翻译：丢弃结果，避免注入到已清理的页面
  if (isCancelled()) return;

  if (response.ok) {
    queued.forEach((block, i) => {
      if (block.hold) {
        if (block.state !== 'done') block.state = 'pending';
        onFailed?.(block.sourceText);
        return;
      }
      const result = response.results[i];
      if (result) {
        block.state = 'done';
        block.translatedText = result;
        onTranslated?.(block.sourceText, result);
        if (!block.host.isConnected || hasRenderedTranslation(block.host)) return;
        (renderHooks.renderTranslation ?? injectTranslation)(block, result);
      } else {
        const reason = '返回结果缺失或为空';
        block.state = 'failed';
        onFailed?.(block.sourceText, reason);
        if (!block.host.isConnected || hasRenderedTranslation(block.host)) return;
        (renderHooks.renderFailure ?? injectFailurePlaceholder)(block, reason);
      }
    });
  } else {
    for (const block of queued) {
      if (block.hold) {
        if (block.state !== 'done') block.state = 'pending';
        onFailed?.(block.sourceText);
        continue;
      }
      block.state = 'failed';
      onFailed?.(block.sourceText, response.error.message);
      if (!block.host.isConnected || hasRenderedTranslation(block.host)) continue;
      (renderHooks.renderFailure ?? injectFailurePlaceholder)(block, response.error.message);
    }
    console.debug('[uct] batch failed:', response.error.code, response.error.message);
  }
}

async function translateLongBlocks(
  blocks: TextBlock[],
  consentId: string,
  isCancelled: () => boolean,
  onTranslated?: (sourceText: string, translated: string) => void,
  onFailed?: (sourceText: string, reason?: string) => void,
  renderHooks: TranslationRenderHooks = {},
): Promise<void> {
  await Promise.all(blocks.map(async (block) => {
    try {
      const segments = splitLongText(block.sourceText);
      const batches = makeLongTextBatches(segments, MAX_CHARS_PER_BATCH);
      const responses = await Promise.all(batches.map((items) => requestTranslateBatch(
        items,
        'page',
        { source: 'page', consentId },
        isCancelled,
      )));
      if (isCancelled()) return;
      if (block.hold) {
        if (block.state !== 'done') block.state = 'pending';
        onFailed?.(block.sourceText);
        return;
      }
      const failed = responses.find((response) => !response.ok);
      if (failed && !failed.ok) {
        markLongBlockFailed(block, failed.error.message, onFailed, renderHooks);
        return;
      }
      const translatedSegments = responses.flatMap((response) => response.ok ? response.results : []);
      if (translatedSegments.length !== segments.length || translatedSegments.some((text) => !text)) {
        markLongBlockFailed(block, '长段落分段翻译结果缺失', onFailed, renderHooks);
        return;
      }
      const translated = joinLongTextTranslations(segments, translatedSegments as string[]);
      block.state = 'done';
      block.translatedText = translated;
      onTranslated?.(block.sourceText, translated);
      if (block.host.isConnected && !hasRenderedTranslation(block.host)) {
        (renderHooks.renderTranslation ?? injectTranslation)(block, translated);
      }
    } catch (error) {
      if (isCancelled()) return;
      const reason = error instanceof Error ? error.message : String(error);
      markLongBlockFailed(block, reason, onFailed, renderHooks);
    }
  }));
}

function markLongBlockFailed(
  block: TextBlock,
  reason: string,
  onFailed?: (sourceText: string, reason?: string) => void,
  renderHooks: TranslationRenderHooks = {},
): void {
  block.state = 'failed';
  onFailed?.(block.sourceText, reason);
  if (block.host.isConnected && !hasRenderedTranslation(block.host)) {
    (renderHooks.renderFailure ?? injectFailurePlaceholder)(block, reason);
  }
}

/** 当前屏幕优先，否则用户要先等完已经滚过去的正文 */
function byReadingOrder(a: TextBlock, b: TextBlock): number {
  const zoneDelta = zoneOf(a.host) - zoneOf(b.host);
  if (zoneDelta !== 0) return zoneDelta;
  return visualTop(a.host) - visualTop(b.host);
}

/** 0 视口内，1 视口下方，2 视口上方 */
function zoneOf(el: Element): number {
  if (!el.isConnected) return 3;
  const rect = el.getBoundingClientRect();
  if (rect.bottom > 0 && rect.top < window.innerHeight) return 0;
  if (rect.top >= window.innerHeight) return 1;
  return 2;
}

function visualTop(el: Element): number {
  if (!el.isConnected) return Number.POSITIVE_INFINITY;
  const rect = el.getBoundingClientRect();
  return rect.top + window.scrollY;
}
