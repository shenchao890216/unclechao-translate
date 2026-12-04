const HOST_ID = 'uct-settings-host';
let releasePanel: (() => void) | undefined;

export function openSettingsPanel(): void {
  const existing = document.getElementById(HOST_ID);
  if (existing) {
    existing.shadowRoot?.querySelector('iframe')?.focus();
    return;
  }
  releasePanel?.();

  const previousFocus = document.activeElement;
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.setAttribute('translate', 'no');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host {
        position: fixed;
        inset: 0 0 0 auto;
        z-index: 2147483646;
        display: block;
        width: min(380px, 100vw);
        height: 100dvh;
        color-scheme: light;
      }
      .sheet {
        position: relative;
        width: 100%;
        height: 100%;
        background: #f5f7fc;
        box-shadow: -12px 0 40px #1f293726;
      }
      iframe {
        display: block;
        width: 100%;
        height: 100%;
        border: 0;
        background: #f5f7fc;
      }
      .close {
        position: absolute;
        top: 12px;
        right: 14px;
        width: 36px;
        height: 36px;
        padding: 0;
        border: 1px solid #dce4f2;
        border-radius: 9px;
        background: #fff;
        color: #1f2937;
        font: 22px/1 system-ui, sans-serif;
        cursor: pointer;
      }
      .close:hover {
        color: #315fd7;
        background: #eaf0ff;
      }
      .close:focus-visible {
        outline: 2px solid #315fd7;
        outline-offset: 2px;
      }
    </style>
    <aside class="sheet" aria-label="超叔翻译设置">
      <iframe title="超叔翻译设置"></iframe>
      <button type="button" class="close" aria-label="关闭设置">×</button>
    </aside>
  `;

  const frame = shadow.querySelector('iframe')!;
  const frameOrigin = `chrome-extension://${browser.runtime.id}`;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let loaded = false;

  function close() {
    listeners.abort();
    host.remove();
    releasePanel = undefined;
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
  }

  function requestClose() {
    if (!loaded) {
      close();
      return;
    }
    frame.contentWindow?.postMessage({ type: 'UCT_REQUEST_CLOSE_SETTINGS' }, frameOrigin);
  }

  releasePanel = close;
  frame.addEventListener('load', () => {
    loaded = true;
    frame.focus();
  }, options);
  shadow.querySelector('.close')?.addEventListener('click', requestClose, options);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      requestClose();
    }
  }, { ...options, capture: true });
  window.addEventListener('message', (event) => {
    if (event.source !== frame.contentWindow || event.origin !== frameOrigin) return;
    if (event.data?.type === 'UCT_CLOSE_SETTINGS') close();
  }, options);

  frame.src = `${browser.runtime.getURL('/sidepanel.html')}?embed=1`;
  document.documentElement.append(host);
}
