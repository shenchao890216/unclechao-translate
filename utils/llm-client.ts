import { normalizeBaseUrl, parseModelUrl, requiresApiKey } from './settings';
import type { LlmSettings, TranslateErrorCode, TranslateError } from './types';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export class LlmRequestError extends Error {
  readonly code: TranslateErrorCode;
  readonly retryAfterMs?: number;

  constructor(code: TranslateErrorCode, message: string, retryAfterMs?: number) {
    super(message);
    this.code = code;
    this.name = 'LlmRequestError';
    this.retryAfterMs = retryAfterMs;
  }
}

export function toTranslateError(err: unknown): TranslateError {
  if (err instanceof LlmRequestError) {
    return { code: err.code, message: err.message, retryAfterMs: err.retryAfterMs };
  }
  return { code: 'UNKNOWN', message: err instanceof Error ? err.message : String(err) };
}

/** AUTH 之外的错误（网络 / 429 / 5xx / 解析 / 超时）都值得重试 */
export function isRetryable(err: unknown): boolean {
  return !(err instanceof LlmRequestError && err.code === 'AUTH');
}

/**
 * 调用 OpenAI 兼容 /chat/completions，返回首条回复文本。
 * 必须在 background service worker 中调用（host_permissions 提供跨域能力）。
 */
export async function chatCompletion(
  llm: LlmSettings,
  messages: ChatMessage[],
  signal: AbortSignal,
  checkAccess: () => Promise<void>,
): Promise<string> {
  const url = modelRequestUrl(llm.baseUrl, 'chat/completions');
  const apiKey = requiresApiKey(llm.baseUrl) ? llm.apiKey : '';
  let response: Response;
  let params: Record<string, number> = { temperature: 0.2, max_tokens: 4096 };
  for (let attempt = 0; ; attempt++) {
    // 在发出请求前重新确认授权，包括服务参数兼容性重试。
    await checkAccess();
    try {
      response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: llm.model,
          ...params,
          stream: false,
          messages,
          ...thinkingOffBody(llm),
        }),
        signal,
      });
    } catch {
      if (signal.aborted) throw new LlmRequestError('TIMEOUT', '请求超时');
      throw new LlmRequestError('NETWORK', '连接模型服务失败。');
    }
    // 部分模型改用 max_completion_tokens，或不接受自定义 temperature。
    const rejected = response.status === 400 ? await response.clone().text() : '';
    if (attempt < 2 && rejected.includes('max_completion_tokens') && 'max_tokens' in params) {
      const { max_tokens, ...rest } = params;
      params = { ...rest, max_completion_tokens: max_tokens as number };
    } else if (attempt < 2 && rejected.includes('temperature') && 'temperature' in params) {
      const rest = { ...params };
      delete rest.temperature;
      params = rest;
    } else {
      break;
    }
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new LlmRequestError('AUTH', 'API Key 无效或无权限');
    }
    if (response.status === 429) {
      throw new LlmRequestError(
        'RATE_LIMIT',
        '请求过于频繁，请稍后重试',
        retryAfterMs(response.headers.get('Retry-After')),
      );
    }
    throw new LlmRequestError('UNKNOWN', `模型服务返回 HTTP ${response.status}。`);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new LlmRequestError('PARSE', '响应不是合法 JSON');
  }
  const content = (data as { choices?: { message?: { content?: unknown } }[] })
    ?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') {
    throw new LlmRequestError('PARSE', '响应缺少 choices[0].message.content');
  }
  return content;
}

/** 调用 OpenAI 兼容 /models，返回去重排序后的模型 ID。代理节点偶尔会挂住，故超时后重试 */
export async function listModels(
  baseUrl: string,
  apiKey?: string,
): Promise<string[]> {
  const url = modelRequestUrl(baseUrl, 'models');
  const key = requiresApiKey(baseUrl) ? apiKey : undefined;
  let response: Response | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      response = await fetch(url, {
        headers: key ? { Authorization: `Bearer ${key}` } : {},
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(10_000),
      });
      break;
    } catch {
      // 暂时不可达时重试。
    }
  }
  if (!response) throw new LlmRequestError('NETWORK', '连接模型服务失败。');

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new LlmRequestError('AUTH', 'API Key 无效或无权限');
    }
    throw new LlmRequestError('UNKNOWN', `服务返回 ${response.status}`);
  }

  const data = (await response.json()) as { data?: { id?: unknown }[] };
  if (!Array.isArray(data.data)) {
    throw new LlmRequestError('PARSE', '响应缺少 data 列表');
  }
  return [...new Set(data.data.map((item) => item.id).filter((id): id is string => typeof id === 'string'))].sort();
}

function modelRequestUrl(baseUrl: string, path: string): string {
  if (!parseModelUrl(baseUrl)) throw new LlmRequestError('AUTH', '云端模型服务必须使用 HTTPS。');
  return `${normalizeBaseUrl(baseUrl)}/${path}`;
}

/** Retry-After 可能是秒数或 HTTP 日期，上限 60 秒 */
function retryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.min(60_000, Math.max(0, seconds * 1000));
  const at = Date.parse(header);
  if (Number.isFinite(at)) return Math.min(60_000, Math.max(0, at - Date.now()));
  return undefined;
}

/** 这些模型默认会思考。翻译只要译文。GLM-5.3 已不支持关闭，故不传。 */
function thinkingOffBody(llm: LlmSettings): { thinking: { type: 'disabled' } } | Record<string, never> {
  if (/^glm-4\.[5-9]/.test(llm.model)) {
    return { thinking: { type: 'disabled' } };
  }
  if (/^mimo-/i.test(llm.model) || /xiaomimimo\.com/i.test(llm.baseUrl)) {
    return { thinking: { type: 'disabled' } };
  }
  return {};
}
