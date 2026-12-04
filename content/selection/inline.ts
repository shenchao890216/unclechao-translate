import { isRenderedBlock } from '@/content/block-element';
import { formatFailureLabel, injectPageStyles } from '@/content/page-translate/injector';

/** 划词译过的原文节点。只标记选中的那一段，整页翻译收集文本时跳过 */
const translatedSource = new WeakSet<Text>();
const selectionSlots = new WeakMap<Text, Map<string, HTMLElement>>();
const INJECTED_TEXT = '[data-uct-selection], [data-uct-target-id]';
const EXCLUDED_TEXT = `${INJECTED_TEXT}, script, style, noscript, template`;

interface SelectionSourceSlice {
  node: Text;
  start: number;
  end: number;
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

export function isSelectionTranslatedText(node: Text): boolean {
  return translatedSource.has(node);
}

export function hasUntranslatedSelection(range: Range): boolean {
  for (const node of selectionNodes(range)) {
    if (!(node instanceof Text) || translatedSource.has(node)) continue;
    const { start, end } = sliceOffsets(node, range);
    if (node.data.slice(start, end).trim()) return true;
  }
  return false;
}

/** 先保存每段选中的文字和插入位置，再改动页面。连续两个换行也视为段落边界。 */
export function captureSelectionParts(range: Range): SelectionPart[] {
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
    paragraph.text += text;
    paragraph.source.push({ node, start, end });
  }

  return paragraphs.flatMap((paragraph) => {
    const { source } = paragraph;
    const last = source.at(-1);
    if (!last || source.every(({ node }) => translatedSource.has(node))) return [];
    return [{
      text: paragraph.text.trim(),
      source,
      insertionPoint: selectionInsertionPoint(paragraph, last, paragraphs.length > 1),
    }];
  });
}

function enclosingBlock(node: Node): Element | null {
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

/** 划词成功后，把选中的原文节点标成已译。节点会被切到刚好覆盖选区 */
export function applySelectionSourceMarks(slices: SelectionSourceSlice[]): void {
  for (const slice of slices) {
    const isolated = isolateSlice(slice);
    if (isolated) translatedSource.add(isolated);
  }
}

function* selectionNodes(range: Range): Iterable<Text | HTMLBRElement> {
  const root = range.commonAncestorContainer;
  const element = root instanceof Element ? root : root.parentElement;
  if (element?.closest(EXCLUDED_TEXT)) return;
  if (root instanceof Text) {
    yield root;
    return;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
      if (node instanceof Element) {
        if (node.matches(EXCLUDED_TEXT)) return NodeFilter.FILTER_REJECT;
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
  if (!node.isConnected || translatedSource.has(node)) return node.isConnected ? node : null;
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

export function fillSelectionResult(slot: HTMLElement, text: string): void {
  slot.className = 'uct-tl';
  slot.textContent = text;
  slot.removeAttribute('title');
}

export function fillSelectionError(slot: HTMLElement, message: string): void {
  slot.className = 'uct-failed';
  slot.textContent = formatFailureLabel(message);
  slot.title = message;
}
