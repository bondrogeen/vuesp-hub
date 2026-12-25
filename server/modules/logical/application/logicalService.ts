import { randomUUID } from 'node:crypto';

import type { ActionService, IActionResult } from '@core/application/actionService.ts';
import type { ObjectRegistry } from '@core/application/objectRegistry.ts';
import { LogicalNotFoundError, LogicalValidationError } from '@server/modules/logical/domain/logicalErrors.ts';
import {
  normalizeLogicalValue,
  parseLogicalDeviceInput,
} from '@server/modules/logical/domain/logicalValidation.ts';
import type {
  ILogicalActionError,
  ILogicalActionRequest,
  ILogicalActionResult,
  ILogicalBinding,
  ILogicalBindingResult,
  ILogicalCapabilityState,
  ILogicalDevice,
  ILogicalDeviceView,
  ILogicalRawDevice,
  ILogicalRawEntity,
  ILogicalRawTarget,
  ILogicalSyncResult,
  TLogicalActionResultStatus,
  TLogicalStateStatus,
} from '@server/modules/logical/domain/types.ts';
import type { IStoreEntity, IStoreModel, TStoreModelFactory } from '@shared/stores/types.ts';
import { errorMessage } from '@root/shared/errors.ts';

const LOGICAL_STORE = 'logicalDevices';
const OUTPUT_ENTITY_KEY = /^device\.output\.(\d+)$/;
const ACTION_TIMEOUT_MS = 5_000;

export interface ILogicalServiceOptions {
  objects: ObjectRegistry;
  actions: ActionService;
  storeModel: TStoreModelFactory;
}

interface IStoredLogicalDevice {
  recordId: number;
  device: ILogicalDevice;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const has = (value: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const slug = (value: string): string => {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return normalized || 'device';
};

const targetKey = (deviceId: string, entityKey: string): string => `${deviceId}\u0000${entityKey}`;

const toRecord = (device: ILogicalDevice): Record<string, unknown> => ({
  logicalId: device.logicalId,
  name: device.name,
  ...(device.area === undefined ? {} : { area: device.area }),
  aliases: device.aliases,
  ...(device.icon === undefined ? {} : { icon: device.icon }),
  ...(device.parentDeviceId === undefined ? {} : { parentDeviceId: device.parentDeviceId }),
  capabilities: device.capabilities,
  bindings: device.bindings,
  expose: device.expose,
  source: device.source ?? 'manual',
});

const failureResult = (
  request: ILogicalActionRequest,
  value: unknown,
  code: string,
  message: string,
  at: number,
): ILogicalActionResult => ({
  logicalId: request.logicalId,
  capability: request.capability,
  value,
  status: 'failed',
  pending: false,
  results: [],
  error: { code, message, at },
  at,
});

export class LogicalService {
  private readonly objects: ObjectRegistry;
  private readonly actions: ActionService;
  private readonly store: IStoreModel;

  constructor({ objects, actions, storeModel }: ILogicalServiceOptions) {
    this.objects = objects;
    this.actions = actions;
    this.store = storeModel(LOGICAL_STORE);
  }

  async list(): Promise<ILogicalDeviceView[]> {
    const stored = await this.loadStored();
    return stored.map(item => this.toView(item.device));
  }

  async get(logicalId: string): Promise<ILogicalDeviceView | null> {
    const stored = await this.loadStored();
    const found = stored.find(item => item.device.logicalId === logicalId);
    return found ? this.toView(found.device) : null;
  }

  async create(input: unknown): Promise<ILogicalDeviceView> {
    const device = parseLogicalDeviceInput(input, { hasEntity: this.hasRawTarget });
    const stored = await this.loadStored();
    if (stored.some(item => item.device.logicalId === device.logicalId)) {
      throw new LogicalValidationError(`Logical device already exists: ${device.logicalId}`);
    }
    await this.store.create(toRecord(device));
    return this.toView(device);
  }

  async update(logicalId: string, patch: unknown): Promise<ILogicalDeviceView | null> {
    if (!isRecord(patch)) throw new LogicalValidationError('Logical device patch must be an object');
    const stored = await this.loadStored();
    const found = stored.find(item => item.device.logicalId === logicalId);
    if (!found) return null;
    if (has(patch, 'logicalId')) {
      if (typeof patch.logicalId !== 'string' || patch.logicalId.trim() !== logicalId) {
        throw new LogicalValidationError('logicalId cannot be changed');
      }
    }
    const existing = found.device;
    let expose: unknown = existing.expose;
    if (has(patch, 'expose')) {
      if (!isRecord(patch.expose)) throw new LogicalValidationError('expose must be an object');
      expose = { ...existing.expose, ...patch.expose };
    }
    const merged = {
      logicalId: existing.logicalId,
      name: has(patch, 'name') ? patch.name : existing.name,
      ...(has(patch, 'area') || existing.area !== undefined
        ? { area: has(patch, 'area') ? patch.area : existing.area }
        : {}),
      aliases: has(patch, 'aliases') ? patch.aliases : existing.aliases,
      ...(has(patch, 'icon') || existing.icon !== undefined
        ? { icon: has(patch, 'icon') ? patch.icon : existing.icon }
        : {}),
      ...(has(patch, 'parentDeviceId') || existing.parentDeviceId !== undefined
        ? { parentDeviceId: has(patch, 'parentDeviceId') ? patch.parentDeviceId : existing.parentDeviceId }
        : {}),
      capabilities: has(patch, 'capabilities') ? patch.capabilities : existing.capabilities,
      bindings: has(patch, 'bindings') ? patch.bindings : existing.bindings,
      expose,
      source: has(patch, 'source') ? patch.source : existing.source,
    };
    const device = parseLogicalDeviceInput(merged, { hasEntity: this.hasRawTarget });
    const updated = await this.store.update(found.recordId, toRecord(device));
    if (!updated) return null;
    return this.toView(device);
  }

  async remove(logicalId: string): Promise<boolean> {
    const stored = await this.loadStored();
    const found = stored.find(item => item.device.logicalId === logicalId);
    if (!found) return false;
    await this.store.delete(found.recordId);
    return true;
  }

  async execute(request: ILogicalActionRequest): Promise<ILogicalActionResult> {
    const at = Date.now();
    if (typeof request.logicalId !== 'string' || !request.logicalId.trim()) {
      throw new LogicalValidationError('logicalId is required');
    }
    if (typeof request.capability !== 'string' || !request.capability.trim()) {
      throw new LogicalValidationError('capability is required');
    }
    const stored = await this.loadStored();
    const found = stored.find(item => item.device.logicalId === request.logicalId);
    if (!found) throw new LogicalNotFoundError(`Logical device not found: ${request.logicalId}`);
    const device = found.device;
    const capability = device.capabilities.find(item => item.key === request.capability);
    if (!capability) {
      throw new LogicalValidationError(`Capability not found: ${request.capability}`);
    }

    const normalized = normalizeLogicalValue(capability, request.value);
    if (!normalized.ok) {
      return failureResult(request, request.value, normalized.code, normalized.message, at);
    }

    const bindings = device.bindings.filter(binding =>
      binding.capabilityKey === capability.key
      && (binding.direction === 'write' || binding.direction === 'both'),
    );
    if (!bindings.length) {
      return failureResult(request, normalized.value, 'no_binding', `Capability ${capability.key} has no write binding`, at);
    }

    const baseRequestId = typeof request.requestId === 'string' && request.requestId.trim()
      ? request.requestId.trim()
      : randomUUID();
    const source = request.source ?? 'ui';
    const results: ILogicalBindingResult[] = [];
    const actionResults: IActionResult[] = [];
    const errors: ILogicalActionError[] = [];
    let pending = false;

    for (const binding of bindings) {
      const bindingRequestId = `${baseRequestId}:${binding.id}`;
      const value = this.transformValue(binding, normalized.value);
      try {
        const result = await this.actions.execute({
          requestId: bindingRequestId,
          deviceId: binding.deviceId,
          entityKey: binding.entityKey,
          action: 'set',
          value,
          source,
          timeoutMs: ACTION_TIMEOUT_MS,
        });
        actionResults.push(result);
        pending = pending || result.pending;
        if (result.error) errors.push(result.error);
        results.push({
          bindingId: binding.id,
          deviceId: binding.deviceId,
          entityKey: binding.entityKey,
          status: result.status,
          requestId: result.requestId,
          ...(result.error ? { error: result.error.message || result.error.code } : {}),
        });
      } catch (error) {
        const message = errorMessage(error);
        const actionError: ILogicalActionError = { code: 'failed', message, at: Date.now() };
        errors.push(actionError);
        const result: IActionResult = {
          requestId: bindingRequestId,
          status: 'failed',
          pending: false,
          commands: [],
          error: actionError,
          at: actionError.at,
        };
        actionResults.push(result);
        results.push({
          bindingId: binding.id,
          deviceId: binding.deviceId,
          entityKey: binding.entityKey,
          status: 'failed',
          requestId: bindingRequestId,
          error: message,
        });
      }
    }

    const status = aggregateStatus(actionResults);
    const error = status === 'confirmed' || status === 'accepted'
      ? undefined
      : aggregateError(status, errors, results);
    return {
      logicalId: device.logicalId,
      capability: capability.key,
      value: normalized.value,
      status,
      pending,
      results,
      ...(error ? { error } : {}),
      at: Date.now(),
    };
  }

  listRaw(): ILogicalRawDevice[] {
    return this.objects.snapshotView().devices.map(device => ({
      deviceId: device.deviceId,
      name: device.name,
      ip: device.ip,
      online: device.online,
      ...(device.source === undefined ? {} : { source: device.source }),
      entities: device.entities.map(entity => this.rawEntityView(entity)),
    }));
  }

  async syncVuesp(): Promise<ILogicalSyncResult> {
    const stored = await this.loadStored();
    const existingIds = new Set(stored.map(item => item.device.logicalId));
    const consumed = new Set<string>();
    for (const item of stored) {
      for (const binding of item.device.bindings) {
        consumed.add(targetKey(binding.deviceId, binding.entityKey));
      }
    }

    let created = 0;
    for (const rawDevice of this.objects.snapshotView().devices) {
      if (!rawDevice.online) continue;
      const matching = rawDevice.entities.filter(entity =>
        OUTPUT_ENTITY_KEY.test(entity.key) && isWritableEntity(entity),
      );
      const qualifies = rawDevice.source === 'vuesp' || matching.length > 0;
      if (!qualifies) continue;
      for (const entity of matching) {
        const match = OUTPUT_ENTITY_KEY.exec(entity.key);
        if (!match) continue;
        const rawKey = targetKey(rawDevice.deviceId, entity.key);
        if (consumed.has(rawKey)) continue;
        const relayNumber = match[1] ?? '0';
        const baseId = `vuesp-${slug(rawDevice.deviceId)}-relay-${relayNumber}`;
        let logicalId = baseId;
        let suffix = 2;
        while (existingIds.has(logicalId)) {
          logicalId = `${baseId}-${suffix}`;
          suffix += 1;
        }
        const device = parseLogicalDeviceInput({
          logicalId,
          name: `Реле ${relayNumber}`,
          aliases: [],
          icon: 'socket',
          parentDeviceId: rawDevice.deviceId,
          capabilities: [{
            key: 'power',
            name: 'Питание',
            type: 'on_off',
            access: 'rw',
          }],
          bindings: [{
            id: randomUUID(),
            capabilityKey: 'power',
            direction: 'both',
            provider: 'vuesp',
            deviceId: rawDevice.deviceId,
            entityKey: entity.key,
            transform: { kind: 'none' },
          }],
          expose: { ha: true, yandex: false },
          source: 'vuesp',
        }, { hasEntity: this.hasRawTarget });
        await this.store.create(toRecord(device));
        existingIds.add(device.logicalId);
        consumed.add(rawKey);
        created += 1;
      }
    }

    return { created, devices: await this.list() };
  }

  async consumedRawTargets(): Promise<ILogicalRawTarget[]> {
    const stored = await this.loadStored();
    const targets = new Map<string, ILogicalRawTarget>();
    for (const item of stored) {
      for (const binding of item.device.bindings) {
        targets.set(targetKey(binding.deviceId, binding.entityKey), {
          deviceId: binding.deviceId,
          entityKey: binding.entityKey,
        });
      }
    }
    return [...targets.values()];
  }

  async listForVoice(): Promise<ILogicalDeviceView[]> {
    const devices = await this.list();
    return devices.filter(device => device.expose.ha !== false);
  }

  private hasRawTarget = (deviceId: string, entityKey: string): boolean =>
    this.objects.getEntity(deviceId, entityKey) !== null;

  private async loadStored(): Promise<IStoredLogicalDevice[]> {
    const records = await this.store.getAll();
    const result: IStoredLogicalDevice[] = [];
    for (const record of records) {
      const device = this.parseStored(record);
      if (device) result.push({ recordId: record.id, device });
    }
    return result;
  }

  private parseStored(record: IStoreEntity): ILogicalDevice | null {
    try {
      return parseLogicalDeviceInput(record);
    } catch {
      return null;
    }
  }

  private toView(device: ILogicalDevice): ILogicalDeviceView {
    const state: Record<string, ILogicalCapabilityState> = {};
    for (const capability of device.capabilities) {
      state[capability.key] = this.projectState(device, capability.key);
    }
    const parent = device.parentDeviceId ? this.objects.getDevice(device.parentDeviceId) : null;
    return {
      ...device,
      state,
      ...(parent?.name ? { parentName: parent.name } : {}),
    };
  }

  private projectState(device: ILogicalDevice, capabilityKey: string): ILogicalCapabilityState {
    const bindings = device.bindings.filter(binding =>
      binding.capabilityKey === capabilityKey
      && (binding.direction === 'read' || binding.direction === 'both'),
    );
    if (!bindings.length) return { value: undefined, status: 'unknown' };
    let chosen: ILogicalCapabilityState | undefined;
    for (const binding of bindings) {
      const candidate = this.bindingState(binding);
      if (!chosen) {
        chosen = candidate;
        continue;
      }
      const chosenMissing = chosen.status === 'unknown' || chosen.value === undefined;
      const candidatePresent = candidate.status !== 'unknown' || candidate.value !== undefined;
      if (chosenMissing && candidatePresent) chosen = candidate;
    }
    return chosen ?? { value: undefined, status: 'unknown' };
  }

  private bindingState(binding: ILogicalBinding): ILogicalCapabilityState {
    const entity = this.objects.getEntity(binding.deviceId, binding.entityKey);
    if (!entity) return { value: undefined, status: 'unknown' };
    const device = this.objects.getDevice(binding.deviceId);
    const get = entity.get;
    let status: TLogicalStateStatus = get?.status ?? (device?.online ? 'live' : 'stale');
    if (get?.error) status = 'error';
    return {
      value: get?.value,
      status,
      ...(get?.updatedAt === undefined ? {} : { updatedAt: get.updatedAt }),
      ...(get?.display === undefined ? {} : { display: get.display }),
    };
  }

  private rawEntityView(entity: {
    key: string;
    name: string;
    type: string;
    entityType: string;
    icon?: string;
    available: boolean;
    get?: { value?: unknown };
    set?: { constraints?: ILogicalRawEntity['constraints'] };
  }): ILogicalRawEntity {
    const constraints = entity.set?.constraints;
    return {
      key: entity.key,
      name: entity.name,
      type: entity.type,
      entityType: entity.entityType,
      ...(entity.icon === undefined ? {} : { icon: entity.icon }),
      ...(entity.get?.value === undefined ? {} : { value: entity.get.value }),
      available: entity.available,
      writable: Boolean(entity.set) && !constraints?.disabled,
      ...(constraints
        ? {
            constraints: {
              ...(constraints.min === undefined ? {} : { min: constraints.min }),
              ...(constraints.max === undefined ? {} : { max: constraints.max }),
              ...(constraints.step === undefined ? {} : { step: constraints.step }),
              ...(constraints.unit === undefined ? {} : { unit: constraints.unit }),
              ...(constraints.items === undefined ? {} : { items: constraints.items }),
              ...(constraints.disabled === undefined ? {} : { disabled: constraints.disabled }),
            },
          }
        : {}),
    };
  }

  private transformValue(binding: ILogicalBinding, value: unknown): unknown {
    // MVP supports only the identity transform.
    if (!binding.transform || binding.transform.kind === 'none') return value;
    return value;
  }
}

const isWritableEntity = (entity: {
  set?: { constraints?: { disabled?: number } };
  key: string;
}): boolean => Boolean(entity.set) && !entity.set?.constraints?.disabled;

const aggregateStatus = (results: IActionResult[]): TLogicalActionResultStatus => {
  if (!results.length) return 'failed';
  const confirmed = results.filter(result => result.status === 'confirmed').length;
  const accepted = results.filter(result => result.status === 'accepted').length;
  const failed = results.filter(result => result.status === 'failed').length;
  const timeout = results.filter(result => result.status === 'timeout').length;
  const succeeded = confirmed + accepted;
  const failedTotal = failed + (results.length - confirmed - accepted - failed - timeout);
  if (failedTotal === 0 && timeout === 0) {
    if (confirmed === results.length) return 'confirmed';
    if (accepted === results.length) return 'accepted';
    return succeeded > 0 ? 'accepted' : 'failed';
  }
  if (succeeded > 0) return 'partial';
  if (failedTotal > 0) return 'failed';
  return 'timeout';
};

const aggregateError = (
  status: TLogicalActionResultStatus,
  errors: ILogicalActionError[],
  results: ILogicalBindingResult[],
): ILogicalActionError => {
  const first = errors[0];
  const firstMessage = first?.message ?? results.find(item => item.error)?.error;
  const at = Date.now();
  if (status === 'partial') {
    return { code: 'partial', message: firstMessage ?? 'One or more bindings failed', at };
  }
  if (status === 'timeout') {
    return {
      code: first?.code ?? 'timeout',
      message: firstMessage ?? 'Device did not confirm the command in time',
      at,
    };
  }
  return { code: first?.code ?? 'failed', message: firstMessage ?? 'Action failed', at };
};
