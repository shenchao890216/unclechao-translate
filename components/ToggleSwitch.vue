<script lang="ts" setup>
import { useId } from 'vue';

defineProps<{ modelValue: boolean; label: string; description?: string }>();
defineEmits<{ 'update:modelValue': [value: boolean] }>();

const descriptionId = useId();
</script>

<template>
  <label class="toggle-row">
    <span class="toggle-copy">
      <span class="toggle-label">{{ label }}</span>
      <span v-if="description" :id="descriptionId" class="toggle-description">{{ description }}</span>
    </span>
    <input
      class="toggle"
      type="checkbox"
      role="switch"
      :aria-label="label"
      :aria-describedby="description ? descriptionId : undefined"
      :checked="modelValue"
      @change="$emit('update:modelValue', ($event.target as HTMLInputElement).checked)"
    />
  </label>
</template>

<style scoped>
.toggle-row {
  display: flex;
  min-height: 52px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
}

.toggle-copy {
  display: grid;
  gap: 2px;
  padding-block: 7px;
}

.toggle-label {
  font-size: 13px;
  font-weight: 650;
}

.toggle-description {
  color: var(--uct-muted);
  font-size: 12px;
}

.toggle {
  appearance: none;
  box-sizing: border-box;
  width: 37px;
  height: 21px;
  flex: none;
  margin: 0;
  padding: 0;
  border: 1px solid #8996ab;
  border-radius: 12px;
  background: #dce4f2;
  cursor: pointer;
}

.toggle::after {
  content: '';
  display: block;
  width: 15px;
  height: 15px;
  margin: 2px;
  border-radius: 50%;
  background: #fff;
}

.toggle:checked {
  border-color: var(--uct-accent);
  background: var(--uct-accent);
}

.toggle:checked::after {
  transform: translateX(16px);
}

.toggle:disabled {
  opacity: .6;
  cursor: default;
}

@media (prefers-reduced-motion: no-preference) {
  .toggle,
  .toggle::after {
    transition: background-color .15s ease, transform .15s ease;
  }
}
</style>
