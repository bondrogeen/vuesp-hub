<template>
  <div>
    <h1>{{ t('objects.title') }}</h1>

    <VCard variant="glass" padding="none" class="mt-4">
      <ObjectTree :items="treeItems" :labels="labels" @delete="onDelete" />
    </VCard>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { VCard } from 'vuesp-components/components';

import ObjectTree from '@/components/objects/ObjectTree.vue';
import { useWebSocketStore } from '@/stores/WebSocketStore.ts';
import { buildDeviceLabels } from '@/utils/deviceLabels.ts';

const { t } = useI18n();
const webSocketStore = useWebSocketStore();

const treeItems = computed<Record<string, unknown>>(() => ({
  devices: webSocketStore.deviceSnapshots,
}));

const labels = computed<Record<string, string>>(() => buildDeviceLabels(webSocketStore.deviceSnapshots, webSocketStore.list));

const onDelete = (pathParts: string[]): void => {
  webSocketStore.deleteSnapshotPath(pathParts);
};

onMounted(() => {
  webSocketStore.connect();
});
</script>
