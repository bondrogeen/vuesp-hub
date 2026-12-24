import { Router } from 'express';
import { scanDevices, type TDiscoveredItem } from './vuespController.ts';
import type { IDeviceRepository } from '@server/modules/devices/infrastructure/deviceRepository.ts';
import type { DeviceDiscovery } from '@server/modules/devices/application/deviceDiscovery.ts';
import { sendApiError, sendApiFailure } from '@shared/http/apiResponse.ts';

const parseDeviceRecordId = (value: string): number => {
  if (!/^[1-9]\d*$/.test(value)) throw new TypeError('Device ID must be a positive integer');
  const id = Number(value);
  if (!Number.isSafeInteger(id)) throw new TypeError('Device ID must be a positive integer');
  return id;
};

const sendDeviceFailure = (response: Parameters<typeof sendApiFailure>[0], error: unknown) => {
  if (
    error instanceof Error &&
    'code' in error &&
    error.code === 'SQLITE_CONSTRAINT_UNIQUE' &&
    error.message
  ) {
    return sendApiError(response, 409, error.message);
  }
  return sendApiFailure(response, error, 'Device API request', {
    conflictMessage: 'A device with this ID is already registered',
  });
};

export const createVuespRouter = (
  getDeviceModel: () => Promise<IDeviceRepository>,
  discovery?: Pick<DeviceDiscovery, 'scan'>,
) => {
  const router = Router();
  let activeScan: Promise<TDiscoveredItem[]> | undefined;

  router.get('/scan/', async (_req, res) => {
    try {
      activeScan ??= (discovery ? discovery.scan() : scanDevices()).finally(() => {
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
