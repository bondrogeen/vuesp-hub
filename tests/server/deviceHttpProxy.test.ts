import assert from 'node:assert/strict';
import { test } from 'node:test';

import { proxyDeviceHttp } from '@server/modules/devices/application/deviceHttpProxy.ts';

test('proxies a device request with credentials and forwards selected headers', async () => {
  let captured: { url: string; init: RequestInit } | undefined;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    captured = { url, init };
    return new Response('{"ok":true}', {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'x-internal-header': 'must not be forwarded',
      },
    });
  }) as typeof fetch;

  const result = await proxyDeviceHttp(
    { origin: 'http://192.0.2.40', username: 'admin', password: 'secret' },
    { method: 'DELETE', path: '/fs', query: 'file=%2Ftmp%2Fgpio.bin' },
    fetchImpl,
  );

  assert.equal(captured?.url, 'http://192.0.2.40/fs?file=%2Ftmp%2Fgpio.bin');
  assert.equal(captured?.init.method, 'DELETE');
  assert.equal((captured?.init.headers as Record<string, string>).Authorization, `Basic ${Buffer.from('admin:secret').toString('base64')}`);
  assert.equal(result.status, 200);
  assert.equal(result.headers['content-type'], 'application/json');
  assert.equal(result.headers['x-internal-header'], undefined);
  assert.equal(result.body.toString(), '{"ok":true}');
});

test('forwards a JSON body and content type', async () => {
  let captured: RequestInit | undefined;
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    captured = init;
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  await proxyDeviceHttp(
    { origin: 'http://192.0.2.41', username: '', password: '' },
    { method: 'POST', path: '/settings', body: { wifiSsid: 'home' }, contentType: 'application/json' },
    fetchImpl,
  );

  assert.equal(captured?.body, JSON.stringify({ wifiSsid: 'home' }));
  assert.equal((captured?.headers as Record<string, string>)['Content-Type'], 'application/json');
  assert.equal((captured?.headers as Record<string, string>).Authorization, undefined);
});

test('rejects path traversal and unsupported methods', async () => {
  const fetchImpl = (async () => new Response('')) as typeof fetch;

  await assert.rejects(
    proxyDeviceHttp({ origin: 'http://192.0.2.42' }, { method: 'GET', path: '/../secrets' }, fetchImpl),
    /relative segments/,
  );
  await assert.rejects(
    proxyDeviceHttp({ origin: 'http://192.0.2.42' }, { method: 'TRACE', path: '/fs' }, fetchImpl),
    /Unsupported device HTTP method/,
  );
});
