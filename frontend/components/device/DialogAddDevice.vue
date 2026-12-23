<template>
  <div class="pt-4">
    <form class="flex flex-col" action="#" @submit.prevent="">
      <VTextField v-model="name" v-bind="nameAttrs" :label="t('devices.form.name')" />

      <template v-if="!isPhone">
        <VTextField v-model="ip" v-bind="ipAttrs" :label="t('devices.form.ip')" />

        <VTextField :model-value="kindLabel" :label="t('devices.form.kind')" disabled />

        <VTextField v-model="port" v-bind="portAttrs" :label="t('devices.form.port')" />

        <VTextField v-model="username" v-bind="usernameAttrs" :label="t('devices.form.login')" />

        <VTextField v-model="password" v-bind="passwordAttrs" :label="t('devices.form.password')" />
      </template>

      <VTextField v-model="deviceId" :label="t('devices.form.deviceId')" disabled />

      <VButton color="blue" :disabled="!isValid" @click="onAdd">{{ t('devices.form.add') }}</VButton>
    </form>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { VButton, VTextField } from 'vuesp-components/components';
import { useForm } from 'vuesp-components/composables';
import { required } from 'vuesp-components/validate';

import type { TDeviceFormInput } from '@/types';
import type { IDialogAddDeviceEmits, IDialogAddDeviceProps } from './DialogAddDevice.types.ts';

const { device = {} } = defineProps<IDialogAddDeviceProps>();

const emit = defineEmits<IDialogAddDeviceEmits>();
const { t } = useI18n();

const isPhone = computed<boolean>(() => device.protocol === 'phone');

const initialValues: Record<string, unknown> = {
  id: 0,
  name: '',
  username: 'admin',
  password: 'admin',
  ip: '',
  deviceId: 0,
  protocol: isPhone.value ? 'phone' : 'vuesp',
  kind: isPhone.value ? 'phone' : 'esp',
  port: isPhone.value ? 8080 : 80,
};
Object.assign(initialValues, device);

const validationSchema = isPhone.value
  ? { name: [required], ip: [], username: [], password: [], deviceId: [], port: [], kind: [] }
  : { name: [required], ip: [required], username: [], password: [], deviceId: [], port: [required], kind: [] };

const { values, defineField, isValid, validate } = useForm({ validationSchema, initialValues });
const [name, nameAttrs] = defineField<string>('name');
const [ip, ipAttrs] = defineField<string>('ip');
const [kind] = defineField<string>('kind');
const kindLabel = computed<string>(() => {
  if (kind.value === 'android') return t('devices.kindAndroid');
  if (kind.value === 'phone') return t('devices.kindPhone');
  return t('devices.kindEsp');
});
const [port, portAttrs] = defineField<string | number>('port');
const [username, usernameAttrs] = defineField<string>('username');
const [password, passwordAttrs] = defineField<string>('password');
const [deviceId] = defineField<string | number>('deviceId');

validate();

const onAdd = () => {
  if (isPhone.value) {
    emit('add', {
      ...values,
      protocol: 'phone',
      kind: 'phone',
      port: 8080,
      deviceId: String(values.deviceId ?? ''),
    } as unknown as TDeviceFormInput);
    return;
  }
  emit('add', {
    ...values,
    kind: String(values.kind ?? 'esp'),
  } as unknown as TDeviceFormInput);
};
</script>
