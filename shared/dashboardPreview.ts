export const DASHBOARD_PREVIEW_SECTION = 'dashboardPreview';

export const DASHBOARD_PREVIEW_MAX_TILES = 100;

export const WIDGET_TILE_TYPES = ['bms', 'info', 'button', 'switch', 'chart'] as const;

export type TWidgetTileType = (typeof WIDGET_TILE_TYPES)[number];

export interface IWidgetTile {
  id: string;
  type: string;
  x?: number;
  y?: number;
  w: number;
  h: number;
  config?: Record<string, unknown>;
}
