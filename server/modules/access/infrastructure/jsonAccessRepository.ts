import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  ACCESS_PAGES,
  DEFAULT_ROLE_ACCESS,
  isAccessPage,
  type TAccessPage,
  type TRoleAccess,
} from '@server/modules/access/domain/access.ts';
import type { TUserRole } from '@server/modules/users/domain/user.ts';

export interface IAccessRepository {
  get(): TRoleAccess;
  update(next: Partial<TRoleAccess>): TRoleAccess;
}

const ROLES: TUserRole[] = ['admin', 'user', 'viewer'];
const ACCESS_FILE_VERSION = 3;

const writeJson = (filePath: string, value: unknown): void => {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, filePath);
  chmodSync(filePath, 0o600);
};

const normalize = (value: unknown): TRoleAccess => {
  const source = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const result = {} as TRoleAccess;

  for (const role of ROLES) {
    const raw = Array.isArray(source[role]) ? source[role] : DEFAULT_ROLE_ACCESS[role];
    const pages = raw.filter(isAccessPage);
    result[role] = role === 'admin' ? [...ACCESS_PAGES] : [...new Set(pages)];
  }

  return result;
};

export const createJsonAccessRepository = ({ dataDirectory }: { dataDirectory: string }): IAccessRepository => {
  const filePath = path.join(dataDirectory, 'access.json');
  let current: TRoleAccess;
  let migrate = false;

  if (existsSync(filePath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
      const version = typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>).schemaVersion
        : undefined;
      current = normalize(parsed);
      // Users with `pages: null` inherit role defaults. A hub upgraded from
      // an older release had no `voice` or `logical` page yet, so add the new
      // pages once to the stored user defaults; later explicit removals stay removed.
      if (version !== ACCESS_FILE_VERSION && !current.user.includes('voice')) {
        current.user = [...current.user, 'voice'];
      }
      if (version !== ACCESS_FILE_VERSION && !current.user.includes('logical')) {
        current.user = [...current.user, 'logical'];
      }
      migrate = version !== ACCESS_FILE_VERSION;
    } catch {
      current = normalize(DEFAULT_ROLE_ACCESS);
      migrate = true;
    }
  } else {
    current = normalize(DEFAULT_ROLE_ACCESS);
    migrate = true;
  }

  if (migrate) {
    writeJson(filePath, { schemaVersion: ACCESS_FILE_VERSION, ...current });
  }

  return {
    get: () => ({ ...current, admin: [...ACCESS_PAGES] } as TRoleAccess),
    update: next => {
      current = normalize({ ...current, ...next });
      writeJson(filePath, { schemaVersion: ACCESS_FILE_VERSION, ...current });
      return { ...current, admin: [...ACCESS_PAGES] } as TRoleAccess;
    },
  };
};

export type { TAccessPage, TRoleAccess };
