import type { Settings } from './types';

const MAX_ENTRIES = 256;
const MAX_ENTRY_CHARS = 8192;
const LIFETIME_MS = 5 * 60_000;

type Results = (string | null)[];

/** 仅在后台内存中复用。同一时刻只有一个模型任务执行，无需共享在途请求。 */
export function createTranslationCache(now = Date.now) {
  const entries = new Map<string, { text: string; expires: number }>();
  let revision = 0;

  function clear() {
    entries.clear();
    revision++;
  }

  async function translate(
    items: string[],
    settings: Settings,
    origin: string | undefined,
    checkAccess: () => Promise<void>,
    request: (missing: string[]) => Promise<Results>,
  ): Promise<Results> {
    // 测试翻译、隐身窗口不读取或写入缓存。
    if (!origin || !settings.consent?.id) {
      const results = await request(items);
      await checkAccess();
      return results;
    }
    const { llm, consent, targetLang } = settings;
    const scope = JSON.stringify([origin, llm.baseUrl, llm.model, consent.id, targetLang]);
    const started = revision;
    const time = now();
    for (const [key, entry] of entries) {
      if (entry.expires <= time) entries.delete(key);
    }

    const results = new Map<string, string | null>();
    const missing: string[] = [];
    for (const item of new Set(items)) {
      const hit = entries.get(scope + item);
      if (hit) results.set(item, hit.text);
      else missing.push(item);
    }

    const fresh = missing.length ? await request(missing) : [];
    // 全命中也校验授权。请求期间清过缓存时，迟到的结果不能重新写回。
    await checkAccess();
    const expires = now() + LIFETIME_MS;
    for (const [i, item] of missing.entries()) {
      const value = fresh[i] ?? null;
      results.set(item, value);
      const key = scope + item;
      if (!value?.trim() || started !== revision || key.length + value.length > MAX_ENTRY_CHARS) continue;
      entries.set(key, { text: value, expires });
      if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
    }
    return items.map((item) => results.get(item) ?? null);
  }

  return { clear, translate };
}
