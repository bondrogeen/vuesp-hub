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
