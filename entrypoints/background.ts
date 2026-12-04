import { BLOCK_MAX_LENGTH, MAX_ITEMS_PER_BATCH } from '@/utils/constants';
import { LlmRequestError, listModels, toTranslateError } from '@/utils/llm-client';
import { getActiveTab, getTabTranslationState, refreshContentSettings, setPageTranslation } from '@/utils/messaging';
import { hasModelConsent, isLlmConfigured, loadSettings, onSettingsChanged, parseModelUrl, protectSettings, writeSettings } from '@/utils/settings';
import { hostPermission, isSelectionEnabled, parsePageUrl, removeRevokedSelectionSites } from '@/utils/sites';
import { translateBatch } from '@/utils/translator';
import { TEST_TRANSLATION_TEXT, type ContentSettings, type ListModelsRequest, type Settings, type TranslateBatchRequest } from '@/utils/types';

export default defineBackground(() => {
  const initialize = () => void protectSettings().catch(console.error);
  initialize();
  browser.runtime.onInstalled.addListener(initialize);
  browser.runtime.onStartup.addListener(initialize);
  onSettingsChanged(() => void refreshContentSettings().catch(console.error));
  browser.permissions.onRemoved.addListener(() => {
    void removeRevokedSelectionSites()
      .finally(refreshContentSettings)
      .catch(console.error);
  });

  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (sender.id !== browser.runtime.id || !isRecord(message)) return;
    if (message.type === 'SAVE_SETTINGS' && isSettingsPage(sender) && isRecord(message.patch)) {
      const patch = message.patch;
      // 设置页的模型变更与弹窗里的阅读偏好串行合并。
      const saved = settingsWrites.then(() => writeSettings(patch));
      settingsWrites = saved.catch(() => undefined);
      void saved.then(() => sendResponse(true), () => sendResponse(false));
      return true;
    }
    if (message.type === 'LIST_MODELS' && sender.url === browser.runtime.getURL('/options.html') && sender.frameId === 0) {
      void readModelList(message).then(sendResponse).catch(() => {
        sendResponse({ ok: false, error: '无法读取模型列表。' });
      });
      return true;
    }

    if (message.type === 'TEST_TRANSLATION' && sender.url === browser.runtime.getURL('/options.html') && sender.frameId === 0) {
      void queueTranslation([TEST_TRANSLATION_TEXT], getTestSettings).then(
        (results) => sendResponse({ ok: true, results }),
        (error: unknown) => sendResponse({ ok: false, error: toTranslateError(error) }),
      );
      return true;
    }

    const page = sender.tab?.id !== undefined && sender.frameId === 0 && parsePageUrl(sender.url);
    if (!page) return;
    if (message.type === 'GET_CONTENT_SETTINGS') {
      void readContentSettings(page).then(sendResponse).catch(() => sendResponse(null));
      return true;
    }
    if (!isTranslateBatchRequest(message)) return;
    void handleTranslateBatch(message, page).then(
      (results) => sendResponse({ ok: true, results }),
      (error: unknown) => sendResponse({ ok: false, error: toTranslateError(error) }),
    );
    return true;
  });

  browser.commands.onCommand.addListener((command) => {
    if (command === 'toggle-page-translate') void toggleTranslation().catch(() => undefined);
  });
});

let settingsWrites = Promise.resolve();

function isSettingsPage(sender: Browser.runtime.MessageSender): boolean {
  return sender.url === browser.runtime.getURL('/popup.html')
    || (sender.frameId === 0 && sender.url === browser.runtime.getURL('/options.html'));
}

async function readModelList(message: Record<string, unknown>) {
  const { baseUrl, apiKey } = message as Partial<ListModelsRequest>;
  if (typeof baseUrl !== 'string' || (apiKey !== undefined && typeof apiKey !== 'string')) {
    return { ok: false, error: '模型服务配置无效。' };
  }
  try {
    await requireModelAccess(baseUrl);
    return { ok: true, models: await listModels(baseUrl, apiKey) };
  } catch (error) {
    return { ok: false, error: toTranslateError(error).message };
  }
}

async function toggleTranslation(): Promise<void> {
  const tab = await getActiveTab();
  if (tab?.id === undefined || !parsePageUrl(tab.url)) return;
  const { pageActive } = await getTabTranslationState(tab.id);
  if (!pageActive) {
    const settings = await loadSettings();
    if (!hasModelConsent(settings) || !isLlmConfigured(settings.llm) || !settings.page.enabled) return;
    await requireModelAccess(settings.llm.baseUrl);
  }
  await setPageTranslation(tab.id, !pageActive);
}

async function readContentSettings(page: URL): Promise<ContentSettings> {
  const settings = await loadSettings();
  const model = parseModelUrl(settings.llm.baseUrl);
  const ready = model && hasModelConsent(settings) && isLlmConfigured(settings.llm)
    && await browser.permissions.contains({ origins: [hostPermission(model)] });
  return {
    consentId: ready ? settings.consent?.id ?? '' : '',
    selectionEnabled: Boolean(ready) && settings.selection.enabled && await isSelectionEnabled(hostPermission(page)),
    page: settings.page,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTranslateBatchRequest(msg: Record<string, unknown>): msg is Record<string, unknown> & TranslateBatchRequest {
  const { items, authorization } = msg;
  if (msg.type !== 'TRANSLATE_BATCH' || msg.kind !== 'page' || !isRecord(authorization)
    || (authorization.source !== 'page' && authorization.source !== 'selection')
    || typeof authorization.consentId !== 'string' || !authorization.consentId) return false;
  return Array.isArray(items) && items.length > 0 && items.length <= MAX_ITEMS_PER_BATCH
    && items.every((item) => typeof item === 'string' && item.length > 0 && item.length <= BLOCK_MAX_LENGTH * 3)
    && items.reduce<number>((total, item: string) => total + item.length, 0) <= BLOCK_MAX_LENGTH * 3;
}

async function requireModelAccess(baseUrl: string): Promise<void> {
  const url = parseModelUrl(baseUrl);
  if (!url) throw new LlmRequestError('AUTH', '云端模型服务必须使用 HTTPS。');
  if (!(await browser.permissions.contains({ origins: [hostPermission(url)] }))) {
    throw new LlmRequestError('AUTH', '请在设置中授权访问模型服务。');
  }
}

/** 智谱免费模型批次间留空档。 */
const FREE_TIER_GAP_MS = 2_000;
let requestChain = Promise.resolve();
let notBefore = 0;

function handleTranslateBatch(request: TranslateBatchRequest, page: URL): Promise<(string | null)[]> {
  return queueTranslation(request.items, () => getAuthorizedSettings(request, page));
}

function queueTranslation(items: string[], readAuthorizedSettings: () => Promise<Settings>): Promise<(string | null)[]> {
  const job = requestChain.then(async () => {
    const wait = notBefore - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    const settings = await readAuthorizedSettings();
    const checkAccess = async () => {
      const current = await readAuthorizedSettings();
      if (settings.consent?.id !== current.consent?.id || settings.consent?.endpoint !== current.consent?.endpoint
        || settings.llm.apiKey !== current.llm.apiKey || settings.llm.model !== current.llm.model
        || settings.targetLang !== current.targetLang) {
        throw new LlmRequestError('AUTH', '模型配置已更改，请重新翻译。');
      }
    };
    const gap = parseModelUrl(settings.llm.baseUrl)?.hostname === 'open.bigmodel.cn' ? FREE_TIER_GAP_MS : 0;
    try {
      return await keepWorkerAlive(() => translateBatch(items, settings, checkAccess));
    } finally {
      if (gap) notBefore = Date.now() + gap;
    }
  });
  requestChain = job.then(() => undefined, () => undefined);
  return job;
}

async function getTestSettings(): Promise<Settings> {
  const settings = await loadSettings();
  if (!isLlmConfigured(settings.llm)) {
    throw new LlmRequestError('AUTH', '请填写并保存服务地址、模型和所需的 API Key。');
  }
  if (!hasModelConsent(settings)) {
    throw new LlmRequestError('AUTH', '请确认翻译服务的数据用途并保存。');
  }
  await requireModelAccess(settings.llm.baseUrl);
  return settings;
}

async function getAuthorizedSettings(request: TranslateBatchRequest, page: URL) {
  const settings = await loadSettings();
  if (!request.authorization || request.authorization.consentId !== settings.consent?.id
    || !hasModelConsent(settings) || !isLlmConfigured(settings.llm)) {
    throw new LlmRequestError('AUTH', '请在设置中确认当前翻译服务的数据用途。');
  }
  if (request.authorization.source === 'selection') {
    if (!settings.selection.enabled || !(await isSelectionEnabled(hostPermission(page)))) {
      throw new LlmRequestError('AUTH', '当前网站的划词翻译未开启。');
    }
  } else if (!settings.page.enabled) {
    throw new LlmRequestError('AUTH', '整页翻译已关闭。');
  }
  await requireModelAccess(settings.llm.baseUrl);
  return settings;
}

/** 外部 fetch 不算扩展 API，服务工作线程可能在回复前被挂起。 */
function keepWorkerAlive<T>(task: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => {
    void browser.runtime.getPlatformInfo();
  }, 15_000);
  return task().finally(() => clearInterval(timer));
}
