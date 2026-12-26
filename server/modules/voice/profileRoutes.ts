import { Router } from 'express';
import type { Request, Response } from 'express';

import type { IVoiceSettingsFacade } from './settings.ts';
import {
  VoiceProfileError,
  type IVoiceProfilesStore,
} from './profilesStore.ts';
import type { IVoiceSessionRegistry } from './sessionRegistry.ts';

export interface IVoiceProfilesRouterOptions {
  store: IVoiceProfilesStore;
  sessions: IVoiceSessionRegistry;
  settings: IVoiceSettingsFacade;
  onReload?: () => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const handleError = (response: Response, error: unknown): void => {
  if (error instanceof VoiceProfileError) {
    response.status(error.status).json({
      error: error.message,
      ...(error.code ? { code: error.code } : {}),
    });
    return;
  }
  console.error('Voice profiles route failed:', error);
  response.status(500).json({ error: 'Internal server error' });
};

const wrap = (handler: (request: Request, response: Response) => void) =>
  (request: Request, response: Response): void => {
    try {
      handler(request, response);
    } catch (error) {
      handleError(response, error);
    }
  };

export const createVoiceProfilesRouter = ({ store, sessions, settings, onReload }: IVoiceProfilesRouterOptions) => {
  const router = Router();
  const notifyReload = (): void => {
    try {
      onReload?.();
    } catch (error) {
      console.error('Voice profile reload notification failed:', error);
    }
  };

  router.get('/profiles', wrap((_request, response) => {
    response.json({
      profiles: store.listProfiles(),
      endpoints: store.listEndpoints(),
      activeSessions: sessions.list(),
      defaultSettings: settings.getPublic(),
    });
  }));

  router.post('/profiles', wrap((request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body)) {
      response.status(400).json({ error: 'profile must be an object' });
      return;
    }
    const profile = store.createProfile({
      name: body.name as string,
      ...(body.overrides !== undefined ? { overrides: body.overrides } : {}),
    });
    notifyReload();
    response.status(201).json({ profile });
  }));

  router.put('/profiles/:id', wrap((request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body)) {
      response.status(400).json({ error: 'profile must be an object' });
      return;
    }
    const profile = store.updateProfile(String(request.params.id ?? ''), {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.overrides !== undefined ? { overrides: body.overrides } : {}),
    });
    notifyReload();
    response.json({ profile });
  }));

  router.delete('/profiles/:id', wrap((request, response) => {
    store.deleteProfile(String(request.params.id ?? ''));
    notifyReload();
    response.json({ ok: true });
  }));

  router.get('/endpoints', wrap((_request, response) => {
    response.json({
      endpoints: store.listEndpoints(),
      activeSessions: sessions.list(),
    });
  }));

  router.post('/endpoints/assign', wrap((request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body)) {
      response.status(400).json({ error: 'assign body must be an object' });
      return;
    }
    const result = store.assignProfile({
      profileId: body.profileId,
      ...(body.endpointIds !== undefined ? { endpointIds: body.endpointIds } : {}),
      ...(body.deviceKind !== undefined ? { deviceKind: body.deviceKind } : {}),
      ...(body.model !== undefined ? { model: body.model } : {}),
    });
    notifyReload();
    response.json(result);
  }));

  router.put('/endpoints/:id', wrap((request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body)) {
      response.status(400).json({ error: 'endpoint body must be an object' });
      return;
    }
    if (body.profileId === undefined && body.name === undefined) {
      response.status(400).json({ error: 'profileId or name is required' });
      return;
    }
    const endpoint = store.updateEndpoint(String(request.params.id ?? ''), {
      ...(body.profileId !== undefined ? { profileId: body.profileId } : {}),
      ...(body.name !== undefined ? { name: body.name } : {}),
    });
    notifyReload();
    response.json({ endpoint });
  }));

  router.delete('/endpoints/:id', wrap((request, response) => {
    const id = String(request.params.id ?? '');
    if (sessions.hasEndpoint(id)) {
      response.status(409).json({ error: 'endpoint is active', code: 'ENDPOINT_ACTIVE' });
      return;
    }
    store.deleteEndpoint(id);
    notifyReload();
    response.json({ ok: true });
  }));

  return router;
};
