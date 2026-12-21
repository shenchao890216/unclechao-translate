import {
  BLOCK_MAX_LENGTH,
  MAX_CHARS_PER_BATCH,
  MAX_ITEMS_PER_BATCH,
} from '../../utils/constants.ts';
import type { TextBlock } from '../../utils/types';

/**
 * 将已经按阅读顺序排列的文本块分成模型请求批次。
 * 排序和视口优先级由 scheduler 处理，这里只负责容量边界。
 */
export function makeTranslationBatches(blocks: readonly TextBlock[]): TextBlock[][] {
  const batches: TextBlock[][] = [];
  let current: TextBlock[] = [];
  let chars = 0;

  const flush = (): void => {
    if (current.length === 0) return;
    batches.push(current);
    current = [];
    chars = 0;
  };

  const itemLimit = (): number => (batches.length === 0 ? 5 : MAX_ITEMS_PER_BATCH);

  for (const block of blocks) {
    if (block.sourceText.length > BLOCK_MAX_LENGTH) {
      flush();
      batches.push([block]);
      continue;
    }
    if (current.length >= itemLimit() || chars + block.sourceText.length > MAX_CHARS_PER_BATCH) {
      flush();
    }
    current.push(block);
    chars += block.sourceText.length;
  }
  flush();
  return batches;
}
