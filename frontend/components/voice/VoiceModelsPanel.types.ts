import type { IVoiceModelInstalled, TVoiceModelKind } from '@root/shared/voiceModels.ts';

export interface IVoiceModelsPanelProps {
  embedded?: boolean;
  kind?: TVoiceModelKind;
  showUse?: boolean;
}

export interface IVoiceModelsPanelEmits {
  (e: 'use-model', model: IVoiceModelInstalled): void;
}
