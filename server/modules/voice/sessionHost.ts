import { randomUUID } from 'node:crypto';

import type { IVoiceSettings } from '@root/shared/voiceSettings.ts';
import type {
  IVoiceHelloMessage,
  IVoiceReadyProfile,
} from '@root/shared/voiceProtocol.ts';
import { voiceEndpointId, type IVoiceActiveSession } from '@root/shared/voiceProfiles.ts';
import type { IVoiceTraceDraft } from '@root/shared/voiceTrace.ts';
import {
  attachVoiceOrchestrator,
  type IVoiceClient,
  type IVoiceOrchestratorSession,
} from './orchestrator.ts';
import { createVoiceProviders, type TVoiceProvidersFactory } from './providers.ts';
import {
  createVoiceProfilesStore,
  type IVoiceProfilesStore,
} from './profilesStore.ts';
import { createVoiceSessionRegistry, type IVoiceSessionRegistry } from './sessionRegistry.ts';
import type { IVoiceSettingsFacade } from './settings.ts';
import type { IMcpDeps } from './mcp.ts';
import type { IVoiceTraceStore } from './trace.ts';

const OPEN = 1;
const CLOSED = 3;

export type TVoiceLogger = (level: 'info' | 'warn' | 'error', message: string) => void;

export interface IVoiceWebSocketVoiceOptions {
  settings: IVoiceSettingsFacade;
  profilesStore?: IVoiceProfilesStore;
  sessions?: IVoiceSessionRegistry;
  deps?: IMcpDeps;
  providers?: TVoiceProvidersFactory;
  logger?: TVoiceLogger;
  trace?: IVoiceTraceStore;
}

export interface IVoiceSessionHost {
  accept(client: IVoiceClient, hello: IVoiceHelloMessage): void;
  reload(): void;
  close(): void;
  profilesStore?: IVoiceProfilesStore;
  sessions: IVoiceSessionRegistry;
}

interface IActiveVoiceEntry {
  sessionId: string;
  client: IVoiceClient;
  hello: IVoiceHelloMessage;
  session: IVoiceOrchestratorSession;
  activeSession: IVoiceActiveSession;
  emitTrace: (draft: IVoiceTraceDraft) => void;
  terminate: () => void;
}

const safeTerminate = (client: IVoiceClient): void => {
  try {
    if (client.terminate) client.terminate();
    else client.close?.();
  } catch {
    // The socket is already closed.
  }
};

const safeClose = (client: IVoiceClient, code?: number): void => {
  const close = client.close;
  if (!close) {
    safeTerminate(client);
    return;
  }
  try {
    if (client.readyState === OPEN) {
      if (code !== undefined && Number.isInteger(code) && code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006) {
        close.call(client, code);
      } else {
        close.call(client);
      }
    } else if (client.readyState !== CLOSED) {
      if (client.terminate) client.terminate();
      else close.call(client);
    }
  } catch {
    safeTerminate(client);
  }
};

const rejectClient = (client: IVoiceClient, code: string, message: string, closeCode = 1008): void => {
  if (client.readyState === OPEN) {
    try {
      client.send(JSON.stringify({ type: 'error', code, message }));
    } catch {
      // The socket may already be closing.
    }
    safeClose(client, closeCode);
    return;
  }
  safeTerminate(client);
};

/**
 * Shared voice protocol v2 session lifecycle: validates dependencies, resolves
 * endpoint profile/settings, registers the endpoint, starts one orchestrator
 * per accepted client and tracks active sessions in the registry.
 */
export const createVoiceSessionHost = (voice?: IVoiceWebSocketVoiceOptions): IVoiceSessionHost => {
  const sessionRegistry = voice?.sessions ?? createVoiceSessionRegistry();
  const profilesStore = voice
    ? voice.profilesStore ?? createVoiceProfilesStore({ defaultSettings: () => voice.settings.get() })
    : undefined;
  const active = new Set<IActiveVoiceEntry>();
  let closed = false;

  const accept = (client: IVoiceClient, hello: IVoiceHelloMessage): void => {
    const sessionId = randomUUID();
    const acceptedAt = Date.now();
    let fallbackEndpointId = `${hello.deviceKind}:${hello.deviceId}`;
    try {
      fallbackEndpointId = voiceEndpointId(hello.deviceKind, hello.deviceId);
    } catch {
      // The hello parser has already validated the fields; keep the fallback.
    }
    const traceBase: {
      sessionId: string;
      endpointId: string;
      endpointName?: string;
      model: string;
    } = {
      sessionId,
      endpointId: fallbackEndpointId,
      ...(hello.name ? { endpointName: hello.name } : {}),
      model: hello.model,
    };
    const emitTrace = (draft: IVoiceTraceDraft): void => {
      const store = voice?.trace;
      if (!store) return;
      try {
        store.push({ ...traceBase, ...draft });
      } catch {
        // Diagnostics must never break session setup.
      }
    };
    const reject = (code: string, message: string, closeCode = 1011): void => {
      emitTrace({
        stage: 'session',
        event: 'error',
        text: message,
        data: { code, message },
      });
      rejectClient(client, code, message, closeCode);
    };

    if (closed || !voice || !profilesStore) {
      reject('not_configured', 'Голосовой оркестратор недоступен', 1011);
      return;
    }
    if (!voice.deps) {
      reject('not_configured', 'Оркестратор голоса недоступен: не подключён каталог устройств', 1011);
      return;
    }
    let defaultSettings: IVoiceSettings;
    try {
      defaultSettings = voice.settings.get();
    } catch (error) {
      voice.logger?.('error', `voice settings read failed: ${error instanceof Error ? error.message : String(error)}`);
      reject('not_configured', 'Не удалось прочитать настройки голосового ассистента', 1011);
      return;
    }
    let endpoint;
    try {
      endpoint = profilesStore.upsertEndpoint(hello);
    } catch (error) {
      voice.logger?.('error', `voice endpoint registration failed: ${error instanceof Error ? error.message : String(error)}`);
      reject('invalid_hello', error instanceof Error ? error.message : 'Не удалось зарегистрировать устройство', 1008);
      return;
    }
    traceBase.endpointId = endpoint.id;
    traceBase.endpointName = endpoint.name;
    let effectiveSettings = profilesStore.resolveSettings(endpoint, defaultSettings);
    if (effectiveSettings.tts.output === 'client' && hello.capabilities.tts.local !== true) {
      voice.logger?.(
        'warn',
        `voice endpoint ${endpoint.id} requested client TTS without local capabilities; falling back to hub`,
      );
      effectiveSettings = {
        ...effectiveSettings,
        tts: { ...effectiveSettings.tts, output: 'hub' },
      };
    }
    const profile = endpoint.profileId ? profilesStore.getProfile(endpoint.profileId) : undefined;
    const profileName = profile?.name ?? 'Default';
    const profileId = profile?.id ?? 'default';
    const ttsOutput = effectiveSettings.tts.output;
    const readyProfile: IVoiceReadyProfile = {
      id: profileId,
      name: profileName,
      ttsOutput,
      tts: {
        provider: effectiveSettings.tts.provider,
        model: effectiveSettings.tts.model,
        voice: effectiveSettings.tts.voice,
        sampleRate: effectiveSettings.tts.sampleRate,
      },
    };
    emitTrace({
      stage: 'session',
      event: 'hello',
      data: {
        endpointId: endpoint.id,
        endpointName: endpoint.name,
        deviceId: endpoint.deviceId,
        deviceKind: hello.deviceKind,
        model: hello.model,
        ...(hello.firmware ? { firmware: hello.firmware } : {}),
        profileId,
        profileName,
        ttsOutput,
        settings: {
          asr: {
            provider: effectiveSettings.asr.provider,
            model: effectiveSettings.asr.model,
            language: effectiveSettings.asr.language,
          },
          tts: {
            provider: effectiveSettings.tts.provider,
            model: effectiveSettings.tts.model,
            voice: effectiveSettings.tts.voice,
            sampleRate: effectiveSettings.tts.sampleRate,
            output: ttsOutput,
          },
          llm: {
            provider: effectiveSettings.llm.provider,
            model: effectiveSettings.llm.model,
            toolsEnabled: effectiveSettings.llm.toolsEnabled,
          },
          vad: {
            silenceMs: effectiveSettings.vad.silenceMs,
            maxUtteranceMs: effectiveSettings.vad.maxUtteranceMs,
            threshold: effectiveSettings.vad.threshold,
          },
        },
      },
    });
    let providers;
    try {
      providers = (voice.providers ?? createVoiceProviders)(effectiveSettings);
    } catch (error) {
      voice.logger?.('error', `voice provider creation failed: ${error instanceof Error ? error.message : String(error)}`);
      reject('not_configured', 'Не удалось подготовить провайдеров голоса', 1011);
      return;
    }
    const connectedAt = new Date().toISOString();
    let session: IVoiceOrchestratorSession;
    try {
      session = attachVoiceOrchestrator(client, {
        settings: effectiveSettings,
        deps: voice.deps,
        providers,
        sessionId,
        endpointId: endpoint.id,
        profile: readyProfile,
        ...(voice.logger ? { logger: voice.logger } : {}),
        trace: emitTrace,
      });
    } catch (error) {
      voice.logger?.('error', `voice orchestrator start failed: ${error instanceof Error ? error.message : String(error)}`);
      reject('turn_error', 'Не удалось запустить оркестратор голоса', 1011);
      return;
    }
    emitTrace({
      stage: 'session',
      event: 'ready',
      durationMs: Date.now() - acceptedAt,
      data: {
        protocol: 2,
        profileId,
        profileName,
        ttsOutput,
      },
    });
    const activeSession: IVoiceActiveSession = {
      sessionId,
      endpointId: endpoint.id,
      deviceId: hello.deviceId,
      deviceKind: hello.deviceKind,
      model: hello.model,
      name: endpoint.name,
      profileId: endpoint.profileId,
      profileName,
      ttsOutput,
      connectedAt,
    };
    let cleaned = false;
    const handle: IActiveVoiceEntry = {
      sessionId,
      client,
      hello,
      session,
      activeSession,
      emitTrace,
      terminate: () => {
        cleanup('server_close');
        safeTerminate(client);
      },
    };
    const cleanup = (reason: string): void => {
      if (cleaned) return;
      cleaned = true;
      session.close();
      active.delete(handle);
      sessionRegistry.remove(sessionId);
      emitTrace({
        stage: 'session',
        event: 'close',
        durationMs: Date.now() - acceptedAt,
        data: { reason },
      });
    };
    active.add(handle);
    sessionRegistry.add(activeSession, handle.terminate);
    client.once('close', () => cleanup('client_close'));
    client.once('error', () => cleanup('client_error'));
  };

  const reload = (): void => {
    if (closed || !voice || !profilesStore) return;
    for (const entry of [...active]) {
      try {
        const defaultSettings = voice.settings.get();
        const endpoint = profilesStore.upsertEndpoint(entry.hello);
        let effectiveSettings = profilesStore.resolveSettings(endpoint, defaultSettings);
        if (effectiveSettings.tts.output === 'client' && entry.hello.capabilities.tts.local !== true) {
          voice.logger?.(
            'warn',
            `voice endpoint ${endpoint.id} requested client TTS without local capabilities; falling back to hub`,
          );
          effectiveSettings = {
            ...effectiveSettings,
            tts: { ...effectiveSettings.tts, output: 'hub' },
          };
        }
        const profile = endpoint.profileId ? profilesStore.getProfile(endpoint.profileId) : undefined;
        const profileName = profile?.name ?? 'Default';
        const profileId = profile?.id ?? 'default';
        const ttsOutput = effectiveSettings.tts.output;
        const readyProfile: IVoiceReadyProfile = {
          id: profileId,
          name: profileName,
          ttsOutput,
          tts: {
            provider: effectiveSettings.tts.provider,
            model: effectiveSettings.tts.model,
            voice: effectiveSettings.tts.voice,
            sampleRate: effectiveSettings.tts.sampleRate,
          },
        };
        const providers = (voice.providers ?? createVoiceProviders)(effectiveSettings);
        entry.session.reload({
          settings: effectiveSettings,
          providers,
          profile: readyProfile,
        });
        const nextActiveSession: IVoiceActiveSession = {
          ...entry.activeSession,
          endpointId: endpoint.id,
          name: endpoint.name,
          profileId: endpoint.profileId,
          profileName,
          ttsOutput,
        };
        entry.activeSession = nextActiveSession;
        sessionRegistry.update(nextActiveSession);
        entry.emitTrace({
          stage: 'session',
          event: 'reload',
          data: {
            profileId,
            profileName,
            ttsOutput,
            settings: {
              asr: {
                provider: effectiveSettings.asr.provider,
                model: effectiveSettings.asr.model,
                language: effectiveSettings.asr.language,
              },
              tts: {
                provider: effectiveSettings.tts.provider,
                model: effectiveSettings.tts.model,
                voice: effectiveSettings.tts.voice,
                sampleRate: effectiveSettings.tts.sampleRate,
                output: ttsOutput,
              },
              llm: {
                provider: effectiveSettings.llm.provider,
                model: effectiveSettings.llm.model,
                toolsEnabled: effectiveSettings.llm.toolsEnabled,
              },
            },
          },
        });
      } catch (error) {
        voice.logger?.(
          'error',
          `voice session reload failed (${entry.sessionId}): ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  };

  return {
    accept,
    reload,
    profilesStore,
    sessions: sessionRegistry,
    close: () => {
      if (closed) return;
      closed = true;
      for (const handle of [...active]) handle.terminate();
      active.clear();
    },
  };
};
