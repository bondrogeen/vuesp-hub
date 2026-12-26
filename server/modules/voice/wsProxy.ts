import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer } from 'ws';

import { bearerToken } from '@server/modules/auth/api/middleware.ts';
import type { IAuthService } from '@server/modules/auth/application/authService.ts';
import { readCookie, SESSION_COOKIE } from '@server/shared/security/sessionCookie.ts';
import { parseVoiceHello } from '@root/shared/voiceProtocol.ts';
import {
  createVoiceSessionHost,
  type IVoiceWebSocketVoiceOptions,
} from './sessionHost.ts';

export type {
  IVoiceWebSocketVoiceOptions,
  TVoiceLogger,
} from './sessionHost.ts';

const VOICE_PATH = '/ws/voice';
const HANDSHAKE_TIMEOUT_MS = 5_000;
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

export interface IVoiceWebSocketProxy {
  reload: () => void;
  close: () => void;
}

export interface IVoiceWebSocketOptions {
  auth?: IAuthService;
  voice?: IVoiceWebSocketVoiceOptions;
  /** Optional override for the hello handshake timeout (tests). */
  handshakeTimeoutMs?: number;
}

const rejectUpgrade = (socket: Duplex, status: number, reason: string): void => {
  if (socket.destroyed) return;
  try {
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    socket.destroy();
  }
};

const isVoicePath = (url: string | undefined): boolean => {
  const pathname = (url ?? '/').split('?')[0] ?? '/';
  return pathname === VOICE_PATH || pathname === `${VOICE_PATH}/`;
};

const voiceToken = (): string | undefined => {
  const token = process.env.VUESP_VOICE_TOKEN?.trim();
  return token || undefined;
};

const tokensEqual = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

const toBuffer = (data: WebSocket.RawData): Buffer => {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data));
  return Buffer.from(data as ArrayBuffer);
};

const safeTerminate = (socket: WebSocket | null | undefined): void => {
  if (!socket) return;
  try {
    socket.terminate();
  } catch {
    // The socket is already closed.
  }
};

const safeClose = (socket: WebSocket | null | undefined, code?: number): void => {
  if (!socket) return;
  try {
    if (socket.readyState === WebSocket.OPEN) {
      if (code !== undefined && Number.isInteger(code) && code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006) {
        socket.close(code);
      } else {
        socket.close();
      }
    } else if (socket.readyState !== WebSocket.CLOSED) {
      socket.terminate();
    }
  } catch {
    safeTerminate(socket);
  }
};

const rejectClient = (client: WebSocket, code: string, message: string, closeCode = 1008): void => {
  if (client.readyState === WebSocket.OPEN) {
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
 * Voice WebSocket endpoint `/ws/voice` (protocol v2). Handles authentication,
 * mandatory `hello` handshake, endpoint registration, profile resolution and
 * starts one hub-side orchestrator session per endpoint.
 */
export const attachVoiceWebSocket = (
  httpServer: HttpServer,
  { auth, voice, handshakeTimeoutMs = HANDSHAKE_TIMEOUT_MS }: IVoiceWebSocketOptions = {},
): IVoiceWebSocketProxy => {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  const sessionHost = voice ? createVoiceSessionHost(voice) : undefined;
  let closed = false;

  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (!isVoicePath(request.url)) return;
    if (closed) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }
    if (auth) {
      const authorization = request.headers.authorization;
      if (authorization !== undefined) {
        const token = bearerToken(authorization);
        const expected = voiceToken();
        const allowsVoiceToken = Boolean(token && expected && tokensEqual(token, expected));
        const user = token && !allowsVoiceToken ? auth.verify(token) : null;
        if (!token || (!allowsVoiceToken && (!user || user.mustChangePassword))) {
          rejectUpgrade(socket, 401, 'Unauthorized');
          return;
        }
      } else {
        const token = readCookie(request.headers.cookie, SESSION_COOKIE);
        const user = auth.verify(token);
        if (!user || user.mustChangePassword) {
          rejectUpgrade(socket, 401, 'Unauthorized');
          return;
        }
      }
    }
    if (socket.destroyed) return;
    wss.handleUpgrade(request, socket, head, client => {
      wss.emit('connection', client, request);
    });
  };

  httpServer.on('upgrade', onUpgrade);

  const startSession = (client: WebSocket): void => {
    if (!voice || !sessionHost) {
      rejectClient(client, 'not_configured', 'Голосовой оркестратор недоступен', 1011);
      return;
    }
    if (!voice.deps) {
      rejectClient(client, 'not_configured', 'Оркестратор голоса недоступен: не подключён каталог устройств', 1011);
      return;
    }
    let handshakeDone = false;
    const timer = setTimeout(() => {
      if (handshakeDone) return;
      handshakeDone = true;
      cleanupEarly();
      rejectClient(client, 'invalid_hello', 'hello handshake timed out', 1008);
    }, handshakeTimeoutMs);
    timer.unref?.();

    const cleanupEarly = (): void => {
      clearTimeout(timer);
      client.off('message', onEarlyMessage);
      client.off('close', onEarlyClose);
      client.off('error', onEarlyClose);
    };

    const failEarly = (message: string): void => {
      if (handshakeDone) return;
      handshakeDone = true;
      cleanupEarly();
      rejectClient(client, 'invalid_hello', message, 1008);
    };

    const onEarlyMessage = (data: WebSocket.RawData, isBinary: boolean): void => {
      if (handshakeDone) return;
      if (isBinary) {
        failEarly('first message must be a text hello');
        return;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(toBuffer(data).toString('utf8'));
      } catch {
        failEarly('hello must be valid JSON');
        return;
      }
      const parsed = parseVoiceHello(raw);
      if (!parsed.ok) {
        failEarly(parsed.error);
        return;
      }
      handshakeDone = true;
      cleanupEarly();
      sessionHost.accept(client, parsed.hello);
    };

    const onEarlyClose = (): void => {
      if (handshakeDone) return;
      handshakeDone = true;
      cleanupEarly();
    };

    client.on('message', onEarlyMessage);
    client.once('close', onEarlyClose);
    client.once('error', onEarlyClose);
  };

  wss.on('connection', (client: WebSocket) => {
    startSession(client);
  });

  wss.on('error', error => {
    console.warn(`Voice WebSocket server error: ${error.message}`);
  });

  return {
    reload: () => {
      sessionHost?.reload();
    },
    close: () => {
      if (closed) return;
      closed = true;
      httpServer.off('upgrade', onUpgrade);
      sessionHost?.close();
      try {
        wss.close();
      } catch {
        // The WebSocket server was never opened.
      }
    },
  };
};
