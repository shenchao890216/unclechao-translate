<script lang="ts" setup>
import { computed, ref, watch } from 'vue';
import { MAX_CHARS_PER_BATCH } from '@/utils/constants';
import { QUICK_LANGUAGES } from '@/utils/quick-languages';
import type { TranslateBatchResponse } from '@/utils/types';

const props = defineProps<{ targetLang: string; consentId: string }>();
const languages = computed(() => [...new Set([props.targetLang, ...QUICK_LANGUAGES])]);
const language = ref(props.targetLang);
const editor = ref<HTMLTextAreaElement>();
const source = ref('');
const result = ref('');
const error = ref('');
const pending = ref(false);
const copyState = ref<'idle' | 'copied' | 'failed'>('idle');
const tooLong = computed(() => source.value.length > MAX_CHARS_PER_BATCH);
const ready = computed(() => !pending.value && !tooLong.value && Boolean(source.value.trim() && props.consentId));
const shortcut = /Mac/.test(navigator.platform) ? '⌘ Enter' : 'Ctrl Enter';

// 编辑时立即使旧请求失效，即使之后把输入改回原样，也不接收上一次的回复。
let revision = 0;
function resetResult() {
  revision++;
  pending.value = false;
  result.value = '';
  error.value = '';
  copyState.value = 'idle';
}
watch(() => props.targetLang, value => { language.value = value; });
watch([source, language, () => props.consentId], resetResult, { flush: 'sync' });

function clear() {
  source.value = '';
  editor.value?.focus();
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || !(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  if (!event.repeat) void translate();
}

async function translate() {
  if (!ready.value) return;
  resetResult();
  const request = revision;
  pending.value = true;
  try {
    const response = await browser.runtime.sendMessage({
      type: 'QUICK_TRANSLATE',
      text: source.value.trim(),
      targetLang: language.value,
      consentId: props.consentId,
    }) as TranslateBatchResponse;
    if (request !== revision) return;
    if (!response.ok) error.value = response.error.message;
    else if (!response.results[0]?.trim()) error.value = '模型没有返回译文，请重试。';
    else result.value = response.results[0];
  } catch {
    if (request === revision) error.value = '翻译服务未响应，请重试。';
  } finally {
    if (request === revision) pending.value = false;
  }
}

async function copyResult() {
  const request = revision;
  try {
    await navigator.clipboard.writeText(result.value);
    if (request === revision) copyState.value = 'copied';
  } catch {
    if (request === revision) copyState.value = 'failed';
  }
}
</script>

<template>
  <form class="quick" aria-label="文本翻译" @submit.prevent="translate">
    <div class="source">
      <textarea
        ref="editor"
        v-model="source"
        aria-label="原文"
        aria-describedby="source-length"
        :aria-invalid="tooLong"
        dir="auto"
        rows="5"
        placeholder="输入或粘贴要翻译的文字"
        spellcheck="false"
        @keydown.enter="onKeydown"
      ></textarea>
      <div class="row">
        <span id="source-length" :class="{ error: tooLong }">
          {{ source.length }} / {{ MAX_CHARS_PER_BATCH }}{{ tooLong ? '，请缩短原文' : '' }}
        </span>
        <button type="button" :disabled="!source" @click="clear">清空</button>
      </div>
    </div>
    <div class="controls">
      <label for="quick-language">译为</label>
      <select id="quick-language" v-model="language" aria-label="目标语言">
        <option v-for="lang in languages" :key="lang" :value="lang">{{ lang }}</option>
      </select>
      <button class="submit" type="submit" :disabled="!ready" aria-keyshortcuts="Control+Enter Meta+Enter">
        {{ pending ? '翻译中…' : '翻译' }}
        <kbd aria-hidden="true">{{ shortcut }}</kbd>
      </button>
    </div>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <section class="translation" aria-label="译文" :aria-busy="pending">
      <div class="row">
        <span>译文</span>
        <button v-if="result" type="button" aria-live="polite" @click="copyResult">
          {{ copyState === 'copied' ? '已复制' : '复制译文' }}
        </button>
      </div>
      <p v-if="copyState === 'failed'" role="alert" class="error">复制失败，请选中译文手动复制。</p>
      <p role="status" dir="auto" translate="no" :class="{ result }" :tabindex="result ? 0 : undefined">
        {{ result || (pending ? '正在翻译…' : '译文会显示在这里') }}
      </p>
    </section>
  </form>
</template>

<style scoped>
.quick {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  color: var(--uct-muted);
  font-size: 13px;
}
.source, .translation {
  background: var(--uct-surface);
  border: 1px solid var(--uct-line);
  border-radius: 12px;
  padding: 10px 12px;
}
.source:focus-within {
  border-color: var(--uct-brand);
  box-shadow: 0 0 0 2px var(--uct-accent-soft);
}
textarea, .result {
  display: block;
  width: 100%;
  color: var(--uct-ink);
  font: 14px/1.55 var(--uct-font);
  padding: 0;
  overflow-wrap: anywhere;
}
textarea { resize: none; outline: none; border: none; }
textarea::placeholder { color: var(--uct-muted); }
.row, .controls {
  display: flex;
  align-items: center;
  gap: 8px;
}
.row {
  justify-content: space-between;
  min-height: 24px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
button, select {
  color: var(--uct-accent);
  border: 0;
  background: transparent;
  padding: 3px 0;
  cursor: pointer;
  font-weight: 600;
  white-space: nowrap;
}
button:disabled { color: var(--uct-muted); cursor: default; }
.row button:hover:enabled { text-decoration: underline; text-underline-offset: 3px; }
select, .submit { height: 36px; padding: 0 10px; border-radius: 9px; }
select {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--uct-line);
  background: var(--uct-surface);
  color: var(--uct-ink);
}
.submit { color: white; background: var(--uct-accent); }
.submit:hover:enabled { background: var(--uct-accent-hover); }
.submit:disabled { background: var(--uct-line); }
kbd { margin-inline-start: 5px; font: 11px var(--uct-mono); }
.translation { min-height: 106px; }
.translation .row { margin-bottom: 6px; }
p { margin: 0; overflow-wrap: anywhere; }
.result { max-height: 164px; white-space: pre-wrap; overflow: auto; }
.result:focus-visible { outline: 2px solid var(--uct-brand); outline-offset: 3px; }
.error { color: var(--uct-error); }
</style>
