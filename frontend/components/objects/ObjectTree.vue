<template>
  <ul>
    <ObjectTreeNode
      v-for="[key, value] in entries"
      :key="key"
      :node-key="key"
      :node-value="value"
      :path-parts="[key]"
      :labels="labels"
      default-expanded
      @delete="emit('delete', $event)"
    />
  </ul>
</template>

<script setup lang="ts">
import { computed } from 'vue';

import { objectEntries } from '@/utils/objectTree.ts';
import ObjectTreeNode from './ObjectTreeNode.vue';
import type { IObjectTreeEmits, IObjectTreeProps } from './ObjectTree.types.ts';

const props = defineProps<IObjectTreeProps>();
const emit = defineEmits<IObjectTreeEmits>();

const entries = computed(() => objectEntries(props.items));
</script>
