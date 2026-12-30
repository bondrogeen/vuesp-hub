import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';

import { VoiceModelError } from './modelManager.ts';
import type { IPiperPhonemizeManager } from './piperPhonemize.ts';

export interface IVoiceComponentRoutesOptions {
  piperPhonemize: IPiperPhonemizeManager;
}

const handleError = (response: Response, error: unknown): void => {
  if (error instanceof VoiceModelError) {
    response.status(error.status).json({
      error: error.message,
      ...(error.code ? { code: error.code } : {}),
      ...(error.details ?? {}),
    });
    return;
  }
  console.error('Voice component route failed:', error);
  response.status(500).json({ error: error instanceof Error ? error.message : 'Internal server error' });
};

const wrap = (
  handler: (request: Request, response: Response) => Promise<void> | void,
) => (request: Request, response: Response, _next: NextFunction): void => {
  Promise.resolve()
    .then(() => handler(request, response))
    .catch(error => handleError(response, error));
};

export const createVoiceComponentRoutes = ({ piperPhonemize }: IVoiceComponentRoutesOptions) => {
  const router = Router();

  router.get('/piper-phonemize', wrap((_request, response) => {
    response.json(piperPhonemize.getStatus());
  }));

  router.post('/piper-phonemize/install', wrap(async (_request, response) => {
    const status = await piperPhonemize.ensureInstalled();
    response.json(status);
  }));

  return router;
};
