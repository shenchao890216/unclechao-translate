import {
  BLOCK_MIN_LENGTH,
  SCROLL_TRANSLATE_DEBOUNCE_MS,
} from '@/utils/constants';
import type { TextBlock, ViewMode } from '@/utils/types';
import { enclosingBlock, restoreSelectionSlot } from '@/content/selection/inline';
import { extractBlocks } from './extractor';
import {
  applyViewMode,
  clearTranslations,
  hasRenderedTranslation,
  hasTranslationSlot,
  hidePageNotice,
  injectPageStyles,
  injectFailurePlaceholder,
  injectTranslation,
  removeFailedPageSlot,
  removePageSlot,
  removePendingPageSlot,
  showPageNotice,
  showTranslatingPlaceholder,
} from './injector';
import { PageRenderQueue, type PendingRender } from './render-queue';
import { scheduleTranslation, type TranslationRenderHooks } from './scheduler';
import { isInTranslatedRange } from './viewport';

interface SelectionHold {
  parent: Element;
  root: Element;
  text: string;
}

/**
 * 整页翻译状态机：先译视口及其上方，其余随滚动补译。
 * session 会话号在 stop/restart 时递增，使在途调度自动失效。
 */
export class PageTranslationController {
  private blocks: TextBlock[] = [];
  private nextId = 1;
  private session = 0;
  private active = false;
  private consentId = '';
  private viewMode: ViewMode = 'dual';
  private skipChinese = true;
  /** 本轮会话已译过的原文。滚动把同一段 DOM 拆掉重建时直接复用，不再请求模型 */
  private cache = new Map<string, string>();
  private inflight = new Set<string>();
  /** 同一句已经在请求中时，后出现的宿主等结果回来再注入 */
  private waiters = new Map<string, TextBlock[]>();
  /** 整页翻译只给当前段落中仍在原位的划词译文让位。 */
  private selectionHolds = new Map<HTMLElement, SelectionHold>();
  /** 当前还有几批视口翻译在请求，用于开关「正在翻译…」 */
  private noticeDepth = 0;
  private scrollTimer: number | undefined;
  private readonly renderQueue = new PageRenderQueue<TextBlock>({
    isActive: () => this.active,
    getBlocks: () => this.blocks,
    renderNow: (block, render) => this.renderNow(block, render),
  });
  private readonly onScroll = (): void => {
    window.clearTimeout(this.scrollTimer);
    this.scrollTimer = window.setTimeout(() => {
      if (!this.active) return;
      this.flushReached();
    }, SCROLL_TRANSLATE_DEBOUNCE_MS);
  };

  get isActive(): boolean {
    return this.active;
  }

  get hasSelections(): boolean {
    return this.selectionHolds.size > 0;
  }

  setViewMode(mode: ViewMode): void {
    this.viewMode = mode;
    if (this.active) {
      applyViewMode(mode);
      this.renderQueue.flush();
    }
  }

  setTargetLanguage(language: string): void {
    this.skipChinese = /^(?:中文|汉语|漢語|简体(?:中文)?|中文[（(]简体[）)]|zh(?:[-_]hans)?(?:[-_]cn)?|chinese|simplified chinese)$/i.test(language.trim());
  }

  /**
   * 划词开始翻译这段。先撤掉整页的「翻译中…」，
   * 避免同一段原文再挂一份整页译文。
   */
  holdSelection(slot: HTMLElement, text: string): void {
    const parent = slot.parentElement;
    if (!parent) return;
    const selection = { parent, root: enclosingBlock(slot) ?? parent, text };
    this.selectionHolds.set(slot, selection);
    this.holdCovered(selection, false);
  }

  /** 划词成功：这段不再进入整页翻译，已注入的整页译文也撤掉 */
  finishSelection(slot: HTMLElement): void {
    const selection = this.selectionHolds.get(slot);
    if (!selection) return;
    this.holdCovered(selection, true);
  }

  /** 划词失败：把让出去的整页块还回来 */
  releaseSelection(slot: HTMLElement): void {
    const selection = this.selectionHolds.get(slot);
    if (!selection) return;
    this.selectionHolds.delete(slot);
    for (const block of this.blocks) {
      if (selectionCoversBlock(selection, block)) this.releaseCoveredBlock(block);
    }
    this.flushReached();
  }

  handleRemovedSelection(slot: HTMLElement): void {
    const selection = this.selectionHolds.get(slot);
    if (!selection) return;
    if (slot.isConnected && slot.parentElement === selection.parent) return;
    if (!slot.isConnected && restoreSelectionSlot(slot)) {
      this.holdCovered(selection, true);
      return;
    }
    this.selectionHolds.delete(slot);
    if (!this.active || !selection.root.isConnected) return;

    const previous = this.blocks.find((block) => block.host === selection.root);
    const hadPageSlot = previous && hasTranslationSlot(previous.host);
    // 部分划词时，整页的旧译文可能只包含未选中的文字。
    if (previous) {
      this.cancelPendingRender(previous);
      removePageSlot(previous.host);
    }
    const found = this.collectBlocks([selection.root]);
    if (previous) {
      const current = found.find((block) => block.host === previous.host);
      if (previous.sourceText === current?.sourceText) {
        this.releaseCoveredBlock(previous);
        if (hadPageSlot && !previous.hold && previous.state !== 'translating') previous.state = 'pending';
      } else {
        // 原文已改变，旧请求返回时不能把译文落到新内容下。
        previous.hold = true;
        this.blocks = this.blocks.filter((block) => block !== previous);
      }
    }
    this.addNewBlocks(found);
    this.flushReached();
  }

  private releaseCoveredBlock(block: TextBlock): void {
    if (!block.hold) return;
    block.hold = this.coveredBySelection(block);
    if (block.hold || hasRenderedTranslation(block.host)) return;
    if (block.state === 'done' || (block.state === 'translating' && !this.inflight.has(block.sourceText))) {
      block.state = 'pending';
    }
  }

  /** SPA 增量：新节点先入队，只有已经滚到视口附近的才翻译 */
  handleAddedNodes(nodes: Element[]): void {
    if (!this.active) return;
    if (this.addNewBlocks(this.collectBlocks(nodes))) this.flushReached();
  }

  private addNewBlocks(blocks: TextBlock[]): boolean {
    const count = this.blocks.length;
    for (const current of blocks) {
      if (this.blocks.some((block) => block.host === current.host && block.sourceText === current.sourceText)) continue;
      this.blocks.push(current);
    }
    return this.blocks.length > count;
  }

  /** 网页可能只移除译文、保留原文；原文未变就直接补回，不发请求。 */
  restoreMissingTranslations(): void {
    if (!this.active) return;
    for (const block of this.blocks) {
      const { host, sourceText, translatedText } = block;
      if (block.hold || block.state !== 'done' || !translatedText || !host.isConnected || hasTranslationSlot(host)) continue;
      // 先清掉残留的宿主标记，否则「仅译文」模式会把原文隐藏，无法重新提取。
      removePageSlot(host);
      if (extractBlocks(host, block.id, this.skipChinese).some((current) => current.host === host && current.sourceText === sourceText)) {
        this.queueTranslationRender(block, translatedText);
      }
    }
  }

  /** 路径变化：清理后全量重提取。滚动和 hash 定位不会走到这里 */
  handleRouteSwitch(): void {
    if (!this.active) return;
    this.start(this.consentId);
  }

  stop(): void {
    this.cache.clear();
    this.inflight.clear();
    this.waiters.clear();
    this.invalidate();
  }

  private invalidate(): void {
    this.session++;
    this.active = false;
    this.blocks = [];
    this.inflight.clear();
    this.waiters.clear();
    this.noticeDepth = 0;
    this.renderQueue.clear();
    this.unbindScroll();
    clearTranslations();
  }

  start(consentId: string): void {
    this.invalidate(); // 清掉页面上的旧译文，但保留 cache，避免同一句再次请求
    // 用户可能在 DOM 观察的去抖结束前就开启整页翻译。
    for (const slot of this.selectionHolds.keys()) this.handleRemovedSelection(slot);
    this.active = true;
    this.consentId = consentId;

    injectPageStyles();
    applyViewMode(this.viewMode);
    this.bindScroll();

    const blocks = this.collectBlocks([document.body]);
    this.blocks = blocks;
    if (blocks.length === 0) {
      this.stop();
      showPageNotice(this.skipChinese
        ? '没有找到可翻译的外文。中文内容、代码块和隐藏区域会跳过。'
        : '没有找到可翻译的正文。代码块和隐藏区域会跳过。');
      return;
    }

    this.flushReached();
  }

  /** 把文档顶部到当前视口（再加一点提前量）之内、尚未翻译的块送出去 */
  private flushReached(): void {
    if (!this.active) return;
    const due: TextBlock[] = [];
    for (const block of this.blocks) {
      if (block.hold || block.state !== 'pending') continue;
      if (!block.host.isConnected || !isInTranslatedRange(block.host)) continue;
      block.state = 'translating';
      due.push(block);
    }
    if (due.length === 0) return;
    void this.runTranslation(due, this.session);
  }

  private queuePendingRender(block: TextBlock): void {
    this.renderQueue.queue(block, { kind: 'pending' });
  }

  private queueTranslationRender(block: TextBlock, text: string): void {
    this.renderQueue.queue(block, { kind: 'translation', text });
  }

  private queueFailureRender(block: TextBlock, reason: string): void {
    this.renderQueue.queue(block, { kind: 'failure', reason });
  }

  private cancelPendingRender(block: TextBlock): void {
    this.renderQueue.cancel(block);
  }

  private renderNow(block: TextBlock, render: PendingRender): void {
    if (!block.host.isConnected || block.hold) return;
    if (render.kind === 'pending') {
      if (!hasTranslationSlot(block.host)) showTranslatingPlaceholder(block);
      return;
    }
    if (render.kind === 'translation') {
      if (render.text && !hasRenderedTranslation(block.host)) injectTranslation(block, render.text);
      return;
    }
    if (render.reason && !hasRenderedTranslation(block.host)) injectFailurePlaceholder(block, render.reason);
  }

  private async runTranslation(blocks: TextBlock[], session: number): Promise<void> {
    if (session !== this.session) return;
    const fresh = this.restoreCached(blocks);
    if (fresh.length === 0) {
      if (this.noticeDepth === 0) this.showFailedNotice();
      return;
    }

    this.noticeDepth++;
    if (this.noticeDepth === 1) showPageNotice('正在翻译…', true);
    try {
      await this.translate(fresh);
    } finally {
      if (session !== this.session) return;
      this.noticeDepth = Math.max(0, this.noticeDepth - 1);
      if (this.noticeDepth === 0) this.showFailedNotice();
    }
  }

  private failedBlocks(): TextBlock[] {
    return this.blocks.filter((block) => block.state === 'failed' && block.host.isConnected && !block.hold);
  }

  private showFailedNotice(): void {
    const count = this.failedBlocks().length;
    if (count === 0) {
      hidePageNotice();
      return;
    }
    showPageNotice(`有 ${count} 段未译。若提示权限或 API Key 问题，请先在设置中检查。`, false, () => this.retryFailed());
  }

  private retryFailed(): void {
    if (!this.active || this.noticeDepth !== 0) return;
    const blocks = this.failedBlocks();
    if (blocks.length === 0) {
      hidePageNotice();
      return;
    }
    for (const block of blocks) {
      this.cancelPendingRender(block);
      removeFailedPageSlot(block);
      block.state = 'translating';
    }
    void this.runTranslation(blocks, this.session);
  }

  private bindScroll(): void {
    document.addEventListener('scroll', this.onScroll, { passive: true, capture: true });
    window.addEventListener('resize', this.onScroll, { passive: true });
  }

  private unbindScroll(): void {
    document.removeEventListener('scroll', this.onScroll, true);
    window.removeEventListener('resize', this.onScroll);
    window.clearTimeout(this.scrollTimer);
  }

  private collectBlocks(roots: Element[]): TextBlock[] {
    const blocks: TextBlock[] = [];
    for (const root of roots) {
      const found = extractBlocks(root, this.nextId, this.skipChinese);
      this.nextId += found.length;
      for (const block of found) this.claimSelection(block);
      blocks.push(...found);
    }
    return blocks;
  }

  /** 命中缓存的块立即注入，返回仍需请求模型的块 */
  private restoreCached(blocks: TextBlock[]): TextBlock[] {
    const fresh: TextBlock[] = [];
    for (const block of blocks) {
      if (!block.host.isConnected) {
        if (block.state === 'translating') block.state = 'pending';
        continue;
      }
      if (hasRenderedTranslation(block.host)) {
        block.state = 'done';
        continue;
      }
      if (block.hold || this.coveredBySelection(block)) {
        this.claimSelection(block);
        continue;
      }
      const cached = this.cache.get(block.sourceText);
      if (cached) {
        block.state = 'done';
        block.translatedText = cached;
        this.queueTranslationRender(block, cached);
        continue;
      }
      if (this.inflight.has(block.sourceText)) {
        const waiting = this.waiters.get(block.sourceText) ?? [];
        waiting.push(block);
        this.waiters.set(block.sourceText, waiting);
        this.queuePendingRender(block);
        continue;
      }
      this.inflight.add(block.sourceText);
      fresh.push(block);
    }
    return fresh;
  }

  private translate(blocks: TextBlock[]): Promise<void> {
    const currentSession = this.session;
    return scheduleTranslation(
      blocks,
      this.consentId,
      () => currentSession !== this.session,
      (source, translated) => {
        if (currentSession !== this.session) return;
        this.remember(source, translated);
      },
      (source, reason) => {
        if (currentSession !== this.session) return;
        this.inflight.delete(source);
        const waiting = this.waiters.get(source) ?? [];
        this.waiters.delete(source);
        for (const block of waiting) {
          if (block.state !== 'translating') continue;
          if (reason && !block.hold && block.host.isConnected && !hasRenderedTranslation(block.host)) {
            block.state = 'failed';
            this.queueFailureRender(block, reason);
          } else {
            block.state = 'pending';
            this.cancelPendingRender(block);
            removePendingPageSlot(block.host);
          }
        }
      },
      this.translationRenderHooks(),
    );
  }

  private translationRenderHooks(): TranslationRenderHooks {
    return {
      renderPending: (block) => this.queuePendingRender(block),
      renderTranslation: (block, translated) => this.queueTranslationRender(block, translated),
      renderFailure: (block, reason) => this.queueFailureRender(block, reason),
    };
  }

  private holdCovered(selection: SelectionHold, finished: boolean): void {
    for (const block of this.blocks) {
      if (!selectionCoversBlock(selection, block)) continue;
      block.hold = true;
      this.cancelPendingRender(block);
      if (finished) {
        block.state = 'done';
        removePageSlot(block.host);
      } else {
        removePendingPageSlot(block.host);
      }
    }
  }

  private claimSelection(block: TextBlock): void {
    if (!this.coveredBySelection(block)) return;
    block.hold = true;
    block.state = 'done';
    this.cancelPendingRender(block);
    removePendingPageSlot(block.host);
  }

  private coveredBySelection(block: TextBlock): boolean {
    for (const [slot, selection] of this.selectionHolds) {
      if (slot.isConnected && slot.parentElement === selection.parent && selectionCoversBlock(selection, block)) return true;
    }
    return false;
  }

  private remember(sourceText: string, translated: string): void {
    this.cache.set(sourceText, translated);
    this.inflight.delete(sourceText);
    const waiting = this.waiters.get(sourceText) ?? [];
    this.waiters.delete(sourceText);
    for (const block of waiting) {
        if (block.hold || !block.host.isConnected || hasRenderedTranslation(block.host)) continue;
        block.state = 'done';
        block.translatedText = translated;
        this.queueTranslationRender(block, translated);
    }
  }
}

function compactText(text: string): string {
  return text.replace(/\s+/g, '');
}

/** 划词原文已经覆盖这块时，整页不再译。只划了其中几个字时，其余仍交给整页 */
function selectionCoversBlock(selection: SelectionHold, block: TextBlock): boolean {
  if (!block.host.contains(selection.parent)) return false;
  const picked = compactText(selection.text);
  const source = compactText(block.sourceText);
  if (!picked || !source) return false;
  if (picked.includes(source)) return true;
  if (!source.includes(picked)) return false;
  const leftover = source.length - picked.length;
  return leftover < BLOCK_MIN_LENGTH || picked.length >= source.length * 0.85;
}
