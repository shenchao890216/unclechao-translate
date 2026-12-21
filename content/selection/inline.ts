import { isRenderedBlock } from '@/content/block-element';
import { formatFailureLabel, injectPageStyles } from '@/content/page-translate/injector';
import { SELECTION_ANALYSIS_MAX_LENGTH } from '@/utils/constants';
import type { SelectionAnalysisContext } from '@/utils/types';

/** 只有对应译文仍在原处时，原文节点才算已译。 */
const translatedSource = new WeakMap<Text, Set<HTMLElement>>();
const selectionSlots = new WeakMap<Text, Map<string, HTMLElement>>();
const selectionOrigins = new WeakMap<HTMLElement, {
  point: Range;
  parent: Element;
  block: Element;
  source: Map<Text, string>;
}>();
const INJECTED_TEXT = '[data-uct-selection], [data-uct-target-id]';
const EXCLUDED_TEXT = `${INJECTED_TEXT}, script, style, noscript, template, textarea, input, select`;

interface SelectionSourceSlice {
  node: Text;
  start: number;
  end: number;
  paragraphOffset: number;
}

interface SelectionParagraph {
  block: Element | null;
  text: string;
  source: SelectionSourceSlice[];
  separator?: HTMLBRElement;
}

export interface SelectionPart {
  text: string;
  source: SelectionSourceSlice[];
  insertionPoint: Range;
}

export interface AnalysisSelection {
  text: string;
  hint?: string;
  context?: SelectionAnalysisContext;
  postPath?: string;
}

const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });

export function isSelectionTranslatedText(node: Text): boolean {
  const slots = translatedSource.get(node);
  if (!slots) return false;
  for (const slot of slots) {
    const origin = selectionOrigins.get(slot);
    if (slot.isConnected && origin?.parent === slot.parentElement && origin.block.contains(node) && origin.source.get(node) === node.data) {
      return true;
    }
  }
  return false;
}

export function getSelectionActions(range: Range, allowTranslation: boolean) {
  let analyze = false;
  let translate = false;
  for (const node of selectionNodes(range)) {
    if (!(node instanceof Text)) continue;
    const { start, end } = sliceOffsets(node, range);
    const text = node.data.slice(start, end).trim();
    if (!text) continue;
    analyze ||= /\p{L}/u.test(text);
    translate ||= allowTranslation && !isSelectionTranslatedText(node);
    if (analyze && (translate || !allowTranslation)) break;
  }
  return { analyze, translate };
}

/** 先保存每段选中的文字和插入位置，再改动页面。连续两个换行也视为段落边界。 */
export function captureSelectionParts(range: Range): SelectionPart[] {
  const paragraphs = readSelectionParagraphs(range);
  return paragraphs.flatMap((paragraph) => {
    const { source } = paragraph;
    const last = source.at(-1);
    if (!last || source.every(({ node }) => isSelectionTranslatedText(node))) return [];
    return [{
      text: paragraph.text.trim(),
      source,
      insertionPoint: selectionInsertionPoint(paragraph, last, paragraphs.length > 1),
    }];
  });
}

export function captureAnalysisSelection(range: Range): AnalysisSelection | undefined {
  const paragraphs = readSelectionParagraphs(range);
  const paragraph = paragraphs[0];
  if (!paragraph) return;
  const text = paragraph.text.trim();
  if (paragraphs.length > 1 || text.length > SELECTION_ANALYSIS_MAX_LENGTH || hasMultipleSentences(text)) {
    const preview = text.slice(0, 180);
    return {
      text: preview.length < text.length || paragraphs.length > 1 ? `${preview}…` : preview,
      hint: '选一个词、一个短语或一句话试试。',
    };
  }
  const article = paragraph.block?.closest('article');
  const post = article?.querySelector('a[href*="/status/"] time')?.closest('a');
  const postPath = post instanceof HTMLAnchorElement && post.origin === location.origin ? post.pathname : undefined;
  return { text, context: findAnalysisContext(paragraph, text), postPath };
}

function hasMultipleSentences(text: string): boolean {
  const sentences = segmentSentences(text)[Symbol.iterator]();
  sentences.next();
  for (const { segment } of sentences) {
    if (/\p{L}/u.test(segment)) return true;
  }
  return false;
}

function segmentSentences(text: string): Intl.Segments {
  // 分句时跳过行内换行和常见句中缩写，匹配到的范围仍对应原文索引。
  const normalized = text.replace(/[\r\n]/g, ' ')
    .replace(/\b(?:Mr|Mrs|Ms|Dr|Prof)\.(?=\s+\p{Lu})/gu, (title) => `${title.slice(0, -1)} `)
    .replace(/\b(?:e\.g|i\.e)\./gi, (abbreviation) => abbreviation.replaceAll('.', ' '));
  return sentenceSegmenter.segment(normalized);
}

function findAnalysisContext(selection: SelectionParagraph, text: string): SelectionAnalysisContext | undefined {
  const { block } = selection;
  const first = selection.source[0];
  if (!first || !block || block === document.body || block === document.documentElement) return;
  const blockRange = document.createRange();
  blockRange.selectNodeContents(block);
  for (const paragraph of readSelectionParagraphs(blockRange)) {
    const origin = paragraph.source.find(({ node }) => node === first.node);
    if (!origin) continue;
    const selected = first.node.data.slice(first.start, first.end);
    const start = origin.paragraphOffset + first.start - origin.start + selected.length - selected.trimStart().length;
    if (paragraph.text.slice(start, start + text.length) !== text) return;
    const sentence = segmentSentences(paragraph.text).containing(start);
    if (!sentence || start + text.length > sentence.index + sentence.segment.length) return;
    const original = paragraph.text.slice(sentence.index, sentence.index + sentence.segment.length);
    const trimmed = original.trim();
    if (trimmed === text || trimmed.length > SELECTION_ANALYSIS_MAX_LENGTH) return;
    const leadingSpace = original.length - original.trimStart().length;
    return { text: trimmed, start: start - sentence.index - leadingSpace };
  }
}

function readSelectionParagraphs(range: Range): SelectionParagraph[] {
  const paragraphs: SelectionParagraph[] = [];
  let paragraph: SelectionParagraph | undefined;
  let lineBreak: HTMLBRElement | undefined;
  for (const node of selectionNodes(range)) {
    const block = enclosingBlock(node);
    if (paragraph && paragraph.block !== block) {
      paragraph = undefined;
      lineBreak = undefined;
    }
    if (node instanceof HTMLBRElement) {
      if (!paragraph) continue;
      if (lineBreak) {
        paragraph.separator = lineBreak;
        paragraph = undefined;
        lineBreak = undefined;
      } else {
        lineBreak = node;
        paragraph.text += '\n';
      }
      continue;
    }
    const { start, end } = sliceOffsets(node, range);
    const text = node.data.slice(start, end);
    if (!text.trim()) {
      if (paragraph) paragraph.text += text;
      continue;
    }
    if (!paragraph) {
      paragraph = { block, text: '', source: [] };
      paragraphs.push(paragraph);
    }
    lineBreak = undefined;
    paragraph.source.push({ node, start, end, paragraphOffset: paragraph.text.length });
    paragraph.text += text;
  }
  return paragraphs;
}

export function enclosingBlock(node: Node): Element | null {
  for (let element = node.parentElement; element; element = element.parentElement) {
    if (isRenderedBlock(element)) return element;
  }
  return null;
}

function selectionInsertionPoint(
  paragraph: SelectionParagraph,
  last: SelectionSourceSlice,
  multiple: boolean,
): Range {
  const point = document.createRange();
  if (!multiple) {
    point.setStart(last.node, last.end);
  } else if (paragraph.separator) {
    point.setStartBefore(paragraph.separator);
  } else {
    let end: Node = last.node;
    while (end.parentElement && end.parentElement !== paragraph.block) end = end.parentElement;
    // 在段落末尾放译文，同时保留末段未选中的文字和下一块的顺序。
    for (let sibling = end.nextSibling; sibling; sibling = sibling.nextSibling) {
      if (sibling instanceof Element && (isRenderedBlock(sibling) || sibling.matches(INJECTED_TEXT))) break;
      if (sibling instanceof HTMLBRElement && startsParagraphBreak(sibling)) break;
      end = sibling;
    }
    point.setStartAfter(end);
  }
  point.collapse(true);
  return point;
}

function startsParagraphBreak(lineBreak: HTMLBRElement): boolean {
  let next = lineBreak.nextSibling;
  while (next && (next.nodeType === Node.COMMENT_NODE || (next instanceof Text && !next.data.trim()))) {
    next = next.nextSibling;
  }
  return next instanceof HTMLBRElement;
}

function* selectionNodes(range: Range): Iterable<Text | HTMLBRElement> {
  const root = range.commonAncestorContainer;
  const element = root instanceof Element ? root : root.parentElement;
  if (element?.closest(EXCLUDED_TEXT) || (element instanceof HTMLElement && element.isContentEditable)) return;
  if (root instanceof Text) {
    yield root;
    return;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
      if (node instanceof Element) {
        if (node.matches(EXCLUDED_TEXT)) return NodeFilter.FILTER_REJECT;
        if (node instanceof HTMLElement && node.isContentEditable) return NodeFilter.FILTER_REJECT;
        const style = window.getComputedStyle(node);
        if (style.display === 'none' || style.contentVisibility === 'hidden') return NodeFilter.FILTER_REJECT;
        return node instanceof HTMLBRElement ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
      if (node.parentElement && window.getComputedStyle(node.parentElement).visibility === 'hidden') {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text || node instanceof HTMLBRElement) yield node;
  }
}

function sliceOffsets(node: Text, range: Range): { start: number; end: number } {
  const start = node === range.startContainer ? range.startOffset : 0;
  const end = node === range.endContainer ? range.endOffset : node.length;
  return { start, end };
}

function isolateSlice(slice: SelectionSourceSlice): Text | null {
  const { node } = slice;
  if (!node.isConnected) return null;
  if (isSelectionTranslatedText(node)) return slice.start === 0 && slice.end === node.length ? node : null;
  if (node.parentElement?.closest('[data-uct-selection]')) return null;
  const start = Math.max(0, Math.min(slice.start, node.length));
  const end = Math.max(start, Math.min(slice.end, node.length));
  if (end <= start || !node.data.slice(start, end).trim()) return null;
  let target = node;
  if (end < target.length) target.splitText(end);
  if (start > 0) target = target.splitText(start);
  return target;
}

export function insertSelectionPending(part: SelectionPart): HTMLElement | null {
  const { insertionPoint, source, text } = part;
  const first = source[0];
  if (!first || !insertionPoint.startContainer.isConnected) return null;
  const slots = selectionSlots.get(first.node) ?? new Map<string, HTMLElement>();
  const key = `${first.start}:${text}`;
  let slot = slots.get(key);
  // 重试同一段时复用失败处的位置，也避免对尚在翻译的选区发出重复请求。
  if (slot?.isConnected && slot.classList.contains('uct-pending')) return null;
  if (!slot?.isConnected || !slot.classList.contains('uct-failed')) {
    slot = document.createElement('span');
    slot.dataset.uctSelection = '1';
    slot.setAttribute('translate', 'no');
    try {
      insertionPoint.insertNode(slot);
    } catch {
      return null;
    }
    slots.set(key, slot);
    selectionSlots.set(first.node, slots);
  }
  injectPageStyles();
  slot.className = 'uct-pending';
  slot.textContent = '翻译中…';
  slot.removeAttribute('title');
  return slot;
}

export function fillSelectionResult(slot: HTMLElement, text: string, slices: SelectionSourceSlice[]): void {
  slot.className = 'uct-tl';
  slot.textContent = text;
  slot.removeAttribute('title');

  const parent = slot.parentElement;
  if (!parent) return;
  const source = new Map<Text, string>();
  for (const slice of slices) {
    const node = isolateSlice(slice);
    if (!node) continue;
    source.set(node, node.data);
    const slots = translatedSource.get(node) ?? new Set<HTMLElement>();
    slots.add(slot);
    translatedSource.set(node, slots);
  }
  const point = document.createRange();
  point.setStartBefore(slot);
  point.collapse(true);
  selectionOrigins.set(slot, { point, parent, block: enclosingBlock(slot) ?? parent, source });
}

/** 只恢复仍有相同原文节点和插入位置的划词译文。 */
export function restoreSelectionSlot(slot: HTMLElement): boolean {
  const origin = selectionOrigins.get(slot);
  if (!origin) return false;
  const { point, parent, block, source } = origin;
  if (
    point.startContainer === parent && parent.isConnected && block.contains(parent) && source.size > 0
    && [...source].every(([node, text]) => block.contains(node) && node.data === text)
  ) {
    point.insertNode(slot);
    point.collapse(true);
    return true;
  }
  for (const node of source.keys()) translatedSource.get(node)?.delete(slot);
  selectionOrigins.delete(slot);
  return false;
}

export function fillSelectionError(slot: HTMLElement, message: string): void {
  slot.className = 'uct-failed';
  slot.textContent = formatFailureLabel(message);
  slot.title = message;
}
