import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';

import { isPhoneSocketPath } from '@root/shared/phone.ts';
import type { IPhoneTransport, PhoneAdapter } from '@server/modules/adapters/application/phoneAdapter.ts';

export interface IPhoneSocketOptions {
  verifyToken: (token: string) => boolean | Promise<boolean>;
}

export interface IPhoneSocketHandle {
  close(): Promise<void>;
}

const readBearer = (request: IncomingMessage): string => {
  const header = request.headers.authorization;
  if (typeof header === 'string' && header.slice(0, 7).toLowerCase() === 'bearer ') {
    return header.slice(7).trim();
  }
  return '';
};

const readQueryToken = (request: IncomingMessage): string => {
  try {
    const url = new URL(request.url ?? '/', 'http://localhost');
    return (url.searchParams.get('token') ?? '').trim();
  } catch {
    return '';
  }
};

const rejectUnauthorized = (socket: Duplex): void => {
  try {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  } catch {
    // The socket may already be destroyed.
  }
  socket.destroy();
};

const wrapTransport = (ws: WebSocket): IPhoneTransport => ({
  sendText(text: string): void {
    if (ws.readyState !== WebSocket.OPEN) throw new Error('Phone socket is not open');
    ws.send(text);
  },
  onMessage(handler: (text: string) => void): () => void {
    const listener = (data: RawData): void => handler(data.toString());
    ws.on('message', listener);
    return () => ws.off('message', listener);
  },
  onClose(handler: () => void): () => void {
    const listener = (): void => handler();
    ws.on('close', listener);
    return () => ws.off('close', listener);
  },
  close(): void {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
  },
});

export const attachPhoneSocket = (
  httpServer: Server,
  adapter: PhoneAdapter,
  { verifyToken }: IPhoneSocketOptions,
): IPhoneSocketHandle => {
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<WebSocket>();
  let isClosed = false;

  const upgradeClient = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (isClosed) {
      socket.destroy();
      return;
    }
    try {
      wss.handleUpgrade(request, socket, head, ws => {
        clients.add(ws);
        ws.on('close', () => clients.delete(ws));
        ws.on('error', () => undefined);
        adapter.attachTransport(wrapTransport(ws), {
          ...(request.socket.remoteAddress ? { remoteAddress: request.socket.remoteAddress } : {}),
        });
      });
    } catch {
      socket.destroy();
    }
  };

  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (isClosed) return;
    let pathname = '';
    try {
      pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    } catch {
      return;
    }
    if (!isPhoneSocketPath(pathname)) return;

    const token = readBearer(request) || readQueryToken(request);
    if (!token) {
      rejectUnauthorized(socket);
      return;
    }

    const onVerified = (allowed: boolean): void => {
      if (!allowed) {
        rejectUnauthorized(socket);
        return;
      }
      upgradeClient(request, socket, head);
    };

    try {
      const verified = verifyToken(token);
      if (verified && typeof (verified as Promise<boolean>).then === 'function') {
        void Promise.resolve(verified).then(onVerified, () => onVerified(false));
      } else {
        onVerified(Boolean(verified));
      }
    } catch {
      onVerified(false);
    }
  };

  httpServer.on('upgrade', onUpgrade);

  const close = async (): Promise<void> => {
    if (isClosed) return;
    isClosed = true;
    httpServer.off('upgrade', onUpgrade);
    for (const client of clients) {
      try {
        client.terminate();
      } catch {
        // Already closed.
      }
    }
    clients.clear();
    await new Promise<void>(resolve => {
      wss.close(() => resolve());
    });
  };

  return { close };
};
