<template>
  <div
    class="overflow-hidden rounded-xl border border-slate-900/10 bg-slate-50/80 text-sm dark:border-white/10 dark:bg-slate-900/60"
  >
    <div
      v-if="label || copyable"
      class="flex items-center justify-between gap-3 border-b border-slate-900/10 px-4 py-2 dark:border-white/10"
    >
      <span v-if="label" class="truncate text-xs font-medium text-slate-500 dark:text-slate-300">
        {{ label }}
      </span>

      <div v-if="copyable" class="ms-auto">
        <VButton
          type="icon"
          size="sm"
          variant="ghost"
          :aria-label="copyLabel"
          :title="copyLabel"
          @click="onCopy"
        >
          <VIcon name="copy" class="size-4" :class="copied ? 'hidden text-green-main' : ''" />
          <VIcon name="check" class="size-4" :class="copied ? 'text-green-main' : 'hidden'" />
        </VButton>
      </div>
    </div>

    <pre class="overflow-x-auto px-4 py-4 font-mono text-sm leading-6">
      <code class="block whitespace-pre-wrap break-words text-slate-700 dark:text-blue-100">{{ text }}</code>
    </pre>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { VButton, VIcon } from 'vuesp-components/components';

import type { IVoiceCodeBlockProps } from './VoiceCodeBlock.types.ts';

const { text, label = '', copyable = true } = defineProps<IVoiceCodeBlockProps>();
const { t } = useI18n();

const copied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | undefined;

const copyLabel = computed(() => (copied.value ? t('copied') : t('copy')));

const copyText = async (): Promise<boolean> => {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the legacy path.
    }
  }
  let textarea: HTMLTextAreaElement | null = null;
  try {
    textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea?.remove();
  }
};

const onCopy = async (): Promise<void> => {
  if (!(await copyText())) return;
  copied.value = true;
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    copied.value = false;
    copyTimer = undefined;
  }, 1_500);
};

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer);
});
</script>
