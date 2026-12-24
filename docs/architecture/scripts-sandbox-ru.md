# Скриптовая подсистема и песочница hub

Статус: актуально на 2026-12-25. `vuesp-hub` 2.0.1, `vuesp-components@7.0.2`,
`quickjs-emscripten@^0.32.0`.

Документ описывает исполнение пользовательских скриптов в `vuesp-hub`:
`core/application/scriptRuntime.ts`, `core/application/scriptPermissions.ts`,
`server/modules/scripts/script-runner.cjs`, маршруты
`server/modules/scripts/api/scriptRoutes.ts` и приложение
`server/modules/scripts/application/scriptExamples.ts`.

## 1. Архитектура

Скрипт исполняется в **отдельном дочернем процессе Node.js на каждый запуск**
(`child_process.fork`). Процесс не переиспользуется между запусками: после
результата, ошибки или таймаута он отключается и убивается `SIGKILL`.

Родительский процесс (`ScriptRuntime.run`) готовит запуск:

- нормализует права, лимиты и аргументы;
- проверяет размер кода и JSON-сериализуемость аргументов;
- занимает слот выполнения для top-level запуска (см. лимиты);
- запускает `script-runner.cjs` с Node-флагами
  `--permission`, `--allow-fs-read=<runner и пакеты quickjs>` и
  `--max-old-space-size=<memoryMb>`;
- передаёт дочернему процессу минимальное окружение (`PATH`, `LANG`,
  `LC_ALL`), `stdio: ['ignore', 'ignore', 'ignore', 'ipc']`;
- после завершения отправляет результату родителю и убивает процесс.

Дочерний процесс (`script-runner.cjs`) поднимает **QuickJS-WASM**
(`quickjs-emscripten`): на запуск создаются новый `QuickJS` runtime и
отдельный context. Код оборачивается в `(async () => { ... })()` и
выполняется как promise; pending jobs прокачиваются через
`runtime.executePendingJobs()`. У дочернего процесса нет прямого доступа к
файлам хаба, сети, хранилищам и Node-глобалам — только IPC-обмен с
родителем.

### IPC и JSON-RPC

Обмен идёт JSON-сообщениями через IPC-канал Node:

| Сообщение | Направление | Назначение |
|---|---|---|
| `{ type: 'run', code, timeoutMs, memoryMb, args, scriptId?, name?, permissions, dataDirectory?, callStack, depth }` | родитель → child | запуск скрипта |
| `{ type: 'rpc', id, method, args }` | child → родитель | хост-вызов |
| `{ type: 'rpc_result', id, result \| error }` | родитель → child | ответ на RPC |
| `{ type: 'log', level, message }` | child → родитель | строки лога |
| `{ type: 'result', result }` | child → родитель | успешный результат |
| `{ type: 'error', message, kind }` | child → родитель | ошибка |

В guest-коде RPC-вызовы возвращают promise; ответы применяются через
QuickJS deferred promises и `executePendingJobs`. Результат и аргументы RPC
должны быть JSON-сериализуемыми (`toJsonValue` в родителе; глубина
JSON-значений при передаче в context ограничена 64). Ошибка в RPC-reject
превращается в JS `Error`. Префикс `permission denied:` в тексте ошибки
даёт `kind: 'denied'`, остальные ошибки — `'runtime'`; ошибки таймаута —
`'timeout'`, негабаритный/несериализуемый результат — `'output'`.

Результат запуска:

```ts
interface IScriptRunResult {
  ok: boolean;
  durationMs: number;
  output?: unknown;
  logs: Array<{ level: string; message: string }>;
  error?: { message: string; kind: 'timeout' | 'runtime' | 'denied' | 'output' };
}
```

## 2. Лимиты и изоляция

### Ресурсные ограничения

| Параметр | Значение | Где задано |
|---|---|---|
| Размер кода | `MAX_CODE = 256_000` символов | `ScriptRuntime`, `scriptRoutes` |
| Таймаут | по умолчанию `2_000` мс, минимум `100`, максимум `30_000` | `DEFAULT/MIN/MAX_TIMEOUT` |
| Память | по умолчанию `16` МБ, минимум `8`, максимум `64` | `DEFAULT/MIN/MAX_MEMORY` |
| Стек QuickJS | `512 * 1024` байт | `MAX_STACK_BYTES` |
| Размер результата | `64_000` символов JSON | `MAX_OUTPUT` |
| Логи | до `100` записей, сообщение до `2_000` символов | `MAX_LOGS`, `MAX_LOG_MESSAGE` |
| Аргументы запуска | JSON до `64 * 1024` | `MAX_ARGS_BYTES` |
| Аргументы `scripts.call` | JSON до `16 * 1024` | `MAX_CALL_ARG_BYTES` |
| Аргументы RPC в child | JSON до `2 * 1024 * 1024` | `script-runner.cjs` |
| Длина массива в guest | до `10_000_000` | prelude в `script-runner.cjs` |
| Вложенность JSON для RPC | `64` | `jsonToHandle` |
| Глубина вызова скриптов | `4` | `MAX_CALL_DEPTH` |
| Одновременные запуски (top-level) | `2` | `MAX_CONCURRENT_RUNS` |
| Общий бюджет памяти активных запусков | `64` МБ | `MAX_ACTIVE_MEMORY_MB` |
| Очередь запусков | `32` | `MAX_QUEUE` |
| Ожидание в очереди | `10_000` мс | `QUEUE_TIMEOUT_MS` |

Лимиты времени и памяти дополнительно зажимаются (`clampNumber`) и в
раннере, и в маршрутах API. Память ограничивает и QuickJS runtime
(`setMemoryLimit`), и heap дочернего Node-процесса
(`--max-old-space-size`).

### Прерывание и таймауты

- В QuickJS установлен interrupt handler: он прерывает выполнение при
  `aborted`/`finished` или когда `Date.now() >= deadline`.
- Дочерний процесс дополнительно ставит `setTimeout` на дедлайн и
  завершает запуск ошибкой `Script timed out after <N> ms` (`timeout`).
- Родитель контролирует тот же таймаут своим таймером и при срабатывании
  отключает канал и убивает дочерний процесс `SIGKILL`.
- `sleep(ms)` ограничен `min(timeoutMs, 30_000)` и общим дедлайном; на
  время ожидания таймеры процесса также учитывают дедлайн.
- Ошибки дочернего процесса (`uncaughtException`, `unhandledRejection`)
  превращаются в ответ `error`, процесс завершается.
- При превышении лимита памяти QuickJS или Node запуск завершается
  ошибкой `runtime`; хаб продолжает работать.

### Очередь и параллельность

Слоты (и учёт `activeMemoryMb`) применяются только к top-level запускам
(`depth === 0` и пустой `callStack`). Запуск попадает в ограничение, если
`activeRuns < 2` и `activeMemoryMb + memory <= 64`. Иначе он встаёт в
очередь (до 32 записей) на срок до 10 секунд:

- очередь переполнена → `script queue is full` (`runtime`);
- истекло ожидание → `script queue timeout` (`runtime`);
- после освобождения слота очередь разгружается (`drainQueue`).

Вложенные вызовы `scripts.call` новые слоты не занимают, но каждый
по-прежнему запускает отдельный процесс, ограничен глубиной `4`, общим
дедлайном родителя и собственным лимитом памяти.

## 3. Модель прав

Тип `IScriptPermissions` (`core/application/scriptPermissions.ts`):

```ts
interface IScriptPermissions {
  entities: { read: boolean; write: boolean };
  history: { read: boolean };
  vars: { read: boolean; write: boolean };
  files: { read: boolean; write: boolean; quotaMb: number };
  http: { enabled: boolean; allow: string[]; methods: string[] };
  scripts: { call: boolean; allow: string[] };
}
```

Значения по умолчанию — **read-only** (`createDefaultScriptPermissions`):

| Право | По умолчанию |
|---|---|
| `entities.read` | `true` |
| `entities.write` | `false` |
| `history.read` | `true` |
| `vars.read` | `true` |
| `vars.write` | `false` |
| `files.read` / `files.write` | `false` / `false` |
| `files.quotaMb` | `5` (допустимо `0..64`) |
| `http.enabled` | `false` |
| `http.allow` | `[]` |
| `http.methods` | `['GET', 'POST']` |
| `scripts.call` | `false` |
| `scripts.allow` | `[]` |

`normalizePermissions` принимает сохранённые или входящие права:
отсутствующие поля получают значения по умолчанию, неверные типы дают
`TypeError` (в API — `400`). Массив `http.allow` нормализуется в нижний
регистр; допустимы хост, `*.domain` и опциональный порт без схемы, пути и
credentials. Методы HTTP приводятся к верхнему регистру и проверяются по
`^[A-Z]+$`; дубликаты удаляются. `quotaMb` зажимается в `0..64`.

Для вложенного вызова скриптов используется `intersectPermissions(caller,
target)`: каждая capability должна быть разрешена у обоих (`AND`),
`files.quotaMb` берётся как минимум, списки `http.methods` и
`scripts.allow` пересекаются, а allowlist HTTP дополнительно пересекается
по шаблонам хостов/портов/поддоменов. Это не даёт вызванному скрипту
получить больше прав, чем у вызывающего.

## 4. Хост-API

В guest-контексте доступны только явно внедрённые глобальные функции и
объекты (без `require`, `process`, `fetch`, `setTimeout` и Node-глобалов).
Вызовы ниже — асинхронные RPC-обёртки; проверка прав выполняется в
родительском `handleRpc`.

| Глобал / метод | Требуемое право | Поведение |
|---|---|---|
| `getEntity(deviceId, entityKey)` | `entities.read` | `ObjectRegistry.getEntity` |
| `setEntity(deviceId, entityKey, value)` | `entities.write` | `ActionService.execute` с `source: 'script'` |
| `queryHistory(query)` | `history.read` | `history.query(query)`; без history-хранилища `[]` |
| `devices()` | `entities.read` | сводка устройств: `id`, `name`, `ip`, `online`, `source`, `lastSeen` |
| `entities(deviceId?)` | `entities.read` | список сущностей (опционально по устройству) с `get`/`set`-состоянием |
| `state()` | `entities.read` | `stateStore.load()` или живой снимок `{ devices }` |
| `vars.get(name)` | `vars.read` | чтение переменной скриптов |
| `vars.set(name, value)` | `vars.write` | запись переменной (число, строка, boolean) |
| `files.read(name)` | `files.read` | чтение личного файла скрипта |
| `files.write(name, content)` | `files.write` | атомарная запись личного файла |
| `files.list()` | `files.read` | отсортированный список имён файлов |
| `files.remove(name)` | `files.write` | удаление файла |
| `http.get(url, options?)` | `http.enabled` + метод в `http.methods` + allowlist | GET-запрос |
| `http.post(url, body?, options?)` | то же | POST-запрос |
| `http.request(urlOrOptions, options?)` | то же | произвольный метод из `http.methods` |
| `scripts.call(name, ...args)` / `call(name, ...args)` | `scripts.call` + `scripts.allow` | вызов другого скрипта по имени |
| `log(...)` | — | строка в лог запуска |
| `console.log` / `console.warn` / `console.error` | — | строки в лог с соответствующим уровнем |
| `now()` | — | `Date.now()` |
| `sleep(ms)` | — | promise-пауза, ограниченная таймаутом |
| `args` | — | массив аргументов запуска (JSON) |

Примечание по `log`: при одном аргументе пишется уровень `info`; при двух
и более первый аргумент трактуется как уровень (обрезается до 32
символов), остальные склеиваются в сообщение. `console.log` использует ту
же функцию.

### `vars`

- Файл `<data-dir>/script-vars.json` (атомарная запись через временный
  файл, права `0600`; каталог `0700`).
- Если `dataDirectory` не задан, используется process-wide in-memory
  fallback (`fallbackVars`), без сохранения на диск.
- Имя: `/^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/`.
- Значение: конечное число, строка или boolean.
- Лимиты: сериализованный JSON до `256 * 1024` символов и до `1_000`
  ключей.

## 5. Файлы скрипта

Файлы скрипта лежат отдельно от остальных данных:

```text
<data-dir>/script-files/<id скрипта>/
```

Если у запуска нет `scriptId` (ad-hoc `/scripts/run`), подкаталог берётся
из имени скрипта (санитизировано `[A-Za-z0-9._-]`, до 64 символов) или
`adhoc`. Без `dataDirectory` базой становится `tmpdir()`. Корневой каталог
`script-files` и каталог скрипта создаются с `0700`, оба проверяются через
`lstat` — символические ссылки и не-каталоги запрещены.

Ограничения:

- имя файла: `/^[A-Za-z0-9._-]{1,64}$/`; запрещены `.`, `..`, `/`, `\` и
  абсолютные пути;
- только обычные файлы: `lstat` отклоняет симлинки и не-файлы;
- размер одного файла — до `1 МБ` (чтение и запись);
- общая квота каталога — `permissions.files.quotaMb` (по умолчанию 5 МБ,
  максимум 64 МБ); при записи существующего файла его прежний размер не
  учитывается;
- запись атомарная: временный `.tmp-<pid>-<hex>` (`0600`) + `rename`;
- `files.list()` отдаёт только обычные файлы, подходящие под шаблон имени,
  исключая `.tmp-*` и симлинки;
- `files.remove()` для отсутствующего файла возвращает `false`.

## 6. HTTP

`http.enabled` обязателен. Метод запроса должен входить в
`permissions.http.methods`. Поддерживаются только схемы `http:` и `https:`.

### Allowlist и SSRF

- Хост проверяется по `permissions.http.allow`: точное совпадение хоста
  (без учёта регистра), шаблон `*.domain` (только поддомены, без самого
  apex-домена) и опциональный порт; для схем без порта используются
  `80`/`443`.
- Хост метаданных `169.254.169.254` запрещён всегда, даже если попал в
  allowlist (`permission denied: http.host`).
- Проверка выполняется для начального URL и заново для каждого редиректа.
- Отдельного DNS-резолва и блокировки приватных IP-диапазонов в коде нет:
  защита строится на allowlist, ограничении схемы и запрете metadata-хоста.

### Редиректы и лимиты

- `redirect: 'manual'`; обрабатываются `301/302/303/307/308` с
  `Location`, не более **4** редиректов; каждый новый URL проходит ту же
  проверку схемы и allowlist.
- Для `303` и для `301/302` после `POST` метод меняется на `GET`, тело
  отбрасывается, заголовки `content-type` и `content-length` удаляются.
- Таймаут одного запроса: по умолчанию `8_000` мс, допустимо
  `100..10_000` мс; отмена через `AbortController`.
- Тело запроса — до `64 * 1024` байт; ответ — до `1 МБ` (стрим
  обрывается при превышении).
- Заголовки запроса `cookie`, `host`, `content-length`, `connection`,
  `transfer-encoding` отбрасываются; из ответа скрываются `set-cookie`,
  `cookie`, `authorization`, `proxy-authorization`.
- Тело для `GET`/`HEAD` не отправляется; объекты/массивы сериализуются в
  JSON и получают `content-type: application/json`, если он не задан.

Успешный ответ: `{ ok: true, status, headers, text, json? }`; `json`
заполняется, если `content-type` содержит `json` или текст начинается с
`[`/`{` и парсится. Сетевые ошибки, таймаут, превышение лимита ответа и
редиректы возвращают `{ ok: false, error }`; нарушение прав, схемы,
метода и размера тела запроса бросает ошибку.

## 7. Вызов скриптов

`call(name, ...args)` и `scripts.call(name, ...args)` используют один RPC
`scripts.call`:

1. Требуется `permissions.scripts.call`; имя должно быть в
   `permissions.scripts.allow` (или там указан `*`).
2. Проверяется рекурсия: имя не должно уже встречаться в `callStack`.
3. Проверяется глубина: `depth < 4` (`MAX_CALL_DEPTH`).
4. Остаток общего бюджета: `deadline - Date.now()`; если он истёк,
   возвращается `{ ok: false, error: { kind: 'timeout', ... } }`.
5. Аргументы после имени сериализуются в JSON (до `16 КБ`).
6. Скрипт ищется в хранилище по имени; отсутствующий или отключённый
   (`enabled === false`) скрипт возвращает ошибку в результате.
7. Права цели — `intersectPermissions(permissions вызывающего, права цели)`.
8. Таймаут цели — минимум из её таймаута и остатка бюджета (не меньше
   `100` мс, но не больше собственного лимита); память — из её лимита.
9. Цель запускается как вложенный запуск (`depth + 1`, тот же
   `dataDirectory`, `callStack` с именем текущего скрипта, `args`).
10. Результат: успех — `{ ok: true, result, logs, durationMs }`, ошибка —
    `{ ok: false, error, logs, durationMs }`.

## 8. API маршруты `/api/v1/scripts`

Маршруты подключаются в `server/app/router.ts` только при наличии
`ScriptRuntime` (`scriptRunnerPath` передан в `createHub`). При включённой
аутентификации весь `/api/v1` закрыт `requireSameOrigin`, `requireAuth` и
`requirePasswordChanged`; дополнительно операции изменения и запуска
проверяют роль администратора локальным `hasAdminAccess` (без настроенной
аутентификации запрос пропускается, иначе требуется `auth.role === 'admin'`,
иначе `403 {"error":"admin role required"}`).

| Метод и путь | Доступ | Поведение |
|---|---|---|
| `GET /api/v1/scripts` | сессия | `{ scripts }` — все записи хранилища |
| `POST /api/v1/scripts` | админ | создание, `201 { script }` |
| `PATCH /api/v1/scripts/:id` | админ | обновление полным объектом `scriptInput`, `{ script }` |
| `DELETE /api/v1/scripts/:id` | админ | удаление, `{ script: removed }` |
| `POST /api/v1/scripts/:id/run` | админ | запуск сохранённого скрипта, `{ result }` |
| `POST /api/v1/scripts/run` | админ | запуск ad-hoc кода из body, `{ result }` |

Валидация `scriptInput`: `name` — 1..64 символа после `trim`; `code` —
непустая строка до `256_000` символов; `timeoutMs` зажимается в
`100..30_000` (по умолчанию `2_000`); `memoryMb` — в `8..64` (по умолчанию
`16`); `enabled` — boolean, по умолчанию `true`; `permissions`
нормализуются. Для ad-hoc запуска проверяется конечность `timeoutMs` и
`memoryMb`, права нормализуются; пустой код отклоняет рантайм.

## 9. UI студии скриптов

Страница `/scripts/` (`frontend/pages/scripts/index.vue`) использует общие
компоненты `vuesp-components@7.0.2`:

- `vuesp-components/components`: `ScriptStudioToolbar`, `ScriptStudioMetrics`,
  `ScriptStudioTabs`, `ScriptStudioLogs`, `ScriptDeleteDialog`,
  `ScriptRenameDialog`, `ScriptDiscardDialog`, `VCard`, `VCheckbox`,
  `VTextField`, `downloadBlob`, `isValidScriptName`,
  `SCRIPT_NAME_MAX_LENGTH`, `SCRIPT_STATE`;
- `vuesp-components/script`: `BytecodeEditor`; типы
  `CapabilityManifest`, `CompileError` — из
  `vuesp-components/script/core`.

Возможности страницы:

- список сохранённых скриптов (до `MAX_SCRIPTS = 50`), создание, выбор,
  переименование, удаление с подтверждением;
- редактирование кода в `BytecodeEditor` с manifest (`maxCodeBytes:
  256_000`, `maxScripts: 50`, функции `getEntity`, `setEntity`,
  `queryHistory`, `call`, `log`, `now`, `sleep`; подсказки также
  включают `devices`, `entities`, `state`, `vars`, `files`, `http`,
  `scripts`, `console`, `args`, `JSON`, `Math`);
- сохранение (`POST`/`PATCH`), запуск (`POST /:id/run`), защита от
  несохранённых изменений (`ScriptDiscardDialog`), перезагрузка списка;
- импорт `.js`/`.txt` и скачивание `.js`;
- панель настроек: `enabled`, права `entities`/`history`/`vars`/`files`
  (включая квоту), `http` (enabled/allowlist/методы), `scripts`
  (call/allowlist), лимиты timeout/memory; итоговые ограничения применяет
  сервер;
- метрики (количество сохранённых, ID, лимиты, сводка прав, последний
  запуск/ошибка) и панель логов с очисткой.

Отдельного API отмены выполнения на сервере нет: кнопка «Остановить все»
в тулбаре сбрасывает локальные индикаторы запуска и ошибок в UI.

## 10. Примеры скриптов

`ensureScriptExamples` при старте хаба создаёт недостающие примеры по
имени (существующие не перезаписывает). Всего 6 примеров:

| Имя | Что показывает | Права |
|---|---|---|
| `hello` | список устройств через `devices()` | по умолчанию (read-only) |
| `entities` | первые сущности через `entities()` | по умолчанию |
| `vars_counter` | счётчик запусков в `vars` | `vars.write: true` |
| `file_counter` | счётчик в личном файле `counter.txt` | `files.read/write: true`, `quotaMb: 5` |
| `http_check` | GET к `https://example.com` | `http.enabled: true`, `allow: ['example.com']`, `methods: ['GET']` |
| `call_demo` | вызов скрипта `hello` | `scripts.call: true`, `allow: ['hello']` |

Создаются с `timeoutMs: 2_000`, `memoryMb: 16`, `enabled: true`.

## Связанные документы

- [shared-code-ru.md](./shared-code-ru.md) — общие компоненты и пакеты.
- [actualization-2026-12-ru.md](./actualization-2026-12-ru.md) — статус
  актуализации hub.
