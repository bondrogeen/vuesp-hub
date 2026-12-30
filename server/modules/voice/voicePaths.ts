import os from 'node:os';
import path from 'node:path';

export interface IVoicePathsOptions {
  dataDirectory?: string;
  modelsDir?: string;
  keshaEngine?: string;
  keshaCache?: string;
  stateDir?: string;
}

export interface IVoicePaths {
  modelsDir: string;
  keshaEngine: string;
  keshaCache: string;
  stateDir: string;
  componentsDir: string;
}

const defaultVoiceRoot = (): string => path.join(os.homedir(), '.local', 'share', 'vuesp-voice');

/**
 * Resolves the single set of voice-related directories shared by the model
 * manager, local worker runtime and downloadable components.
 */
export const resolveVoicePaths = ({
  dataDirectory,
  modelsDir,
  keshaEngine,
  keshaCache,
  stateDir,
}: IVoicePathsOptions = {}): IVoicePaths => {
  const root = defaultVoiceRoot();
  const resolvedStateDir = path.resolve(stateDir ?? dataDirectory ?? root);
  return {
    modelsDir: path.resolve(modelsDir ?? process.env.VOICE_MODELS_DIR ?? path.join(root, 'models')),
    keshaEngine: path.resolve(
      keshaEngine ?? process.env.VOICE_KESHA_ENGINE ?? path.join(root, 'kesha', 'kesha-engine'),
    ),
    keshaCache: path.resolve(
      keshaCache ?? process.env.VOICE_KESHA_CACHE_DIR ?? path.join(root, 'kesha-cache'),
    ),
    stateDir: resolvedStateDir,
    componentsDir: path.join(resolvedStateDir, 'components'),
  };
};
