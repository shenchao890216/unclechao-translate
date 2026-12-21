import { MAX_CHARS_PER_BATCH, MAX_ITEMS_PER_BATCH } from '../../utils/constants.ts';

/**
 * Keep each model item comfortably below the request limit. Two segments can
 * still share one request while leaving room under MAX_CHARS_PER_BATCH.
 */
export const LONG_TEXT_SEGMENT_MAX_LENGTH = Math.floor(MAX_CHARS_PER_BATCH / 2);

/** Split a long source without dropping any characters. */
export function splitLongText(text: string, maxLength = LONG_TEXT_SEGMENT_MAX_LENGTH): string[] {
  if (text.length <= maxLength) return [text];
  const segments: string[] = [];
  let rest = text;
  while (rest.length > maxLength) {
    const cut = findSegmentBreak(rest, maxLength);
    segments.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) segments.push(rest);
  return segments;
}

/** Group segments within the same request budget, preserving their order. */
export function makeLongTextBatches(
  segments: readonly string[],
  maxChars = MAX_CHARS_PER_BATCH,
  maxItems = MAX_ITEMS_PER_BATCH,
): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let chars = 0;
  for (const segment of segments) {
    if (current.length > 0 && (current.length >= maxItems || chars + segment.length > maxChars)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(segment);
    chars += segment.length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** Join model output while restoring whitespace at a split boundary. */
export function joinLongTextTranslations(
  sourceSegments: readonly string[],
  translatedSegments: readonly string[],
): string {
  let result = translatedSegments[0] ?? '';
  for (let i = 1; i < translatedSegments.length; i++) {
    const sourceBoundary = sourceSegments[i - 1]?.match(/\s+$/u)?.[0]
      ?? sourceSegments[i]?.match(/^\s+/u)?.[0]
      ?? '';
    const translated = translatedSegments[i] ?? '';
    if (sourceBoundary && result && translated && !/\s$/u.test(result) && !/^\s/u.test(translated)) {
      result += sourceBoundary;
    }
    result += translated;
  }
  return result;
}

function findSegmentBreak(text: string, maxLength: number): number {
  const lowerBound = Math.max(Math.floor(maxLength * 0.55), 1);
  const window = text.slice(lowerBound, maxLength + 1);
  const punctuation = [...window.matchAll(/[.!?。！？]\s*/gu)].at(-1);
  if (punctuation?.index !== undefined) {
    const cut = lowerBound + punctuation.index + punctuation[0].length;
    return safeCut(text, Math.max(1, Math.min(cut, maxLength)));
  }
  const whitespace = [...window.matchAll(/\s+/gu)].at(-1);
  if (whitespace?.index !== undefined) {
    const cut = lowerBound + whitespace.index;
    return safeCut(text, Math.max(1, Math.min(cut, maxLength)));
  }
  return safeCut(text, maxLength);
}

function safeCut(text: string, cut: number): number {
  // Avoid slicing between UTF-16 surrogate halves.
  if (cut > 0 && cut < text.length && /[\uDC00-\uDFFF]/u.test(text[cut] ?? '')) return cut - 1;
  return cut;
}
