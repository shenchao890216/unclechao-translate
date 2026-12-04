import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-vue'],
  filterEntrypoints: ['background', 'content', 'options', 'popup', 'site-access'],
  manifest: {
    name: 'UncleChao Translate',
    description: '用你配置的模型服务翻译选中文字和网页正文，支持整页双语对照。',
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
