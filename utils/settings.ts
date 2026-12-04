import { DEFAULT_SETTINGS } from './constants';
import type { LlmSettings, Settings } from './types';

const STORAGE_KEY = 'settings';
let accessRestriction: Promise<void> | undefined;

export function protectSettings(): Promise<void> {
  accessRestriction ??= browser.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    .catch((error: unknown) => {
      accessRestriction = undefined;
      throw error;
    });
  return accessRestriction;
}

/** 读取设置并与默认值深合并（容忍字段缺失，向后兼容） */
export async function loadSettings(): Promise<Settings> {
  await protectSettings();
  const stored = await browser.storage.local.get(STORAGE_KEY);
  return deepMerge(DEFAULT_SETTINGS, stored[STORAGE_KEY] ?? {}) as Settings;
}

/** 部分更新设置（读取-合并-写回），支持嵌套对象的局部 patch */
export async function saveSettings(patch: DeepPartial<Settings>): Promise<void> {
  const result = await browser.runtime.sendMessage({ type: 'SAVE_SETTINGS', patch });
  if (result !== true) throw new Error('保存设置失败');
}

export async function writeSettings(patch: DeepPartial<Settings>): Promise<void> {
  const current = await loadSettings();
  await browser.storage.local.set({ [STORAGE_KEY]: deepMerge(current, patch) });
}

/** 监听设置变化，返回取消监听函数 */
export function onSettingsChanged(cb: (settings: Settings) => void): () => void {
  const listener = (
    changes: Record<string, Browser.storage.StorageChange>,
    area: string,
  ) => {
    if (area === 'local' && changes[STORAGE_KEY]) {
      cb(deepMerge(DEFAULT_SETTINGS, changes[STORAGE_KEY].newValue ?? {}) as Settings);
    }
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

export function normalizeBaseUrl(raw: string): string {
  const url = parseModelUrl(raw);
  if (!url) return raw.trim();
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${/\/v\d+$/.test(path) ? path : `${path}/v1`}`;
}

export function parseModelUrl(input: string): URL | undefined {
  try {
    const url = new URL(input.trim());
    if (url.username || url.password || url.search || url.hash || /[?#]/.test(input)) return;
    if (url.protocol === 'https:' || isLocalOllama(url)) return url;
  } catch {
    return;
  }
}

function isLocalOllama(url: URL): boolean {
  return url.protocol === 'http:' && url.port === '11434'
    && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export function requiresApiKey(baseUrl: string): boolean {
  return parseModelUrl(baseUrl)?.protocol !== 'http:';
}

export function isLlmConfigured(llm: LlmSettings): boolean {
  return Boolean(parseModelUrl(llm.baseUrl) && llm.model.trim()
    && (!requiresApiKey(llm.baseUrl) || llm.apiKey.trim()));
}

export function hasModelConsent(settings: Settings): boolean {
  return Boolean(settings.consent?.id && settings.consent.endpoint === normalizeBaseUrl(settings.llm.baseUrl));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return (patch === undefined ? base : (patch as T));
  }
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    result[key] =
      isPlainObject(value) && isPlainObject(result[key])
        ? deepMerge(result[key], value)
        : value;
  }
  return result as T;
}
