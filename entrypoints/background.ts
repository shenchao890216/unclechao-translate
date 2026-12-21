import { BLOCK_MAX_LENGTH, MAX_CHARS_PER_BATCH, MAX_ITEMS_PER_BATCH } from '@/utils/constants';
import { LlmRequestError, listModels, toTranslateError } from '@/utils/llm-client';
import { getActiveTab, getTabTranslationState, refreshContentSettings, setPageTranslation } from '@/utils/messaging';
import { analyzeSelection, readSelectionAnalysisRequest } from '@/utils/selection-analysis';
import { hasModelConsent, isLlmConfigured, loadSettings, onSettingsChanged, parseModelUrl, protectSettings, writeSettings } from '@/utils/settings';
import { hostPermission, isSelectionEnabled, parsePageUrl, removeRevokedSelectionSites } from '@/utils/sites';
import { clearTranslationCache, translateBatch } from '@/utils/translator';
import { QUICK_LANGUAGES } from '@/utils/quick-languages';
import { writeWords } from '@/utils/wordbook-storage';
import type { WordChange, WordDraft } from '@/utils/wordbook';
import {
  TEST_TRANSLATION_TEXT,
  type ContentSettings,
  type ListModelsRequest,
  type Settings,
  type TranslateBatchRequest,
  type TranslationAuthorization,
} from '@/utils/types';

export default defineBackground(() => {
  const initialize = () => void protectSettings().catch(console.error);
  initialize();
  browser.runtime.onInstalled.addListener(initialize);
  browser.runtime.onStartup.addListener(initialize);
  onSettingsChanged(() => {
    clearTranslationCache();
    void refreshContentSettings().catch(console.error);
  });
  browser.permissions.onRemoved.addListener(() => {
    clearTranslationCache();
    void removeRevokedSelectionSites()
      .finally(refreshContentSettings)
      .catch(console.error);
  });

  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (sender.id !== browser.runtime.id || !isRecord(message)) return;
    const fromBook = sender.url === browser.runtime.getURL('/wordbook.html') && sender.frameId === 0;
    if (fromBook && isWordChange(message)) {
      void writeWords(message).then(sendResponse);
      return true;
    }
    if (message.type === 'QUICK_TRANSLATE' && (fromBook || sender.url === browser.runtime.getURL('/popup.html'))) {
      void quickTranslate(message).then(
        (results) => sendResponse({ ok: true, results }),
        (error: unknown) => sendResponse({ ok: false, error: toTranslateError(error) }),
      );
      return true;
    }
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
      void queueTranslation([TEST_TRANSLATION_TEXT], getConfiguredSettings, true).then(
        (results) => sendResponse({ ok: true, results }),
        (error: unknown) => sendResponse({ ok: false, error: toTranslateError(error) }),
      );
      return true;
    }

    const tabId = sender.tab?.id;
    const page = sender.frameId === 0 && parsePageUrl(sender.url);
    if (tabId === undefined || !page) return;
    if (message.type === 'WORD_SAVE') {
      if (sender.tab?.incognito) {
        sendResponse({ ok: false, error: '无痕窗口不保存收藏。' });
        return;
      }
      void saveSelection(message, page).then(sendResponse, () => {
        sendResponse({ ok: false, error: '无法收藏，请重新选词或检查本站授权。' });
      });
      return true;
    }
    if (message.type === 'GET_CONTENT_SETTINGS') {
      void readContentSettings(page, sender.tab?.incognito).then(sendResponse).catch(() => sendResponse(null));
      return true;
    }
    if (message.type === 'ANALYZE_SELECTION') {
      void handleSelectionAnalysis(message, page, tabId).then(
        (result) => sendResponse({ ok: true, result }),
        (error: unknown) => sendResponse({ ok: false, error: toTranslateError(error) }),
      );
      return true;
    }
    if (!isTranslateBatchRequest(message)) return;
    void handleTranslateBatch(message, page, sender.tab?.incognito).then(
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

function isWordChange(message: Record<string, unknown>): message is Record<string, unknown> & WordChange {
  return typeof message.id === 'string' && (
    message.type === 'WORD_REMOVE'
    || (message.type === 'WORD_EDIT' && typeof message.meaning === 'string' && typeof message.previous === 'string')
    || (message.type === 'WORD_REVIEW' && typeof message.remembered === 'boolean' && typeof message.due === 'number')
  );
}

async function saveSelection(message: Record<string, unknown>, page: URL) {
  const { text, context, consentId } = readSelectionAnalysisRequest(message);
  await getAuthorizedSettings({ source: 'selection', consentId }, page);
  const draft: WordDraft = { text, context };
  if (context && message.contextual === true) draft.contextual = true;
  if (typeof message.meaning === 'string' && message.meaning.length <= 600) draft.meaning = message.meaning.trim();
  if (typeof message.notes === 'string' && message.notes.length <= 2000) draft.notes = message.notes.trim();
  if (typeof message.postPath === 'string') draft.postPath = message.postPath;
  return writeWords({ draft, page });
}

async function quickTranslate({ text, consentId, targetLang }: Record<string, unknown>) {
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_CHARS_PER_BATCH || typeof targetLang !== 'string') {
    throw new LlmRequestError('UNKNOWN', '请输入有效的待译文本。');
  }
  return queueTranslation([text], async () => {
    const settings = await getConfiguredSettings();
    if (settings.consent?.id !== consentId
      || (settings.targetLang !== targetLang && !QUICK_LANGUAGES.includes(targetLang))) {
      throw new LlmRequestError('AUTH', '翻译设置已变更，请重新打开后再试。');
    }
    return { ...settings, targetLang };
  }, true);
}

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

async function readContentSettings(page: URL, incognito = false): Promise<ContentSettings> {
  const settings = await loadSettings();
  const model = parseModelUrl(settings.llm.baseUrl);
  const ready = model && hasModelConsent(settings) && isLlmConfigured(settings.llm)
    && await browser.permissions.contains({ origins: [hostPermission(model)] });
  return {
    consentId: ready ? settings.consent?.id ?? '' : '',
    allowBookmarks: !incognito,
    targetLang: settings.targetLang,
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

/** 智谱免费模型批次间留空档，其余服务允许两批并行。 */
const FREE_TIER_GAP_MS = 2_000;
const MAX_MODEL_CONCURRENCY = 2;
const interactiveRequests: Array<() => Promise<void>> = [];
const pageRequests: Array<() => Promise<void>> = [];
const activeAnalyses = new Map<number, AbortController>();
let drainingModelRequests = false;
let activeModelRequests = 0;

interface ModelSlot {
  active: number;
  nextAllowedAt: number;
}

const modelSlots = new Map<string, ModelSlot>();

function handleTranslateBatch(request: TranslateBatchRequest, page: URL, incognito = false): Promise<(string | null)[]> {
  return queueTranslation(
    request.items,
    () => getAuthorizedSettings(request.authorization, page),
    request.authorization?.source === 'selection',
    incognito ? undefined : page.origin,
  );
}

async function handleSelectionAnalysis(message: Record<string, unknown>, page: URL, tabId: number) {
  const request = readSelectionAnalysisRequest(message);
  const authorization: TranslationAuthorization = { source: 'selection', consentId: request.consentId };
  const controller = new AbortController();
  activeAnalyses.get(tabId)?.abort();
  activeAnalyses.set(tabId, controller);
  try {
    return await queueModelRequest(
      () => {
        if (activeAnalyses.get(tabId) !== controller) {
          throw new LlmRequestError('UNKNOWN', '解析请求已失效。');
        }
        return getAuthorizedSettings(authorization, page);
      },
      (settings, checkAccess) => analyzeSelection(request, settings, checkAccess, controller),
      true,
    );
  } finally {
    if (activeAnalyses.get(tabId) === controller) activeAnalyses.delete(tabId);
  }
}

function queueTranslation(
  items: string[],
  readAuthorizedSettings: () => Promise<Settings>,
  interactive: boolean,
  origin?: string,
): Promise<(string | null)[]> {
  return queueModelRequest(
    readAuthorizedSettings,
    (settings, checkAccess) => translateBatch(items, settings, checkAccess, origin),
    interactive,
  );
}

function queueModelRequest<T>(
  readAuthorizedSettings: () => Promise<Settings>,
  run: (settings: Settings, checkAccess: () => Promise<void>) => Promise<T>,
  interactive: boolean,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const queue = interactive ? interactiveRequests : pageRequests;
    queue.push(() => runModelRequest(readAuthorizedSettings, run).then(resolve, reject));
    if (!drainingModelRequests) void drainModelRequests();
  });
}

async function drainModelRequests(): Promise<void> {
  if (drainingModelRequests) return;
  drainingModelRequests = true;
  while (activeModelRequests < MAX_MODEL_CONCURRENCY && (interactiveRequests.length || pageRequests.length)) {
    const next = interactiveRequests.shift() ?? pageRequests.shift();
    if (!next) break;
    activeModelRequests++;
    void next().finally(() => {
      activeModelRequests = Math.max(0, activeModelRequests - 1);
      void drainModelRequests();
    });
  }
  drainingModelRequests = false;
}

async function runModelRequest<T>(
  readAuthorizedSettings: () => Promise<Settings>,
  run: (settings: Settings, checkAccess: () => Promise<void>) => Promise<T>,
): Promise<T> {
  return keepWorkerAlive(async () => {
    const settings = await readAuthorizedSettings();
    const release = await acquireModelSlot(settings);
    const checkAccess = async () => {
      const current = await readAuthorizedSettings();
      if (settings.consent?.id !== current.consent?.id || settings.consent?.endpoint !== current.consent?.endpoint
        || settings.llm.apiKey !== current.llm.apiKey || settings.llm.model !== current.llm.model
        || settings.targetLang !== current.targetLang) {
        throw new LlmRequestError('AUTH', '模型配置已更改，请重试。');
      }
    };
    try {
      return await run(settings, checkAccess);
    } finally {
      release();
    }
  });
}

/**
 * 同一模型服务按提供商限流。普通服务最多两批并行，智谱免费端点保持
 * 单批串行并在完成后留出空档，避免提速时反而触发 429。
 */
async function acquireModelSlot(settings: Settings): Promise<() => void> {
  const host = parseModelUrl(settings.llm.baseUrl)?.hostname.toLowerCase() ?? settings.llm.baseUrl;
  const freeTier = host === 'open.bigmodel.cn';
  const limit = freeTier ? 1 : MAX_MODEL_CONCURRENCY;
  const slot = modelSlots.get(host) ?? { active: 0, nextAllowedAt: 0 };
  modelSlots.set(host, slot);
  while (slot.active >= limit || slot.nextAllowedAt > Date.now()) {
    const wait = Math.max(50, slot.nextAllowedAt - Date.now());
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  slot.active++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    slot.active = Math.max(0, slot.active - 1);
    if (freeTier) slot.nextAllowedAt = Date.now() + FREE_TIER_GAP_MS;
  };
}

async function getConfiguredSettings(): Promise<Settings> {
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

async function getAuthorizedSettings(authorization: TranslationAuthorization | undefined, page: URL) {
  const settings = await loadSettings();
  if (!authorization || authorization.consentId !== settings.consent?.id
    || !hasModelConsent(settings) || !isLlmConfigured(settings.llm)) {
    throw new LlmRequestError('AUTH', '请在设置中确认当前翻译服务的数据用途。');
  }
  if (authorization.source === 'selection') {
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
