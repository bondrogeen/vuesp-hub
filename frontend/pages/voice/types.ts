export type TVoiceStatus = 'connecting' | 'loading' | 'ready' | 'listening' | 'thinking' | 'speaking' | 'error';

export type TVoiceMessageRole = 'request' | 'answer' | 'system' | 'error';

export interface IVoiceMessage {
  id: number;
  role: TVoiceMessageRole;
  text: string;
  at: number;
}
