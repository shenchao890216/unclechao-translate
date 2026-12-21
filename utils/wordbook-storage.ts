import { protectSettings } from './settings';
import { addWord, changeWord, WORDS_KEY, type WordChange, type WordDraft, type WordEntry, type WordResponse } from './wordbook';

export async function loadWords(): Promise<WordEntry[]> {
  await protectSettings();
  const stored = await browser.storage.local.get(WORDS_KEY);
  const entries = stored[WORDS_KEY];
  return Array.isArray(entries) ? entries : [];
}

export async function updateWord(change: WordChange): Promise<void> {
  const result = await browser.runtime.sendMessage(change) as WordResponse | undefined;
  if (!result?.ok) throw new Error(result?.error ?? '生词本暂时不可用。');
}

// 所有读改写在 service worker 串行执行，防止多个标签页互相覆盖。
let writes = Promise.resolve();

export function writeWords(
  action: { draft: WordDraft; page: URL } | WordChange,
): Promise<WordResponse> {
  const task = writes.then(async (): Promise<WordResponse> => {
    const entries = await loadWords();
    let next: WordEntry[];
    try {
      next = 'draft' in action ? addWord(entries, action.draft, action.page, Date.now())
        : changeWord(entries, action, Date.now());
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '无法更新生词本。' };
    }
    if (entries === next) return { ok: true, duplicate: true };
    await browser.storage.local.set({ [WORDS_KEY]: next });
    return { ok: true };
  }).catch((): WordResponse => ({ ok: false, error: '保存失败，请检查扩展的本地存储空间。' }));
  writes = task.then(() => undefined);
  return task;
}
