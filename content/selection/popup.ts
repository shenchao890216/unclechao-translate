import type { ContentScriptContext } from '#imports';
import type { SelectionTarget } from './detector';

export interface SelectionTranslateButton {
  show(target: SelectionTarget): void;
  hide(): void;
  isVisible(): boolean;
  containsTarget(event: Event): boolean;
}

/**
 * 划词后的翻译按钮。只负责出现和点击，译文写回页面，不在浮层里展示结果。
 */
export async function createSelectionTranslateButton(
  ctx: ContentScriptContext,
  onTranslate: (target: SelectionTarget) => void,
): Promise<SelectionTranslateButton> {
  const ui = await createShadowRootUi<SelectionTranslateButton>(ctx, {
    name: 'uct-selection-popup',
    position: 'overlay',
    anchor: 'body',
    css: BUTTON_STYLES,
    isolateEvents: ['mousedown', 'mouseup', 'click'],
    onMount(container) {
      let current: SelectionTarget | null = null;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'uct-translate';
      button.hidden = true;
      button.setAttribute('translate', 'no');
      const mark = document.createElement('span');
      mark.className = 'uct-mark';
      mark.textContent = '文';
      mark.setAttribute('aria-hidden', 'true');
      button.append(mark, '翻译');
      button.addEventListener('mousedown', (event) => {
        event.preventDefault();
      });
      button.addEventListener('click', (event) => {
        if (!event.isTrusted) return;
        const target = current;
        if (!target) return;
        hideButton();
        // 译文使用保存的 Range，收起高亮以免新插入的译文也被选中。
        window.getSelection()?.removeAllRanges();
        onTranslate(target);
      });
      container.append(button);

      function hideButton() {
        button.hidden = true;
        current = null;
      }

      return {
        show(target) {
          current = target;
          button.hidden = false;
          positionButton(button, target);
        },
        hide: hideButton,
        isVisible: () => !button.hidden,
        containsTarget(event) {
          return event.composedPath().includes(button);
        },
      };
    },
    onRemove(api) {
      api?.hide();
    },
  });

  ui.mount();

  ctx.addEventListener(window, 'resize', () => ui.mounted?.hide());
  if (window.visualViewport) {
    ctx.addEventListener(window.visualViewport, 'resize', () => ui.mounted?.hide());
  }

  return (
    ui.mounted ?? {
      show: () => {},
      hide: () => {},
      isVisible: () => false,
      containsTarget: () => false,
    }
  );
}

function positionButton(button: HTMLButtonElement, target: SelectionTarget): void {
  const { point, range } = target;
  let line = target.rect;
  let bestDistance = Infinity;
  for (const rect of range.getClientRects()) {
    if (!rect.width || !rect.height) continue;
    const horizontal = Math.max(rect.left - point.x, point.x - rect.right, 0);
    const vertical = Math.max(rect.top - point.y, point.y - rect.bottom, 0);
    const distance = horizontal + vertical;
    if (distance < bestDistance || (distance === bestDistance && rect.height < line.height)) {
      bestDistance = distance;
      line = rect;
    }
  }

  const viewport = window.visualViewport;
  const leftEdge = viewport?.offsetLeft ?? 0;
  const topEdge = viewport?.offsetTop ?? 0;
  const width = viewport?.width ?? document.documentElement.clientWidth;
  const height = viewport?.height ?? document.documentElement.clientHeight;
  const margin = 8;
  const gap = 7;
  const right = leftEdge + width - button.offsetWidth - margin;
  const bottom = topEdge + height - button.offsetHeight - margin;
  const belowLine = Math.max(point.y, line.bottom) + gap;
  const aboveLine = Math.min(point.y, line.top) - button.offsetHeight - gap;
  const top = belowLine <= bottom ? belowLine : aboveLine;
  button.style.left = `${Math.max(leftEdge + margin, Math.min(right, point.x - button.offsetWidth / 2))}px`;
  button.style.top = `${Math.max(topEdge + margin, Math.min(bottom, top))}px`;
}

const BUTTON_STYLES = `
  .uct-translate {
    position: fixed;
    left: 0;
    top: 0;
    z-index: 2147483647;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-block-size: 34px;
    padding: 5px 10px;
    color: #fff;
    background: #315fd7;
    border: 1px solid #7897f2;
    border-radius: 9px;
    box-shadow: 0 4px 16px rgba(31, 41, 55, 0.25);
    font: 600 13px/1.3 system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif;
    white-space: nowrap;
    cursor: pointer;
  }
  .uct-translate[hidden] { display: none; }
  .uct-translate:hover { background: #254fbe; }
  .uct-translate:focus-visible {
    outline: 2px solid #fff;
    outline-offset: 2px;
    box-shadow: 0 0 0 5px #315fd7;
  }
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
    .uct-translate { min-block-size: 42px; padding-inline: 13px; }
  }
`;
