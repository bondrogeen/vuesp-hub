export interface IVoiceApiKeyFieldProps {
  modelValue: string;
  label: string;
  placeholder: string;
  hasApiKey: boolean;
  isClearing: boolean;
}

export interface IVoiceApiKeyFieldEmits {
  (e: 'update:modelValue', value: string): void;
  (e: 'request-clear'): void;
}
