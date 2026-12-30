import type { TVoiceConnectionState } from '@/utils/voiceSettings.ts';
import type { TVoiceSettingsSection } from '@/types/voice.ts';

export interface IVoiceConnectionBarProps {
  section: TVoiceSettingsSection;
  isReady: boolean;
  state: TVoiceConnectionState;
  modelsCount: number;
}

export interface IVoiceConnectionBarEmits {
  (e: 'check'): void;
}
