export type TInformerDisplayMode = 'tiles' | 'web' | 'preview';

export interface IInformerDisplayConfig {
  deviceId: string;
  mode: TInformerDisplayMode;
  panelId: number | null;
}

export const INFORMERS_SECTION = 'informerDisplays';

export const isInformerDisplayMode = (value: unknown): value is TInformerDisplayMode =>
  value === 'tiles' || value === 'web' || value === 'preview';
