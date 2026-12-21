import { initSelectionDetector } from '@/content/selection/detector';
import {
  captureSelectionParts,
  fillSelectionError,
  fillSelectionResult,
  insertSelectionPending,
  type SelectionPart,
} from '@/content/selection/inline';
import { createSelectionPopup } from '@/content/selection/popup';
import { PageTranslationController } from '@/content/page-translate/page-controller';
import { initPageObserver } from '@/content/page-translate/observer';
import { MAX_CHARS_PER_BATCH, MAX_ITEMS_PER_BATCH } from '@/utils/constants';
import { getContentSettings, isContentMessage, requestSelectionAnalysis, requestTranslateBatch } from '@/utils/messaging';
import type { ContentSettings, TabTranslationState, TranslateBatchResponse } from '@/utils/types';
import type { WordResponse } from '@/utils/wordbook';

export default defineContentScript({
  registration: 'runtime',
  noScriptStartedPostMessage: true,
  async main(ctx) {
    if (window !== window.top) return;
    let settings: ContentSettings | undefined;
    let settingsRevision = 0;
    const pageController = new PageTranslationController();
    const popup = await createSelectionPopup(ctx, {
      canSave: () => Boolean(settings?.allowBookmarks),
      async onSave(draft) {
        if (!settings?.selectionEnabled || !settings.consentId) return { ok: false, error: '本站划词已关闭。' };
        return await browser.runtime.sendMessage({
          type: 'WORD_SAVE', ...draft, consentId: settings.consentId,
        }) as WordResponse;
      },
      onTranslate({ range }) {
        if (settings?.selectionEnabled && settings.consentId) {
          const { consentId } = settings;
          translateSelection(range, pageController, consentId, () =>
            !settings?.selectionEnabled || settings.consentId !== consentId);
        }
      },
      async onAnalyze(text, context) {
        if (!settings?.selectionEnabled || !settings.consentId) {
          return { ok: false, error: { code: 'AUTH', message: '划词已关闭，请检查扩展设置。' } };
        }
        return requestSelectionAnalysis(text, settings.consentId, context);
      },
    });
    if (ctx.isInvalid) return;

    async function refreshSettings() {
      const revision = ++settingsRevision;
      const next = await getContentSettings().catch(() => undefined);
      if (revision !== settingsRevision || ctx.isInvalid) return;
      const consentChanged = settings?.consentId !== next?.consentId;
      const languageChanged = settings?.targetLang !== next?.targetLang;
      settings = next ?? undefined;
      if (consentChanged || languageChanged || !settings?.selectionEnabled) popup.hide();
      if (pageController.isActive && (consentChanged || languageChanged || !settings?.page.enabled)) pageController.stop();
      if (settings) {
        pageController.setViewMode(settings.page.viewMode);
        pageController.setTargetLanguage(settings.targetLang);
      }
    }

    const initialSettings = refreshSettings();
    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (msg, sender, sendResponse) => {
      if (sender.id !== browser.runtime.id || !isContentMessage(msg)) return;
      if (msg.type === 'GET_TRANSLATION_STATE') {
        sendResponse({ pageActive: pageController.isActive } satisfies TabTranslationState);
        return;
      }
      if (msg.type === 'REFRESH_CONTENT_SETTINGS') {
        void refreshSettings().then(() => sendResponse(true));
        return true;
      }
      void initialSettings.then(() => {
        if (!msg.enabled) {
          pageController.stop();
        } else if (!settings?.page.enabled || !settings.consentId) {
          sendResponse(false);
          return;
        } else if (!pageController.isActive) {
          pageController.start(settings.consentId);
        }
        sendResponse(true);
      }).catch(() => sendResponse(false));
      return true;
    };
    browser.runtime.onMessage.addListener(onMessage);
    ctx.onInvalidated(() => {
      browser.runtime.onMessage.removeListener(onMessage);
      if (pageController.isActive) pageController.stop();
    });

    initSelectionDetector(ctx, {
      isEnabled: () => settings?.selectionEnabled ?? false,
      isInsidePopup: popup.containsTarget,
      onFollowClick: popup.followClick,
      onOutsidePress: popup.closeAnalysis,
      onSelectionCleared: popup.selectionCleared,
      onHide: popup.hide,
      onShow: popup.show,
    });
    ctx.addEventListener(window, 'wxt:locationchange', popup.hide);

    initPageObserver(ctx, {
      isActive: () => pageController.isActive,
      onAddedNodes: (nodes) => pageController.handleAddedNodes(nodes),
      hasSelections: () => pageController.hasSelections,
      onRemovedSelection: (slot) => pageController.handleRemovedSelection(slot),
      onTranslationCheck: () => pageController.restoreMissingTranslations(),
      onRouteSwitch: () => pageController.handleRouteSwitch(),
    });
  },
});

type PendingSelection = Pick<SelectionPart, 'text' | 'source'> & { slot: HTMLElement };

function translateSelection(
  range: Range,
  pageController: PageTranslationController,
  consentId: string,
  isCancelled: () => boolean,
): void {
  let batch: PendingSelection[] = [];
  let chars = 0;
  for (const part of captureSelectionParts(range)) {
    const slot = insertSelectionPending(part);
    if (!slot) continue;
    pageController.holdSelection(slot, part.text);
    if (
      batch.length > 0
      && (batch.length >= MAX_ITEMS_PER_BATCH || chars + part.text.length > MAX_CHARS_PER_BATCH)
    ) {
      void translateSelectionBatch(batch, pageController, consentId, isCancelled);
      batch = [];
      chars = 0;
    }
    batch.push({ text: part.text, source: part.source, slot });
    chars += part.text.length;
  }
  if (batch.length > 0) void translateSelectionBatch(batch, pageController, consentId, isCancelled);
}

async function translateSelectionBatch(
  batch: PendingSelection[],
  pageController: PageTranslationController,
  consentId: string,
  isCancelled: () => boolean,
): Promise<void> {
  const response = await requestSelectionBatch(batch, consentId, isCancelled);
  for (const [index, { slot, source }] of batch.entries()) {
    if (!slot.isConnected) {
      pageController.handleRemovedSelection(slot);
      continue;
    }
    const result = response.ok ? response.results[index] : null;
    if (result) {
      fillSelectionResult(slot, result, source);
      pageController.finishSelection(slot);
    } else {
      fillSelectionError(slot, response.ok ? '翻译结果为空' : response.error.message);
      pageController.releaseSelection(slot);
    }
  }
}

async function requestSelectionBatch(
  batch: PendingSelection[],
  consentId: string,
  isCancelled: () => boolean,
): Promise<TranslateBatchResponse> {
  const authorization = { source: 'selection' as const, consentId };
  const [part] = batch;
  if (batch.length !== 1 || !part || part.text.length <= MAX_CHARS_PER_BATCH) {
    return requestTranslateBatch(batch.map(({ text }) => text), 'page', authorization, isCancelled);
  }

  // 超长单段分开请求，译完再合到原来的段落位置。
  const translations: string[] = [];
  const cancelled = () => isCancelled() || !part.slot.isConnected;
  for (const text of splitLongSelection(part.text)) {
    const response = await requestTranslateBatch([text], 'page', authorization, cancelled);
    if (!response.ok) return response;
    const result = response.results[0];
    if (!result) return { ok: true, results: [null] };
    translations.push(result);
  }
  return { ok: true, results: [translations.join(' ')] };
}

function* splitLongSelection(text: string): Iterable<string> {
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + MAX_CHARS_PER_BATCH, text.length);
    if (end < text.length) {
      const chunk = text.slice(start, end);
      const sentence = [...chunk.matchAll(/[.!?](?=\s)|[。！？]/gu)].at(-1);
      const word = chunk.search(/\s+\S*$/u);
      const halfway = chunk.length / 2;
      if (sentence && sentence.index + 1 >= halfway) end = start + sentence.index + 1;
      else if (word >= halfway) end = start + word;
      else if (/^[\uDC00-\uDFFF]$/u.test(text[end] ?? '')) end--;
    }
    const chunk = text.slice(start, end).trim();
    if (chunk) yield chunk;
    start = end;
  }
}
