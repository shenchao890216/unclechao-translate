import type { SelectionAnalysisContext } from './types';

export const WORDS_KEY = 'wordbook';
export const MEANING_LIMIT = 2000;
export const REVIEW_DAYS = [1, 3, 7, 14, 30];

export interface WordDraft {
  text: string;
  context?: SelectionAnalysisContext;
  meaning?: string;
  notes?: string;
  postPath?: string;
  contextual?: boolean;
}

export interface WordEntry {
  id: string;
  text: string;
  context?: SelectionAnalysisContext;
  meaning: string;
  notes: string;
  meaningSource?: 'edited' | 'context';
  url: string;
  added: number;
  stage: number;
  due: number;
}

export type WordChange =
  | { type: 'WORD_EDIT'; id: string; meaning: string; previous: string; translated?: boolean }
  | { type: 'WORD_REMOVE'; id: string }
  | { type: 'WORD_REVIEW'; id: string; remembered: boolean; due: number };
export type WordResponse = { ok: true; duplicate?: boolean } | { ok: false; error: string };

/** 由发信页面确定来源。帖子只允许同站的单条状态路径，不接受网页指定任意回链。 */
export function sourceLink(page: URL, postPath?: string): string {
  const isX = /^(?:www\.|mobile\.)?(?:x|twitter)\.com$/.test(page.hostname);
  const post = isX && postPath?.match(/^\/[A-Za-z0-9_]+\/status\/\d+(?=\/|$)/)?.[0];
  const path = post || page.pathname;
  return page.origin + (path.length > 2048 ? '/' : path);
}

export function addWord(entries: WordEntry[], draft: WordDraft, page: URL, now: number) {
  const { text, context, meaning = '', notes = '' } = draft;
  const url = sourceLink(page, draft.postPath);
  const existing = entries.find((entry) =>
    entry.url === url && entry.text === text && entry.context?.text === context?.text
      && entry.context?.start === context?.start);
  if (existing) {
    // 结合原句后再次按收藏，可补充语境义，不能覆盖手动编辑过的释义。
    const enrich = draft.contextual && meaning && !existing.meaningSource;
    const nextMeaning = enrich ? meaning : existing.meaning || meaning;
    const nextNotes = enrich && notes ? notes : existing.notes || notes;
    if (nextMeaning === existing.meaning && nextNotes === existing.notes) return entries;
    return entries.map((entry) => entry === existing
      ? { ...existing, meaning: nextMeaning, notes: nextNotes,
          meaningSource: enrich ? 'context' as const : existing.meaningSource } : entry);
  }
  const entry: WordEntry = {
    id: crypto.randomUUID(), text, meaning, notes, added: now, stage: 0, due: now,
    url, ...(context && { context }), ...(draft.contextual && { meaningSource: 'context' }),
  };
  return [entry, ...entries];
}

export function changeWord(entries: WordEntry[], change: WordChange, now: number): WordEntry[] {
  const entry = entries.find((item) => item.id === change.id);
  if (!entry) throw new Error('这条收藏已被删除。');
  if (change.type === 'WORD_REMOVE') return entries.filter((item) => item !== entry);
  let next: WordEntry;
  if (change.type === 'WORD_EDIT') {
    if (entry.meaning !== change.previous) throw new Error('释义已更新，请重新编辑。');
    const meaning = change.meaning.trim();
    if (!meaning || meaning.length > MEANING_LIMIT) throw new Error('请检查释义长度。');
    next = { ...entry, meaning, meaningSource: change.translated ? undefined : 'edited' };
  } else {
    if (entry.due !== change.due || entry.due > now || !entry.meaning) throw new Error('这条收藏的复习状态已改变。');
    const stage = change.remembered ? Math.min(entry.stage + 1, REVIEW_DAYS.length) : 0;
    const interval = stage ? REVIEW_DAYS[stage - 1]! * 86_400_000 : 600_000;
    next = { ...entry, stage, due: now + interval };
  }
  return entries.map((item) => item === entry ? next : item);
}

/** 电子表格打开导出文件时不能把来自网页或模型的内容当公式执行。 */
export function wordsToCsv(entries: WordEntry[]): string {
  const rows = [
    ['原文', '释义', '原句', '用法与句式', '来源', '收藏时间'],
    ...entries.map((entry) => [entry.text, entry.meaning, entry.context?.text ?? '', entry.notes,
      entry.url, new Date(entry.added).toISOString()]),
  ];
  return '\uFEFF' + rows.map((row) => row.map((value) => {
    const prefix = /^[\s\u0000-\u001f]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(value) ? "'" : '';
    return '"' + prefix + value.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n');
}
