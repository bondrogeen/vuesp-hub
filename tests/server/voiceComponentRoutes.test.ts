import assert from 'node:assert/strict';
import { createServer, type Server as HttpServer } from 'node:http';
import express from 'express';
import { test } from 'node:test';

import { createVoiceComponentRoutes } from '@server/modules/voice/componentRoutes.ts';
import { VoiceModelError } from '@server/modules/voice/modelManager.ts';
import type {
  IPiperPhonemizeManager,
  IPiperPhonemizeStatus,
} from '@server/modules/voice/piperPhonemize.ts';

const baseStatus: IPiperPhonemizeStatus = {
  installed: false,
  supported: true,
  version: '1.6.1',
  platform: 'linux-x64',
  license: 'GPL-3.0-or-later',
};

interface IRoutesEnv {
  url: string;
  close: () => Promise<void>;
}

const startRoutes = async (
  manager: Partial<IPiperPhonemizeManager> & Pick<IPiperPhonemizeManager, 'getStatus' | 'ensureInstalled'>,
): Promise<IRoutesEnv> => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/voice/components', createVoiceComponentRoutes({ piperPhonemize: manager }));
  const server: HttpServer = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return {
    url: `http://127.0.0.1:${address.port}/api/v1/voice/components`,
    close: () => new Promise<void>(resolve => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
};

test('voice component routes expose piper-phonemize status and install', async () => {
  let ensureCalls = 0;
  const installedStatus: IPiperPhonemizeStatus = {
    ...baseStatus,
    installed: true,
    path: '/tmp/components/piper-phonemize/1.6.1/node_modules/piper-phonemize-node',
  };
  let current = baseStatus;
  const manager: IPiperPhonemizeManager = {
    getStatus: () => current,
    ensureInstalled: async () => {
      ensureCalls += 1;
      current = installedStatus;
      return installedStatus;
    },
  };
  const api = await startRoutes(manager);
  try {
    const status = await fetch(`${api.url}/piper-phonemize`);
    assert.equal(status.status, 200);
    assert.equal(status.headers.get('content-type')?.includes('application/json'), true);
    assert.deepEqual(await status.json(), baseStatus);

    const install = await fetch(`${api.url}/piper-phonemize/install`, { method: 'POST' });
    assert.equal(install.status, 200);
    assert.deepEqual(await install.json(), installedStatus);
    assert.equal(ensureCalls, 1);

    const afterInstall = await fetch(`${api.url}/piper-phonemize`);
    assert.equal(afterInstall.status, 200);
    assert.deepEqual(await afterInstall.json(), installedStatus);
  } finally {
    await api.close();
  }
});

test('voice component routes map VoiceModelError status, code and details', async () => {
  const manager: IPiperPhonemizeManager = {
    getStatus: () => baseStatus,
    ensureInstalled: async () => {
      throw new VoiceModelError(
        501,
        'piper-phonemize is not supported on freebsd-x64',
        'UNSUPPORTED_PLATFORM',
        { platform: 'freebsd-x64' },
      );
    },
  };
  const api = await startRoutes(manager);
  try {
    const response = await fetch(`${api.url}/piper-phonemize/install`, { method: 'POST' });
    assert.equal(response.status, 501);
    assert.deepEqual(await response.json(), {
      error: 'piper-phonemize is not supported on freebsd-x64',
      code: 'UNSUPPORTED_PLATFORM',
      platform: 'freebsd-x64',
    });

    manager.ensureInstalled = async () => {
      throw new VoiceModelError(502, 'Integrity check failed for piper-phonemize download', 'INTEGRITY_MISMATCH');
    };
    const integrity = await fetch(`${api.url}/piper-phonemize/install`, { method: 'POST' });
    assert.equal(integrity.status, 502);
    assert.deepEqual(await integrity.json(), {
      error: 'Integrity check failed for piper-phonemize download',
      code: 'INTEGRITY_MISMATCH',
    });
  } finally {
    await api.close();
  }
});

test('voice component routes map unknown failures to 500', async () => {
  const manager: IPiperPhonemizeManager = {
    getStatus: () => baseStatus,
    ensureInstalled: async () => {
      throw new Error('unexpected failure');
    },
  };
  const api = await startRoutes(manager);
  const originalError = console.error;
  console.error = () => undefined;
  try {
    const response = await fetch(`${api.url}/piper-phonemize/install`, { method: 'POST' });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'unexpected failure' });
  } finally {
    console.error = originalError;
    await api.close();
  }
});

test('voice component routes return JSON 500 for a synchronous status error', async () => {
  const manager: IPiperPhonemizeManager = {
    getStatus: () => {
      throw new Error('status failure');
    },
    ensureInstalled: async () => baseStatus,
  };
  const api = await startRoutes(manager);
  const originalError = console.error;
  console.error = () => undefined;
  try {
    const response = await fetch(`${api.url}/piper-phonemize`);
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('content-type')?.includes('application/json'), true);
    assert.deepEqual(await response.json(), { error: 'status failure' });
  } finally {
    console.error = originalError;
    await api.close();
  }
});
