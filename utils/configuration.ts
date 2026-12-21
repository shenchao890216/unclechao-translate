/** Kept structurally typed so this status helper remains usable in tests and pages. */
export interface ConfigurationLlm {
  baseUrl: string;
  apiKey: string;
  model: string;
}

/**
 * 配置页使用的就绪状态。把“能不能开始翻译”拆成可操作的步骤，
 * 让设置页和弹窗可以共用同一套判断，避免各自显示一套互相矛盾的提示。
 */
export type ConfigurationStepId = 'address' | 'apiKey' | 'model' | 'consent' | 'permission';

export interface ConfigurationStep {
  id: ConfigurationStepId;
  label: string;
  complete: boolean;
  hint: string;
}

export interface ConfigurationReadinessInput {
  llm: ConfigurationLlm;
  hasConsent: boolean;
  hasPermission: boolean;
}

export interface ConfigurationReadiness {
  ready: boolean;
  steps: ConfigurationStep[];
  nextStep?: ConfigurationStepId;
}

/** 返回配置流程中每一步的完成情况，并给出第一个可行动的缺口。 */
export function getConfigurationReadiness(input: ConfigurationReadinessInput): ConfigurationReadiness {
  const { llm, hasConsent, hasPermission } = input;
  const address = Boolean(parseModelUrl(llm.baseUrl));
  const keyRequired = requiresApiKey(llm.baseUrl);
  const apiKey = !keyRequired || Boolean(llm.apiKey.trim());
  const model = Boolean(llm.model.trim());
  const steps: ConfigurationStep[] = [
    {
      id: 'address',
      label: '服务地址',
      complete: address,
      hint: address ? '地址格式有效' : '填写 HTTPS 服务地址，或使用本机 Ollama',
    },
    {
      id: 'apiKey',
      label: 'API Key',
      complete: apiKey,
      hint: keyRequired ? (apiKey ? '已填写 API Key' : '填写服务商提供的 API Key') : '本地服务无需 API Key',
    },
    {
      id: 'model',
      label: '模型',
      complete: model,
      hint: model ? `当前模型：${llm.model.trim()}` : '选择或填写模型名称',
    },
    {
      id: 'consent',
      label: '数据授权',
      complete: Boolean(hasConsent && address),
      hint: hasConsent && address ? '已确认数据用途' : '确认翻译文字会发送到所选服务',
    },
    {
      id: 'permission',
      label: '访问权限',
      complete: Boolean(hasPermission && address),
      hint: hasPermission && address ? 'Chrome 已允许访问服务' : '允许扩展访问模型服务',
    },
  ];
  const ready = address && model && apiKey && steps.every((step) => step.complete);
  return {
    ready,
    steps,
    nextStep: steps.find((step) => !step.complete)?.id,
  };
}

function parseModelUrl(input: string): URL | undefined {
  try {
    const url = new URL(input.trim());
    if (url.username || url.password || url.search || url.hash || /[?#]/.test(input)) return;
    if (url.protocol === 'https:' || isLocalOllama(url)) return url;
  } catch {
    return;
  }
  return;
}

function isLocalOllama(url: URL): boolean {
  return url.protocol === 'http:' && url.port === '11434'
    && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

function requiresApiKey(baseUrl: string): boolean {
  return parseModelUrl(baseUrl)?.protocol !== 'http:';
}
