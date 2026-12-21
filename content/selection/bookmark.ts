import type { SelectionAnalysis } from '@/utils/types';
import type { WordDraft, WordResponse } from '@/utils/wordbook';

export type SaveWord = (draft: WordDraft) => Promise<WordResponse>;

export function analysisNotes(result: SelectionAnalysis): string {
  if (result.kind === 'phrase') return result.usage ?? '';
  if (result.kind === 'word') return [result.headword + ' · ' + result.partOfSpeech, result.usage].filter(Boolean).join('\n');
  const pattern = result.writingPattern;
  if (pattern) return [pattern.template, pattern.guidance, pattern.example, pattern.exampleMeaning].join('\n');
  return result.grammar.map(({ text, explanation }) => text + ' · ' + explanation).join('\n');
}

export function createBookmark(save: SaveWord, reposition: () => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('aria-live', 'polite');
  button.addEventListener('mousedown', (event) => event.preventDefault());
  let revision = 0;
  let readDraft: (() => WordDraft | undefined) | undefined;
  button.addEventListener('click', async (event) => {
    if (!event.isTrusted || button.hidden || button.disabled || !readDraft) return;
    const draft = readDraft();
    if (!draft) {
      button.textContent = '请只选一句';
      reposition();
      return;
    }
    const request = ++revision;
    button.disabled = true;
    button.textContent = '收藏中…';
    reposition();
    const result = await save(draft).catch(() => ({ ok: false as const, error: '请刷新网页后重试。' }));
    if (request !== revision) return;
    button.textContent = result.ok ? result.duplicate ? '已在生词本' : '已收藏' : '收藏失败，重试';
    button.title = result.ok ? '已保存到本机生词本' : result.error;
    button.disabled = result.ok;
    reposition();
  });

  function reset(read?: () => WordDraft | undefined) {
    revision++;
    readDraft = read;
    button.hidden = !read;
    button.disabled = false;
    button.textContent = '收藏';
    button.title = '将选中文字、原句和来源收藏到本机生词本';
  }
  reset();
  return { button, reset };
}
