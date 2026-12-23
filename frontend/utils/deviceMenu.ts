import type { IMenuType } from '@/types';

type Translate = (key: string) => string;

export const createDeviceMenu = (t: Translate): IMenuType[] => [
  {
    key: 'overview',
    title: t('common.menuGroups.overview'),
    items: [
      { name: t('common.home'), icon: 'home', path: '/' },
      { name: t('common.dashboard'), icon: 'dashboard', path: '/dashboard/' },
      { name: t('common.dashboardPreview'), icon: 'dashboard', path: '/dashboard-preview/' },
      { name: t('areas.title'), icon: 'home', path: '/areas/' },
      { name: t('panels.title'), icon: 'dashboard', path: '/panels/' },
    ],
  },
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
    ],
  },
  {
    key: 'services',
    title: t('common.menuGroups.services'),
    items: [
      {
        name: t('common.modbus'),
        icon: 'script',
        path: '/modbus/',
      },
      {
        name: t('scripts.title'),
        icon: 'code',
        path: '/scripts/',
      },
      {
        name: t('automations.title'),
        icon: 'clock',
        path: '/automations/',
      },
      {
        name: t('system.title'),
        icon: 'gauge',
        path: '/system/',
      },
      {
        name: t('common.cloud'),
        icon: 'settings',
        path: '/cloud/',
      },
    ],
  },
];
