import { injectContentScript } from './sites';
import type {
  ContentMessage,
  ContentSettings,
  TranslationAuthorization,
  FetchYouTubeCaptionsRequest,
  FetchYouTubeCaptionsResponse,
  ListModelsRequest,
  ListModelsResponse,
  TabTranslationState,
  TranslateBatchRequest,
  TranslateBatchResponse,
  TranslateError,
  TranslateKind,
} from './types';

/**
 * 同一时间只允许一条翻译消息在途。
 * 视口和滚动会并行发起多批，后台若排队再回复，Chrome 会先关掉还在等的通道，
 * 整批目录项就都显示 “message channel closed”。
 */
let translateTail: Promise<unknown> = Promise.resolve();

/** content script → background：请求翻译一批文本，结果顺序与输入一致 */
export function requestTranslateBatch(
  items: string[],
  kind: TranslateKind = 'page',
  authorization?: TranslationAuthorization,
  isCancelled?: () => boolean,
): Promise<TranslateBatchResponse> {
  const run = translateTail.then(() => sendTranslateBatch(items, kind, authorization, isCancelled));
  translateTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** 网页字幕地址是空的，改由 background 下载可用正文 */
export async function requestYouTubeCaptions(
  videoId: string,
  languageCode: string,
): Promise<FetchYouTubeCaptionsResponse> {
  let lastMessage = 'background 无响应';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const request: FetchYouTubeCaptionsRequest = {
        type: 'FETCH_YOUTUBE_CAPTIONS',
        videoId,
        languageCode,
      };
      const response = (await browser.runtime.sendMessage(request)) as
        | FetchYouTubeCaptionsResponse
        | undefined;
      if (!response) return { ok: false, error: 'background 无响应' };
      return response;
    } catch (err) {
      lastMessage = err instanceof Error ? err.message : String(err);
      if (attempt === 0 && isClosedChannel(lastMessage)) continue;
      return { ok: false, error: lastMessage };
    }
  }
  return { ok: false, error: lastMessage };
}

/** options → background：拉取模型列表。请求里带未保存的地址和 Key */
export async function requestListModels(baseUrl: string, apiKey?: string): Promise<ListModelsResponse> {
  let lastMessage = 'background 无响应';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const request: ListModelsRequest = { type: 'LIST_MODELS', baseUrl, apiKey };
      const response = (await browser.runtime.sendMessage(request)) as ListModelsResponse | undefined;
      return response ?? { ok: false, error: lastMessage };
    } catch (err) {
      lastMessage = err instanceof Error ? err.message : String(err);
      if (attempt === 0 && isClosedChannel(lastMessage)) continue;
    }
  }
  return { ok: false, error: lastMessage };
}

async function sendTranslateBatch(
  items: string[],
  kind: TranslateKind,
  authorization?: TranslationAuthorization,
  isCancelled?: () => boolean,
): Promise<TranslateBatchResponse> {
  let lastMessage = 'background 无响应';
  for (let attempt = 0; attempt < 2; attempt++) {
    if (isCancelled?.()) return unknownError('翻译已停止');
    try {
      const request: TranslateBatchRequest = { type: 'TRANSLATE_BATCH', items, kind, authorization };
      const response = (await browser.runtime.sendMessage(request)) as
        | TranslateBatchResponse
        | undefined;
      if (!response) return unknownError('background 无响应');
      return response;
    } catch (err) {
      lastMessage = err instanceof Error ? err.message : String(err);
      if (attempt === 0 && isClosedChannel(lastMessage)) continue;
      return unknownError(lastMessage);
    }
  }
  return unknownError(lastMessage);
}

/** 服务工作线程刚被唤醒，或上一条回复太慢时，Chrome 会丢弃这条异步通道 */
function isClosedChannel(message: string): boolean {
  return /message channel closed|asynchronous response by returning true|receiving end does not exist/i.test(
    message,
  );
}

export async function getActiveTab(): Promise<Browser.tabs.Tab | undefined> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return tab;
}

export async function getContentSettings(): Promise<ContentSettings> {
  return browser.runtime.sendMessage({ type: 'GET_CONTENT_SETTINGS' }) as Promise<ContentSettings>;
}

export async function refreshContentSettings(): Promise<void> {
  const tabs = await browser.tabs.query({});
  await Promise.all(tabs.map(async ({ id }) => {
    if (id === undefined) return;
    await browser.tabs.sendMessage(id, { type: 'REFRESH_CONTENT_SETTINGS' }, { frameId: 0 }).catch(() => undefined);
  }));
}

export async function getTabTranslationState(tabId: number): Promise<TabTranslationState> {
  try {
    return await browser.tabs.sendMessage(tabId, { type: 'GET_TRANSLATION_STATE' }, { frameId: 0 });
  } catch {
    return { pageActive: false };
  }
}

export async function setPageTranslation(tabId: number, enabled: boolean): Promise<boolean> {
  const send = () => browser.tabs.sendMessage(
    tabId, { type: 'SET_PAGE_TRANSLATE', enabled }, { frameId: 0 },
  ) as Promise<boolean>;
  try {
    return await send();
  } catch {
    if (!enabled) return false;
    await injectContentScript(tabId);
    return send();
  }
}

export function isContentMessage(msg: unknown): msg is ContentMessage {
  if (typeof msg !== 'object' || msg === null) return false;
  const { type, enabled } = msg as { type?: unknown; enabled?: unknown };
  return type === 'GET_TRANSLATION_STATE' || type === 'REFRESH_CONTENT_SETTINGS'
    || (type === 'SET_PAGE_TRANSLATE' && typeof enabled === 'boolean');
}

function unknownError(message: string): TranslateBatchResponse {
  const error: TranslateError = { code: 'UNKNOWN', message };
  return { ok: false, error };
}
