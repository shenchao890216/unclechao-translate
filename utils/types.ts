/** 三种整页视图：双语对照 / 仅原文 / 仅译文 */
export type ViewMode = 'dual' | 'source' | 'target';

export interface LlmSettings {
  /** OpenAI 兼容端点，如 https://api.deepseek.com/v1 */
  baseUrl: string;
  /** 切换到预设服务后仍保留的自定义服务地址 */
  customBaseUrl?: string;
  apiKey: string;
  model: string;
  /** 按服务商记住的 Key。切换服务时换上，不冲掉另一家已经填过的 */
  keys?: Record<string, string>;
  /** 按服务商记住的模型，切回来时还停在上次选的那个 */
  modelByProvider?: Record<string, string>;
}

export interface Settings {
  version: number;
  llm: LlmSettings;
  consent?: { endpoint: string; id: string } | null;
  /** 目标语言显示名，直接拼入 system prompt，如「中文」 */
  targetLang: string;
  selection: { enabled: boolean };
  page: { enabled: boolean; viewMode: ViewMode };
}

// ---------- 消息协议 ----------

export type TranslateErrorCode =
  | 'AUTH'
  | 'RATE_LIMIT'
  | 'NETWORK'
  | 'PARSE'
  | 'TIMEOUT'
  | 'UNKNOWN';

export interface TranslateError {
  code: TranslateErrorCode;
  message: string;
  /** 服务端 Retry-After，毫秒。仅限流时可能有 */
  retryAfterMs?: number;
}

/** 整页/划词用 page；YouTube 字幕用 subtitle，system prompt 不同 */
export type TranslateKind = 'page' | 'subtitle';

/** content → background：划词（单项数组）与整页（N 项数组）统一走此协议 */
export interface TranslateBatchRequest {
  type: 'TRANSLATE_BATCH';
  items: string[];
  kind?: TranslateKind;
  authorization?: TranslationAuthorization;
}

export interface TranslationAuthorization {
  source: 'page' | 'selection';
  consentId: string;
}

export interface ContentSettings {
  consentId: string;
  selectionEnabled: boolean;
  allowBookmarks: boolean;
  targetLang: string;
  page: Settings['page'];
}

/** results 与 items 等长对齐，null 表示该条失败（降级显示） */
export type TranslateBatchResponse =
  | { ok: true; results: (string | null)[] }
  | { ok: false; error: TranslateError };

export interface AnalysisItem {
  text: string;
  explanation: string;
}

export interface WritingPattern {
  template: string;
  guidance: string;
  example: string;
  exampleMeaning: string;
}

export type SelectionAnalysis =
  | { kind: 'word'; meaning: string; headword: string; partOfSpeech: string; usage?: string }
  | { kind: 'phrase'; meaning: string; usage?: string }
  | { kind: 'sentence'; meaning: string; grammar: AnalysisItem[]; vocabulary: AnalysisItem[]; writingPattern?: WritingPattern };

export interface SelectionAnalysisContext {
  text: string;
  /** 选中文字在原句中的 UTF-16 起始下标。 */
  start: number;
}

export interface SelectionAnalysisRequest {
  type: 'ANALYZE_SELECTION';
  text: string;
  consentId: string;
  context?: SelectionAnalysisContext;
}

export type SelectionAnalysisResponse =
  | { ok: true; result: SelectionAnalysis }
  | { ok: false; error: TranslateError };

export const TEST_TRANSLATION_TEXT = 'A good translation keeps the meaning of the original.';

/**
 * 网页播放器里的 timedtext 地址带 exp=xpe 时正文是空的。
 * 改由 background 用安卓客户端接口拿一份能解析的字幕。
 */
export interface FetchYouTubeCaptionsRequest {
  type: 'FETCH_YOUTUBE_CAPTIONS';
  videoId: string;
  languageCode: string;
}

export type FetchYouTubeCaptionsResponse =
  | { ok: true; text: string }
  | { ok: false; error: string };

/** options → background：用设置页里尚未保存的地址和 Key 拉取模型列表 */
export interface ListModelsRequest {
  type: 'LIST_MODELS';
  baseUrl: string;
  apiKey?: string;
}

export type ListModelsResponse = { ok: true; models: string[] } | { ok: false; error: string };

export interface TabTranslationState {
  pageActive: boolean;
}

/** background / popup → content */
export type ContentMessage =
  | { type: 'GET_TRANSLATION_STATE' }
  | { type: 'SET_PAGE_TRANSLATE'; enabled: boolean }
  | { type: 'REFRESH_CONTENT_SETTINGS' };

// ---------- 整页翻译 ----------

/** 一个可翻译文本块 */
export interface TextBlock {
  id: number;
  /** 译文注入位置的参照元素（原块宿主） */
  host: HTMLElement;
  sourceText: string;
  state: 'pending' | 'translating' | 'done' | 'failed';
  translatedText?: string;
  /** 划词已经在译或译过这段，整页翻译不再注入 */
  hold?: boolean;
}
