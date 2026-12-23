import {
  DASHBOARD_PREVIEW_MAX_TILES,
  type IWidgetTile,
} from '@root/shared/dashboardPreview.ts';

const MAX_ID_LENGTH = 128;
const MAX_TYPE_LENGTH = 64;
const MAX_DIMENSION = 24;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const parseTile = (value: unknown, index: number): IWidgetTile => {
  if (!isRecord(value)) throw new TypeError(`tiles[${index}] must be an object`);

  const id = value.id;
  if (typeof id !== 'string' || !id.trim() || id.length > MAX_ID_LENGTH) {
    throw new TypeError(`tiles[${index}].id must be a non-empty string up to ${MAX_ID_LENGTH} characters`);
  }

  const type = value.type;
  if (typeof type !== 'string' || !type.trim() || type.length > MAX_TYPE_LENGTH) {
    throw new TypeError(`tiles[${index}].type must be a non-empty string up to ${MAX_TYPE_LENGTH} characters`);
  }

  const w = value.w;
  const h = value.h;
  if (!isFiniteNumber(w) || w < 1 || w > MAX_DIMENSION) {
    throw new TypeError(`tiles[${index}].w must be a number between 1 and ${MAX_DIMENSION}`);
  }
  if (!isFiniteNumber(h) || h < 1 || h > MAX_DIMENSION) {
    throw new TypeError(`tiles[${index}].h must be a number between 1 and ${MAX_DIMENSION}`);
  }

  const x = value.x;
  const y = value.y;
  if (x !== undefined && (!isFiniteNumber(x) || x < 0)) {
    throw new TypeError(`tiles[${index}].x must be a non-negative number`);
  }
  if (y !== undefined && (!isFiniteNumber(y) || y < 0)) {
    throw new TypeError(`tiles[${index}].y must be a non-negative number`);
  }

  const config = value.config;
  if (config !== undefined && !isRecord(config)) {
    throw new TypeError(`tiles[${index}].config must be an object`);
  }

  return {
    id,
    type,
    ...(x !== undefined ? { x } : {}),
    ...(y !== undefined ? { y } : {}),
    w,
    h,
    ...(config !== undefined ? { config } : {}),
  };
};

export const parseDashboardPreviewInput = (value: unknown): IWidgetTile[] => {
  if (!isRecord(value)) throw new TypeError('Request body must be an object');
  if (!Array.isArray(value.tiles)) throw new TypeError('tiles must be an array');
  if (value.tiles.length > DASHBOARD_PREVIEW_MAX_TILES) {
    throw new TypeError(`tiles may contain at most ${DASHBOARD_PREVIEW_MAX_TILES} items`);
  }
  return value.tiles.map(parseTile);
};
