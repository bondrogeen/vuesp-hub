import type { IObjectEntity } from './objects.ts';
import type { IPanel } from './panel.ts';

export type TInformerMode = 'tiles' | 'preview' | 'web';

export interface IInformerDisplayConfig {
  deviceId: string;
  mode: TInformerMode;
  panelId: number | null;
}

export interface IMobilePanelSnapshot {
  panel: IPanel;
  entities: Record<string, IObjectEntity | null>;
}
