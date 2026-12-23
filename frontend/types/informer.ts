import type { IObjectEntity } from './objects.ts';
import type { IPanel } from './panel.ts';

export interface IMobilePanelSnapshot {
  panel: IPanel;
  entities: Record<string, IObjectEntity | null>;
}
