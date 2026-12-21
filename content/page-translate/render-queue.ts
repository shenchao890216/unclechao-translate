export interface PendingRender {
  kind: 'pending' | 'translation' | 'failure';
  text?: string;
  reason?: string;
}

export interface RenderRect {
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface RenderableHost {
  isConnected: boolean;
  getBoundingClientRect(): RenderRect;
}

export interface RenderableBlock {
  host: RenderableHost;
  hold?: boolean;
}

interface ReadingAnchor<TBlock extends RenderableBlock> {
  host: TBlock['host'];
  top: number;
}

export interface RenderQueueEnv<TBlock extends RenderableBlock> {
  getScrollY: () => number;
  getViewportHeight: () => number;
  scrollBy: (x: number, y: number) => void;
  getOverflowAnchor: () => string;
  setOverflowAnchor: (value: string) => void;
  isFixedOrSticky: (host: TBlock['host']) => boolean;
  schedule: (task: () => void) => void;
}

export interface PageRenderQueueOptions<TBlock extends RenderableBlock> {
  isActive: () => boolean;
  getBlocks: () => readonly TBlock[];
  renderNow: (block: TBlock, render: PendingRender) => void;
  env?: RenderQueueEnv<TBlock>;
}

/**
 * 同轮微任务内的页面译文渲染队列：
 * - 所有就绪结果（含当前视口内的段落）都会在当前微任务轮次结束后立即落入 DOM，不再等待滚动。
 * - 只有页面已经向下滚动且存在视口上方段落补译回填时，才按阅读锚点补偿滚动偏移，避免正文跳动。
 */
export class PageRenderQueue<TBlock extends RenderableBlock> {
  private readonly pending = new Map<TBlock, PendingRender>();
  private readonly options: PageRenderQueueOptions<TBlock>;
  private readonly env: RenderQueueEnv<TBlock>;
  private scheduled = false;
  private generation = 0;

  constructor(options: PageRenderQueueOptions<TBlock>) {
    this.options = options;
    this.env = options.env ?? createBrowserEnv<TBlock>();
  }

  queue(block: TBlock, render: PendingRender): void {
    if (!this.options.isActive() || block.hold || !block.host.isConnected) return;
    this.pending.set(block, render);
    this.scheduleFlush();
  }

  cancel(block: TBlock): void {
    this.pending.delete(block);
  }

  clear(): void {
    this.generation++;
    this.pending.clear();
    this.scheduled = false;
  }

  flush(): void {
    if (!this.options.isActive() || this.pending.size === 0) return;

    const ready: Array<[TBlock, PendingRender]> = [];
    for (const [block, render] of this.pending) {
      if (block.hold || !block.host.isConnected) continue;
      ready.push([block, render]);
    }
    this.pending.clear();
    if (ready.length === 0) return;

    const beforeScrollY = this.env.getScrollY();
    const needsAnchor = beforeScrollY > 0 && ready.some(([block]) => isAboveViewport(block.host));
    const anchor = needsAnchor ? this.captureReadingAnchor() : null;

    if (!anchor) {
      for (const [block, render] of ready) this.options.renderNow(block, render);
      return;
    }

    const previousOverflowAnchor = this.env.getOverflowAnchor();
    this.env.setOverflowAnchor('none');
    try {
      for (const [block, render] of ready) this.options.renderNow(block, render);
    } finally {
      this.env.setOverflowAnchor(previousOverflowAnchor);
    }

    if (Math.abs(this.env.getScrollY() - beforeScrollY) > 1 || !anchor.host.isConnected) return;
    const delta = anchor.host.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) > 0.5) this.env.scrollBy(0, delta);
  }

  private scheduleFlush(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    const generation = this.generation;
    this.env.schedule(() => {
      if (generation !== this.generation) return;
      this.scheduled = false;
      this.flush();
    });
  }

  private captureReadingAnchor(): ReadingAnchor<TBlock> | null {
    const viewportHeight = this.env.getViewportHeight();
    const inView: Array<{ host: TBlock['host']; top: number }> = [];
    const straddlingTop: Array<{ host: TBlock['host']; top: number }> = [];

    for (const block of this.options.getBlocks()) {
      if (!block.host.isConnected) continue;
      const rect = block.host.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.bottom <= 0 || rect.top >= viewportHeight) continue;
      if (rect.top >= 0) {
        inView.push({ host: block.host, top: rect.top });
      } else {
        straddlingTop.push({ host: block.host, top: rect.top });
      }
    }

    inView.sort((a, b) => a.top - b.top);
    straddlingTop.sort((a, b) => b.top - a.top);

    for (const candidate of [...inView, ...straddlingTop]) {
      if (!this.env.isFixedOrSticky(candidate.host)) return candidate;
    }
    return null;
  }
}

function isAboveViewport(host: RenderableHost): boolean {
  const rect = host.getBoundingClientRect();
  return (rect.width !== 0 || rect.height !== 0) && rect.bottom <= 0;
}

function createBrowserEnv<TBlock extends RenderableBlock>(): RenderQueueEnv<TBlock> {
  return {
    getScrollY: () => window.scrollY,
    getViewportHeight: () => window.innerHeight,
    scrollBy: (x, y) => window.scrollBy(x, y),
    getOverflowAnchor: () => document.documentElement.style.overflowAnchor,
    setOverflowAnchor: (value) => {
      document.documentElement.style.overflowAnchor = value;
    },
    isFixedOrSticky: (host) => {
      if (typeof Element === 'undefined' || !(host instanceof Element)) return false;
      const position = window.getComputedStyle(host).position;
      return position === 'fixed' || position === 'sticky';
    },
    schedule: (task) => queueMicrotask(task),
  };
}
