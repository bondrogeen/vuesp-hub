export interface IVoiceHintButtonsProps {
  label: string;
  items: string[];
}

export interface IVoiceHintButtonsEmits {
  (e: 'select', value: string): void;
}
