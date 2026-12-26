import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';

import type {
  TVoiceModelEngine,
  TVoiceModelKind,
} from '@root/shared/voiceModels.ts';
import {
  VoiceModelError,
  type IImportModelInput,
  type IInstallFromUrlInput,
  type IUploadModelMeta,
  type IVoiceModelManager,
} from './modelManager.ts';

export interface IVoiceModelRoutesOptions {
  manager: IVoiceModelManager;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const handleError = (response: Response, error: unknown): void => {
  if (error instanceof VoiceModelError) {
    response.status(error.status).json({
      error: error.message,
      ...(error.code ? { code: error.code } : {}),
      ...(error.details ?? {}),
    });
    return;
  }
  console.error('Voice model route failed:', error);
  response.status(500).json({ error: error instanceof Error ? error.message : 'Internal server error' });
};

const wrap = (
  handler: (request: Request, response: Response) => Promise<void> | void,
) => (request: Request, response: Response, _next: NextFunction): void => {
  Promise.resolve(handler(request, response)).catch(error => handleError(response, error));
};

const readQueryOrHeader = (request: Request, queryKey: string, headerKeys: string[]): string | undefined => {
  const query = request.query[queryKey];
  if (typeof query === 'string' && query.trim()) return query.trim();
  if (Array.isArray(query)) {
    for (const item of query) {
      if (typeof item === 'string' && item.trim()) return item.trim();
    }
  }
  for (const key of headerKeys) {
    const header = request.headers[key];
    const value = Array.isArray(header) ? header[0] : header;
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
};

const parseBooleanValue = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
    if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  }
  return undefined;
};

const parseKind = (value: unknown): TVoiceModelKind | undefined =>
  value === 'asr' || value === 'tts' || value === 'llm' ? value : undefined;

const parseEngine = (value: unknown): TVoiceModelEngine | undefined =>
  value === 'sherpa'
  || value === 'whisper'
  || value === 'piper'
  || value === 'gigaedge'
  || value === 'ollama'
  || value === 'llama.cpp'
  || value === 'openai-compatible'
    ? value
    : undefined;

const filenameFromDisposition = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  const match = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(value);
  return match?.[1]?.trim();
};

export const createVoiceModelRoutes = ({ manager }: IVoiceModelRoutesOptions) => {
  const router = Router();

  router.get('/', wrap(async (_request, response) => {
    const [installed, system] = await Promise.all([manager.listInstalled(), manager.systemInfo()]);
    response.json({
      catalog: manager.catalog(),
      installed,
      system,
      operations: manager.listOperations(),
    });
  }));

  router.get('/catalog', wrap((_request, response) => {
    response.json({ catalog: manager.catalog() });
  }));

  router.post('/catalog/refresh', wrap(async (_request, response) => {
    response.json({ catalog: await manager.refreshCatalog() });
  }));

  router.get('/system', wrap(async (_request, response) => {
    response.json({ system: await manager.systemInfo() });
  }));

  router.post('/install', wrap(async (request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.id !== 'string' || !body.id.trim()) {
      response.status(400).json({ error: 'id is required' });
      return;
    }
    if (body.acceptLicense !== undefined && typeof body.acceptLicense !== 'boolean') {
      response.status(400).json({ error: 'acceptLicense must be a boolean' });
      return;
    }
    const operation = await manager.installCatalogEntry(body.id.trim(), {
      ...(typeof body.acceptLicense === 'boolean' ? { acceptLicense: body.acceptLicense } : {}),
    });
    response.status(202).json({ operation });
  }));

  router.post('/install-url', wrap(async (request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body)) {
      response.status(400).json({ error: 'JSON object is required' });
      return;
    }
    if (typeof body.url !== 'string' || !body.url.trim()) {
      response.status(400).json({ error: 'url is required' });
      return;
    }
    const kind = parseKind(body.kind);
    const engine = parseEngine(body.engine);
    if (!kind) {
      response.status(400).json({ error: 'kind must be asr, tts or llm' });
      return;
    }
    if (!engine) {
      response.status(400).json({ error: 'invalid engine' });
      return;
    }
    if (body.token !== undefined && typeof body.token !== 'string') {
      response.status(400).json({ error: 'token must be a string' });
      return;
    }
    if (body.id !== undefined && typeof body.id !== 'string') {
      response.status(400).json({ error: 'id must be a string' });
      return;
    }
    if (body.name !== undefined && typeof body.name !== 'string') {
      response.status(400).json({ error: 'name must be a string' });
      return;
    }
    if (body.acceptLicense !== undefined && typeof body.acceptLicense !== 'boolean') {
      response.status(400).json({ error: 'acceptLicense must be a boolean' });
      return;
    }
    const input: IInstallFromUrlInput = {
      url: body.url.trim(),
      kind,
      engine,
      ...(typeof body.token === 'string' ? { token: body.token } : {}),
      ...(typeof body.id === 'string' ? { id: body.id } : {}),
      ...(typeof body.name === 'string' ? { name: body.name } : {}),
      ...(typeof body.acceptLicense === 'boolean' ? { acceptLicense: body.acceptLicense } : {}),
    };
    const operation = await manager.installFromUrl(input);
    response.status(202).json({ operation });
  }));

  router.post('/upload', wrap(async (request, response) => {
    request.setTimeout(0);
    const id = readQueryOrHeader(request, 'id', ['x-voice-model-id', 'x-model-id', 'x-voice-id']);
    const name = readQueryOrHeader(request, 'name', ['x-voice-model-name', 'x-model-name', 'x-voice-name']);
    const kindRaw = readQueryOrHeader(request, 'kind', ['x-voice-model-kind', 'x-model-kind', 'x-voice-kind']);
    const engineRaw = readQueryOrHeader(request, 'engine', ['x-voice-model-engine', 'x-model-engine', 'x-voice-engine']);
    const filename = readQueryOrHeader(request, 'filename', ['x-voice-model-filename', 'x-voice-filename', 'x-model-filename'])
      ?? filenameFromDisposition(
        typeof request.headers['content-disposition'] === 'string' ? request.headers['content-disposition'] : undefined,
      );
    const acceptRaw = readQueryOrHeader(request, 'acceptLicense', ['x-voice-accept-license', 'x-accept-license']);
    const kind = parseKind(kindRaw);
    const engine = parseEngine(engineRaw);
    if (!kind) {
      response.status(400).json({ error: 'kind is required (asr, tts or llm)' });
      return;
    }
    if (!engine) {
      response.status(400).json({ error: 'engine is required' });
      return;
    }
    if (!filename) {
      response.status(400).json({ error: 'filename is required' });
      return;
    }
    const contentLength = Number(request.headers['content-length']);
    const meta: IUploadModelMeta = {
      kind,
      engine,
      filename,
      ...(id ? { id } : {}),
      ...(name ? { name } : {}),
      ...(acceptRaw !== undefined ? { acceptLicense: parseBooleanValue(acceptRaw) } : {}),
      ...(Number.isFinite(contentLength) && contentLength > 0 ? { totalBytes: contentLength } : {}),
    };
    const result = await manager.uploadModel(request, meta);
    response.status(201).json(result);
  }));

  router.post('/import', wrap(async (request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body)) {
      response.status(400).json({ error: 'JSON object is required' });
      return;
    }
    if (typeof body.path !== 'string' || !body.path.trim()) {
      response.status(400).json({ error: 'path is required' });
      return;
    }
    const kind = parseKind(body.kind);
    const engine = parseEngine(body.engine);
    if (!kind) {
      response.status(400).json({ error: 'kind must be asr, tts or llm' });
      return;
    }
    if (!engine) {
      response.status(400).json({ error: 'invalid engine' });
      return;
    }
    for (const key of ['id', 'name', 'licenseName'] as const) {
      if (body[key] !== undefined && typeof body[key] !== 'string') {
        response.status(400).json({ error: `${key} must be a string` });
        return;
      }
    }
    if (body.acceptLicense !== undefined && typeof body.acceptLicense !== 'boolean') {
      response.status(400).json({ error: 'acceptLicense must be a boolean' });
      return;
    }
    const input: IImportModelInput = {
      path: body.path.trim(),
      kind,
      engine,
      ...(typeof body.id === 'string' ? { id: body.id } : {}),
      ...(typeof body.name === 'string' ? { name: body.name } : {}),
      ...(typeof body.licenseName === 'string' ? { licenseName: body.licenseName } : {}),
      ...(typeof body.acceptLicense === 'boolean' ? { acceptLicense: body.acceptLicense } : {}),
    };
    const operation = await manager.importModel(input);
    response.status(202).json({ operation });
  }));

  router.post('/ollama/pull', wrap(async (request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.model !== 'string' || !body.model.trim()) {
      response.status(400).json({ error: 'model is required' });
      return;
    }
    const operation = await manager.ollamaPull(body.model.trim());
    response.status(202).json({ operation });
  }));

  router.post('/ollama/delete', wrap(async (request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.name !== 'string' || !body.name.trim()) {
      response.status(400).json({ error: 'name is required' });
      return;
    }
    await manager.deleteOllamaModel(body.name.trim());
    response.json({ ok: true });
  }));

  router.get('/operations/:id', wrap((request, response) => {
    const operation = manager.getOperation(String(request.params.id ?? ''));
    if (!operation) {
      response.status(404).json({ error: 'Operation not found' });
      return;
    }
    response.json(operation);
  }));

  router.delete('/:id', wrap(async (request, response) => {
    const id = String(request.params.id ?? '').trim();
    if (!id) {
      response.status(400).json({ error: 'id is required' });
      return;
    }
    await manager.deleteInstalled(id);
    response.json({ ok: true });
  }));

  return router;
};
