<template>
  <main class="relative flex min-h-screen items-center justify-center px-4 py-10">
    <VCard variant="solid" padding="lg" class="w-full max-w-md">
      <h1 class="mb-2 text-2xl font-semibold text-gray-dark-40 dark:text-white">{{ t('auth.signIn') }}</h1>
      <p class="mb-6 text-sm text-gray-dark-25 dark:text-gray-main">{{ t('auth.subtitle') }}</p>

      <form class="flex flex-col gap-2" autocomplete="off" @submit.prevent="onSubmit">
        <VTextField
          v-model="username"
          v-bind="usernameAttrs"
          :label="t('auth.login')"
          autocomplete="off"
          :readonly="fieldsLocked"
          @focus="unlockFields"
          @click="unlockFields"
        />
        <VTextField
          v-model="password"
          v-bind="passwordAttrs"
          :label="t('auth.password')"
          type="password"
          autocomplete="off"
          :readonly="fieldsLocked"
          @focus="unlockFields"
          @click="unlockFields"
        />

        <VButton color="blue" block type="submit" :disabled="isLoading">
          {{ isLoading ? t('auth.signingIn') : t('auth.signIn') }}
        </VButton>
      </form>

      <p v-if="showDefaultCredentials" class="mt-4 text-xs text-gray-dark-25 dark:text-gray-main">{{ t('auth.defaultCredentials') }}</p>
    </VCard>
  </main>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';

import { withTrailingSlash } from '@/utils/path.ts';
import { VButton, VTextField, VCard } from 'vuesp-components/components';
import { useForm, useToast } from 'vuesp-components/composables';

import { login } from '@/utils/auth.ts';
import { api } from '@/utils/helpers.ts';

const route = useRoute();
const { t } = useI18n();
const toast = useToast();

const usernameRequired = (value: string): true | string => (
  value.trim().length > 0 ? true : t('auth.usernameRequired')
);
const passwordRequired = (value: string): true | string => (
  value.length > 0 ? true : t('auth.passwordRequired')
);

const { values, defineField, handleSubmit } = useForm({
  validationSchema: {
    username: [usernameRequired],
    password: [passwordRequired],
  },
  initialValues: { username: '', password: '' },
});
const [username, usernameAttrs] = defineField<string>('username');
const [password, passwordAttrs] = defineField<string>('password');

const isLoading = ref(false);
const showDefaultCredentials = ref(false);
const fieldsLocked = ref(true);

const unlockFields = (): void => {
  fieldsLocked.value = false;
};

onMounted(async () => {
  try {
    const status = await api.get<{ defaultCredentials: boolean }>('/auth/status');
    showDefaultCredentials.value = Boolean(status.defaultCredentials);
  } catch {
    showDefaultCredentials.value = false;
  }
});

const onSubmit = handleSubmit(async (): Promise<void> => {
  if (isLoading.value) return;
  isLoading.value = true;

  try {
    const session = await login(String(values.username).trim(), String(values.password));
    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/';
    window.location.assign(session.user.mustChangePassword ? '/auth/change-password/' : withTrailingSlash(redirect));
  } catch (error) {
    const message = error instanceof Error ? error.message : t('auth.loginFailed');
    toast.error(message, { duration: 8000 });
  } finally {
    isLoading.value = false;
  }
});
</script>
