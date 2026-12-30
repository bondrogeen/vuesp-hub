import type { IMenuType } from '@/types';

type Translate = (key: string) => string;

export const createDeviceMenu = (t: Translate): IMenuType[] => [
  {
    key: 'devices',
    title: t('common.menuGroups.devices'),
    items: [
      {
        name: t('common.vuespDevices'),
        icon: 'layout-grid',
        path: '/device/list/',
      },
      {
        name: t('objects.title'),
        icon: 'list-check',
        path: '/device/objects/',
      },
      {
        name: t('logical.title'),
        icon: 'bulb',
        path: '/logical/',
      },
    ],
  },
  {
    key: 'services',
    title: t('common.menuGroups.services'),
    items: [
      // Временно скрыты из навигации (страницы доступны по прямому URL):
      // /modbus/ (common.modbus, script), /system/ (system.title, gauge), /cloud/ (common.cloud, settings)
      {
        name: t('common.dashboardPreview'),
        icon: 'dashboard',
        path: '/dashboard-preview/',
      },
      {
        name: t('voice.title'),
        icon: 'speaker',
        path: '/voice/',
      },
    ],
  },
];
