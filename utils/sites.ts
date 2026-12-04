const CONTENT_SCRIPT = '/content-scripts/content.js' as const;
const SELECTION_ID = 'uct-selection-';
const ALL_SELECTION_ID = 'uct-all-selection';
const ALL_WEB_ORIGINS = ['https://*/*', 'http://*/*'];

export function hostPermission(url: URL): string {
  return `${url.protocol}//${url.hostname}/*`;
}

export function parsePageUrl(raw?: string): URL | undefined {
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return;
    if (url.hostname === 'chromewebstore.google.com'
      || (url.hostname === 'chrome.google.com' && url.pathname.startsWith('/webstore'))) return;
    return url;
  } catch {
    return;
  }
}

function scriptId(pattern: string): string {
  return SELECTION_ID + btoa(pattern).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export async function isAllSelectionEnabled(): Promise<boolean> {
  const [script] = await browser.scripting.getRegisteredContentScripts({ ids: [ALL_SELECTION_ID] });
  return Boolean(script) && await browser.permissions.contains({ origins: ALL_WEB_ORIGINS });
}

export async function setAllSelectionEnabled(enabled: boolean): Promise<boolean> {
  if (enabled && !(await browser.permissions.request({ origins: ALL_WEB_ORIGINS }))) return false;
  const [script] = await browser.scripting.getRegisteredContentScripts({ ids: [ALL_SELECTION_ID] });
  if (enabled) {
    if (!script) {
      await browser.scripting.registerContentScripts([{
        id: ALL_SELECTION_ID,
        js: [CONTENT_SCRIPT],
        matches: ALL_WEB_ORIGINS,
        excludeMatches: ['https://chromewebstore.google.com/*', 'https://chrome.google.com/webstore*'],
        runAt: 'document_idle',
      }]);
    }
  } else {
    if (script) await browser.scripting.unregisterContentScripts({ ids: [ALL_SELECTION_ID] });
    if (!(await browser.permissions.remove({ origins: ALL_WEB_ORIGINS }))) {
      throw new Error('无法撤回所有网站的访问权限。');
    }
  }
  return true;
}

export async function isSelectionSiteEnabled(pattern: string): Promise<boolean> {
  const [script] = await browser.scripting.getRegisteredContentScripts({ ids: [scriptId(pattern)] });
  return Boolean(script) && await browser.permissions.contains({ origins: [pattern] });
}

export async function isSelectionEnabled(pattern: string): Promise<boolean> {
  if (!(await browser.permissions.contains({ origins: [pattern] }))) return false;
  if (await isAllSelectionEnabled()) return true;
  const [script] = await browser.scripting.getRegisteredContentScripts({ ids: [scriptId(pattern)] });
  return Boolean(script);
}

export async function setSelectionSite(pattern: string, enabled: boolean): Promise<void> {
  const id = scriptId(pattern);
  const [script] = await browser.scripting.getRegisteredContentScripts({ ids: [id] });
  if (enabled && !script) {
    await browser.scripting.registerContentScripts([{
      id,
      js: [CONTENT_SCRIPT],
      matches: [pattern],
      runAt: 'document_idle',
    }]);
  } else if (!enabled && script) {
    await browser.scripting.unregisterContentScripts({ ids: [id] });
  }
}

export async function removeRevokedSelectionSites(): Promise<void> {
  const scripts = await browser.scripting.getRegisteredContentScripts();
  await Promise.all(scripts.map(async ({ id, matches }) => {
    const pattern = matches?.[0];
    const origins = id === ALL_SELECTION_ID ? ALL_WEB_ORIGINS
      : id.startsWith(SELECTION_ID) && pattern ? [pattern] : undefined;
    if (origins && !(await browser.permissions.contains({ origins }))) {
      await browser.scripting.unregisterContentScripts({ ids: [id] });
    }
  }));
}

export async function injectContentScript(tabId: number): Promise<void> {
  await browser.scripting.executeScript({ target: { tabId }, files: [CONTENT_SCRIPT] });
}
