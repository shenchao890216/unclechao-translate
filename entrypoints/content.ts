import { initSelectionDetector } from '@/content/selection/detector';
import {
  applySelectionSourceMarks,
  captureSelectionParts,
  fillSelectionError,
  fillSelectionResult,
  hasUntranslatedSelection,
  insertSelectionPending,
  type SelectionPart,
} from '@/content/selection/inline';
import { createSelectionTranslateButton } from '@/content/selection/popup';
import { PageTranslationController } from '@/content/page-translate/page-controller';
import { initPageObserver } from '@/content/page-translate/observer';
import { MAX_CHARS_PER_BATCH, MAX_ITEMS_PER_BATCH } from '@/utils/constants';
import { getContentSettings, isContentMessage, requestTranslateBatch } from '@/utils/messaging';
import type { ContentSettings, TabTranslationState } from '@/utils/types';

export default defineContentScript({
  registration: 'runtime',
  noScriptStartedPostMessage: true,
  async main(ctx) {
    if (window !== window.top) return;
    let settings: ContentSettings | undefined;
    let settingsRevision = 0;
    const pageController = new PageTranslationController();
    const translateButton = await createSelectionTranslateButton(ctx, ({ range }) => {
      if (settings?.selectionEnabled && settings.consentId) {
        const { consentId } = settings;
        translateSelection(range, pageController, consentId, () =>
          !settings?.selectionEnabled || settings.consentId !== consentId);
      }
    });
    if (ctx.isInvalid) return;

    async function refreshSettings() {
      const revision = ++settingsRevision;
      const next = await getContentSettings().catch(() => undefined);
      if (revision !== settingsRevision || ctx.isInvalid) return;
      const consentChanged = settings?.consentId !== next?.consentId;
      settings = next ?? undefined;
      if (settings) pageController.setViewMode(settings.page.viewMode);
      if (consentChanged || !settings?.selectionEnabled) translateButton.hide();
      if (pageController.isActive && (consentChanged || !settings?.page.enabled)) pageController.stop();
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
      isInsidePopup: (event) => translateButton.containsTarget(event),
      onHide: () => translateButton.hide(),
      onShow: (target) => {
        if (hasUntranslatedSelection(target.range)) translateButton.show(target);
        else translateButton.hide();
      },
    });

    initPageObserver(ctx, {
      isActive: () => pageController.isActive,
      onAddedNodes: (nodes) => pageController.handleAddedNodes(nodes),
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
    pageController.holdSelection(part.text);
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
  const response = await requestTranslateBatch(
    batch.map(({ text }) => text), 'page', { source: 'selection', consentId }, isCancelled,
  );
  for (const [index, { slot, source, text }] of batch.entries()) {
    if (!slot.isConnected) {
      pageController.releaseSelection(text);
      continue;
    }
    const result = response.ok ? response.results[index] : null;
    if (result) {
      fillSelectionResult(slot, result);
      applySelectionSourceMarks(source);
      pageController.finishSelection(text);
    } else {
      fillSelectionError(slot, response.ok ? '翻译结果为空' : response.error.message);
      pageController.releaseSelection(text);
    }
  }
}
