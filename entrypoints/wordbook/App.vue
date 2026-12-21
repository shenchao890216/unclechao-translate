<script lang="ts" setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { loadSettings } from '@/utils/settings';
import { loadWords, updateWord } from '@/utils/wordbook-storage';
import { MEANING_LIMIT, REVIEW_DAYS, WORDS_KEY, wordsToCsv, type WordEntry } from '@/utils/wordbook';
import type { TranslateBatchResponse } from '@/utils/types';
import OriginalSentence from './OriginalSentence.vue';
import './style.css';

const entries = ref<WordEntry[]>([]);
const loading = ref(true);
const error = ref('');
const query = ref('');
const filter = ref<'all' | 'due' | 'missing'>('all');
const limit = ref(50);
const now = ref(Date.now());
const busy = ref('');
const editing = ref<WordEntry>();
const definition = ref('');
const removing = ref('');
const editor = ref<HTMLTextAreaElement[]>([]);
const review = ref<{ ids: string[]; total: number }>();
const revealed = ref(false);
const reviewed = ref(0);
let timer: number;
let revision = 0;

const due = computed(() => entries.value.filter(entry => entry.meaning && entry.due <= now.value));
const missing = computed(() => entries.value.filter(entry => !entry.meaning));
const filters = computed(() => [
  { key: 'all', label: '全部', list: entries.value },
  { key: 'due', label: '待复习', list: due.value },
  { key: 'missing', label: '待补释义', list: missing.value },
] as const);
const filtered = computed(() => {
  const list = filters.value.find(item => item.key === filter.value)!.list;
  const search = query.value.trim().toLowerCase();
  return !search ? list : list.filter(item =>
    [item.text, item.meaning, item.context?.text, item.notes, item.url].some(value => value?.toLowerCase().includes(search)));
});
const active = computed(() => {
  if (!review.value) return;
  const pending = new Map(due.value.map(entry => [entry.id, entry]));
  for (const id of review.value.ids) {
    const entry = pending.get(id);
    if (entry) return entry;
  }
});
const nextDays = computed(() => REVIEW_DAYS[active.value?.stage ?? 0] ?? REVIEW_DAYS.at(-1));
const date = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
function host(url: string) { return new URL(url).host; }

watch([filter, query], () => {
  limit.value = 50;
  removing.value = '';
  editing.value = undefined;
});
watch(() => active.value?.id, () => { revealed.value = false; });

async function refresh() {
  const current = ++revision;
  try {
    const latest = await loadWords();
    if (current === revision) {
      entries.value = latest;
      now.value = Date.now();
    }
  } catch {
    error.value = '生词本读取失败，请刷新重试。';
  } finally {
    loading.value = false;
  }
}
function changed(changes: Record<string, Browser.storage.StorageChange>, area: string) {
  const update = changes[WORDS_KEY];
  if (area !== 'local' || !update) return;
  revision++;
  entries.value = Array.isArray(update.newValue) ? update.newValue : [];
  now.value = Date.now();
}
function reviewKey(event: KeyboardEvent) {
  if (!review.value || busy.value || event.repeat || event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return;
  if (event.key === 'Escape') {
    review.value = undefined;
    return;
  }
  const entry = active.value;
  if (!entry) return;
  if (event.key === ' ' && !(event.target instanceof Element && event.target.closest('button, a'))) {
    event.preventDefault();
    revealed.value = true;
  } else if (revealed.value && (event.key === '1' || event.key === '2')) {
    rate(entry, event.key === '2');
  }
}
onMounted(() => {
  browser.storage.onChanged.addListener(changed);
  window.addEventListener('keydown', reviewKey);
  timer = window.setInterval(() => { now.value = Date.now(); }, 15000);
  void refresh();
});
onUnmounted(() => {
  browser.storage.onChanged.removeListener(changed);
  window.removeEventListener('keydown', reviewKey);
  clearInterval(timer);
});

async function perform(entry: WordEntry, task: () => Promise<void>) {
  if (busy.value) return;
  busy.value = entry.id;
  error.value = '';
  try {
    await task();
    editing.value = undefined;
    removing.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '未能更新生词本，请重试。';
  } finally {
    busy.value = '';
  }
}

async function edit(entry: WordEntry) {
  removing.value = '';
  editing.value = entry;
  definition.value = entry.meaning;
  await nextTick();
  editor.value[0]?.focus();
}
function save(entry: WordEntry, meaning: string, translated = false) {
  return updateWord({ type: 'WORD_EDIT', id: entry.id, previous: entry.meaning, meaning, translated });
}
function saveEdit() {
  const entry = editing.value;
  if (entry) void perform(entry, () => save(entry, definition.value));
}
function translate(entry: WordEntry) {
  void perform(entry, async () => {
    const settings = await loadSettings();
    if (!settings.consent) throw new Error('请先在设置中确认翻译服务的数据授权。');
    const result = await browser.runtime.sendMessage({
      type: 'QUICK_TRANSLATE', text: entry.text, targetLang: settings.targetLang, consentId: settings.consent.id,
    }) as TranslateBatchResponse;
    if (!result.ok) throw new Error(result.error.message);
    const meaning = result.results[0];
    if (!meaning?.trim()) throw new Error('模型未返回释义，请重试。');
    await save(entry, meaning, true);
  });
}

function startReview() {
  error.value = '';
  reviewed.value = 0;
  revealed.value = false;
  review.value = { ids: due.value.map(entry => entry.id), total: due.value.length };
  window.scrollTo(0, 0);
}
function rate(entry: WordEntry, remembered: boolean) {
  if (!revealed.value) return;
  void perform(entry, async () => {
    await updateWord({ type: 'WORD_REVIEW', id: entry.id, due: entry.due, remembered });
    // 本轮只看一次。即使没记住的词十分钟后再次到期，也留到下一轮。
    if (review.value) review.value.ids = review.value.ids.filter(id => id !== entry.id);
    reviewed.value++;
    revealed.value = false;
  });
}
function exportWords() {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([wordsToCsv(entries.value)], { type: 'text/csv;charset=utf-8' }));
  link.href = url;
  link.download = '超叔翻译-生词本.csv';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}
</script>

<template>
  <header class="mast">
    <div class="wrap">
      <span class="brand"><img src="/icon/48.png" width="26" height="26" alt="">超叔翻译</span>
      <span class="local">仅保存在本机</span>
      <button v-if="entries.length" class="link" type="button" @click="exportWords">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>
        导出全部 CSV
      </button>
    </div>
  </header>

  <main class="wrap" translate="no">
    <div v-if="error" class="alert" role="alert">
      {{ error }} <button type="button" @click="error = ''">关闭</button>
    </div>
    <p v-if="loading" role="status">正在读取生词本…</p>
    <section v-else-if="review" class="review" aria-label="复习">
      <div class="between">
        <button type="button" class="link" :disabled="!!busy" @click="review = undefined">← 返回生词本</button>
        <span v-if="active">{{ reviewed + 1 }} / {{ review.total }}</span>
      </div>
      <div class="sheet flash" aria-live="polite">
        <template v-if="active">
          <h1 dir="auto">{{ active.text }}</h1>
          <OriginalSentence :entry="active" />
          <template v-if="revealed">
            <p class="answer" dir="auto">{{ active.meaning }}</p>
            <p v-if="active.notes" class="notes" dir="auto">{{ active.notes }}</p>
            <div class="choices">
              <button type="button" :disabled="!!busy" @click="rate(active, false)">没记住 · 10 分钟后</button>
              <button type="button" class="primary" :disabled="!!busy" @click="rate(active, true)">记住了 · {{ nextDays }} 天后</button>
            </div>
          </template>
          <button v-else type="button" class="primary reveal" :disabled="!!busy" @click="revealed = true">显示释义</button>
        </template>
        <template v-else>
          <h1>本轮复习完成</h1>
          <p>已复习 {{ reviewed }} 条，下次复习时间已更新。</p>
          <button type="button" class="primary reveal" @click="review = undefined">回到生词本</button>
        </template>
      </div>
      <p v-if="active" class="keys">空格显示释义　·　1 没记住　·　2 记住了　·　Esc 返回</p>
    </section>

    <template v-else>
      <div class="between heading">
        <h1>生词本</h1>
        <button v-if="due.length" class="primary" type="button" :disabled="!!busy" @click="startReview">
          开始复习 · {{ due.length }} <span aria-hidden="true">→</span>
        </button>
      </div>

      <div v-if="!entries.length" class="sheet empty">
        <svg class="ribbon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4Q6 3 7 3h10q1 0 1 1v17l-6-4-6 4z"/></svg>
        <h2>从一处划词开始</h2>
        <p>在已启用划词的网页上，选中单词、短语或一句话，点击「收藏」。</p>
        <p>也可以先点「解析」再收藏，释义和写作句式会一起保存。</p>
      </div>
      <template v-else>
        <div class="between tools">
          <nav aria-label="筛选收藏">
            <button v-for="item in filters" :key="item.key" type="button"
              :aria-pressed="filter === item.key" @click="filter = item.key">
              {{ item.label }} <small>{{ item.list.length }}</small>
            </button>
          </nav>
          <label class="search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
            <input v-model="query" type="search" placeholder="搜索原文、释义或来源" aria-label="搜索生词本">
          </label>
        </div>
        <div v-if="!filtered.length" class="sheet empty">
          <p>{{ query.trim() ? '没有匹配的收藏' : filter === 'due' ? '暂时没有到期的复习内容' : '所有收藏都有释义了' }}</p>
          <button class="link" type="button" @click="query = ''; filter = 'all'">查看全部</button>
        </div>
        <div v-else class="sheet">
          <article v-for="entry in filtered.slice(0, limit)" :key="entry.id">
            <div class="term">
              <h2 dir="auto">{{ entry.text }}</h2>
              <div class="meta">
                <a :href="entry.url" target="_blank" rel="noopener noreferrer" :title="entry.url">{{ host(entry.url) }} ↗</a>
                <time :datetime="new Date(entry.added).toISOString()">{{ date.format(entry.added) }}</time>
              </div>
            </div>
            <div class="info">
              <form v-if="editing?.id === entry.id" @submit.prevent="saveEdit">
                <textarea v-model="definition" ref="editor" rows="3" aria-label="释义" placeholder="填写释义"
                  :maxlength="MEANING_LIMIT" @keydown.esc="editing = undefined"></textarea>
                <button type="submit" class="primary" :disabled="!definition.trim() || !!busy">保存</button>
                <button type="button" :disabled="!!busy" @click="editing = undefined">取消</button>
              </form>
              <p v-else-if="entry.meaning" class="meaning" dir="auto">{{ entry.meaning }}</p>
              <button v-else type="button" :disabled="!!busy" class="link" title="仅向已授权的模型发送收藏的原文，不含原句和来源" @click="translate(entry)">
                {{ busy === entry.id ? '翻译中…' : '翻译并补全释义' }}
              </button>
              <OriginalSentence :entry="entry" />
              <details v-if="entry.notes">
                <summary>用法与句式</summary>
                <p class="notes" dir="auto">{{ entry.notes }}</p>
              </details>
              <p v-if="entry.due > now" class="scheduled">下次复习 · {{ new Date(entry.due).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' }) }}</p>
            </div>
            <div class="actions">
              <template v-if="removing === entry.id">
                <button type="button" class="danger" :disabled="!!busy" @click="perform(entry, () => updateWord({ type: 'WORD_REMOVE', id: entry.id }))">确认删除</button>
                <button type="button" :disabled="!!busy" @click="removing = ''">取消</button>
              </template>
              <template v-else-if="editing?.id !== entry.id">
                <button type="button" :disabled="!!busy" @click="edit(entry)">{{ entry.meaning ? '编辑' : '手填' }}</button>
                <button type="button" :disabled="!!busy" @click="removing = entry.id; editing = undefined">删除</button>
              </template>
            </div>
          </article>
        </div>
        <button v-if="filtered.length > limit" type="button" class="more" @click="limit += 50">显示更多</button>
      </template>
    </template>
  </main>
</template>
