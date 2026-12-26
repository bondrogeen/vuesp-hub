import type { TActionStatus } from '@core/application/actionService.ts';

import { CONTEXT_URI, renderContext } from './context.ts';
import {
  haPercentToNumber,
  haRangeOf,
  type IHaEntity,
  type IHaWriteTarget,
} from './mapping.ts';

export { CONTEXT_URI } from './context.ts';

export const READ_TOOL = 'homeassistant__GetLiveContext';

const TARGET = {
  name: { type: 'string' },
  area: { type: 'string' },
  domain: { type: 'array', items: { type: 'string' } },
};
const NUMBER = { type: 'number' };

interface IToolDefinition {
  description: string;
  extra: Record<string, unknown>;
}

export const TOOLS: Record<string, IToolDefinition> = {
  [READ_TOOL]: { description: 'Current state of the devices', extra: {} },
  intent__HassTurnOn: { description: 'Turns on or opens a device', extra: {} },
  intent__HassTurnOff: { description: 'Turns off or closes a device', extra: {} },
  intent__HassSetPosition: {
    description: 'Sets the position of a cover or a valve',
    extra: { position: NUMBER },
  },
  intent__HassStopMoving: { description: 'Stops a moving cover or valve', extra: {} },
  light__HassLightSet: {
    description: 'Sets the brightness (percent), colour or colour temperature (kelvin) of a light',
    extra: { brightness: NUMBER, color: { type: 'string' }, temperature: NUMBER },
  },
  vacuum__HassVacuumStart: { description: 'Starts a vacuum', extra: {} },
  vacuum__HassVacuumReturnToBase: { description: 'Returns a vacuum to base', extra: {} },
  climate__HassClimateSetTemperature: {
    description: 'Sets the target temperature',
    extra: { temperature: NUMBER },
  },
  media_player__HassSetVolume: {
    description: 'Sets the volume (percent)',
    extra: { volume_level: NUMBER },
  },
  media_player__HassMediaPlayerMute: { description: 'Mutes a media player', extra: {} },
  media_player__HassMediaPlayerUnmute: { description: 'Unmutes a media player', extra: {} },
};

export interface IMcpExecuteResult {
  status: TActionStatus | 'partial';
  pending?: boolean;
  error?: { message?: string };
}

export interface IMcpExecuteInput {
  deviceId: string;
  entityKey: string;
  value: unknown;
  logicalId?: string;
  capability?: string;
}

export interface IMcpDeps {
  loadEntities: () => Promise<IHaEntity[]>;
  execute: (input: IMcpExecuteInput) => Promise<IMcpExecuteResult>;
}

export interface IMcpResponse {
  status: number;
  body?: Record<string, unknown>;
}

interface IPlannedCall {
  target?: IHaWriteTarget;
  value?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const has = (value: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

export const filterTargets = (
  entities: readonly IHaEntity[],
  argumentsValue: Record<string, unknown>,
): IHaEntity[] => {
  const rawName = argumentsValue.name;
  const name = (typeof rawName === 'string' ? rawName : rawName == null ? '' : String(rawName)).trim().toLowerCase();
  const rawArea = argumentsValue.area;
  const area = (typeof rawArea === 'string' ? rawArea : rawArea == null ? '' : String(rawArea)).toLowerCase();
  const rawDomain = argumentsValue.domain;
  const domains = typeof rawDomain === 'string'
    ? [rawDomain]
    : Array.isArray(rawDomain)
      ? rawDomain.filter((value): value is string => typeof value === 'string')
      : rawDomain
        ? [String(rawDomain)]
        : [];
  return entities.filter(entity => {
    if (name) {
      const aliases = entity.attributes.aliases;
      const matchesAlias = Array.isArray(aliases)
        && aliases.some(alias => typeof alias === 'string' && alias.trim().toLowerCase() === name);
      if (entity.name.trim().toLowerCase() !== name && !matchesAlias) return false;
    }
    return (!area || entity.area.toLowerCase() === area)
      && (!domains.length || domains.includes(entity.domain));
  });
};

const toolName = (tool: string): string => tool.split('__').pop() ?? tool;

const numberArgument = (argumentsValue: Record<string, unknown>, key: string, low: number, high: number): number => {
  const value = argumentsValue[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) {
    throw new Error(`${key}: a number ${low}..${high} is expected`);
  }
  return value;
};

const percentArgument = (argumentsValue: Record<string, unknown>, key: string): number =>
  Math.round(numberArgument(argumentsValue, key, 0, 100));

const doesNotApply = (tool: string, entity: IHaEntity): Error =>
  new Error(`${toolName(tool)} does not apply to ${entity.name}`);

const numberWrite = (target: IHaWriteTarget, percent: number): IPlannedCall => ({
  target,
  value: haPercentToNumber(percent, haRangeOf(target)),
});

const planTurn = (tool: string, entity: IHaEntity, on: boolean): IPlannedCall => {
  if (entity.domain === 'light') {
    if (entity.write?.kind === 'number') return numberWrite(entity.write, on ? 100 : 0);
    if (entity.write?.kind === 'bool') return { target: entity.write, value: on };
    throw doesNotApply(tool, entity);
  }
  if (entity.domain === 'switch') {
    if (entity.write?.kind !== 'bool') throw doesNotApply(tool, entity);
    return { target: entity.write, value: on };
  }
  if (entity.domain === 'cover') {
    if (entity.position) return numberWrite(entity.position, on ? 100 : 0);
    if (entity.write?.kind === 'enum' && entity.write.openValue !== undefined && entity.write.closeValue !== undefined) {
      return { target: entity.write, value: on ? entity.write.openValue : entity.write.closeValue };
    }
    throw doesNotApply(tool, entity);
  }
  if (entity.domain === 'valve') {
    if (entity.write?.kind === 'enum' && entity.write.openValue !== undefined && entity.write.closeValue !== undefined) {
      return { target: entity.write, value: on ? entity.write.openValue : entity.write.closeValue };
    }
    if (entity.position) return numberWrite(entity.position, on ? 100 : 0);
    throw doesNotApply(tool, entity);
  }
  throw doesNotApply(tool, entity);
};

const planIntent = (tool: string, entity: IHaEntity, argumentsValue: Record<string, unknown>): IPlannedCall | null => {
  switch (tool) {
    case 'intent__HassTurnOn':
      return planTurn(tool, entity, true);
    case 'intent__HassTurnOff':
      return planTurn(tool, entity, false);
    case 'intent__HassSetPosition': {
      if (entity.domain !== 'cover' && entity.domain !== 'valve') throw doesNotApply(tool, entity);
      const position = percentArgument(argumentsValue, 'position');
      if (entity.domain === 'valve' && entity.write?.kind === 'enum') {
        const open = position > 0;
        return {
          target: entity.write,
          value: open ? entity.write.openValue : entity.write.closeValue,
        };
      }
      if (entity.position) return numberWrite(entity.position, position);
      if (entity.write?.kind === 'enum') {
        const open = position > 0;
        return {
          target: entity.write,
          value: open ? entity.write.openValue : entity.write.closeValue,
        };
      }
      throw doesNotApply(tool, entity);
    }
    case 'intent__HassStopMoving': {
      if (entity.domain !== 'cover' && entity.domain !== 'valve') throw doesNotApply(tool, entity);
      throw new Error('stopping movement is not supported by Vuesp Hub');
    }
    case 'light__HassLightSet': {
      if (entity.domain !== 'light' || !entity.write) throw doesNotApply(tool, entity);
      const hasColor = has(argumentsValue, 'color');
      const hasTemperature = has(argumentsValue, 'temperature');
      if (hasColor && hasTemperature) throw new Error('color and temperature cannot be combined');
      if (hasColor) throw new Error(`color is not supported by ${entity.name}`);
      if (hasTemperature) throw new Error(`temperature is not supported by ${entity.name}`);
      if (!has(argumentsValue, 'brightness')) throw doesNotApply(tool, entity);
      const brightness = percentArgument(argumentsValue, 'brightness');
      if (entity.write.kind === 'number') return numberWrite(entity.write, brightness);
      if (entity.write.kind === 'bool') return { target: entity.write, value: brightness > 0 };
      throw doesNotApply(tool, entity);
    }
    case 'vacuum__HassVacuumStart':
    case 'vacuum__HassVacuumReturnToBase': {
      if (entity.domain !== 'vacuum') throw doesNotApply(tool, entity);
      throw doesNotApply(tool, entity);
    }
    case 'climate__HassClimateSetTemperature': {
      if (entity.domain !== 'climate') throw doesNotApply(tool, entity);
      numberArgument(argumentsValue, 'temperature', 5, 35);
      throw doesNotApply(tool, entity);
    }
    case 'media_player__HassSetVolume': {
      if (entity.domain !== 'media_player') throw doesNotApply(tool, entity);
      percentArgument(argumentsValue, 'volume_level');
      throw doesNotApply(tool, entity);
    }
    case 'media_player__HassMediaPlayerMute':
    case 'media_player__HassMediaPlayerUnmute': {
      if (entity.domain !== 'media_player') throw doesNotApply(tool, entity);
      throw doesNotApply(tool, entity);
    }
    default:
      throw new Error(`unknown tool ${tool}`);
  }
};

const callTool = async (
  tool: unknown,
  argumentsValue: unknown,
  deps: IMcpDeps,
): Promise<string> => {
  if (typeof tool !== 'string' || !isRecord(argumentsValue)) {
    throw new Error('a tool name and an arguments object are expected');
  }
  const argumentsRecord = argumentsValue;
  const entities = await deps.loadEntities();
  const found = filterTargets(entities, argumentsRecord);

  if (tool === READ_TOOL) {
    if (!found.length) return JSON.stringify({ success: false, error: 'No entities matched' });
    return JSON.stringify({ result: renderContext(found) });
  }
  if (!(tool in TOOLS)) throw new Error(`unknown tool ${tool}`);
  if (!found.length) {
    throw new Error(`no device matches ${JSON.stringify(argumentsRecord)}`);
  }

  // Validate every target before executing anything: all or nothing, as Home Assistant does.
  const planned = found.map(entity => ({ entity, call: planIntent(tool, entity, argumentsRecord) }));

  const success: Array<{ name: string; type: 'area' | 'entity'; id: string }> = [];
  if (typeof argumentsRecord.area === 'string' && argumentsRecord.area && found[0]) {
    const area = found[0].area;
    success.push({ name: area, type: 'area', id: area.toLowerCase() });
  }

  for (const { entity, call } of planned) {
    if (call?.target) {
      const hasLogical = Boolean(call.target.logicalId && call.target.capability);
      const result = await deps.execute({
        deviceId: call.target.deviceId,
        entityKey: call.target.entityKey,
        value: call.value,
        ...(hasLogical
          ? { logicalId: call.target.logicalId, capability: call.target.capability }
          : {}),
      });
      if (result.status === 'failed' || result.status === 'partial') {
        throw new Error(`${entity.name}: ${result.error?.message ?? (result.status === 'partial' ? 'Action partially failed' : 'Action failed')}`);
      }
      if (result.status === 'timeout') {
        throw new Error(`${entity.name}: ${result.error?.message ?? 'Device did not confirm the command in time'}`);
      }
      if (result.pending) {
        throw new Error(`${entity.name}: device is offline, command queued`);
      }
    }
    success.push({ name: entity.name, type: 'entity', id: entity.id });
  }

  return JSON.stringify({
    speech: {},
    response_type: 'action_done',
    data: { success, failed: [] },
  });
};

export interface IVoiceToolDescription {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const toolsList = (): IVoiceToolDescription[] =>
  Object.entries(TOOLS).map(([name, definition]) => ({
    name,
    description: definition.description,
    inputSchema: { type: 'object', properties: { ...TARGET, ...definition.extra } },
  }));

export const listVoiceTools = (): IVoiceToolDescription[] => toolsList();

export const callVoiceTool = (
  name: string,
  args: Record<string, unknown>,
  deps: IMcpDeps,
): Promise<string> => callTool(name, args, deps);

export const handleMcpMessage = async (
  message: Record<string, unknown>,
  deps: IMcpDeps,
): Promise<IMcpResponse> => {
  if (!has(message, 'id')) return { status: 202 };

  const method = typeof message.method === 'string' ? message.method : '';
  const params = isRecord(message.params) ? message.params : {};
  const reply: Record<string, unknown> = { jsonrpc: '2.0', id: message.id };

  if (method === 'initialize') {
    reply.result = {
      protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: 'vuesp-hub', version: '1' },
    };
  } else if (method === 'ping') {
    reply.result = {};
  } else if (method === 'tools/list') {
    reply.result = { tools: toolsList() };
  } else if (method === 'resources/list') {
    reply.result = {
      resources: [{ uri: CONTEXT_URI, name: 'Assist context', mimeType: 'text/plain' }],
    };
  } else if (method === 'resources/templates/list') {
    reply.result = { resourceTemplates: [] };
  } else if (method === 'resources/read' && params.uri === CONTEXT_URI) {
    const entities = await deps.loadEntities();
    reply.result = {
      contents: [{ uri: CONTEXT_URI, mimeType: 'text/plain', text: renderContext(entities) }],
    };
  } else if (method === 'tools/call') {
    try {
      const text = await callTool(params.name, params.arguments ?? {}, deps);
      reply.result = { content: [{ type: 'text', text }], isError: false };
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      reply.result = { content: [{ type: 'text', text }], isError: true };
    }
  } else {
    reply.error = { code: -32601, message: `unknown method ${method}` };
  }

  return { status: 200, body: reply };
};
