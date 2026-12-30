import type { TVoiceModelKind } from '@root/shared/voiceModels.ts';

export interface IVoiceModelInstallDialogProps {
  kind: TVoiceModelKind;
}

export interface IVoiceModelInstallDialogEmits {
  (e: 'started'): void;
  (e: 'close'): void;
}
