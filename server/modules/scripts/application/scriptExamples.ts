import { createDefaultScriptPermissions, normalizePermissions, type IScriptPermissions } from '@core/application/scriptPermissions.ts';
import type { IStoreModel } from '@shared/stores/types.ts';

export interface IScriptExample {
  name: string;
  code: string;
  permissions: IScriptPermissions;
}

const withPermissions = (patch: (permissions: IScriptPermissions) => void): IScriptPermissions => {
  const permissions = createDefaultScriptPermissions();
  patch(permissions);
  return normalizePermissions(permissions);
};

export const scriptExamples: IScriptExample[] = [
  {
    name: 'hello',
    code: `// Пример: список устройств хаба.
const list = await devices();
log('Устройств найдено:', list.length);
for (const device of list) {
  log(\`- \${device.name} (\${device.id}) · \${device.online ? 'online' : 'offline'}\`);
}
return { count: list.length };`,
    permissions: withPermissions(() => undefined),
  },
  {
    name: 'entities',
    code: `// Пример: первые сущности устройств.
const list = await entities();
log('Сущностей:', list.length);
for (const entity of list.slice(0, 20)) {
  const value = entity.get && entity.get.value !== undefined ? entity.get.value : '—';
  log(\`\${entity.deviceId}/\${entity.key} = \${value}\`);
}
return list.length;`,
    permissions: withPermissions(() => undefined),
  },
  {
    name: 'vars_counter',
    code: `// Пример: общий счётчик запусков в vars.
const current = Number((await vars.get('script_runs')) ?? 0) + 1;
await vars.set('script_runs', current);
log('Запусков:', current);
return current;`,
    permissions: withPermissions(permissions => {
      permissions.vars.write = true;
    }),
  },
  {
    name: 'file_counter',
    code: `// Пример: счётчик в личном файле скрипта.
let count = 0;
try {
  count = Number(await files.read('counter.txt')) || 0;
} catch (error) {
  count = 0;
}
count += 1;
await files.write('counter.txt', String(count));
log('Запусков в файле:', count);
return count;`,
    permissions: withPermissions(permissions => {
      permissions.files.read = true;
      permissions.files.write = true;
      permissions.files.quotaMb = 5;
    }),
  },
  {
    name: 'http_check',
    code: `// Пример: HTTP-запрос к разрешённому домену.
const response = await http.get('https://example.com');
log('HTTP', response.status, response.ok ? 'OK' : 'ошибка');
return response.status;`,
    permissions: withPermissions(permissions => {
      permissions.http.enabled = true;
      permissions.http.allow = ['example.com'];
      permissions.http.methods = ['GET'];
    }),
  },
  {
    name: 'call_demo',
    code: `// Пример: вызов другого скрипта (hello).
const result = await call('hello');
log('hello вернул:', JSON.stringify(result));
return result;`,
    permissions: withPermissions(permissions => {
      permissions.scripts.call = true;
      permissions.scripts.allow = ['hello'];
    }),
  },
];

/** Create missing example scripts without overwriting existing ones. */
export const ensureScriptExamples = async (store: IStoreModel): Promise<void> => {
  const existing = await store.getAll();
  const names = new Set(existing.map(item => item.name));
  for (const example of scriptExamples) {
    if (names.has(example.name)) continue;
    await store.create({
      name: example.name,
      code: example.code,
      timeoutMs: 2_000,
      memoryMb: 16,
      enabled: true,
      permissions: example.permissions,
    });
  }
};
