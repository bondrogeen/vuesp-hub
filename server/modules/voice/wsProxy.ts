import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer } from 'ws';

import { bearerToken } from '@server/modules/auth/api/middleware.ts';
import type { IAuthService } from '@server/modules/auth/application/authService.ts';
import { readCookie, SESSION_COOKIE } from '@server/shared/security/sessionCookie.ts';

const VOICE_PATH = '/ws/voice';
const DEFAULT_GATEWAY_URL = 'ws://192.168.11.107:8100';
const HANDSHAKE_TIMEOUT_MS = 10_000;
const MAX_PENDING_MESSAGES = 64;
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

interface IPendingFrame {
  data: WebSocket.RawData;
  binary: boolean;
}

export interface IVoiceWebSocketProxy {
  close: () => void;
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

const gatewayUrl = (): string => process.env.VUESP_VOICE_GATEWAY_URL?.trim() || DEFAULT_GATEWAY_URL;

const gatewayToken = (): string | undefined => {
  const token = process.env.VUESP_VOICE_GATEWAY_TOKEN?.trim();
  return token || undefined;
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

/**
 * Proxies browser WebSocket connections from `/ws/voice` to the GigaEdge voice
 * gateway. Frames are forwarded as-is in both directions (text JSON protocol
 * and binary PCM TTS); the hub does not parse the stream.
 */
export const attachVoiceWebSocket = (
  httpServer: HttpServer,
  { auth }: { auth?: IAuthService } = {},
): IVoiceWebSocketProxy => {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  const active = new Set<{ terminate: () => void }>();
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

  wss.on('connection', (client: WebSocket) => {
    const pending: IPendingFrame[] = [];
    let upstream: WebSocket | null = null;
    let cleaned = false;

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

    const cleanup = (): boolean => {
      if (cleaned) return false;
      cleaned = true;
      active.delete(handle);
      pending.length = 0;
      return true;
    };

    const terminateBoth = (): void => {
      if (!cleanup()) return;
      safeTerminate(client);
      safeTerminate(upstream);
    };

    const handle = { terminate: terminateBoth };
    active.add(handle);

    const url = gatewayUrl();
    const token = gatewayToken();
    try {
      upstream = new WebSocket(url, {
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      });
    } catch (error) {
      console.warn(`Voice gateway connection failed: ${error instanceof Error ? error.message : String(error)}`);
      if (cleanup()) safeClose(client, 1011);
      return;
    }

    const gateway = upstream;

    gateway.on('open', () => {
      while (pending.length) {
        const frame = pending.shift();
        if (!frame) break;
        if (gateway.readyState !== WebSocket.OPEN) break;
        if (gateway.bufferedAmount > MAX_BUFFERED_BYTES) {
          terminateBoth();
          return;
        }
        gateway.send(frame.data, { binary: frame.binary });
      }
    });

    gateway.on('message', (data, isBinary) => {
      if (client.readyState !== WebSocket.OPEN) return;
      if (client.bufferedAmount > MAX_BUFFERED_BYTES) {
        terminateBoth();
        return;
      }
      client.send(data, { binary: isBinary });
    });

    gateway.on('close', code => {
      if (!cleanup()) return;
      safeClose(client, code);
    });

    gateway.on('error', error => {
      console.warn(`Voice gateway connection error: ${error.message}`);
      terminateBoth();
    });

    client.on('message', (data, isBinary) => {
      if (gateway.readyState === WebSocket.OPEN) {
        if (gateway.bufferedAmount > MAX_BUFFERED_BYTES) {
          terminateBoth();
          return;
        }
        gateway.send(data, { binary: isBinary });
        return;
      }
      if (gateway.readyState === WebSocket.CONNECTING) {
        if (pending.length >= MAX_PENDING_MESSAGES) {
          terminateBoth();
          return;
        }
        pending.push({ data, binary: isBinary });
      }
    });

    client.on('close', () => {
      if (!cleanup()) return;
      safeClose(gateway);
    });

    client.on('error', () => {
      terminateBoth();
    });
  });

  wss.on('error', error => {
    console.warn(`Voice WebSocket server error: ${error.message}`);
  });

  return {
    close: () => {
      if (closed) return;
      closed = true;
      httpServer.off('upgrade', onUpgrade);
      for (const handle of [...active]) handle.terminate();
      active.clear();
      try {
        wss.close();
      } catch {
        // The WebSocket server was never opened.
      }
    },
  };
};
