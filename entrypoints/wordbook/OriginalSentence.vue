<script setup lang="ts">
import type { WordEntry } from '@/utils/wordbook';

defineProps<{ entry: WordEntry }>();
</script>

<template>
  <p v-if="entry.context" class="sentence" dir="auto">{{ entry.context.text.slice(0, entry.context.start) }}<mark>{{ entry.text }}</mark>{{ entry.context.text.slice(entry.context.start + entry.text.length) }}</p>
</template>
