export interface IObjectSortContext {
  pathParts?: ReadonlyArray<string>;
  labels?: Record<string, string>;
}

const SECTION_PRIORITY = [
  'device',
  'info',
  'ports',
  'dallas',
  'slots',
  'state',
  'androidstate',
  'sensors',
  'thermal',
  'discovery',
];

const PRESERVE_ORDER_SECTIONS = new Set([
  'info',
  'device',
  'state',
  'androidstate',
  'sensors',
  'thermal',
  'discovery',
  'modbus',
  'modbusbank',
  'modbusprofile',
  'modbusraw',
  'scriptcmd',
  'scriptstatus',
  'serialport',
  'vars',
  'buffer',
]);

const KEYED_SECTIONS = ['ports', 'slots', 'dallas'];

export const isObjectBranch = (value: unknown): value is Record<string, unknown> | unknown[] =>
  typeof value === 'object' && value !== null;

export const objectEntries = (value: Record<string, unknown> | unknown[]): Array<[string, unknown]> =>
  Array.isArray(value) ? value.map((item, index) => [String(index), item]) : Object.entries(value);

export const formatObjectPath = (pathParts: ReadonlyArray<string>): string => pathParts.join('.');

export const formatLeafValue = (value: unknown): string => {
  if (typeof value === 'string') return value.length ? value : '""';
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'object') return Array.isArray(value) ? '[]' : '{}';
  return String(value);
};

const compareText = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { numeric: true });

const compareTextCaseInsensitive = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

const compareNumericKeys = (a: string, b: string): number => {
  const numberA = a.trim() === '' ? Number.NaN : Number(a);
  const numberB = b.trim() === '' ? Number.NaN : Number(b);
  const numericA = Number.isFinite(numberA);
  const numericB = Number.isFinite(numberB);
  if (numericA && numericB) return numberA - numberB;
  if (numericA) return -1;
  if (numericB) return 1;
  return compareText(a, b);
};

const deviceNameFromLabel = (hex: string, labels?: Record<string, string>): string | undefined => {
  const label = labels?.[`devices.${hex}`];
  if (!label) return undefined;
  const match = /\(([\s\S]*)\)\s*$/.exec(label);
  const name = match?.[1]?.trim();
  return name ? name : undefined;
};

const sectionNameFor = (pathParts: ReadonlyArray<string>): string | undefined => {
  if (pathParts[0] === 'devices') {
    return pathParts.length >= 3 ? pathParts[2].toLowerCase() : undefined;
  }
  return pathParts[0]?.toLowerCase();
};

const shouldPreserveOrder = (pathParts: ReadonlyArray<string>): boolean => {
  const section = sectionNameFor(pathParts);
  if (section && PRESERVE_ORDER_SECTIONS.has(section)) return true;
  return KEYED_SECTIONS.some(name => {
    const index = pathParts.lastIndexOf(name);
    return index !== -1 && index < pathParts.length - 1;
  });
};

const compareSectionKeys = (a: string, b: string): number => {
  const indexA = SECTION_PRIORITY.indexOf(a.toLowerCase());
  const indexB = SECTION_PRIORITY.indexOf(b.toLowerCase());
  if (indexA !== -1 && indexB !== -1) return indexA === indexB ? compareText(a, b) : indexA - indexB;
  if (indexA !== -1) return -1;
  if (indexB !== -1) return 1;
  return compareText(a, b);
};

export const sortedObjectEntries = (
  value: Record<string, unknown> | unknown[],
  context: IObjectSortContext = {},
): Array<[string, unknown]> => {
  const entries = objectEntries(value);
  if (Array.isArray(value)) return entries;

  const pathParts = context.pathParts ?? [];
  if (shouldPreserveOrder(pathParts)) return entries;

  if (pathParts.length === 1 && pathParts[0] === 'devices') {
    return [...entries].sort(([keyA], [keyB]) => {
      const nameA = deviceNameFromLabel(keyA, context.labels);
      const nameB = deviceNameFromLabel(keyB, context.labels);
      const byName = compareTextCaseInsensitive(nameA ?? keyA, nameB ?? keyB);
      return byName !== 0 ? byName : compareText(keyA, keyB);
    });
  }

  if (pathParts.length === 2 && pathParts[0] === 'devices') {
    return [...entries].sort(([keyA], [keyB]) => compareSectionKeys(keyA, keyB));
  }

  const last = pathParts[pathParts.length - 1];
  if (last === 'ports' || last === 'slots') {
    return [...entries].sort(([keyA], [keyB]) => compareNumericKeys(keyA, keyB));
  }
  if (last === 'dallas') {
    return [...entries].sort(([keyA], [keyB]) => compareText(keyA, keyB));
  }

  return [...entries].sort(([keyA], [keyB]) => compareText(keyA, keyB));
};
