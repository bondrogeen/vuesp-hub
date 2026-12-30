<template>
  <AppBackdrop variant="hub" />
  <div class="relative z-10">
    <component :is="layout">
      <router-view />
    </component>
  </div>
  <VToastHost>
    <template #action="{ toast }">
      <ModelInstallToastProgress
        v-if="progressStore.items[toast.id]"
        :percent="progressStore.items[toast.id].percent"
        :phase="progressStore.items[toast.id].phase"
      />
    </template>
  </VToastHost>
</template>

<script setup lang="ts">
import { useRoute } from 'vue-router';
import { computed, onBeforeUnmount, onMounted, watch, type Component } from 'vue';
import { useAppStore } from '@/stores/AppStore';
import { useModelProgressStore } from '@/stores/ModelProgressStore';
import { useWebSocketStore } from '@/stores/WebSocketStore';
import { isAuthenticated } from '@/utils/auth.ts';
import { AppBackdrop, VToastHost } from 'vuesp-components/components';

import LayoutEmpty from '@/layouts/LayoutEmpty.vue';
import LayoutMain from '@/layouts/LayoutMain.vue';
import ModelInstallToastProgress from '@/components/system/ModelInstallToastProgress.vue';

const route = useRoute();

const layouts: Record<string, Component> = { LayoutEmpty, LayoutMain };

const layout = computed(() => layouts[String(route.meta.layout)] ?? LayoutEmpty);

const appStore = useAppStore();
const progressStore = useModelProgressStore();
const webSocketStore = useWebSocketStore();

watch(() => webSocketStore.connectionError, message => {
  if (message) appStore.setNotification({ message });
});

onMounted(() => {
  appStore.init();
  if (isAuthenticated()) webSocketStore.connect();
});

onBeforeUnmount(() => webSocketStore.disconnect());
</script>
