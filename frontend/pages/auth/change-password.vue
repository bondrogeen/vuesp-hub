<template>
  <main class="relative flex min-h-screen items-center justify-center px-4 py-10">
    <VCard variant="solid" padding="lg" class="w-full max-w-md">
      <h1 class="mb-2 text-2xl font-semibold text-gray-dark-40 dark:text-white">{{ t('auth.changePasswordTitle') }}</h1>
      <p class="mb-6 text-sm text-gray-dark-25 dark:text-gray-main">{{ t('auth.changePasswordSubtitle') }}</p>

      <form class="flex flex-col gap-2" autocomplete="off" @submit.prevent="onSubmit">
        <VTextField
          v-model="currentPassword"
          v-bind="currentPasswordAttrs"
          :label="t('auth.currentPassword')"
          type="password"
          autocomplete="off"
          :readonly="fieldsLocked"
          @focus="unlockFields"
          @click="unlockFields"
        />
        <VTextField
          v-model="newPassword"
          v-bind="newPasswordAttrs"
          :label="t('auth.newPassword')"
          type="password"
          autocomplete="new-password"
          :readonly="fieldsLocked"
          @focus="unlockFields"
          @click="unlockFields"
        />
        <VTextField
          v-model="confirmPassword"
          v-bind="confirmPasswordAttrs"
          :label="t('auth.confirmPassword')"
          type="password"
          autocomplete="new-password"
          :readonly="fieldsLocked"
          @focus="unlockFields"
          @click="unlockFields"
        />

        <p class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('auth.passwordRule') }}</p>

        <VButton color="blue" block type="submit" :disabled="isLoading">
          {{ isLoading ? t('auth.savingPassword') : t('auth.savePassword') }}
        </VButton>
      </form>

      <button type="button" class="mt-4 text-xs text-gray-dark-25 hover:text-gray-dark-30 dark:text-gray-main dark:hover:text-white" @click="onLogout">
        {{ t('header.signOut') }}
      </button>
    </VCard>
  </main>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { VButton, VTextField, VCard } from 'vuesp-components/components';
import { useForm, useToast } from 'vuesp-components/composables';

import { api } from '@/utils/helpers.ts';
import { logout, setSession, type IAuthSession } from '@/utils/auth.ts';

const { t } = useI18n();
const toast = useToast();

const currentPasswordRequired = (value: string): true | string => (
  value.length > 0 ? true : t('auth.currentPasswordRequired')
);
const newPasswordValid = (value: string, vals?: Record<string, unknown>): true | string => {
  if (value.length === 0) return t('auth.newPasswordRequired');
  if (value.length < 6) return t('auth.passwordTooShort');
  if (typeof vals?.currentPassword === 'string' && value === vals.currentPassword) {
    return t('auth.newPasswordSameAsCurrent');
  }
  return true;
};
const confirmPasswordValid = (value: string, vals?: Record<string, unknown>): true | string => {
  if (value.length === 0) return t('auth.confirmPasswordRequired');
  return value === vals?.newPassword ? true : t('auth.passwordsDoNotMatch');
};

const { values, defineField, handleSubmit } = useForm({
  validationSchema: {
    currentPassword: [currentPasswordRequired],
    newPassword: [newPasswordValid],
    confirmPassword: [confirmPasswordValid],
  },
  initialValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
});
const [currentPassword, currentPasswordAttrs] = defineField<string>('currentPassword');
const [newPassword, newPasswordAttrs] = defineField<string>('newPassword');
const [confirmPassword, confirmPasswordAttrs] = defineField<string>('confirmPassword');

const isLoading = ref(false);
const fieldsLocked = ref(true);

const unlockFields = (): void => {
  fieldsLocked.value = false;
};

const onLogout = () => void logout();

const onSubmit = handleSubmit(async (): Promise<void> => {
  if (isLoading.value) return;
  isLoading.value = true;

  try {
    const session = await api.post<IAuthSession>('/auth/change-password', {
      body: JSON.stringify({ currentPassword: values.currentPassword, newPassword: values.newPassword }),
    });
    setSession(session);
    window.location.assign('/');
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : t('auth.changePasswordFailed');
    toast.error(message, { duration: 8000 });
  } finally {
    isLoading.value = false;
  }
});
</script>
