# Актуализация `vuesp-hub` под Vuesp 6.7

Статус: принято, реализация начата 2026-12-05.

Документ фиксирует целевую архитектуру после отказа от обратной совместимости.
Старые прошивки, старые схемы данных hub и старые установки не поддерживаются.

## 1. Контекст

- `vuesp` — 6.7.2, бинарный протокол версии 2.
- `vuesp-components` — 6.2.6.
- `vuesp-dashboard-core` — 0.3.1.
- `vuesp-struct` — 2.0.1.
- `vuesp-hub` долгое время жил на `vuesp-components@5.x` и содержал legacy-ветки:
  digest-auth, discovery `command=98`, старые Modbus-структуры, миграции
  `cameras.json`, `alisa.json` и `auth.json`.

Решение: hub синхронизируется с текущим Vuesp, legacy удаляется, данные
существующих установок не мигрируются.

## 2. Решения

### 2.1. Только Vuesp 6.7.2, protocol v2

- Hub понимает только актуальный формат `/default.json` и `vuesp-struct`.
- `KEY.SERIALPORT`, `KEY.MODBUSBANK`, новый `ModbusProfile` и Ethernet-поля
  `Settings`/`Info` обязательны.
- Legacy discovery `command=98`, digest-auth fallback и старые Modbus-модели
  удаляются.
- `parseLegacyDashboard` переименовывается в `parseDashboard`; текущий формат
  dashboard 6.x сохраняется.

### 2.2. Данные hub — с нуля

- SQLite/JSON-схемы hub можно менять без миграций.
- Старые установки не сохраняются.
- Версия hub поднимается до `2.0.0`, потому что совместимость не сохраняется.

### 2.3. Нативные страницы устройства

Hub больше не показывает интерфейс устройства через iframe. Общий слой
device UI выносится в `vuesp-components` (subpath `/device`):

```text
vuesp-components/device
├── types.ts                 IDeviceTransport, IDeviceSession, IDeviceProtocol
├── useDeviceSession.ts      подписка на state/messages, send, files
├── ServiceSettings.vue
├── ServiceGPIO.vue
├── ServiceStorage.vue
├── ServiceModbus.vue
├── ServiceSerial.vue
└── ScriptStudio*.vue
```

Контракт транспорта:

```ts
interface IDeviceTransport {
  readonly protocol: IDeviceProtocol;
  send(key: string, data?: Record<string, unknown>): Promise<void>;
  onMessage(listener: (message: IDeviceMessage) => void): () => void;
  getState(): IDeviceState;
  requestFiles(path: string): Promise<unknown>;
}
```

- `vuesp/vue` реализует `WebSocketTransport` (прямое подключение к `/esp`).
- `vuesp-hub/frontend` реализует `HubTransport` (Socket.IO к hub, hub
  проксирует команды в устройство).
- Компоненты не знают, откуда пришли данные: iframe и прямые WebSocket-вызовы
  из UI устройства больше не нужны.

### 2.4. Dashboard

- Hub использует тот же реестр карточек, что и `vuesp`.
- `CardChart` выносится из `vuesp/vue` в `vuesp-components`.
- `dashboard-preview` замораживается и не переписывается в этой задаче;
  проверяется только отсутствие регрессий после обновления UI-кита.

### 2.5. Протоколы

Официальные real-time протоколы живут в core, внешние интеграции — в модулях.

| Протокол | Где | Статус |
|---|---|---|
| Vuesp WS | core | единственный родной протокол |
| Modbus RTU/TCP | core | официальный адаптер |
| MQTT | core | официальный адаптер |
| ESP-NOW | core | через Vuesp-бридж, отдельного радио в hub нет |
| Matter | модуль | позже |
| Яндекс, камеры | модули | уже так |

### 2.6. Модули

- `vuesp-modules` обновляется до `vuesp-components@6.2.6`.
- Манифесты новых модулей используют `apiVersion: 2`.
- Каталог, `.vmod`, SHA-256 и установка остаются обязательными.
- Модулям не даётся прямой доступ к `ObjectRegistry`; взаимодействие — через
  ModuleHost gateway.
- Если модулю нужны объекты/действия, добавляется явный gateway-контракт, а не
  импорт внутренних сервисов.

### 2.7. Оболочка и дизайн

- Все страницы hub переводятся на `vuesp-components@6.2.6`.
- Карточки — только `VCard`.
- Подтверждения — `VDialog`/`AppDialog`, без `window.confirm`.
- Иконочные кнопки — с `aria-label` и `title`.
- Отступы — по шкале 4 px.
- `SerialConsole` заменяет локальный `BlockSerial`.
- Modbus-страницы используют общие `Modbus*`-компоненты.

## 3. Порядок работ

1. Зафиксировать контракты `vuesp-components/device`.
2. Вынести `CardChart` и реестр карточек.
3. Перевести `vuesp/vue` на общий device-слой без изменения поведения.
4. Перевести `vuesp-hub` на общий device-слой, убрать iframe.
5. Удалить legacy в сервере hub.
6. Обновить модули и каталог.
7. Добавить CI, обновить документацию, выпустить `2.0.0`.

## 3.1. Статус на 2026-12-05

- `vuesp-components@6.3.0-dev` получил subpath `/device`, `ServiceGPIO`
  и `ServiceSerial`.
- `vuesp/vue` использует общий GPIO и serial через тонкие обёртки.
- `vuesp-hub` получил нативные страницы `/device/:ip/`, `/device/:ip/dashboard/`,
  `/device/:ip/gpio/`, `/device/:ip/serial/`, `/device/:ip/storage/`, `/device/:ip/settings/`,
  `/device/:ip/modbus/` и `/device/:ip/script/`.
- Общий `DeviceDashboard` используется и на глобальном `/dashboard/`, и на
  странице конкретного устройства.
- Добавлен `GET|POST|DELETE /api/v1/device/:id/http/*` для запросов к
  устройству с credentials из реестра; multipart проходит без потери файла.
- Iframe для страниц устройства больше не используется.
- Удалены `frontend/pages/device/[...path].vue`, `/api/v1/device/:id/ui/`,
  `/proxy`, `sendFrameMessage` и зависимость `@mhoc/axios-digest-auth`.
- `vuesp-components@6.3.0` опубликован; lock-файлы `vuesp`, `vuesp-hub` и
  `vuesp-modules` обновлены, чистый `npm ci` проходит.
- Добавлен CI `vuesp-hub`: install, typecheck, lint, tests, build:hub,
  smoke:hub.

## 3.2. Статус на 2026-12-25

- Версии: `vuesp-hub` 2.0.1, `vuesp-components@7.0.2`, `vuesp` 7.0.1;
  добавлена зависимость `quickjs-emscripten@^0.32.0`.
- Студия скриптов hub переведена на общие `ScriptStudio*`
  (`ScriptStudioToolbar`, `ScriptStudioMetrics`, `ScriptStudioTabs`,
  `ScriptStudioLogs`, диалоги) и `BytecodeEditor` из `vuesp-components`.
  Страница `/scripts/` без алертов и подзаголовка, с панелью прав/лимитов
  и панелью логов.
- Серверный раннер скриптов заменён с `node:vm` на QuickJS-WASM в
  изолированном дочернем процессе (отдельный процесс на каждый запуск),
  с лимитами времени/памяти/стека и общим бюджетом запусков; права по
  умолчанию read-only; файлы скрипта вынесены в отдельный каталог с квотой;
  HTTP разрешён только по allowlist; вызов других скриптов идёт с
  пересечением прав. Подробности — в
  [scripts-sandbox-ru.md](./scripts-sandbox-ru.md).
- При старте сидятся 6 примеров скриптов (`hello`, `entities`,
  `vars_counter`, `file_counter`, `http_check`, `call_demo`); мутации и
  запуск через API требуют роль `admin` (при включённой аутентификации).
- Страница `/files/` — пустая заглушка. Корневое меню:
  Главная → Панель → Настройки → Файловая система → Скрипты. Уведомления —
  «Удалить все». Dashboard предупреждает о дублирующихся ID плиток.
- Frontend-страницы `areas` и `panels` удалены (`frontend/pages/areas/`,
  `frontend/pages/panels/`), при этом backend-маршруты `/api/v1/panels` и
  `/api/v1/areas` в `server/app/router.ts` и legacy-панель мобильного API
  (`GET /api/v1/mobile/panels/:id`, режим `web` в
  `GET /api/v1/mobile/display/:deviceId`) остаются.

## 4. Критерии готовности

- Hub работает с Vuesp 6.7.2 без legacy-веток.
- Нативная страница устройства открывается в hub без iframe.
- Dashboard показывает все типы плиток, включая `chart`.
- `vuesp-modules` собирается на `6.2.6`, каталог устанавливается.
- `typecheck`, `lint`, `test`, `build:hub`, `smoke:hub` и UI smoke проходят.
- Светлая и тёмная тема проверены.
- `dashboard-preview` не сломан.

## 5. Риски

- Перенос service-страниц в `vuesp-components` затрагивает два репозитория и
  требует аккуратной проверки в `vuesp`.
- Нативные страницы устройства зависят от стабильного `HubTransport`.
- Отказ от миграций означает потерю данных старых установок hub.
- `vuesp-modules` сейчас не git-репозиторий; перед релизом нужно определить
  источник истины.
