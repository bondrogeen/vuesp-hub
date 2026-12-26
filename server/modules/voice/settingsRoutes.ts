import { Router } from 'express';
import type { Request, Response } from 'express';

import {
  VOICE_PROVIDER_CATALOG,
  normalizeVoiceSettings,
  validateVoiceSettingsInput,
  type IVoiceSettings,
} from '@root/shared/voiceSettings.ts';
import { createVoiceProviders, type IProviderHealth, type IVoiceProviders, type TVoiceProvidersFactory } from './providers.ts';
import type { IVoiceSettingsFacade } from './settings.ts';

export interface IVoiceSettingsRouterOptions {
  settings: IVoiceSettingsFacade;
  providers?: TVoiceProvidersFactory;
  onChange?: () => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const withTestOverrides = (body: unknown, base: IVoiceSettings): IVoiceSettings => {
  if (!isRecord(body)) return base;
  const raw = isRecord(body.settings) ? body.settings : body;
  if (!isRecord(raw)) return base;
  const input: Record<string, unknown> = {};
  for (const key of ['asr', 'tts', 'llm', 'vad', 'historyTurns'] as const) {
    if (raw[key] !== undefined) input[key] = raw[key];
  }
  if (!Object.keys(input).length) return base;
  return normalizeVoiceSettings(input, base);
};

export const testHealth = async (
  factory: TVoiceProvidersFactory,
  settings: ReturnType<IVoiceSettingsFacade['get']>,
  timeoutMs = 6_000,
): Promise<{ asr: IProviderHealth; tts: IProviderHealth; llm: IProviderHealth }> => {
  let providers: IVoiceProviders;
  try {
    providers = factory(settings);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failure = { ok: false, message };
    return { asr: failure, tts: failure, llm: failure };
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const results = await Promise.race([
      providers.health(controller.signal),
      new Promise<{ asr: IProviderHealth; tts: IProviderHealth; llm: IProviderHealth }>(resolve => {
        timer = setTimeout(() => {
          controller.abort(new Error('Health check timed out'));
          const failure = { ok: false, message: 'Health check timed out' };
          resolve({ asr: failure, tts: failure, llm: failure });
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
    return results;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failure = { ok: false, message };
    return { asr: failure, tts: failure, llm: failure };
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export const createVoiceSettingsRouter = ({
  settings,
  providers = createVoiceProviders,
  onChange,
}: IVoiceSettingsRouterOptions) => {
  const router = Router();

  router.get('/', (_request: Request, response: Response) => {
    response.json({
      settings: settings.getPublic(),
      catalog: VOICE_PROVIDER_CATALOG,
    });
  });

  router.put('/', (request: Request, response: Response) => {
    const body: unknown = request.body;
    const raw = isRecord(body) && isRecord(body.settings) ? body.settings : body;
    const validationError = validateVoiceSettingsInput(raw);
    if (validationError) {
      response.status(400).json({ error: validationError });
      return;
    }
    const saved = settings.save(raw);
    try {
      onChange?.();
    } catch (error) {
      console.error('Voice settings change notification failed:', error);
    }
    response.json({ settings: saved });
  });

  router.post('/test', async (request: Request, response: Response) => {
    const base = settings.get();
    const effective = withTestOverrides(request.body, base);
    const results = await testHealth(providers, effective);
    response.json({ results });
  });

  return router;
};
