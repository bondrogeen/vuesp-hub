import { app } from 'electron';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const LINUX_AUTOSTART_DIR = path.join(homedir(), '.config', 'autostart');
const LINUX_AUTOSTART_FILE = path.join(LINUX_AUTOSTART_DIR, 'vuesp-hub.desktop');

const quoteDesktopExecArgument = (value: string): string => {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/`/g, '\\`')
    .replace(/\$/g, '\\$')
    .replace(/%/g, '%%');
  return `"${escaped}"`;
};

const linuxExecLine = (): string => {
  const executable = process.platform === 'linux' && process.env.APPIMAGE ? process.env.APPIMAGE : process.execPath;
  const args = app.isPackaged ? [executable] : [executable, app.getAppPath()];
  return args.map(quoteDesktopExecArgument).join(' ');
};

const linuxDesktopEntry = (): string => `[Desktop Entry]
Type=Application
Name=Vuesp Hub
Comment=Vuesp Hub tray application
Exec=${linuxExecLine()}
Terminal=false
StartupNotify=false
X-GNOME-Autostart-enabled=true
`;

const windowsLaunchOptions = (): { path: string; args: string[] } => {
  if (app.isPackaged) {
    const appFolder = path.dirname(process.execPath);
    const executableName = path.basename(process.execPath);
    const stubLauncher = path.resolve(appFolder, '..', executableName);
    if (existsSync(stubLauncher)) return { path: stubLauncher, args: [] };
    return { path: process.execPath, args: [] };
  }
  return { path: process.execPath, args: [app.getAppPath()] };
};

export const getAutoStart = (): boolean => {
  try {
    if (process.platform === 'linux') return existsSync(LINUX_AUTOSTART_FILE);
    if (process.platform === 'darwin') return app.getLoginItemSettings().openAtLogin;
    if (process.platform === 'win32') return app.getLoginItemSettings(windowsLaunchOptions()).openAtLogin;
  } catch (error) {
    console.error('Failed to read autostart state:', error);
  }
  return false;
};

export const setAutoStart = (enabled: boolean): void => {
  if (process.platform === 'linux') {
    if (!enabled) {
      rmSync(LINUX_AUTOSTART_FILE, { force: true });
      return;
    }
    mkdirSync(LINUX_AUTOSTART_DIR, { recursive: true });
    writeFileSync(LINUX_AUTOSTART_FILE, linuxDesktopEntry(), { encoding: 'utf8', mode: 0o644 });
    return;
  }
  if (process.platform === 'darwin') {
    app.setLoginItemSettings({ openAtLogin: enabled });
    return;
  }
  if (process.platform === 'win32') {
    app.setLoginItemSettings({ openAtLogin: enabled, ...windowsLaunchOptions() });
  }
};
