<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue';
import QuickTranslate from '@/components/QuickTranslate.vue';
import { getConfigurationReadiness } from '@/utils/configuration';
import { getActiveTab, getTabTranslationState, refreshContentSettings, setPageTranslation } from '@/utils/messaging';
import { hasModelConsent, isLlmConfigured, loadSettings, parseModelUrl, saveSettings } from '@/utils/settings';
import type { Settings, TabTranslationState, ViewMode } from '@/utils/types';
import { hostPermission, isAllSelectionEnabled, isSelectionSiteEnabled, parsePageUrl, setSelectionSite } from '@/utils/sites';

const settings = ref<Settings>();
const tab = ref<Browser.tabs.Tab>();
const state = ref<TabTranslationState>({ pageActive: false });
const loading = ref(true);
const pending = ref<'page' | 'selection' | 'view' | 'settings'>();
const error = ref('');
const notice = ref('');
const pageShortcut = ref('');
const selectionActive = ref(false);
const allSelection = ref(false);
const modelAllowed = ref(false);

const quick = ref(false);
const bookUrl = browser.runtime.getURL('/wordbook.html');
const brandIcon = browser.runtime.getURL('/icon/32.png');
const pageUrl = computed(() => parsePageUrl(tab.value?.url));
const sitePattern = computed(() => pageUrl.value ? hostPermission(pageUrl.value) : '');
const pageName = computed(() => pageUrl.value?.host ?? '');
const readiness = computed(() => settings.value ? getConfigurationReadiness({
  llm: settings.value.llm,
  hasConsent: hasModelConsent(settings.value),
  hasPermission: modelAllowed.value,
}) : undefined);
const readinessProgress = computed(() => readiness.value?.steps.filter((step) => step.complete).length ?? 0);
const configured = computed(() => Boolean(readiness.value?.ready && isLlmConfigured(settings.value!.llm)));
const setupDetail = computed(() => {
  const step = readiness.value?.nextStep;
  if (step === 'address') return '先选择服务商或填写有效的 API 地址。';
  if (step === 'apiKey') return '还差 API Key。切换服务商不会覆盖其他服务已保存的 Key。';
  if (step === 'model') return '选择或填写模型名称，然后确认数据用途。';
  if (step === 'consent') return '确认发送范围，保存后才会开始向模型服务发送文字。';
  if (step === 'permission') return '保存配置并允许 Chrome 访问模型服务。';
  return '打开设置即可查看配置进度，并用内置短句完成连通性检查。';
});
const selectionEnabled = computed(() => settings.value?.selection.enabled ?? false);
const selectionStatus = computed(() => {
  if (!selectionEnabled.value) return { label: '全局已关闭', hint: '先在设置中开启「划词（全局）」。' };
  if (!configured.value) return { label: '服务待配置', hint: '完成上方的翻译服务配置后，才能在本站使用划词。' };
  if (allSelection.value) return selectionActive.value
    ? { label: '所有网站已启用', hint: '无需单独启用本站。若选中文字后没看到浮条，请刷新网页。' }
    : { label: '本站未授权', hint: '已启用所有网站模式，但 Chrome 未允许访问本站。' };
  return selectionActive.value
    ? { label: '本站已启用', hint: '选中文字即可翻译、解析或收藏到生词本。' }
    : { label: '本站未启用', hint: '全局划词已开启，还需单独启用此网站。' };
});
const pageEnabled = computed(() => settings.value?.page.enabled ?? false);
const pageLabel = computed(() => {
  if (pending.value === 'page') return state.value.pageActive ? '正在停止…' : '正在开启…';
  return state.value.pageActive ? '停止整页翻译' : '翻译此页';
});
const viewModes: { mode: ViewMode; label: string; hint: string }[] = [
  { mode: 'dual', label: '双语', hint: '原文和译文同时显示' },
  { mode: 'source', label: '原文', hint: '只显示原文' },
  { mode: 'target', label: '译文', hint: '只显示译文' },
];

onMounted(async () => {
  try {
    const [initialSettings, activeTab, commands] = await Promise.all([
      loadSettings(),
      getActiveTab(),
      browser.commands.getAll().catch(() => []),
    ]);
    settings.value = initialSettings;
    tab.value = activeTab;
    pageShortcut.value = shortcutOf(commands, 'toggle-page-translate');
    const model = parseModelUrl(initialSettings.llm.baseUrl);
    modelAllowed.value = Boolean(model && await browser.permissions.contains({ origins: [hostPermission(model)] }));
    quick.value = configured.value && !pageUrl.value;
    if (activeTab?.id !== undefined && sitePattern.value) {
      const pattern = sitePattern.value;
      allSelection.value = await isAllSelectionEnabled();
      [state.value, selectionActive.value] = await Promise.all([
        getTabTranslationState(activeTab.id),
        allSelection.value ? browser.permissions.contains({ origins: [pattern] }) : isSelectionSiteEnabled(pattern),
      ]);
    }
  } catch {
    error.value = '读取扩展状态失败，请重新打开弹窗。';
  } finally {
    loading.value = false;
  }
});

function shortcutOf(commands: Browser.commands.Command[], name: string): string {
  return (commands.find((command) => command.name === name)?.shortcut ?? '').replaceAll('MacCtrl', 'Ctrl');
}

async function toggleTranslation() {
  const tabId = tab.value?.id;
  if (tabId === undefined || pending.value) return;
  pending.value = 'page';
  error.value = '';
  notice.value = '';
  const enabling = !state.value.pageActive;
  try {
    if (!(await setPageTranslation(tabId, enabling))) {
      error.value = '无法开始翻译。请在设置中确认已开启整页翻译，并使用「测试翻译」检查服务。';
      return;
    }
    state.value = await getTabTranslationState(tabId);
    if (enabling && !state.value.pageActive) notice.value = '此页没有找到可翻译的内容。';
  } catch {
    error.value = '无法连接当前网页，请刷新页面后重试。';
  } finally {
    pending.value = undefined;
  }
}

async function toggleSiteSelection() {
  const tabId = tab.value?.id;
  const pattern = sitePattern.value;
  if (tabId === undefined || !pattern || pending.value) return;
  pending.value = 'selection';
  error.value = '';
  notice.value = '';
  try {
    if (!selectionActive.value && pageUrl.value) {
      const query = new URLSearchParams({ site: pageUrl.value.origin, tab: String(tabId) });
      await browser.tabs.create({ url: browser.runtime.getURL(`/site-access.html?${query}`), openerTabId: tabId });
      window.close();
      return;
    }

    await setSelectionSite(pattern, false);
    selectionActive.value = false;
    const model = settings.value && parseModelUrl(settings.value.llm.baseUrl);
    if (!model || hostPermission(model) !== pattern) await browser.permissions.remove({ origins: [pattern] });
    await refreshContentSettings();
  } catch {
    error.value = '此网站的划词权限更新失败，请刷新页面后重试。';
  } finally {
    selectionActive.value = await isSelectionSiteEnabled(pattern).catch(() => selectionActive.value);
    pending.value = undefined;
  }
}

async function setViewMode(mode: ViewMode) {
  if (mode === settings.value?.page.viewMode || pending.value) return;
  pending.value = 'view';
  error.value = '';
  try {
    await saveSettings({ page: { viewMode: mode } });
    if (settings.value) settings.value = { ...settings.value, page: { ...settings.value.page, viewMode: mode } };
  } catch {
    error.value = '显示方式保存失败，请重试。';
  } finally {
    pending.value = undefined;
  }
}

async function openOptions() {
  if (pending.value) return;
  pending.value = 'settings';
  error.value = '';
  try {
    await browser.runtime.openOptionsPage();
    window.close();
  } catch {
    error.value = '设置打开失败，请重试。';
  } finally {
    pending.value = undefined;
  }
}
</script>

<template>
  <main class="popup">
    <header class="masthead">
      <div class="brand">
        <img :src="brandIcon" width="28" height="28" alt="" />
        <h1>超叔翻译</h1>
      </div>
      <a class="book" :href="bookUrl" target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14" />
        </svg>生词本
      </a>
      <button type="button" class="settings-button" :disabled="Boolean(pending)" @click="openOptions">设置</button>
    </header>

    <p v-if="loading" class="loading" role="status">正在读取当前页面…</p>

    <template v-else-if="settings">
      <aside v-if="!configured" class="setup" aria-label="配置翻译服务">
        <div>
          <p class="setup-title">翻译服务待配置 · {{ readinessProgress }}/5</p>
          <p class="setup-detail">{{ setupDetail }}</p>
        </div>
        <button type="button" :disabled="Boolean(pending)" @click="openOptions">继续配置 <span aria-hidden="true">↗</span></button>
      </aside>

      <nav v-if="configured" class="tabs" aria-label="翻译方式">
        <button type="button" :aria-pressed="!quick" @click="quick = false">网页翻译</button>
        <button type="button" :aria-pressed="quick" @click="quick = true">文本翻译</button>
      </nav>
      <QuickTranslate
        v-if="configured && settings.consent" v-show="quick"
        :target-lang="settings.targetLang" :consent-id="settings.consent.id"
      />
      <section v-if="!quick" class="tool page-tool" aria-labelledby="page-title">
        <div class="tool-head">
          <h2 id="page-title">整页翻译</h2>
          <span v-if="pageUrl && pageEnabled && (configured || state.pageActive)" class="status" :class="{ 'is-on': state.pageActive }" role="status">
            {{ state.pageActive ? '已开启' : '未开启' }}
          </span>
        </div>
        <p v-if="pageName" class="domain" :title="pageName">{{ pageName }}</p>
        <p v-if="!pageUrl" class="tool-note">此页面无法翻译</p>
        <p v-else-if="!pageEnabled" class="tool-note">整页翻译已在设置中关闭</p>
        <button
          v-else
          type="button"
          class="action"
          :class="{ 'action-stop': state.pageActive }"
          :disabled="Boolean(pending) || (!configured && !state.pageActive)"
          @click="toggleTranslation"
        >
          <span>{{ pageLabel }}</span>
          <kbd v-if="pageShortcut && configured" aria-hidden="true">{{ pageShortcut }}</kbd>
          <span v-else-if="configured && !pending" aria-hidden="true">→</span>
        </button>
        <div class="radios" role="radiogroup" aria-label="显示方式">
          <label v-for="{ mode, label, hint } in viewModes" :key="mode" class="radio" :title="hint">
            <input
              type="radio"
              name="view-mode"
              :value="mode"
              :checked="settings.page.viewMode === mode"
              :disabled="Boolean(pending)"
              @change="setViewMode(mode)"
            >
            <span class="radio-label">{{ label }}</span>
          </label>
        </div>
      </section>

      <section v-if="!quick && pageUrl" class="tool" aria-labelledby="selection-title">
        <div class="tool-head">
          <h2 id="selection-title">划词</h2>
          <span class="status" :class="{ 'is-on': selectionActive && selectionEnabled && configured }">
            {{ selectionStatus.label }}
          </span>
        </div>
        <p class="tool-note">{{ selectionStatus.hint }}</p>
        <button
          v-if="!selectionEnabled"
          type="button"
          class="action action-stop"
          :disabled="Boolean(pending)"
          @click="openOptions"
        >
          前往划词设置
        </button>
        <button
          v-if="!allSelection && (selectionActive || (selectionEnabled && configured))"
          type="button"
          class="action action-stop"
          :disabled="Boolean(pending)"
          @click="toggleSiteSelection"
        >
          {{ selectionActive ? '停用此网站划词' : '在此网站启用划词' }}
        </button>
      </section>
    </template>

    <p v-if="!quick && notice" class="feedback" role="status">{{ notice }}</p>
    <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
  </main>
</template>

<style scoped>
.popup {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  padding: 14px;
  line-height: 1.5;
}

h1, h2, p {
  margin: 0;
}

.masthead, .brand, .tool-head, .action {
  display: flex;
  align-items: center;
}

.masthead, .tool-head, .action {
  justify-content: space-between;
}

.masthead {
  min-height: 34px;
  gap: 8px;
}

.book {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--uct-accent);
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
  margin-right: 4px;
}
.book:hover { text-decoration: underline; text-underline-offset: 4px; }

.tabs {
  display: flex;
  border-bottom: 1px solid var(--uct-line);
  gap: 22px;
}
.tabs button {
  margin-bottom: -1px;
  padding: 1px 1px 8px;
  color: var(--uct-muted);
  background: none;
  border: 0;
  border-bottom: 2px solid transparent;
  cursor: pointer;
}
.tabs button[aria-pressed="true"] {
  font-weight: 650;
  color: var(--uct-accent);
  border-color: currentColor;
}

.brand {
  margin-right: auto;
  gap: 7px;
}

.brand img {
  display: block;
  width: 24px;
  height: 24px;
}

h1 {
  font-size: 16px;
  font-weight: 700;
  white-space: nowrap;
}

.settings-button {
  flex: 0 0 auto;
  border: 1px solid var(--uct-line);
  border-radius: 9px;
  background: var(--uct-surface);
  color: var(--uct-ink);
  padding: 5px 9px;
  cursor: pointer;
  font-size: 13px;
  white-space: nowrap;
}

.settings-button:hover:not(:disabled) {
  border-color: var(--uct-accent);
  color: var(--uct-accent);
}

.setup {
  display: grid;
  justify-items: start;
  gap: 8px;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--uct-accent-soft);
}

.setup-title {
  font-size: 13px;
  font-weight: 700;
}

.setup-detail {
  color: var(--uct-muted);
  margin-top: 2px;
  font-size: 12px;
}

.setup button {
  padding: 0;
  border: 0;
  color: var(--uct-accent);
  background: none;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}

.setup button:hover:not(:disabled) {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.tool {
  border: 1px solid var(--uct-line);
  border-radius: 14px;
  background: var(--uct-surface);
  min-width: 0;
  padding: 12px;
}

.tool-head {
  min-height: 23px;
  gap: 6px;
}

.tool h2 {
  font-size: 14px;
  font-weight: 700;
  white-space: nowrap;
}

.domain {
  margin-top: 2px;
  color: var(--uct-muted);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--uct-muted);
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--uct-bg);
  white-space: nowrap;
}

.status::before {
  content: '';
  border: 1px solid currentColor;
  border-radius: 50%;
  width: 6px;
  height: 6px;
}

.status.is-on {
  color: var(--uct-accent);
  background: var(--uct-accent-soft);
}

.status.is-on::before {
  background: currentColor;
}

.action {
  width: 100%;
  min-height: 38px;
  margin-top: 10px;
  padding: 7px 11px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: var(--uct-accent);
  color: white;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
  text-align: left;
  gap: 8px;
  transition: background-color 120ms ease;
}

.action:hover:not(:disabled) {
  background: var(--uct-accent-hover);
}

.action-stop {
  border-color: var(--uct-line);
  background: var(--uct-surface);
  color: var(--uct-accent);
}

.action-stop:hover:not(:disabled) {
  background: var(--uct-accent-soft);
}

.action:disabled {
  color: var(--uct-muted);
  background: var(--uct-bg);
}

kbd {
  border: 1px solid currentColor;
  padding: 1px 5px;
  border-radius: 4px;
  font: 10px/1.5 var(--uct-mono);
  opacity: 0.8;
  white-space: nowrap;
}

.tool-note {
  margin-top: 10px;
  color: var(--uct-muted);
  font-size: 13px;
}

.radios {
  display: flex;
  gap: 4px;
  margin-top: 10px;
  padding: 3px;
  border-radius: 9px;
  background: var(--uct-bg);
}

.radio {
  flex: 1;
  position: relative;
  cursor: pointer;
  text-align: center;
}

.radio input {
  position: absolute;
  opacity: 0;
  inset: 0;
  margin: 0;
  cursor: inherit;
}
.radio-label {
  display: block;
  padding: 5px 0;
  font-size: 13px;
  color: var(--uct-muted);
  border-radius: 7px;
}
.radio:hover .radio-label { color: var(--uct-accent); }
.radio input:focus-visible + span { outline: 2px solid var(--uct-brand); }
.radio input:checked + span {
  color: var(--uct-accent);
  background: white;
  font-weight: 650;
  box-shadow: 0 1px 3px #25396a22;
}

.loading, .feedback {
  color: var(--uct-muted);
  border-radius: 9px;
  font-size: 13px;
  padding: 10px 12px;
  background: var(--uct-surface);
}

.feedback.error {
  background: #f9e9e9;
  color: var(--uct-error);
}

@media (max-width: 240px) {
  .popup {
    padding: 10px;
  }

  .tool {
    padding: 10px;
  }

  .status {
    padding-inline: 6px;
  }

  .status::before {
    display: none;
  }
}
</style>
