<script lang="ts" setup>
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import ToggleSwitch from '@/components/ToggleSwitch.vue';
import { getConfigurationReadiness } from '@/utils/configuration';
import { refreshContentSettings, requestListModels } from '@/utils/messaging';
import { hasModelConsent, loadSettings, normalizeBaseUrl, parseModelUrl, requiresApiKey, saveSettings } from '@/utils/settings';
import { TEST_TRANSLATION_TEXT, type Settings, type TranslateBatchResponse } from '@/utils/types';
import { hostPermission, isAllSelectionEnabled, setAllSelectionEnabled } from '@/utils/sites';

interface Provider {
  id: string;
  name: string;
  baseUrl: string;
  models: { id: string; note?: string }[];
}

const providers: Provider[] = [
  {
    id: 'mimo',
    name: '小米 MiMo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    models: [{ id: 'mimo-v2.6-flash', note: '推荐' }, { id: 'mimo-v2.6-pro' }],
  },
  {
    id: 'zhipu',
    name: '智谱',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: [{ id: 'glm-4.7-flash', note: '免费' }, { id: 'glm-4-flash' }],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    models: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com',
    models: [{ id: 'gpt-4o-mini' }, { id: 'gpt-4o' }],
  },
  {
    id: 'kimi',
    name: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: [{ id: 'kimi-k2.6' }, { id: 'moonshot-v1-8k' }, { id: 'moonshot-v1-32k' }],
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    baseUrl: 'http://localhost:11434',
    models: [],
  },
  { id: 'custom', name: '自定义服务', baseUrl: '', models: [] },
];

interface Credentials {
  apiKey: string;
  model: string;
}

interface ProviderDraft extends Credentials {
  baseUrl: string;
  customModel: boolean;
}

interface Snapshot {
  providerId: string;
  baseUrl: string;
  customBaseUrl: string;
  consentEndpoint: string;
  credentials: Record<string, Credentials>;
  targetLang: string;
  selectionEnabled: boolean;
  pageEnabled: boolean;
}

const OTHER_MODEL = '__custom_model__';
const providerId = ref('mimo');
const drafts = reactive<Record<string, ProviderDraft>>({});
const form = reactive({ targetLang: '', selectionEnabled: true, pageEnabled: true });
const baseline = ref<Snapshot>();
const agreedEndpoint = ref('');
const modelAllowed = ref(false);
const allSelection = ref(false);
const changingSelectionScope = ref(false);
const selectionScopeMessage = ref('');
const privacyUrl = browser.runtime.getURL('/privacy.html');
const loading = ref(true);
const loadError = ref(false);
const saving = ref(false);
const saved = ref(false);
const saveError = ref('');
const addressError = ref('');
const modelError = ref('');
const fetchingModels = ref(false);
const fetchedModels = reactive<Record<string, string[]>>({});
const revealKey = ref(false);
const addressInput = ref<HTMLInputElement>();
const keyInput = ref<HTMLInputElement>();
const consentInput = ref<HTMLInputElement>();
const modelInput = ref<HTMLInputElement>();
const testCompleted = ref(false);

const selectedProvider = computed(() => providers.find((provider) => provider.id === providerId.value));
const activeDraft = computed(() => drafts[providerId.value]);
const keyRequired = computed(() => requiresApiKey(activeDraft.value?.baseUrl ?? ''));
/** 预置模型在前（带备注），再接从服务拉取到的 */
const modelChoices = computed<{ id: string; note?: string }[]>(() => {
  const preset = selectedProvider.value?.models ?? [];
  const fetched = fetchedModels[providerId.value] ?? [];
  return [...preset, ...fetched.filter((id) => !preset.some((choice) => choice.id === id)).map((id) => ({ id }))];
});
const draftUrl = computed(() => parseModelUrl(activeDraft.value?.baseUrl ?? ''));
const draftEndpoint = computed(() => draftUrl.value ? normalizeBaseUrl(draftUrl.value.href) : '');
const agrees = computed({
  get: () => Boolean(draftEndpoint.value && agreedEndpoint.value === draftEndpoint.value),
  set: (checked: boolean) => { agreedEndpoint.value = checked ? draftEndpoint.value : ''; },
});
const needsModelPermission = computed(() => agrees.value && !modelAllowed.value);
const canFetchModels = computed(() => !fetchingModels.value && agrees.value
  && (!keyRequired.value || Boolean(activeDraft.value?.apiKey.trim())));
const fetchModelsHint = computed(() => {
  if (!draftEndpoint.value) return '填写有效的 API 地址后才能获取模型。';
  const missingKey = keyRequired.value && !activeDraft.value?.apiKey.trim();
  if (missingKey && !agrees.value) return '填写 API Key 并勾选数据授权后，即可获取模型。';
  if (missingKey) return '填写 API Key 后即可获取模型。';
  if (!agrees.value) return '勾选数据授权后即可获取模型。';
  return '';
});
const dirty = computed(() => {
  if (!baseline.value) return false;
  return JSON.stringify(snapshot()) !== JSON.stringify(baseline.value);
});

const testingTranslation = ref(false);
const testTranslation = ref('');
const testError = ref('');

const readiness = computed<ReturnType<typeof getConfigurationReadiness>>(() => getConfigurationReadiness({
  llm: {
    baseUrl: activeDraft.value?.baseUrl ?? '',
    apiKey: activeDraft.value?.apiKey ?? '',
    model: activeDraft.value?.model ?? '',
  },
  hasConsent: agrees.value,
  hasPermission: modelAllowed.value,
}));

const serviceReady = computed(() => readiness.value.steps[0]?.complete ?? false);
const keyReady = computed(() => readiness.value.steps[1]?.complete ?? false);
const modelReady = computed(() => (readiness.value.steps[2]?.complete ?? false) && keyReady.value);
const consentReady = computed(() => readiness.value.steps[3]?.complete ?? false);
const permissionReady = computed(() => readiness.value.steps[4]?.complete ?? false);
const savedReady = computed(() => Boolean(baseline.value && !dirty.value && !needsModelPermission.value));
const setupChecks = computed(() => [
  {
    label: '连接服务',
    detail: serviceReady.value ? draftEndpoint.value : readiness.value.steps[0]?.hint ?? '',
    done: serviceReady.value,
  },
  {
    label: '填写 API Key',
    detail: readiness.value.steps[1]?.hint ?? '',
    done: keyReady.value,
  },
  {
    label: '选择模型',
    detail: readiness.value.steps[2]?.hint ?? '',
    done: readiness.value.steps[2]?.complete ?? false,
  },
  {
    label: '确认数据用途',
    detail: readiness.value.steps[3]?.hint ?? '',
    done: consentReady.value,
  },
  {
    label: '保存并授权',
    detail: savedReady.value ? '配置已生效' : permissionReady.value ? '有未保存的更改' : readiness.value.steps[4]?.hint ?? '',
    done: savedReady.value,
  },
]);
const setupProgress = computed(() => setupChecks.value.filter((check) => check.done).length);
const setupComplete = computed(() => setupProgress.value === setupChecks.value.length);
const setupActionLabel = computed(() => {
  if (!serviceReady.value) return '填写服务地址';
  if (!modelReady.value) return keyRequired.value && !activeDraft.value?.apiKey.trim() ? '填写 API Key' : '选择模型';
  if (!consentReady.value) return '确认数据用途';
  if (!savedReady.value) return '保存并测试';
  if (testingTranslation.value) return '正在测试…';
  return testCompleted.value ? '再次测试' : '测试翻译';
});
const setupActionHint = computed(() => {
  if (setupComplete.value && testCompleted.value) return '测试通过。现在可以在网页弹窗里开始翻译。';
  if (setupComplete.value) return '配置已就绪。用内置短句确认当前服务能正常返回译文。';
  return `完成 ${setupProgress.value}/${setupChecks.value.length} 项后即可开始翻译。`;
});

const testHint = computed(() => {
  if (!draftEndpoint.value) return '请填写有效的 API 地址。';
  if (!activeDraft.value?.model.trim()) return '请填写模型名称。';
  if (keyRequired.value && !activeDraft.value.apiKey.trim()) return '请填写 API Key。';
  if (!agrees.value) return '请确认上方的数据用途。';
  if (needsModelPermission.value) return '请保存更改并允许 Chrome 访问该服务。';
  if (dirty.value) return '请先保存更改，再测试翻译。';
  return '';
});

watch([dirty, baseline], () => {
  testTranslation.value = '';
  testError.value = '';
  testCompleted.value = false;
});

async function checkTranslation() {
  if (testHint.value || testingTranslation.value) return;
  const testedSettings = baseline.value;
  testingTranslation.value = true;
  testTranslation.value = '';
  testError.value = '';
  try {
    const response = await browser.runtime.sendMessage({ type: 'TEST_TRANSLATION' }) as TranslateBatchResponse | undefined;
    if (dirty.value || baseline.value !== testedSettings) return;
    if (!response) {
      testError.value = '扩展后台没有响应，请重试。';
    } else if (!response.ok) {
      testError.value = response.error.message;
    } else if (!response.results[0]) {
      testError.value = '模型没有返回译文，请检查所选模型后重试。';
    } else {
      testTranslation.value = response.results[0];
      testCompleted.value = true;
    }
  } catch {
    if (!dirty.value && baseline.value === testedSettings) testError.value = '无法连接扩展后台，请重试。';
  } finally {
    testingTranslation.value = false;
  }
}

async function load() {
  loading.value = true;
  loadError.value = false;
  try {
    const settings = await loadSettings();
    const { llm } = settings;
    const currentUrl = normalizeBaseUrl(llm.baseUrl);
    const preset = providers.find(
      (provider) => provider.id !== 'custom' && normalizeBaseUrl(provider.baseUrl) === currentUrl,
    );
    providerId.value = preset?.id ?? 'custom';

    for (const provider of providers) {
      const active = provider.id === providerId.value;
      const model = active ? llm.model : llm.modelByProvider?.[provider.id] ?? provider.models[0]?.id ?? '';
      drafts[provider.id] = {
        baseUrl: active ? llm.baseUrl : provider.id === 'custom' ? llm.customBaseUrl ?? '' : provider.baseUrl,
        apiKey: active ? llm.apiKey : llm.keys?.[provider.id] ?? '',
        model,
        customModel: !provider.models.some((choice) => choice.id === model),
      };
    }
    form.targetLang = settings.targetLang;
    form.selectionEnabled = settings.selection.enabled;
    form.pageEnabled = settings.page.enabled;
    agreedEndpoint.value = hasModelConsent(settings) ? currentUrl : '';
    const model = parseModelUrl(currentUrl);
    modelAllowed.value = Boolean(model && await browser.permissions.contains({ origins: [hostPermission(model)] }));
    allSelection.value = await isAllSelectionEnabled();
    baseline.value = snapshot();
  } catch {
    loadError.value = true;
  } finally {
    loading.value = false;
  }
}

function snapshot(): Snapshot {
  return {
    providerId: providerId.value,
    baseUrl: normalizeBaseUrl(activeDraft.value?.baseUrl ?? ''),
    customBaseUrl: normalizeBaseUrl(drafts.custom?.baseUrl ?? ''),
    consentEndpoint: agrees.value ? agreedEndpoint.value : '',
    credentials: Object.fromEntries(providers.map(({ id }) => [
      id,
      { apiKey: drafts[id]?.apiKey.trim() ?? '', model: drafts[id]?.model.trim() ?? '' },
    ])),
    targetLang: form.targetLang.trim() || '中文',
    selectionEnabled: form.selectionEnabled,
    pageEnabled: form.pageEnabled,
  };
}

function setProvider(id: string) {
  const previousEndpoint = draftEndpoint.value;
  providerId.value = id;
  if (draftEndpoint.value !== previousEndpoint) {
    agreedEndpoint.value = '';
    modelAllowed.value = false;
  }
  revealKey.value = false;
  clearErrors();
}

function chooseProvider(event: Event) {
  setProvider((event.target as HTMLSelectElement).value);
}

function focusSetupField() {
  if (!serviceReady.value) {
    if (providerId.value === 'custom') addressInput.value?.focus();
    else document.querySelector<HTMLSelectElement>('#provider')?.focus();
    return;
  }
  if (!modelReady.value) {
    if (keyRequired.value && !activeDraft.value?.apiKey.trim()) keyInput.value?.focus();
    else document.querySelector<HTMLSelectElement>('#model')?.focus();
    return;
  }
  if (!consentReady.value) {
    consentInput.value?.focus();
    return;
  }
}

async function runSetupAction() {
  if (saving.value || fetchingModels.value || changingSelectionScope.value || testingTranslation.value) return;
  if (!serviceReady.value || !modelReady.value || !consentReady.value) {
    focusSetupField();
    return;
  }
  if (!savedReady.value) {
    const didSave = await save();
    if (!didSave) return;
  }
  await checkTranslation();
}

async function chooseModel(event: Event) {
  const draft = activeDraft.value;
  if (!draft) return;
  const value = (event.target as HTMLSelectElement).value;
  draft.customModel = value === OTHER_MODEL;
  if (draft.customModel) {
    await nextTick();
    modelInput.value?.focus();
  } else {
    draft.model = value;
  }
}

function changeCustomAddress(event: Event) {
  const draft = drafts.custom;
  if (!draft) return;
  const input = (event.target as HTMLInputElement).value;
  if (normalizeBaseUrl(input) !== normalizeBaseUrl(draft.baseUrl)) {
    draft.apiKey = '';
    agreedEndpoint.value = '';
    modelAllowed.value = false;
    delete fetchedModels.custom;
    draft.customModel = true;
  }
  draft.baseUrl = input;
}

function requestModelPermission(url: URL): Promise<boolean> {
  return browser.permissions.request({ origins: [hostPermission(url)] });
}

function clearErrors() {
  addressError.value = '';
  modelError.value = '';
  saveError.value = '';
}

/** 用当前草稿里的地址和 Key 向服务拉取模型列表，供下拉框选择 */
async function fetchModels() {
  const draft = activeDraft.value;
  const url = draftUrl.value;
  if (!draft || !url || !canFetchModels.value) return;
  const id = providerId.value;
  fetchingModels.value = true;
  modelError.value = '';
  try {
    if (!(await requestModelPermission(url))) {
      modelError.value = '未授权访问此模型服务。';
      return;
    }
    modelAllowed.value = true;
    const response = await requestListModels(draft.baseUrl.trim(), draft.apiKey.trim());
    if (!response.ok) {
      modelError.value = `获取模型列表失败：${response.error}`;
    } else if (response.models.length === 0) {
      modelError.value = '服务没有返回任何模型。';
    } else {
      fetchedModels[id] = response.models;
      // 手填的模型名服务端也有，就改回下拉选择
      if (draft.customModel && response.models.includes(draft.model.trim())) draft.customModel = false;
    }
  } catch {
    modelError.value = '模型服务授权失败，请重试。';
  } finally {
    fetchingModels.value = false;
  }
}

async function changeSelectionScope() {
  if (changingSelectionScope.value) return;
  const enableAll = !allSelection.value;
  changingSelectionScope.value = true;
  selectionScopeMessage.value = '';
  try {
    if (!(await setAllSelectionEnabled(enableAll))) {
      selectionScopeMessage.value = '未授予网站访问权限，仍使用逐站模式。';
      return;
    }
    selectionScopeMessage.value = enableAll
      ? '已授权所有网站。已打开的网页可能需要刷新。'
      : '已切回逐站模式。';
  } catch {
    selectionScopeMessage.value = '未能完成权限更改，请在 Chrome 扩展管理中检查网站访问权限。';
  } finally {
    allSelection.value = await isAllSelectionEnabled().catch(() => allSelection.value);
    const model = draftUrl.value;
    modelAllowed.value = Boolean(model && await browser.permissions.contains({ origins: [hostPermission(model)] }).catch(() => false));
    await refreshContentSettings().catch(() => undefined);
    changingSelectionScope.value = false;
  }
}

async function save(): Promise<boolean> {
  if (changingSelectionScope.value) return false;
  const previous = baseline.value;
  const draft = activeDraft.value;
  if (!previous || !draft || (!dirty.value && !needsModelPermission.value) || saving.value) return false;
  const next = snapshot();

  const customAddressChanged = next.customBaseUrl !== previous.customBaseUrl;
  const activeCustom = next.providerId === 'custom';
  const validateActiveAddress = activeCustom;
  const validateStoredAddress = !activeCustom && customAddressChanged && Boolean(next.customBaseUrl);
  if ((validateActiveAddress || validateStoredAddress) && !parseModelUrl(next.customBaseUrl)) {
    if (activeCustom) {
      addressError.value = next.customBaseUrl
        ? '云端 API 地址必须使用 HTTPS。本机 Ollama 可使用 11434 端口的 HTTP。'
        : '请填写 API 地址。';
    } else {
      saveError.value = '自定义服务的 API 地址格式不正确，请切换到自定义服务查看。';
    }
    addressInput.value?.focus();
    return false;
  }

  const keys: Record<string, string> = {};
  const modelByProvider: Record<string, string> = {};
  for (const { id } of providers) {
    const entry = next.credentials[id];
    const original = previous.credentials[id];
    if (!entry || !original) continue;
    if (entry.apiKey !== original.apiKey) keys[id] = entry.apiKey;
    if (entry.model !== original.model) modelByProvider[id] = entry.model;
  }
  const credentials = next.credentials[next.providerId];
  const previousCredentials = previous.credentials[previous.providerId];
  if (!credentials || !previousCredentials) return false;

  const providerChanged = next.providerId !== previous.providerId;
  const activeChanged = providerChanged
    || next.baseUrl !== previous.baseUrl
    || credentials.apiKey !== previousCredentials.apiKey
    || credentials.model !== previousCredentials.model;
  const llm: Partial<Settings['llm']> = {};
  if (activeChanged) {
    Object.assign(llm, { baseUrl: next.baseUrl, apiKey: credentials.apiKey, model: credentials.model });
    keys[next.providerId] = credentials.apiKey;
    modelByProvider[next.providerId] = credentials.model;
  }
  if (providerChanged) {
    const previousDraft = next.credentials[previous.providerId] ?? previousCredentials;
    keys[previous.providerId] = previousDraft.apiKey;
    modelByProvider[previous.providerId] = previousDraft.model;
  }
  if (Object.keys(keys).length) llm.keys = keys;
  if (Object.keys(modelByProvider).length) llm.modelByProvider = modelByProvider;
  if (customAddressChanged || (previous.providerId === 'custom' && !activeCustom)) {
    llm.customBaseUrl = next.customBaseUrl;
  }

  saving.value = true;
  clearErrors();
  try {
    if (next.consentEndpoint && draftUrl.value) {
      if (!(await requestModelPermission(draftUrl.value))) {
        saveError.value = '未授权访问此模型服务，本次更改尚未保存。';
        return false;
      }
      modelAllowed.value = true;
    }
    await saveSettings({
      ...(next.consentEndpoint !== previous.consentEndpoint
        ? { consent: next.consentEndpoint ? { endpoint: next.consentEndpoint, id: crypto.randomUUID() } : null }
        : {}),
      ...(Object.keys(llm).length ? { llm } : {}),
      ...(next.targetLang !== previous.targetLang ? { targetLang: next.targetLang } : {}),
      ...(next.selectionEnabled !== previous.selectionEnabled ? { selection: { enabled: next.selectionEnabled } } : {}),
      ...(next.pageEnabled !== previous.pageEnabled ? { page: { enabled: next.pageEnabled } } : {}),
    });
    draft.baseUrl = next.baseUrl;
    draft.apiKey = credentials.apiKey;
    draft.model = credentials.model;
    form.targetLang = next.targetLang;
    baseline.value = next;
    saved.value = true;
    testCompleted.value = false;
    revealKey.value = false;
    return true;
  } catch {
    saveError.value = '保存失败，请重试。';
    return false;
  } finally {
    saving.value = false;
  }
}

function onBeforeUnload(event: BeforeUnloadEvent) {
  if (!dirty.value) return;
  event.preventDefault();
  event.returnValue = true;
}

onMounted(() => {
  void load();
  window.addEventListener('beforeunload', onBeforeUnload);
});

onUnmounted(() => {
  window.removeEventListener('beforeunload', onBeforeUnload);
});
</script>

<template>
  <form
    class="settings"
    :aria-busy="loading || saving || changingSelectionScope"
    @submit.prevent="save"
    @input="clearErrors"
  >
    <header class="heading">
      <img class="brand" src="/icon/48.png" alt="" width="40" height="40" />
      <div>
        <span class="brand-name">超叔翻译</span>
        <h1>设置</h1>
      </div>
    </header>

    <main v-if="loading || loadError" class="body">
      <div class="card load-state">
        <p v-if="loading" role="status">正在读取设置…</p>
        <template v-else>
          <p role="alert">无法读取设置</p>
          <button type="button" class="quiet-button" @click="load">重新读取</button>
        </template>
      </div>
    </main>

    <fieldset v-else-if="activeDraft" class="body fields" :disabled="saving || fetchingModels || changingSelectionScope">
      <section class="setup-card" aria-labelledby="setup-title">
        <div class="setup-card-heading">
          <div>
            <p class="eyebrow">{{ setupComplete ? '配置状态' : '首次使用' }}</p>
            <h2 id="setup-title">把翻译服务接好</h2>
            <p class="setup-summary">{{ setupActionHint }}</p>
          </div>
          <strong class="setup-count" :class="{ complete: setupComplete }">{{ setupProgress }}/{{ setupChecks.length }}</strong>
        </div>
        <ol class="setup-checks">
          <li v-for="(check, index) in setupChecks" :key="check.label" :class="{ complete: check.done, current: !check.done && (index === 0 || setupChecks[index - 1]?.done) }">
            <span class="check-mark" aria-hidden="true">{{ check.done ? '✓' : index + 1 }}</span>
            <span class="check-copy">
              <strong>{{ check.label }}</strong>
              <small>{{ check.detail }}</small>
            </span>
          </li>
        </ol>
        <div class="setup-action-row">
          <button type="button" class="setup-action" :disabled="saving || fetchingModels || changingSelectionScope || testingTranslation" @click="runSetupAction">
            {{ setupActionLabel }} <span aria-hidden="true">→</span>
          </button>
          <span class="setup-action-note">{{ setupComplete ? '不会读取当前网页' : '下一步会自动定位到需要填写的位置' }}</span>
        </div>
      </section>
      <section class="card" aria-labelledby="reading-title">
        <h2 id="reading-title">阅读偏好</h2>
        <div class="field">
          <label for="target-language">目标语言</label>
          <input
            id="target-language"
            v-model="form.targetLang"
            type="text"
            placeholder="中文"
            aria-describedby="language-hint"
          />
          <p id="language-hint" class="hint">可填写任意语言，例如中文或 English。修改后需重新开启整页翻译。</p>
        </div>
        <div class="toggles">
          <ToggleSwitch v-model="form.selectionEnabled" label="划词（全局）" description="在已授权的网站选中文字可翻译、解析或收藏。收藏的文字、原句和来源仅存本机。" />
          <div class="selection-scope" role="group" aria-labelledby="selection-scope-title">
            <div>
              <h3 id="selection-scope-title">划词适用网站：{{ allSelection ? '所有网站' : '仅单独启用的网站' }}</h3>
              <p id="selection-scope-hint" class="hint">所有网站模式只需授权一次。点击「翻译」或「解析」时才会发送选中的文字。</p>
            </div>
            <button type="button" class="quiet-button" aria-describedby="selection-scope-hint" @click="changeSelectionScope">
              {{ changingSelectionScope ? '处理中…' : allSelection ? '切回逐站启用' : '在所有网站启用' }}
            </button>
            <p v-if="selectionScopeMessage" class="hint selection-scope-message" role="status">{{ selectionScopeMessage }}</p>
          </div>
          <ToggleSwitch v-model="form.pageEnabled" label="整页翻译" description="允许翻译当前网页" />
        </div>
      </section>

      <section class="card" aria-labelledby="service-title">
        <h2 id="service-title">翻译服务</h2>
        <div class="provider-grid" role="group" aria-label="常用服务商">
          <button
            v-for="provider in providers"
            :key="provider.id"
            type="button"
            class="provider-chip"
            :class="{ active: provider.id === providerId }"
            :aria-pressed="provider.id === providerId"
            @click="setProvider(provider.id)"
          >
            <strong>{{ provider.name }}</strong>
            <small>{{ provider.models[0]?.id || (provider.id === 'ollama' ? '本机模型' : '兼容 API') }}</small>
          </button>
        </div>
        <div class="field">
          <label for="provider">服务商</label>
          <select id="provider" :value="providerId" @change="chooseProvider">
            <option v-for="provider in providers" :key="provider.id" :value="provider.id">
              {{ provider.name }}
            </option>
          </select>
        </div>

        <div v-if="providerId === 'custom'" class="field">
          <label for="address">API 地址</label>
          <input
            id="address"
            ref="addressInput"
            :value="activeDraft.baseUrl"
            @input="changeCustomAddress"
            class="endpoint"
            type="text"
            inputmode="url"
            placeholder="https://api.example.com/v1"
            :aria-invalid="Boolean(addressError) || undefined"
            :aria-describedby="addressError ? 'address-error' : 'address-hint'"
            autocomplete="off"
            spellcheck="false"
          />
          <p id="address-hint" class="hint">填入 OpenAI 兼容的 HTTPS 地址。本机 Ollama 可使用 11434 端口的 HTTP。</p>
          <p v-if="addressError" id="address-error" class="hint save-error" role="alert">{{ addressError }}</p>
        </div>

        <div v-if="keyRequired" class="field">
          <label for="api-key">API Key</label>
          <div class="key-field">
            <input
              id="api-key"
              ref="keyInput"
              v-model="activeDraft.apiKey"
              class="endpoint"
              :type="revealKey ? 'text' : 'password'"
              placeholder="填入服务商提供的 Key"
              autocomplete="off"
              spellcheck="false"
              aria-describedby="key-hint"
            />
            <button
              type="button"
              class="quiet-button key-button"
              aria-controls="api-key"
              @click="revealKey = !revealKey"
            >
              {{ revealKey ? '隐藏' : '显示' }}
            </button>
          </div>
          <p id="key-hint" class="hint">每个服务的 Key 分开保存，仅保存在当前浏览器。</p>
        </div>

        <div class="data-consent" role="group" aria-labelledby="privacy-title">
          <h3 id="privacy-title">数据授权</h3>
          <p v-if="draftEndpoint" id="consent-endpoint" class="hint">接收地址：<strong class="endpoint">{{ draftEndpoint }}</strong></p>
          <p v-else class="hint">填写有效的 API 地址后才能授权。</p>
          <p id="data-sent" class="hint">翻译或解析会发送选中或输入的文字。点击「结合原句」会附带所在句子。整页翻译期间，新加载的正文也可能发送。生词本补译仅发送该条选中文字。<template v-if="keyRequired">API Key 用于鉴权。</template></p>
          <p id="model-list-data" class="hint">获取模型列表不会发送网页文字。<template v-if="keyRequired">服务商按其政策处理数据，费用由服务商决定。</template></p>
          <label class="consent-check">
            <input
              ref="consentInput"
              v-model="agrees"
              type="checkbox"
              :disabled="!draftEndpoint"
              aria-describedby="consent-endpoint data-sent model-list-data"
            />
            <span>{{ keyRequired ? '我同意向所选服务发送翻译或解析所需的文字和 API Key' : '我同意向所选服务发送翻译或解析所需的文字' }}</span>
          </label>
          <a :href="privacyUrl" target="_blank" rel="noopener">查看隐私政策</a>
        </div>

        <div class="field">
          <label for="model">模型</label>
          <div class="key-field">
            <select id="model" :value="activeDraft.customModel ? OTHER_MODEL : activeDraft.model" :aria-describedby="fetchModelsHint ? 'fetch-models-hint' : undefined" @change="chooseModel">
              <option v-for="model in modelChoices" :key="model.id" :value="model.id">
                {{ model.id }}{{ model.note ? ' · ' + model.note : '' }}
              </option>
              <option :value="OTHER_MODEL">自定义模型</option>
            </select>
            <button
              type="button"
              class="quiet-button key-button"
              :disabled="!canFetchModels"
              @click="fetchModels"
            >
              {{ fetchingModels ? '获取中…' : '获取模型' }}
            </button>
          </div>
          <p v-if="modelError" class="hint save-error" role="alert">{{ modelError }}</p>
          <p v-if="fetchModelsHint" id="fetch-models-hint" class="hint">{{ fetchModelsHint }}</p>
        </div>

        <div v-if="activeDraft.customModel" class="field">
          <label for="model-name">模型名称</label>
          <input
            id="model-name"
            ref="modelInput"
            v-model="activeDraft.model"
            class="endpoint"
            type="text"
            :placeholder="keyRequired ? '填入服务商提供的模型名称' : '例如 qwen2.5:7b'"
            autocomplete="off"
            spellcheck="false"
          />
          <p v-if="!keyRequired" class="hint">填入本机已下载的模型名称。</p>
        </div>

        <div class="translation-check">
          <button type="button" class="quiet-button" :disabled="Boolean(testHint) || testingTranslation" aria-describedby="translation-check-hint" @click="checkTranslation">
            {{ testingTranslation ? '正在测试…' : '测试翻译' }}
          </button>
          <p id="translation-check-hint" class="hint">{{ testHint || '使用已保存的配置，仅发送下方示例，不读取网页。' }}</p>
          <p class="translation-sample" lang="en">{{ TEST_TRANSLATION_TEXT }}</p>
          <div role="status">
            <p v-if="testTranslation" class="translation-sample">{{ testTranslation }}</p>
          </div>
          <p v-if="testError" class="hint save-error" role="alert">{{ testError }}</p>
        </div>
      </section>
    </fieldset>

    <footer v-if="baseline" class="footer">
      <div class="footer-inner">
        <div class="status" aria-live="polite">
          <span v-if="saveError" class="save-error" role="alert">{{ saveError }}</span>
          <span v-else-if="saving">正在保存…</span>
          <span v-else-if="dirty" class="dirty">有未保存的更改</span>
          <span v-else-if="saved" class="saved">已保存</span>
          <span v-else-if="needsModelPermission">保存以授权访问翻译服务</span>
          <span v-else>无未保存的更改</span>
        </div>
        <div class="footer-actions">
          <button v-if="dirty" type="button" class="quiet-button discard" :disabled="saving || fetchingModels || changingSelectionScope" @click="load">
            放弃更改
          </button>
          <button type="submit" class="save" :disabled="saving || fetchingModels || changingSelectionScope || (!dirty && !needsModelPermission)">保存更改</button>
        </div>
      </div>
    </footer>
  </form>

</template>

<style scoped>
.settings {
  --content-width: 772px;
  --gutter: 26px;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--uct-bg);
  color: var(--uct-ink);
  font-family: var(--uct-font);
  line-height: 1.5;
}

.translation-check {
  display: grid;
  justify-items: start;
  gap: 6px;
  margin-block-start: 16px;
  padding-block-start: 12px;
}
.translation-sample {
  margin: 0;
  padding-inline-start: 10px;
  border-inline-start: 2px solid var(--uct-accent);
  overflow-wrap: anywhere;
}

.data-consent {
  display: grid;
  gap: 6px;
  margin-block: 14px;
  padding: 12px;
  border-radius: 8px;
  background: var(--uct-bg);
}
.data-consent h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
}
.consent-check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 13px;
}
.consent-check input {
  flex: none;
  margin: 3px 0 0;
  accent-color: var(--uct-accent);
}
.data-consent a {
  justify-self: start;
  color: var(--uct-accent);
  font-size: 13px;
}

.heading,
.body,
.footer-inner {
  width: min(100%, var(--content-width));
  margin-inline: auto;
  box-sizing: border-box;
}

.heading {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 39px var(--gutter) 23px;
}

.brand {
  flex: none;
  border-radius: 12px;
}

.brand-name {
  display: block;
  color: var(--uct-muted);
  font-size: 12px;
  line-height: 1.35;
}

h1 {
  margin: 2px 0 0;
  font-size: 26px;
  font-weight: 700;
  line-height: 1.15;
}

.body {
  min-inline-size: 0;
  flex: 1 0 auto;
  border: 0;
  padding: 0 var(--gutter) 26px;
}

.fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  align-items: start;
  gap: 16px;
}

.card {
  padding: 21px;
  border: 1px solid var(--uct-line);
  border-radius: 16px;
  background: var(--uct-surface);
}

.setup-card {
  padding: 20px 21px 18px;
  border: 1px solid #cbd8ff;
  border-radius: 16px;
  background:
    radial-gradient(circle at 100% 0, #edf2ff 0, #edf2ff 23%, transparent 52%),
    var(--uct-surface);
}

.setup-card-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.eyebrow {
  margin: 0 0 4px;
  color: var(--uct-accent);
  font-size: 11px;
  font-weight: 750;
  letter-spacing: .08em;
  text-transform: uppercase;
}

.setup-card h2 {
  margin: 0;
  font-size: 18px;
}

.setup-summary {
  margin: 4px 0 0;
  color: var(--uct-muted);
  font-size: 12px;
}

.setup-count {
  display: grid;
  min-width: 47px;
  min-height: 34px;
  place-items: center;
  border: 1px solid #b9c9fa;
  border-radius: 999px;
  color: var(--uct-accent);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  background: #fff;
}

.setup-count.complete {
  border-color: #b8ddc9;
  color: #23734b;
  background: #f0faf4;
}

.setup-checks {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
  margin: 18px 0 16px;
  padding: 0;
  list-style: none;
}

.setup-checks li {
  min-width: 0;
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 9px 8px;
  border: 1px solid var(--uct-line);
  border-radius: 10px;
  background: #fff;
}

.setup-checks li.current {
  border-color: #aebff7;
  box-shadow: 0 0 0 2px #edf2ff;
}

.check-mark {
  flex: none;
  display: grid;
  width: 19px;
  height: 19px;
  place-items: center;
  border-radius: 50%;
  background: #edf0f5;
  color: var(--uct-muted);
  font-size: 11px;
  font-weight: 750;
}

.setup-checks li.complete .check-mark {
  background: #e5f5ec;
  color: #23734b;
}

.check-copy {
  min-width: 0;
  display: grid;
  gap: 2px;
}

.check-copy strong,
.check-copy small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.check-copy strong {
  font-size: 12px;
}

.check-copy small {
  color: var(--uct-muted);
  font-size: 11px;
}

.setup-action-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 14px;
}

.setup-action {
  min-height: 38px;
  padding: 7px 14px;
  border: 0;
  border-radius: 9px;
  background: var(--uct-accent);
  color: #fff;
  font: inherit;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}

.setup-action:hover:not(:disabled) {
  background: var(--uct-accent-hover);
}

.setup-action:disabled {
  opacity: .6;
  cursor: default;
}

.setup-action-note {
  color: var(--uct-muted);
  font-size: 12px;
}

.provider-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin: -2px 0 18px;
}

.provider-chip {
  min-width: 0;
  display: grid;
  gap: 2px;
  padding: 9px 10px;
  border: 1px solid var(--uct-line);
  border-radius: 10px;
  background: var(--uct-bg);
  color: var(--uct-ink);
  text-align: left;
  cursor: pointer;
}

.provider-chip:hover {
  border-color: #b5c5f5;
  background: var(--uct-accent-soft);
}

.provider-chip.active {
  border-color: var(--uct-accent);
  box-shadow: 0 0 0 2px #edf2ff;
  background: #fff;
}

.provider-chip strong,
.provider-chip small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.provider-chip strong {
  font-size: 12px;
}

.provider-chip small {
  color: var(--uct-muted);
  font-family: var(--uct-mono);
  font-size: 10px;
}

h2 {
  margin: 0 0 16px;
  font-size: 16px;
  font-weight: 700;
}

.field {
  min-width: 0;
  display: grid;
  gap: 5px;
}

.field + .field {
  margin-top: 14px;
}

.field label {
  font-size: 13px;
  font-weight: 650;
}

.field input,
.field select {
  box-sizing: border-box;
  min-width: 0;
  min-height: 40px;
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--uct-line);
  border-radius: 8px;
  background: var(--uct-surface);
  color: var(--uct-ink);
  font: inherit;
  font-size: 13px;
}

.field select {
  appearance: none;
  cursor: pointer;
  padding-right: 28px;
  background-image:
    linear-gradient(45deg, transparent 40%, currentColor 40% 60%, transparent 60%),
    linear-gradient(-45deg, transparent 40%, currentColor 40% 60%, transparent 60%);
  background-position: right 15px center, right 10px center;
  background-size: 5px 5px;
  background-repeat: no-repeat;
}

@media (forced-colors: active) {
  .field select {
    appearance: auto;
    background-image: none;
  }
}

.field input::placeholder {
  color: var(--uct-muted);
}

.field input:focus,
.field select:focus {
  border-color: var(--uct-accent);
}

.hint {
  margin: 0;
  color: var(--uct-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.endpoint,
.field .endpoint {
  font-family: var(--uct-mono);
  font-size: 12px;
}

.key-field {
  display: flex;
  gap: 6px;
}

.key-field input,
.key-field select {
  flex: 1;
}

.quiet-button:disabled {
  color: var(--uct-muted);
  cursor: default;
}

.quiet-button,
.save {
  min-height: 36px;
  padding: 7px 13px;
  border: 1px solid transparent;
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
  font-weight: 650;
  cursor: pointer;
  white-space: nowrap;
}

.quiet-button {
  border-color: var(--uct-line);
  background: var(--uct-surface);
  color: var(--uct-accent);
}

.quiet-button:hover:not(:disabled) {
  background: var(--uct-accent-soft);
}

.key-button {
  min-height: 40px;
  flex: none;
}

.toggles {
  display: grid;
  margin-top: 14px;
}

.toggles > * {
  border-top: 1px solid var(--uct-line);
}

.selection-scope {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  padding: 10px 0;
}

.selection-scope > div {
  flex: 1 1 240px;
}

.selection-scope h3 {
  margin: 0 0 4px;
  font-size: 13px;
  font-weight: 650;
}

.selection-scope-message {
  flex-basis: 100%;
}

.footer {
  position: sticky;
  bottom: 0;
  z-index: 1;
  margin-top: auto;
  border-top: 1px solid var(--uct-line);
  background: var(--uct-surface);
}

.footer-inner {
  min-height: 68px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px var(--gutter);
}

.status,
.load-state {
  color: var(--uct-muted);
  font-size: 13px;
}

.load-state p {
  margin: 0;
}

.load-state button {
  margin-top: 12px;
}

.dirty {
  color: var(--uct-ink);
}

.saved {
  color: var(--uct-accent);
  font-weight: 650;
}

.save-error {
  color: var(--uct-error);
}

.footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.save {
  flex: none;
  min-width: 96px;
  min-height: 40px;
  background: var(--uct-accent);
  color: #fff;
}

.save:hover:not(:disabled) {
  filter: brightness(.92);
}

.save:disabled {
  background: var(--uct-accent-soft);
  color: var(--uct-muted);
  cursor: default;
}

@media (min-width: 601px) {
  .settings .body {
    flex-grow: 0;
    padding-bottom: 14px;
  }

  .settings .footer {
    margin-top: 0;
    border: 0;
    background: var(--uct-bg);
  }

  .settings .footer-inner {
    width: calc(min(100%, var(--content-width)) - 2 * var(--gutter));
    min-height: 61px;
    padding-inline: 21px;
    border: 1px solid var(--uct-line);
    border-radius: 12px;
    background: var(--uct-surface);
  }
}

@media (max-width: 600px) {
  .settings {
    --gutter: 15px;
  }

  .heading {
    padding-top: 22px;
    padding-bottom: 17px;
  }

  .fields {
    gap: 10px;
    padding-bottom: 14px;
  }

  .card {
    padding: 15px;
    border-radius: 12px;
  }

  .setup-card {
    padding: 16px 15px;
    border-radius: 12px;
  }

  .setup-checks {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    margin-top: 14px;
  }

  .setup-checks li:last-child {
    grid-column: 1 / -1;
  }

  .provider-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  h2 {
    margin-bottom: 13px;
  }

  .footer-inner {
    min-height: 60px;
  }

  .footer-inner {
    align-items: flex-start;
  }

  .footer-actions {
    flex: none;
  }
}
</style>
