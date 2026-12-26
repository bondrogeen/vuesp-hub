export type TUpdateProgressStage =
  | 'confirm'
  | 'preparing'
  | 'installing'
  | 'restarting'
  | 'done'
  | 'error';

export type TUpdateProgressStep = 'preparing' | 'installing' | 'restarting' | 'done';

export interface IUpdateProgressDialogProps {
  stage: TUpdateProgressStage;
  version?: string;
  error?: string;
}

export interface IUpdateProgressDialogEmits {
  confirm: [];
  cancel: [];
  close: [];
  reload: [];
}

export interface IUpdateProgressStepItem {
  key: TUpdateProgressStep;
  label: string;
}
