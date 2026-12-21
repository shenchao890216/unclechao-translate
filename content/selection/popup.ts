import type { ContentScriptContext } from '#imports';
import type { SelectionAnalysisContext, SelectionAnalysisResponse } from '@/utils/types';
import { ANALYSIS_CARD_STYLES, createAnalysisCard } from './analysis-card';
import { createBookmark, type SaveWord } from './bookmark';
import type { SelectionPoint, SelectionTarget } from './detector';
import { captureAnalysisSelection, getSelectionActions } from './inline';

type OverlayAnchor = SelectionTarget | { point: SelectionPoint };

interface SelectionPopup {
  show(target: SelectionTarget): void;
  followClick(point: SelectionPoint): void;
  hide(): void;
  closeAnalysis(): void;
  selectionCleared(): void;
  containsTarget(event: Event): boolean;
}

interface SelectionPopupHooks {
  canSave(): boolean;
  onSave: SaveWord;
  onTranslate(target: SelectionTarget): void;
  onAnalyze(text: string, context?: SelectionAnalysisContext): Promise<SelectionAnalysisResponse>;
}

export async function createSelectionPopup(
  ctx: ContentScriptContext,
  hooks: SelectionPopupHooks,
): Promise<SelectionPopup> {
  const ui = await createShadowRootUi<SelectionPopup & { reposition(): void }>(ctx, {
    name: 'uct-selection-popup',
    position: 'overlay',
    anchor: 'body',
    css: TOOLBAR_STYLES + ANALYSIS_CARD_STYLES,
    isolateEvents: ['mousedown', 'mouseup', 'click'],
    onMount(container) {
      let current: SelectionTarget | undefined;
      let clickAnchor: { point: SelectionPoint } | undefined;
      let analysisAnchor: OverlayAnchor | undefined;
      const toolbar = document.createElement('div');
      toolbar.className = 'uct-selection-toolbar';
      toolbar.setAttribute('role', 'group');
      toolbar.setAttribute('aria-label', '划词操作');
      toolbar.hidden = true;

      const translate = toolbarButton('翻译');
      translate.classList.add('uct-translate');
      const mark = document.createElement('span');
      mark.className = 'uct-mark';
      mark.textContent = '文';
      mark.setAttribute('aria-hidden', 'true');
      translate.prepend(mark);
      translate.addEventListener('click', (event) => {
        if (!event.isTrusted || translate.hidden || !current) return;
        const target = current;
        hide();
        // 使用保存的 Range，收起高亮以免新插入的译文也被选中。
        window.getSelection()?.removeAllRanges();
        hooks.onTranslate(target);
      });

      const analyze = toolbarButton('解析');
      analyze.addEventListener('click', (event) => {
        if (!event.isTrusted || analyze.hidden || !current) return;
        const anchor = clickAnchor ?? current;
        const selection = captureAnalysisSelection(current.range);
        hideToolbar();
        if (!selection) return;
        analysisAnchor = anchor;
        card.open(selection, event.detail === 0);
      });
      const bookmark = createBookmark(hooks.onSave, reposition);
      toolbar.append(translate, analyze, bookmark.button);

      const card = createAnalysisCard(hooks.onAnalyze, hooks.onSave, hooks.canSave, reposition);
      container.setAttribute('translate', 'no');
      container.append(toolbar, card.element);

      function hideToolbar() {
        toolbar.hidden = true;
        bookmark.reset();
        current = undefined;
        clickAnchor = undefined;
      }

      function closeAnalysis() {
        if (!card.element.hidden) card.close();
        analysisAnchor = undefined;
      }

      function hide() {
        hideToolbar();
        closeAnalysis();
      }

      function reposition() {
        if (current) positionOverlay(toolbar, clickAnchor ?? current);
        if (!card.element.hidden && analysisAnchor) positionOverlay(card.element, analysisAnchor, true);
      }

      return {
        show(target) {
          hide();
          const actions = getSelectionActions(target.range, target.allowTranslation);
          if (!actions.translate && !actions.analyze) return;
          current = target;
          translate.hidden = !actions.translate;
          analyze.hidden = !actions.analyze;
          bookmark.reset(actions.analyze && hooks.canSave() ? () => {
            const draft = captureAnalysisSelection(target.range);
            return draft?.hint ? undefined : draft;
          } : undefined);
          toolbar.hidden = false;
          reposition();
        },
        followClick(point) {
          if (!current) return;
          if (current.range.collapsed) {
            hideToolbar();
            return;
          }
          clickAnchor = { point };
          reposition();
        },
        hide,
        closeAnalysis,
        selectionCleared() {
          if (!clickAnchor) hideToolbar();
        },
        containsTarget(event) {
          const path = event.composedPath();
          return path.includes(toolbar) || path.includes(card.element);
        },
        reposition,
      };
    },
    onRemove(api) {
      api?.hide();
    },
  });

  ui.mount();

  const reposition = () => ui.mounted?.reposition();
  ctx.addEventListener(window, 'resize', reposition);
  if (window.visualViewport) ctx.addEventListener(window.visualViewport, 'resize', reposition);

  return ui.mounted ?? {
    show() {}, followClick() {}, hide() {}, closeAnalysis() {}, selectionCleared() {}, containsTarget: () => false,
  };
}

function toolbarButton(label: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('mousedown', (event) => event.preventDefault());
  return button;
}

function positionOverlay(element: HTMLElement, anchor: OverlayAnchor, fitCard = false): void {
  const { point } = anchor;
  const selection = 'range' in anchor ? anchor : undefined;
  let line = selection?.rect;
  let bestDistance = Infinity;
  for (const candidate of selection?.range.getClientRects() ?? []) {
    if (!candidate.width || !candidate.height) continue;
    const horizontal = Math.max(candidate.left - point.x, point.x - candidate.right, 0);
    const vertical = Math.max(candidate.top - point.y, point.y - candidate.bottom, 0);
    const distance = horizontal + vertical;
    if (distance < bestDistance || (distance === bestDistance && candidate.height < (line?.height ?? Infinity))) {
      bestDistance = distance;
      line = candidate;
    }
  }

  const viewport = window.visualViewport;
  const leftEdge = viewport?.offsetLeft ?? 0;
  const topEdge = viewport?.offsetTop ?? 0;
  const width = viewport?.width ?? document.documentElement.clientWidth;
  const height = viewport?.height ?? document.documentElement.clientHeight;
  const margin = 8;
  const gap = 7;
  const belowLine = Math.max(point.y, line?.bottom ?? point.y) + gap;
  const aboveLine = Math.min(point.y, line?.top ?? point.y) - gap;
  const belowSpace = topEdge + height - margin - belowLine;
  const aboveSpace = aboveLine - topEdge - margin;

  if (fitCard) {
    element.style.maxInlineSize = `${Math.max(0, width - 2 * margin)}px`;
    element.style.maxBlockSize = '';
  }
  const placeBelow = element.offsetHeight <= belowSpace || (fitCard && belowSpace >= aboveSpace);
  const space = placeBelow ? belowSpace : aboveSpace;
  if (fitCard && element.offsetHeight > space && space >= 140) element.style.maxBlockSize = `${space}px`;

  const right = leftEdge + width - element.offsetWidth - margin;
  const bottom = topEdge + height - element.offsetHeight - margin;
  const top = placeBelow ? belowLine : aboveLine - element.offsetHeight;
  element.style.left = `${Math.max(leftEdge + margin, Math.min(right, point.x - element.offsetWidth / 2))}px`;
  element.style.top = `${Math.max(topEdge + margin, Math.min(bottom, top))}px`;
}

const TOOLBAR_STYLES = `
  .uct-selection-toolbar {
    position: fixed;
    left: 0;
    top: 0;
    z-index: 2147483647;
    display: inline-flex;
    align-items: stretch;
    overflow: hidden;
    color: #fff;
    background: #315fd7;
    border: 1px solid #7897f2;
    border-radius: 9px;
    box-shadow: 0 4px 16px rgba(31, 41, 55, 0.25);
    font: 600 13px/1.3 system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif;
    white-space: nowrap;
  }
  .uct-selection-toolbar button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-block-size: 32px;
    padding: 5px 10px;
    color: inherit;
    background: transparent;
    border: 0;
    font: inherit;
    cursor: pointer;
  }
  .uct-selection-toolbar button:not([hidden]) + button { border-inline-start: 1px solid #7897f2; }
  .uct-selection-toolbar[hidden], .uct-selection-toolbar button[hidden] { display: none; }
  .uct-selection-toolbar button:enabled:hover { background: #254fbe; }
  .uct-selection-toolbar button:disabled { cursor: default; background: #254fbe; }
  .uct-selection-toolbar button:focus-visible { outline: 2px solid #fff; outline-offset: -3px; }
  .uct-mark {
    display: grid;
    place-items: center;
    inline-size: 18px;
    block-size: 18px;
    border-radius: 4px;
    background: #eaf0ff;
    color: #315fd7;
    font-size: 11px;
  }
  @media (pointer: coarse) {
    .uct-selection-toolbar button { min-block-size: 40px; padding-inline: 13px; }
  }
`;
