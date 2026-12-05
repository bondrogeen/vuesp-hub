import { Router, raw } from 'express';
import { scanDevices } from './vuespController.ts';
import type { IDiscoveredDevice } from '@root/shared/device.ts';
import type { IDeviceRepository } from '@server/modules/devices/infrastructure/deviceRepository.ts';
import { proxyDeviceHttp } from '@server/modules/devices/application/deviceHttpProxy.ts';
import { sendApiError, sendApiFailure } from '@shared/http/apiResponse.ts';

const parseDeviceRecordId = (value: string): number => {
  if (!/^[1-9]\d*$/.test(value)) throw new TypeError('Device ID must be a positive integer');
  const id = Number(value);
  if (!Number.isSafeInteger(id)) throw new TypeError('Device ID must be a positive integer');
  return id;
};

const sendDeviceFailure = (response: Parameters<typeof sendApiFailure>[0], error: unknown) =>
  sendApiFailure(response, error, 'Device API request', {
    conflictMessage: 'A device at this IP address is already registered',
  });

export const createVuespRouter = (getDeviceModel: () => Promise<IDeviceRepository>) => {
  const router = Router();
  let activeScan: Promise<IDiscoveredDevice[]> | undefined;

  router.get('/scan/', async (_req, res) => {
    try {
      activeScan ??= scanDevices().finally(() => {
        activeScan = undefined;
      });
      res.json(await activeScan);
    } catch (error) {
      console.error('Device scan failed:', error);
      sendApiError(res, 500, 'Device scan failed');
    }
  });

  router.get('/', async (_req, res) => {
    try {
      const model = await getDeviceModel();
      res.json(model.getAll());
    } catch (error) {
      sendDeviceFailure(res, error);
    }
  });

  router.get('/deleted/', async (_req, res) => {
    try {
      const model = await getDeviceModel();
      res.json(model.getAllDeleted());
    } catch (error) {
      return sendDeviceFailure(res, error);
    }
  });

  router.all('/:id/http/*url', raw({ type: 'multipart/form-data', limit: '20mb' }), async (req, res) => {
    try {
      const id = parseDeviceRecordId(req.params.id);
      const model = await getDeviceModel();
      const device = model.getById(id, { includeCredentials: true });
      if (!device) return res.status(404).json({ error: 'Device not found' });

      const host = device.ip.includes(':') ? `[${device.ip}]` : device.ip;
      const path = `/${[req.params.url].flat().join('/')}`;
      const queryParams = new URLSearchParams();
      for (const [name, value] of Object.entries(req.query)) {
        for (const item of Array.isArray(value) ? value : [value]) {
          if (item !== undefined) queryParams.append(name, String(item));
        }
      }
      const query = queryParams.toString();
      const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined;
      const result = await proxyDeviceHttp(
        {
          origin: `http://${host}`,
          username: device.username,
          password: device.password,
        },
        {
          method: req.method,
          path,
          ...(query ? { query } : {}),
          ...(req.body === undefined ? {} : { body: req.body }),
          ...(contentType ? { contentType } : {}),
        },
      );

      res.status(result.status);
      for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
      return res.send(result.body);
    } catch (error) {
      if (error instanceof TypeError) return sendApiError(res, 400, error.message);
      return sendApiError(res, 502, 'Device HTTP request failed');
    }
  });

  router.get('/:id', async (req, res) => {
    try {
      const id = parseDeviceRecordId(req.params.id);
      const model = await getDeviceModel();
      const device = model.getById(id);
      if (device) return res.json(device);
      return res.status(404).json({ error: 'Device not found' });
    } catch (error) {
      return sendDeviceFailure(res, error);
    }
  });

  router.post('/', async (req, res) => {
    try {
      const model = await getDeviceModel();
      const device = model.create(req.body);
      return res.status(201).json(device);
    } catch (error) {
      return sendDeviceFailure(res, error);
    }
  });

  router.put('/:id', async (req, res) => {
    try {
      const id = parseDeviceRecordId(req.params.id);
      const model = await getDeviceModel();
      const device = model.update(id, req.body);
      if (device) return res.json(device);
      return res.status(404).json({ error: 'Device not found' });
    } catch (error) {
      return sendDeviceFailure(res, error);
    }
  });

  router.delete('/:id', async (req, res) => {
    try {
      const id = parseDeviceRecordId(req.params.id);
      const model = await getDeviceModel();
      if (req.query.purge === 'true') {
        const purged = model.purge(id);
        if (purged) return res.json(purged);
        return res.status(404).json({ error: 'Device is not in the trash' });
      }
      const device = model.delete(id);
      if (device) return res.json(device);
      return res.status(404).json({ error: 'Device not found' });
    } catch (error) {
      return sendDeviceFailure(res, error);
    }
  });

  router.post('/:id/restore/', async (req, res) => {
    try {
      const id = parseDeviceRecordId(req.params.id);
      const model = await getDeviceModel();
      const device = model.restore(id);
      if (device) return res.json(device);
      return res.status(404).json({ error: 'Device is not in the trash' });
    } catch (error) {
      return sendDeviceFailure(res, error);
    }
  });

  return router;
};
