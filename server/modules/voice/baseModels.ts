import type { IVoiceModelCatalogEntry, TVoiceModelKind } from '@root/shared/voiceModels.ts';

import type { IVoiceModelManager } from './modelManager.ts';
import type { IVoiceSettingsFacade } from './settings.ts';

export interface IEnsureBaseVoiceModelsOptions {
  settings: IVoiceSettingsFacade;
  manager: IVoiceModelManager;
}

const pendingBaseModelIds = new Set<string>();

const errorCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
};

const findBaseEntry = (
  entries: IVoiceModelCatalogEntry[],
  kind: TVoiceModelKind,
  modelId: string,
): IVoiceModelCatalogEntry | undefined => entries.find(entry =>
  entry.kind === kind
  && entry.modelId === modelId
  && entry.base === true
  && !entry.license.requiresAcceptance);

/**
 * Starts background installation of the default base models selected by the
 * current local settings. Never waits for downloads and never throws.
 */
export const ensureBaseVoiceModels = async ({
  settings,
  manager,
}: IEnsureBaseVoiceModelsOptions): Promise<string[]> => {
  const current = settings.get();
  const entries = manager.catalog().entries;
  const targets = new Map<string, IVoiceModelCatalogEntry>();
  const select = (kind: TVoiceModelKind, modelId: string): void => {
    if (!modelId) return;
    const entry = findBaseEntry(entries, kind, modelId);
    if (entry) targets.set(entry.id, entry);
  };
  if (current.asr.provider === 'sherpa') select('asr', current.asr.model);
  if (current.tts.provider === 'sherpa') select('tts', current.tts.model);

  const fresh = [...targets.values()].filter(entry => !pendingBaseModelIds.has(entry.id));
  if (!fresh.length) return [];
  for (const entry of fresh) pendingBaseModelIds.add(entry.id);

  const started: string[] = [];
  try {
    const [installed, operations] = await Promise.all([
      manager.listInstalled(),
      Promise.resolve(manager.listOperations()),
    ]);
    const running = new Set(
      operations
        .filter(operation => operation.type === 'install' && operation.status === 'running')
        .map(operation => operation.targetId)
        .filter((targetId): targetId is string => Boolean(targetId)),
    );
    for (const entry of fresh) {
      if (installed.some(item => item.id === entry.id)) continue;
      if (running.has(entry.id)) continue;
      try {
        await manager.installCatalogEntry(entry.id);
        console.log(`[voice] Installing base model ${entry.id} (${entry.modelId ?? entry.id})`);
        started.push(entry.id);
      } catch (error) {
        const code = errorCode(error);
        if (code === 'ALREADY_INSTALLED' || code === 'LICENSE_ACCEPTANCE_REQUIRED') continue;
        console.warn(
          `[voice] Base model ${entry.id} was not started: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  } catch (error) {
    console.warn(
      `[voice] Base model check failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    for (const entry of fresh) pendingBaseModelIds.delete(entry.id);
  }
  return started;
};
