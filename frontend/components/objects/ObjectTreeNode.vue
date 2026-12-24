<template>
  <li>
    <div
      class="flex h-8 items-center gap-2 border-b border-gray-light-10/60 pe-2 ps-2 text-sm transition-colors last:border-b-0 dark:border-white/5"
      :class="isBranch ? 'cursor-pointer hover:bg-gray-main/10' : 'hover:bg-gray-main/5'"
      @click="onRowClick"
    >
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <template v-if="isBranch">
          <VIcon
            name="chevron-down"
            class="size-3 shrink-0 text-gray-main transition-transform"
            :class="expanded ? '' : '-rotate-90'"
          />
          <VIcon name="folder" class="size-5 shrink-0 text-gray-dark-25 dark:text-gray-light-10" />
        </template>
        <span v-else class="size-5 shrink-0" />

        <span class="truncate text-gray-dark-25 dark:text-gray-light-10">{{ displayLabel }}</span>

        <span v-if="!isBranch" class="truncate font-medium text-gray-dark-40 dark:text-gray-light-10">
          {{ formatLeafValue(nodeValue) }}
        </span>
      </div>

      <div class="flex shrink-0 items-center gap-1">
        <span v-if="copied" class="text-xs text-emerald-600 dark:text-emerald-400">{{ t('objects.copied') }}</span>

        <VButton
          type="icon"
          color="gray"
          variant="ghost"
          size="sm"
          class="opacity-40 transition-opacity hover:opacity-100"
          :title="t('objects.copyPath')"
          :aria-label="t('objects.copyPath')"
          @click.stop="copyPath"
        >
          <VIcon :name="copied ? 'check' : 'copy'" class="size-4" />
        </VButton>

        <VButton
          type="icon"
          color="red"
          variant="ghost"
          size="sm"
          class="opacity-40 transition-opacity hover:opacity-100"
          :title="t('objects.delete')"
          :aria-label="t('objects.delete')"
          @click.stop="onDelete"
        >
          <VIcon name="trash" class="size-4" />
        </VButton>
      </div>
    </div>

    <div v-if="isBranch && expanded" class="ps-5">
      <ul v-if="entries.length" class="border-l border-gray-light-10/60 dark:border-white/5">
        <ObjectTreeNode
          v-for="[key, child] in entries"
          :key="key"
          :node-key="key"
          :node-value="child"
          :path-parts="[...pathParts, key]"
          :labels="labels"
          @delete="emit('delete', $event)"
        />
      </ul>
    </div>
  </li>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { VButton, VIcon } from 'vuesp-components/components';

import { formatLeafValue, formatObjectPath, isObjectBranch, sortedObjectEntries } from '@/utils/objectTree.ts';
import type { IObjectTreeNodeEmits, IObjectTreeNodeProps } from './ObjectTree.types.ts';

const props = defineProps<IObjectTreeNodeProps>();
const emit = defineEmits<IObjectTreeNodeEmits>();
const { t } = useI18n();

const expanded = ref<boolean>(Boolean(props.defaultExpanded));
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

const isBranch = computed<boolean>(() => isObjectBranch(props.nodeValue));
const entries = computed(() => (isObjectBranch(props.nodeValue)
  ? sortedObjectEntries(props.nodeValue, { pathParts: props.pathParts, labels: props.labels })
  : []));
const path = computed<string>(() => formatObjectPath(props.pathParts));
const displayLabel = computed<string>(() => props.labels?.[path.value] ?? props.nodeKey);

const onRowClick = (): void => {
  if (isBranch.value) expanded.value = !expanded.value;
};

const copyPath = async (): Promise<void> => {
  try {
    await navigator.clipboard.writeText(path.value);
    copied.value = true;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copied.value = false;
      copiedTimer = null;
    }, 1500);
  } catch {
    // Clipboard can be unavailable in restricted environments.
  }
};

const onDelete = (): void => emit('delete', [...props.pathParts]);

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer);
});
</script>
