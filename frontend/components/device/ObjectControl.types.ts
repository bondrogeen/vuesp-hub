import type { IObjectEntity } from '@/types';

export interface IObjectControlProps {
  deviceId: string;
  entity: IObjectEntity;
  compact?: boolean;
  submit?: (value: unknown) => Promise<void>;
}
