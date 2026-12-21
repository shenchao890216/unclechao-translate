import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-vue'],
  filterEntrypoints: ['background', 'content', 'options', 'popup', 'site-access', 'wordbook'],
  manifest: {
    name: 'UncleChao Translate',
    description: '使用自己的模型服务翻译网页和文本，支持双语对照、划词解析、本地收藏和复习。',
    minimum_chrome_version: '111',
    permissions: ['storage', 'scripting', 'activeTab'],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    commands: {
      'toggle-page-translate': {
        suggested_key: { default: 'Alt+T' },
        description: '切换整页翻译',
      },
    },
  },
});
