import type { ContentScriptContext } from '#imports';
import {
  SELECTION_HIDE_DEBOUNCE_MS,
  SELECTION_HIDE_SCROLL_PX,
  SELECTION_MIN_LENGTH,
} from '@/utils/constants';

export interface SelectionPoint {
  x: number;
  y: number;
}

export interface SelectionTarget {
  rect: DOMRect;
  /** 翻译按钮在这个视口坐标附近寻找选区里的文字 */
  point: SelectionPoint;
  /** 选区快照。点按钮时选区可能已经塌掉，靠它把译文插回页面 */
  range: Range;
  allowTranslation: boolean;
}

export interface SelectionDetectorHooks {
  /** 划词功能开关（设置热更新） */
  isEnabled: () => boolean;
  /** 检测到有效选区 */
  onShow: (target: SelectionTarget) => void;
  /** 已显示的工具条跟随页面单击 */
  onFollowClick: (point: SelectionPoint) => void;
  /** 页面按下鼠标时收起已打开的解析卡 */
  onOutsidePress: () => void;
  /** 页面选区消失时收起仍依附于选区的工具条 */
  onSelectionCleared: () => void;
  /** 无效选区 / Esc / 滚动 */
  onHide: () => void;
  /** 判断事件是否发生在工具条或解析卡内 */
  isInsidePopup: (event: Event) => boolean;
}

/**
 * 鼠标选区结束或键盘全选后显示按钮，已显示的按钮可跟随单击。
 */
export function initSelectionDetector(ctx: ContentScriptContext, hooks: SelectionDetectorHooks): void {
  let lastScrollY = window.scrollY;
  let hideDebounceTimer: number | undefined;
  let pressPoint: SelectionPoint | undefined;

  const findSelection = (point: SelectionPoint): SelectionTarget | null => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    if (isInEditable(selection.anchorNode)) return null;
    const text = selection.toString().trim();
    if (!/\p{L}/u.test(text)) return null;
    const range = selection.getRangeAt(0).cloneRange();
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    return { rect, range, point, allowTranslation: text.length >= SELECTION_MIN_LENGTH };
  };

  const showSelection = (point: SelectionPoint) => {
    if (!hooks.isEnabled()) return;
    const found = findSelection(point);
    if (found) hooks.onShow(found);
    else hooks.onHide();
  };

  ctx.addEventListener(document, 'mousedown', (event) => {
    const mouse = event as MouseEvent;
    if (!mouse.isTrusted || hooks.isInsidePopup(event)) return;
    if (mouse.button !== 0 || isInEditable(event.composedPath()[0] as Node)) {
      hooks.onHide();
      return;
    }
    pressPoint = { x: mouse.clientX, y: mouse.clientY };
    hooks.onOutsidePress();
  }, { capture: true });

  ctx.addEventListener(document, 'mouseup', (event) => {
    const mouse = event as MouseEvent;
    if (!mouse.isTrusted || mouse.button !== 0) return;
    const start = pressPoint;
    pressPoint = undefined;
    if (!start || hooks.isInsidePopup(event) || !hooks.isEnabled()) return;
    const point = { x: mouse.clientX, y: mouse.clientY };
    const isSingleClick = !mouse.shiftKey && mouse.detail === 1 && Math.hypot(point.x - start.x, point.y - start.y) <= 4;
    if (isSingleClick) hooks.onFollowClick(point);
    else showSelection(point);
  }, { capture: true });
  ctx.addEventListener(document, 'dblclick', (event) => {
    const mouse = event as MouseEvent;
    if (mouse.isTrusted && !hooks.isInsidePopup(event)) showSelection({ x: mouse.clientX, y: mouse.clientY });
  });
  ctx.addEventListener(document, 'keyup', (event) => {
    const key = event as KeyboardEvent;
    if (key.key.toLowerCase() !== 'a' || (!key.metaKey && !key.ctrlKey) || key.shiftKey || key.altKey) return;
    if (key.defaultPrevented || hooks.isInsidePopup(event) || isInEditable(document.activeElement)) return;
    const viewport = window.visualViewport;
    showSelection({
      x: (viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth) / 2,
      y: (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) / 2,
    });
  });

  ctx.addEventListener(document, 'selectionchange', () => {
    window.clearTimeout(hideDebounceTimer);
    hideDebounceTimer = window.setTimeout(() => {
      const selection = window.getSelection();
      // 单击可能在松手前就清除了原生选区，等 mouseup 决定按钮位置。
      if (!pressPoint && (!selection || selection.isCollapsed)) hooks.onSelectionCleared();
    }, SELECTION_HIDE_DEBOUNCE_MS);
  });
  ctx.addEventListener(window, 'blur', () => {
    pressPoint = undefined;
  });

  // 滚动超过阈值隐藏（fixed 浮层不随选区移动）；capture 覆盖页面内滚动容器
  ctx.addEventListener(window, 'scroll', (event) => {
    if (hooks.isInsidePopup(event)) return;
    const delta = Math.abs(window.scrollY - lastScrollY);
    lastScrollY = window.scrollY;
    if (delta > SELECTION_HIDE_SCROLL_PX) hooks.onHide();
  }, { passive: true, capture: true });

  // Esc 关闭
  ctx.addEventListener(window, 'keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Escape') hooks.onHide();
  });
}

/** 选区起点在输入框 / 可编辑区域内时不触发（用户正在编辑自己的文字） */
function isInEditable(node: Node | null): boolean {
  const el = node instanceof HTMLElement ? node : node?.parentElement;
  if (!el) return false;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return true;
  return el.isContentEditable;
}
