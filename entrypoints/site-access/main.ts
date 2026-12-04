import '@/ui/theme.css';
import './style.css';
import { refreshContentSettings } from '@/utils/messaging';
import { hostPermission, injectContentScript, parsePageUrl, setSelectionSite } from '@/utils/sites';

const params = new URLSearchParams(location.search);
const site = parsePageUrl(params.get('site') ?? undefined);
const rawTabId = params.get('tab');
const tabId = rawTabId === null ? NaN : Number(rawTabId);
const enable = document.querySelector<HTMLButtonElement>('#enable')!;
const back = document.querySelector<HTMLButtonElement>('#back')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;

if (!site || !Number.isSafeInteger(tabId) || tabId < 0) {
  enable.disabled = true;
  back.disabled = true;
  status.textContent = '找不到要授权的网站，请从网页上的扩展弹窗重新打开。';
} else {
  const pattern = hostPermission(site);
  document.querySelector<HTMLElement>('#site')!.textContent = site.hostname;

  enable.addEventListener('click', async () => {
    enable.disabled = true;
    status.textContent = '';
    let enabled = false;
    try {
      if (!(await browser.permissions.request({ origins: [pattern] }))) {
        status.textContent = '未授权，划词翻译保持关闭。';
        return;
      }
      await setSelectionSite(pattern, true);
      enabled = true;

      const tab = await browser.tabs.get(tabId).catch(() => undefined);
      const page = parsePageUrl(tab?.url);
      if (page && hostPermission(page) === pattern) {
        const existing = await browser.tabs.sendMessage(
          tabId, { type: 'REFRESH_CONTENT_SETTINGS' }, { frameId: 0 },
        ).catch(() => false);
        if (!existing) {
          await injectContentScript(tabId).catch(() => {
            status.textContent = '已启用划词翻译。请刷新原网页。';
          });
        }
      }
      await refreshContentSettings();
      status.textContent ||= '已在此网站启用划词翻译。';
    } catch {
      status.textContent = enabled ? '已启用划词翻译。请刷新原网页。' : '授权未完成，请重试。';
    } finally {
      enable.disabled = enabled;
    }
  });

  back.addEventListener('click', async () => {
    try {
      const current = await browser.tabs.getCurrent();
      await browser.tabs.update(tabId, { active: true });
      if (current?.id !== undefined) await browser.tabs.remove(current.id);
    } catch {
      status.textContent = '原网页已关闭。';
    }
  });
}
