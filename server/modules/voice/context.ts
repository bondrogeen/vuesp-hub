import type { IHaEntity, THaAttributeValue } from './mapping.ts';

export const CONTEXT_URI = 'homeassistant://assist/context-snapshot';
export const CONTEXT_HEAD = 'Live Context: An overview of the areas and the devices in this smart home:\n';

export type TYamlScalar = THaAttributeValue | undefined | string[];

/**
 * Prints a scalar the way Home Assistant does in the Assist context: numbers
 * bare, text quoted only when YAML would misread it.
 */
export const yamlScalar = (value: TYamlScalar): string => {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return `[${value.join(', ')}]`;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') return String(value);
  const text = String(value);
  const plain = text === text.trim()
    && !/[:#[\]{},&*!|>'"%@`\n]/.test(text)
    && !/^[-?]/.test(text)
    && !/^(?:[-+.\d]+|on|off|yes|no|true|false|null|~)$/i.test(text);
  return plain ? text : `'${text.replace(/'/g, "''")}'`;
};

export const renderEntityContext = (entity: IHaEntity): string[] => {
  const lines = [
    `- names: ${yamlScalar(entity.name)}`,
    `  domain: ${entity.domain}`,
    `  state: ${yamlScalar(entity.state)}`,
    `  areas: ${yamlScalar(entity.area)}`.replace(/\s+$/, ''),
  ];
  const attributes = Object.entries(entity.attributes);
  if (attributes.length) {
    lines.push('  attributes:');
    for (const [key, value] of attributes) {
      lines.push(`    ${key}: ${yamlScalar(value)}`.replace(/\s+$/, ''));
    }
  }
  return lines;
};

export const renderContext = (entities: readonly IHaEntity[]): string => {
  const lines = entities.flatMap(renderEntityContext);
  return CONTEXT_HEAD + lines.map(line => `${line}\n`).join('');
};

const COMPACT_MAX_ENTITIES = 40;
const COMPACT_MAX_CHARS = 4_000;

export interface ICompactContextOptions {
  maxEntities?: number;
  maxChars?: number;
}

const collapseWhitespace = (value: string): string => value.replace(/\s+/g, ' ').trim();

const compactState = (entity: IHaEntity): string => {
  const state = collapseWhitespace(entity.state);
  const unitValue = entity.attributes.unit_of_measurement;
  const unit = typeof unitValue === 'string' ? collapseWhitespace(unitValue) : '';
  if (!state) return unit || '-';
  if (!unit) return state;
  if (state.toLowerCase().endsWith(unit.toLowerCase())) return state;
  return `${state} ${unit}`;
};

const compactControl = (entity: IHaEntity): string => {
  if (!entity.write && !entity.position) return 'только чтение';
  switch (entity.domain) {
    case 'light':
    case 'switch':
      return 'управление: вкл/выкл';
    case 'cover':
    case 'valve':
      return 'управление: открыть/закрыть';
    case 'climate':
      return 'управление: температура';
    case 'vacuum':
      return 'управление: запуск/возврат';
    case 'media_player':
      return 'управление: звук';
    default:
      return 'управление: вкл/выкл';
  }
};

const renderCompactEntityLine = (entity: IHaEntity): string => {
  const name = collapseWhitespace(entity.name) || entity.id;
  const area = collapseWhitespace(entity.area) || '-';
  return `- ${name} (${entity.domain}, зона: ${area}, состояние: ${compactState(entity)}, ${compactControl(entity)})`;
};

/**
 * Short Russian device list for small LLM prompts. Keeps every line on one
 * compact line and caps the result by entity count and total length.
 */
export const renderCompactEntityContext = (
  entities: readonly IHaEntity[],
  options: ICompactContextOptions = {},
): string => {
  const maxEntities = Math.max(0, Math.floor(options.maxEntities ?? COMPACT_MAX_ENTITIES));
  const maxChars = Math.max(0, Math.floor(options.maxChars ?? COMPACT_MAX_CHARS));
  const lines: string[] = [];
  let usedChars = 0;
  for (const entity of entities.slice(0, maxEntities)) {
    const line = renderCompactEntityLine(entity);
    const addition = (lines.length ? 1 : 0) + line.length;
    if (usedChars + addition > maxChars) break;
    lines.push(line);
    usedChars += addition;
  }
  return lines.join('\n');
};

const VOICE_PROMPT_MAX_DEVICES = 40;
const VOICE_PROMPT_MAX_DEVICE_CHARS = 2_000;
const VOICE_PROMPT_MAX_STATE_CHARS = 3_000;

export interface IVoicePromptContext {
  devices: string;
  states: string;
}

const VOICE_PROMPT_DEFAULT_STATE_DOMAINS = ['sensor', 'binary_sensor'] as const;

export interface IVoicePromptContextOptions {
  maxDevices?: number;
  maxDeviceChars?: number;
  maxStateChars?: number;
  stateDomains?: readonly string[];
}

const voicePromptName = (entity: IHaEntity): string =>
  collapseWhitespace(entity.name) || entity.id;

const voicePromptState = (entity: IHaEntity): string => {
  const state = collapseWhitespace(entity.state);
  if (!state) return '';
  const unitValue = entity.attributes.unit_of_measurement;
  const unit = typeof unitValue === 'string' ? collapseWhitespace(unitValue) : '';
  if (!unit || state.toLowerCase().endsWith(unit.toLowerCase())) return state;
  return `${state} ${unit}`;
};

/**
 * Compact device and state lists tailored for a small LLM: devices are
 * `- Name | Area` lines, states are `Name=state unit; ...` items.
 */
export const renderVoicePromptContext = (
  entities: readonly IHaEntity[],
  options: IVoicePromptContextOptions = {},
): IVoicePromptContext => {
  const maxDevices = Math.max(0, Math.floor(options.maxDevices ?? VOICE_PROMPT_MAX_DEVICES));
  const maxDeviceChars = Math.max(0, Math.floor(options.maxDeviceChars ?? VOICE_PROMPT_MAX_DEVICE_CHARS));
  const deviceLines: string[] = [];
  let deviceChars = 0;
  for (const entity of entities.slice(0, maxDevices)) {
    const name = voicePromptName(entity);
    const area = collapseWhitespace(entity.area);
    const line = `- ${name}${area ? ` | ${area}` : ''}`;
    const addition = (deviceLines.length ? 1 : 0) + line.length;
    if (deviceChars + addition > maxDeviceChars) break;
    deviceLines.push(line);
    deviceChars += addition;
  }

  const maxStateChars = Math.max(0, Math.floor(options.maxStateChars ?? VOICE_PROMPT_MAX_STATE_CHARS));
  const stateDomains = new Set(options.stateDomains ?? VOICE_PROMPT_DEFAULT_STATE_DOMAINS);
  const stateItems: string[] = [];
  let stateChars = 0;
  for (const entity of entities) {
    if (!stateDomains.has(entity.domain)) continue;
    const state = voicePromptState(entity);
    if (!state) continue;
    const item = `${voicePromptName(entity)}=${state}`;
    const addition = (stateItems.length ? 2 : 0) + item.length;
    if (stateChars + addition > maxStateChars) break;
    stateItems.push(item);
    stateChars += addition;
  }

  return {
    devices: deviceLines.join('\n'),
    states: stateItems.join('; '),
  };
};
