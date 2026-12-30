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

const LATIN_HOMOGLYPHS: Record<string, string> = {
  a: 'а',
  b: 'в',
  c: 'с',
  e: 'е',
  h: 'н',
  k: 'к',
  m: 'м',
  o: 'о',
  p: 'р',
  r: 'р',
  t: 'т',
  x: 'х',
  y: 'у',
  z: 'з',
};

const WILDCARD_VALUES = new Set(['all', 'все', 'весь', 'вся', 'всё']);

const GENERIC_TARGET_TOKENS = new Set([
  'устройство',
  'устройства',
  'устройств',
  'устройствами',
  'прибор',
  'приборы',
  'девайс',
  'девайсы',
  'всё',
  'все',
]);

const RU_ENDINGS = [
  'ами', 'ями', 'ого', 'его', 'ому', 'ему', 'ыми', 'ими', 'ую', 'юю',
  'ая', 'яя', 'ое', 'ее', 'ой', 'ей', 'ый', 'ий', 'ом', 'ем',
  'ам', 'ям', 'ах', 'ях', 'ью', 'а', 'я', 'о', 'е', 'у', 'ю', 'ы', 'и',
];

const MATCH_NO = 4;
const MATCH_EXACT = 0;
const MATCH_STEM = 1;
const MATCH_CONTAIN = 2;

const stripMatchPunctuation = (value: string): string =>
  value.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '').trim();

const normalizeRawText = (value: string): string =>
  stripMatchPunctuation(
    value
      .trim()
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/\s+/g, ' '),
  );

const mapHomoglyphs = (value: string): string =>
  value.replace(/[a-z]/g, char => LATIN_HOMOGLYPHS[char] ?? char);

const TOKEN_ALIASES: Record<string, string> = {
  'роли': 'реле',
  'роле': 'реле',
  'роля': 'реле',
  'ролы': 'реле',
  'ролей': 'реле',
  'рели': 'реле',
  'риле': 'реле',
  'рили': 'реле',
  'рэле': 'реле',
  'реля': 'реле',
  'равно': 'реле',
  'сероле': 'реле',
  'сереле': 'реле',
};

const normalizeTokenAliases = (value: string): string =>
  value
    .split(/\s+/)
    .map(token => TOKEN_ALIASES[token.toLowerCase()] ?? token)
    .join(' ');

/** Normalizes name/area text for fuzzy matching. */
export const normalizeMatchText = (value: string): string =>
  normalizeTokenAliases(mapHomoglyphs(normalizeRawText(value)));

const stemWord = (word: string): string => {
  if (word.length < 4) return word;
  for (const ending of RU_ENDINGS) {
    if (word.endsWith(ending) && word.length - ending.length >= 3) {
      return word.slice(0, -ending.length);
    }
  }
  return word;
};

const tokenizeMatchText = (value: string): string[] =>
  value.split(/[\s\p{P}\p{S}]+/u).filter(Boolean);

const stemMatchText = (value: string): string =>
  tokenizeMatchText(value).map(stemWord).join(' ');

const tokenMatches = (candidateToken: string, queryToken: string): boolean => {
  if (candidateToken === queryToken) return true;
  if (stemWord(candidateToken) === stemWord(queryToken)) return true;
  const shorter = candidateToken.length <= queryToken.length ? candidateToken : queryToken;
  const longer = candidateToken.length <= queryToken.length ? queryToken : candidateToken;
  if (shorter.length < 3) return false;
  if (longer.includes(shorter)) return true;
  const shorterStem = stemWord(shorter);
  const longerStem = stemWord(longer);
  return shorterStem.length >= 3 && longerStem.includes(shorterStem);
};

const matchTextTier = (candidate: string, query: string): number => {
  if (!candidate || !query) return MATCH_NO;
  const rawCandidate = normalizeRawText(candidate);
  const rawQuery = normalizeRawText(query);
  if (rawCandidate && rawCandidate === rawQuery) return MATCH_EXACT;
  const normalizedCandidate = normalizeMatchText(candidate);
  const normalizedQuery = normalizeMatchText(query);
  if (normalizedCandidate && normalizedCandidate === normalizedQuery) return MATCH_EXACT;
  const stemmedCandidate = stemMatchText(normalizedCandidate);
  const stemmedQuery = stemMatchText(normalizedQuery);
  if (stemmedCandidate && stemmedCandidate === stemmedQuery) return MATCH_STEM;
  const candidateTokens = tokenizeMatchText(normalizedCandidate);
  const queryTokens = tokenizeMatchText(normalizedQuery);
  if (!candidateTokens.length || !queryTokens.length) return MATCH_NO;
  const matchesAllTokens = queryTokens.every(queryToken =>
    candidateTokens.some(candidateToken => tokenMatches(candidateToken, queryToken)),
  );
  return matchesAllTokens ? MATCH_CONTAIN : MATCH_NO;
};

/** Returns true when one of the candidate texts matches the query (exact, stem or contains/token). */
export const matchesEntityText = (
  candidate: string | readonly string[],
  query: string,
): boolean => {
  if (!query.trim()) return false;
  const candidates: readonly string[] = typeof candidate === 'string' ? [candidate] : candidate;
  return candidates.some(item => typeof item === 'string' && matchTextTier(item, query) < MATCH_NO);
};

const isNumericToken = (token: string): boolean => /^\d+$/.test(token);

const significantTokens = (value: string): string[] =>
  tokenizeMatchText(normalizeMatchText(value)).filter(token => token.length >= 3 || isNumericToken(token));

const tokensMentioned = (candidate: string, textToken: string): boolean => {
  if (isNumericToken(candidate) || isNumericToken(textToken)) return candidate === textToken;
  return tokenMatches(candidate, textToken);
};

const BROADCAST_UTTERANCE_TOKENS = new Set(
  [
    'все',
    'всё',
    'весь',
    'вся',
    'всех',
    'устройства',
    'устройство',
    'устройств',
    'приборы',
    'прибор',
    'девайсы',
    'девайс',
  ].flatMap(token => {
    const normalized = normalizeMatchText(token);
    return [normalized, stemWord(normalized)];
  }),
);

/** Returns true when any significant token of the needle occurs in the text. */
export const isTextMentionedInText = (needle: string, text: string): boolean => {
  if (typeof needle !== 'string' || !needle.trim() || typeof text !== 'string' || !text.trim()) return false;
  const needleTokens = significantTokens(needle);
  if (!needleTokens.length) return false;
  const textTokens = tokenizeMatchText(normalizeMatchText(text));
  if (!textTokens.length) return false;
  return needleTokens.some(candidate =>
    textTokens.some(textToken => tokensMentioned(candidate, textToken)),
  );
};

/** Returns true when the entity name, one of its aliases or its area is mentioned in the text. */
export const isEntityMentionedInText = (entity: IHaEntity, text: string): boolean => {
  if (!text.trim()) return false;
  const textTokens = tokenizeMatchText(normalizeMatchText(text));
  if (!textTokens.length) return false;
  const sources: string[] = [entity.name, entity.area];
  const aliases = entity.attributes.aliases;
  if (Array.isArray(aliases)) {
    for (const alias of aliases) {
      if (typeof alias === 'string') sources.push(alias);
    }
  } else if (typeof aliases === 'string') {
    sources.push(aliases);
  }
  const entityTokens = new Set<string>();
  for (const source of sources) {
    if (typeof source !== 'string' || !source.trim()) continue;
    for (const token of significantTokens(source)) entityTokens.add(token);
  }
  if (!entityTokens.size) return false;
  for (const candidate of entityTokens) {
    if (textTokens.some(textToken => tokensMentioned(candidate, textToken))) return true;
  }
  return false;
};

/** Returns true when the utterance addresses all devices or devices generically. */
export const isBroadcastUtterance = (text: string): boolean => {
  const tokens = tokenizeMatchText(normalizeMatchText(text));
  return tokens.some(token =>
    BROADCAST_UTTERANCE_TOKENS.has(token) || BROADCAST_UTTERANCE_TOKENS.has(stemWord(token)),
  );
};

const isWildcardValue = (value: string): boolean => {
  const raw = value.trim().toLowerCase();
  if (!raw) return false;
  return WILDCARD_VALUES.has(raw) || WILDCARD_VALUES.has(normalizeMatchText(raw));
};

const entityNameTier = (entity: IHaEntity, query: string): number => {
  let best = matchTextTier(entity.name, query);
  const aliases = entity.attributes.aliases;
  if (Array.isArray(aliases)) {
    for (const alias of aliases) {
      if (typeof alias !== 'string') continue;
      const tier = matchTextTier(alias, query);
      if (tier < best) best = tier;
      if (best === MATCH_EXACT) break;
    }
  }
  return best;
};

const selectBestTier = (
  entities: readonly IHaEntity[],
  query: string,
  tierOf: (entity: IHaEntity, query: string) => number,
): IHaEntity[] => {
  if (!query) return [...entities];
  let bestTier = MATCH_NO;
  const matched: IHaEntity[] = [];
  for (const entity of entities) {
    const tier = tierOf(entity, query);
    if (tier >= MATCH_NO) continue;
    if (tier < bestTier) {
      bestTier = tier;
      matched.length = 0;
    }
    if (tier === bestTier) matched.push(entity);
  }
  return matched;
};

const argumentText = (value: unknown): string =>
  typeof value === 'string' ? value : value == null ? '' : String(value);

const normalizeTargetToken = (value: string): string =>
  mapHomoglyphs(value.trim().toLowerCase()).replace(/ё/g, 'е');

/**
 * Resolves a `name` argument to an entity name query. Leading wildcard tokens
 * (`все`, `весь`, `вся`, `всё`, `all`) are stripped; an empty or generic
 * remainder means "all targets" (empty string).
 */
export const resolveNameFilter = (value: unknown): string => {
  const raw = argumentText(value).trim();
  if (!raw || isWildcardValue(raw)) return '';
  const tokens = raw.split(/[\s\p{P}\p{S}]+/u).filter(Boolean);
  if (!tokens.length) return '';
  if (!isWildcardValue(tokens[0]!)) return raw;
  let index = 1;
  while (index < tokens.length && isWildcardValue(tokens[index]!)) index += 1;
  const remaining = tokens.slice(index);
  if (!remaining.length) return '';
  if (remaining.length === 1 && GENERIC_TARGET_TOKENS.has(normalizeTargetToken(remaining[0]!))) {
    return '';
  }
  return remaining.join(' ');
};

const parseTargetDomains = (value: unknown): string[] => {
  const rawDomains = typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : value
        ? [String(value)]
        : [];
  const domainValues = rawDomains
    .map(item => item.trim().toLowerCase())
    .filter(Boolean);
  return domainValues.some(item => isWildcardValue(item)) ? [] : domainValues;
};

const KNOWN_DOMAIN_TOKENS = [
  'light',
  'switch',
  'sensor',
  'binary_sensor',
  'cover',
  'valve',
  'climate',
  'vacuum',
  'fan',
  'humidifier',
  'media_player',
] as const;

const KNOWN_DOMAIN_BY_TEXT = new Map<string, string>();
for (const domain of KNOWN_DOMAIN_TOKENS) {
  KNOWN_DOMAIN_BY_TEXT.set(domain, domain);
  KNOWN_DOMAIN_BY_TEXT.set(normalizeMatchText(domain), domain);
}

const knownDomainToken = (value: unknown): string | null => {
  const raw = argumentText(value).trim().toLowerCase();
  if (!raw) return null;
  return KNOWN_DOMAIN_BY_TEXT.get(raw) ?? KNOWN_DOMAIN_BY_TEXT.get(normalizeMatchText(raw)) ?? null;
};

export const filterTargets = (
  entities: readonly IHaEntity[],
  argumentsValue: Record<string, unknown>,
): IHaEntity[] => {
  const name = resolveNameFilter(argumentsValue.name);
  const rawArea = argumentText(argumentsValue.area).trim();
  const area = !rawArea || isWildcardValue(rawArea) ? '' : rawArea;
  const domains = parseTargetDomains(argumentsValue.domain);

  const byDomain = (items: readonly IHaEntity[]): IHaEntity[] =>
    domains.length ? items.filter(entity => domains.includes(entity.domain)) : [...items];
  const byArea = (items: readonly IHaEntity[]): IHaEntity[] =>
    area
      ? selectBestTier(items, area, (entity, query) => matchTextTier(entity.area, query))
      : [...items];

  if (name) {
    const nameMatches = selectBestTier(entities, name, entityNameTier);
    if (!nameMatches.length) return [];
    const scoped = byDomain(nameMatches);
    if (!area) return scoped;
    const areaMatches = selectBestTier(scoped, area, (entity, query) => matchTextTier(entity.area, query));
    return areaMatches.length ? areaMatches : scoped;
  }

  return byArea(byDomain(entities));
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

const isTurnActuatable = (entity: IHaEntity): boolean => {
  if (entity.domain === 'light') {
    return entity.write?.kind === 'number' || entity.write?.kind === 'bool';
  }
  if (entity.domain === 'switch') {
    return entity.write?.kind === 'bool';
  }
  if (entity.domain === 'cover') {
    if (entity.position) return true;
    return entity.write?.kind === 'enum'
      && entity.write.openValue !== undefined
      && entity.write.closeValue !== undefined;
  }
  if (entity.domain === 'valve') {
    if (entity.write?.kind === 'enum'
      && entity.write.openValue !== undefined
      && entity.write.closeValue !== undefined) {
      return true;
    }
    return Boolean(entity.position);
  }
  return false;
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
  let found = filterTargets(entities, argumentsRecord);

  if (!found.length) {
    const domainToken = knownDomainToken(argumentsRecord.name);
    if (domainToken) {
      const retryArguments: Record<string, unknown> = { ...argumentsRecord };
      delete retryArguments.name;
      const rawDomain = retryArguments.domain;
      const currentDomains = typeof rawDomain === 'string'
        ? [rawDomain]
        : Array.isArray(rawDomain)
          ? rawDomain.filter((value): value is string => typeof value === 'string')
          : rawDomain != null
            ? [String(rawDomain)]
            : [];
      const hasDomain = currentDomains.some(value => value.trim().toLowerCase() === domainToken);
      if (!hasDomain) {
        retryArguments.domain = [...currentDomains, domainToken];
      }
      found = filterTargets(entities, retryArguments);
    }
  }

  const isTurnIntent = tool === 'intent__HassTurnOn' || tool === 'intent__HassTurnOff';
  if (
    isTurnIntent
    && !resolveNameFilter(argumentsRecord.name)
    && parseTargetDomains(argumentsRecord.domain).length === 0
  ) {
    found = found.filter(isTurnActuatable);
  }
  if (
    isTurnIntent
    && found.some(isTurnActuatable)
    && found.some(entity => !isTurnActuatable(entity))
  ) {
    found = found.filter(isTurnActuatable);
  }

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

  const tolerant = isTurnIntent
    && (!resolveNameFilter(argumentsRecord.name) || found.length > 1);
  const success: Array<{ name: string; type: 'area' | 'entity'; id: string }> = [];
  const failed: Array<{ name: string; type: 'entity'; id: string }> = [];
  let firstError: Error | null = null;
  const rawArea = argumentsRecord.area;
  if (
    typeof rawArea === 'string'
    && rawArea.trim()
    && !isWildcardValue(rawArea)
    && found[0]
  ) {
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
      let failure: string | null = null;
      if (result.status === 'failed' || result.status === 'partial') {
        failure = `${entity.name}: ${result.error?.message ?? (result.status === 'partial' ? 'Action partially failed' : 'Action failed')}`;
      } else if (result.status === 'timeout') {
        failure = `${entity.name}: ${result.error?.message ?? 'Device did not confirm the command in time'}`;
      } else if (result.pending) {
        failure = `${entity.name}: device is offline, command queued`;
      }
      if (failure) {
        const error = new Error(failure);
        if (!tolerant) throw error;
        if (!firstError) firstError = error;
        failed.push({ name: entity.name, type: 'entity', id: entity.id });
        continue;
      }
    }
    success.push({ name: entity.name, type: 'entity', id: entity.id });
  }

  if (tolerant && firstError && !success.some(entry => entry.type === 'entity')) {
    throw firstError;
  }

  return JSON.stringify({
    speech: {},
    response_type: 'action_done',
    data: { success, failed },
  });
};

export interface IVoiceToolDescription {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface IVoiceToolListOptions {
  domains?: Iterable<string>;
}

const TOOL_DOMAIN_REQUIREMENTS: Record<string, readonly string[]> = {
  [READ_TOOL]: [],
  intent__HassTurnOn: ['light', 'switch', 'cover', 'valve'],
  intent__HassTurnOff: ['light', 'switch', 'cover', 'valve'],
  intent__HassSetPosition: ['cover', 'valve'],
  intent__HassStopMoving: ['cover', 'valve'],
  light__HassLightSet: ['light'],
  vacuum__HassVacuumStart: ['vacuum'],
  vacuum__HassVacuumReturnToBase: ['vacuum'],
  climate__HassClimateSetTemperature: ['climate'],
  media_player__HassSetVolume: ['media_player'],
  media_player__HassMediaPlayerMute: ['media_player'],
  media_player__HassMediaPlayerUnmute: ['media_player'],
};

const toolsList = (domains?: ReadonlySet<string>): IVoiceToolDescription[] =>
  Object.entries(TOOLS)
    .filter(([name]) => {
      if (!domains) return true;
      if (name === READ_TOOL) return true;
      const required = TOOL_DOMAIN_REQUIREMENTS[name] ?? [];
      if (!required.length) return true;
      return required.some(domain => domains.has(domain));
    })
    .map(([name, definition]) => ({
      name,
      description: definition.description,
      inputSchema: { type: 'object', properties: { ...TARGET, ...definition.extra } },
    }));

export const listVoiceTools = (options?: IVoiceToolListOptions): IVoiceToolDescription[] => {
  if (options?.domains === undefined) return toolsList();
  const domains = new Set<string>();
  for (const domain of options.domains) {
    const normalized = typeof domain === 'string' ? domain.trim().toLowerCase() : '';
    if (normalized) domains.add(normalized);
  }
  return toolsList(domains);
};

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
