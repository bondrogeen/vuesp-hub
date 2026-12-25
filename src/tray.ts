import { app, clipboard, Menu, nativeImage, Notification, shell, Tray, type MenuItemConstructorOptions, type NativeImage } from 'electron';
import path from 'node:path';

import { getAutoStart, setAutoStart } from './autostart.ts';
import type { IEngineStatus, IHubEngine, TEngineState } from './engine.ts';

type TTrayIconKind = 'running' | 'stopped' | 'error';

export interface ITrayControllerOptions {
  engine: IHubEngine;
  onQuit: () => void;
}

export interface ITrayController {
  refresh(): void;
  openWebInterface(): void;
  destroy(): void;
}

const trayAssetDirectory = (): string => (app.isPackaged ? path.join(process.resourcesPath, 'tray') : path.join(app.getAppPath(), 'resources', 'tray'));

const iconKindForState = (state: TEngineState): TTrayIconKind => {
  if (state === 'running') return 'running';
  if (state === 'error') return 'error';
  return 'stopped';
};

const shortError = (message: string | null): string => {
  if (!message) return 'неизвестная ошибка';
  const line = message.replace(/\s+/g, ' ').trim() || message;
  return line.length > 80 ? `${line.slice(0, 77)}...` : line;
};

const statusLabel = (status: IEngineStatus): string => {
  switch (status.state) {
    case 'running':
      return `Работает — ${status.url}`;
    case 'starting':
      return 'Запуск…';
    case 'stopping':
      return 'Остановка…';
    case 'stopped':
      return 'Остановлен';
    case 'error':
      return `Ошибка: ${shortError(status.lastError)}`;
  }
};

const tooltipFor = (status: IEngineStatus): string => {
  switch (status.state) {
    case 'running':
      return `Vuesp Hub — работает · ${status.url}`;
    case 'starting':
      return 'Vuesp Hub — запуск…';
    case 'stopping':
      return 'Vuesp Hub — остановка…';
    case 'stopped':
      return 'Vuesp Hub — остановлен';
    case 'error':
      return 'Vuesp Hub — ошибка';
  }
};

const showErrorNotification = (status: IEngineStatus): void => {
  if (!Notification.isSupported()) return;
  try {
    new Notification({
      title: 'Vuesp Hub',
      body: `Ошибка: ${shortError(status.lastError)}`,
    }).show();
  } catch (error) {
    console.error('Failed to show tray error notification:', error);
  }
};

export const createTray = ({ engine, onQuit }: ITrayControllerOptions): ITrayController => {
  const assetDirectory = trayAssetDirectory();

  const iconPathFor = (kind: TTrayIconKind): string => {
    if (process.platform === 'darwin') {
      const file = kind === 'running' ? 'trayTemplate.png' : kind === 'error' ? 'trayErrorTemplate.png' : 'trayStoppedTemplate.png';
      return path.join(assetDirectory, file);
    }
    if (process.platform === 'win32') {
      const file = kind === 'running' ? 'tray.ico' : kind === 'error' ? 'trayError.ico' : 'trayStopped.ico';
      return path.join(assetDirectory, file);
    }
    const file = kind === 'running' ? 'tray.png' : kind === 'error' ? 'trayError.png' : 'trayStopped.png';
    return path.join(assetDirectory, file);
  };

  const loadIcon = (kind: TTrayIconKind): NativeImage => {
    const file = iconPathFor(kind);
    const image = nativeImage.createFromPath(file);
    if (image.isEmpty()) console.error(`Tray icon is missing or unreadable: ${file}`);
    if (process.platform === 'darwin') image.setTemplateImage(true);
    return image;
  };

  const openWebInterface = (): void => {
    const status = engine.getStatus();
    if (status.state !== 'running') return;
    void shell.openExternal(status.url).catch(error => {
      console.error('Failed to open web interface:', error);
    });
  };

  const openDataDirectory = (): void => {
    void shell.openPath(app.getPath('userData')).then(
      error => {
        if (error) console.error('Failed to open data directory:', error);
      },
      error => {
        console.error('Failed to open data directory:', error);
      },
    );
  };

  const buildMenu = (status: IEngineStatus): Menu => {
    const running = status.state === 'running';
    const template: MenuItemConstructorOptions[] = [
      { label: statusLabel(status), enabled: false },
      { label: 'Открыть веб-интерфейс', enabled: running, click: openWebInterface },
      { type: 'separator' },
      { label: 'Запустить', enabled: status.state === 'stopped' || status.state === 'error', click: () => { void engine.start(); } },
      { label: 'Остановить', enabled: running, click: () => { void engine.stop(); } },
      { label: 'Перезапустить', enabled: running || status.state === 'error', click: () => { void engine.restart(); } },
      { type: 'separator' },
      {
        label: 'Копировать адрес',
        enabled: running,
        click: () => {
          const current = engine.getStatus();
          if (current.state === 'running') clipboard.writeText(current.url);
        },
      },
      { label: 'Открыть папку данных', click: openDataDirectory },
      {
        label: 'Автозапуск при входе',
        type: 'checkbox',
        checked: getAutoStart(),
        click: item => {
          try {
            setAutoStart(item.checked);
          } catch (error) {
            console.error('Failed to toggle autostart:', error);
          }
          update(engine.getStatus());
        },
      },
      { type: 'separator' },
      { label: 'Выход', click: onQuit },
    ];
    return Menu.buildFromTemplate(template);
  };

  let tray: Tray | undefined;

  const update = (status: IEngineStatus): void => {
    if (!tray) return;
    tray.setImage(loadIcon(iconKindForState(status.state)));
    tray.setToolTip(tooltipFor(status));
    tray.setContextMenu(buildMenu(status));
  };

  tray = new Tray(loadIcon(iconKindForState(engine.getStatus().state)));
  update(engine.getStatus());

  let previousState = engine.getStatus().state;
  const unsubscribe = engine.subscribe(status => {
    const enteredError = status.state === 'error' && previousState !== 'error';
    previousState = status.state;
    update(status);
    if (enteredError) showErrorNotification(status);
  });

  return {
    refresh: () => update(engine.getStatus()),
    openWebInterface,
    destroy: () => {
      unsubscribe();
      tray?.destroy();
      tray = undefined;
    },
  };
};
