# Android-информер и phone-адаптер

Android-приложение `vuesp-app` в режиме «Информер» подключается к локальному
Vuesp Hub по WebSocket `/ws/phone` и представляется как устройство с raw
32-битным decimal ID (без префиксов, диапазон `1..0xfffffffe`). На стороне
хаба это `PhoneAdapter` (`protocol: phone`, `mode: push`), WebSocket-эндпоинт
`server/modules/adapters/sockets/phoneSocket.ts` и общий контракт в
`shared/phone.ts`. ID телефона валидируется `parsePhoneDeviceId` и хранится
как decimal-строка (`"1001"`).

Работает локальный режим без аккаунта: телефон находит хаб по UDP-бекону и
получает локальный LAN-токен. Аккаунт Vuesp нужен только для личного кабинета,
облака и внешних сервисов.

## Подключение и авторизация

1. Телефон находит локальный хаб по UDP-бекону `12346` и спаривается через
   `POST /api/v1/mobile/session`. Без `accessToken` (а также при пустом,
   слишком коротком или отклонённом облаком токене) хаб выдаёт долгоживущий
   локальный mobile-токен. Если пользователь вошёл в аккаунт и хаб привязан к
   облаку, переданный Vuesp access token проверяется через backend.
2. В настройках `Устройства → Информер → Настроить` приложение сохраняет URL
   локального хаба и этот токен и запускает foreground-сервис.
3. Сервис открывает WebSocket `ws://<hub>/ws/phone` (для HTTPS — `wss://`) с
   заголовком `Authorization: Bearer <mobile-токен>`.

Эндпоинт принимает токен также в query `?token=<mobile-токен>` (для клиентов
без заголовков). Токен проверяется через `cloud.verifyMobileToken(token)`; без
токена, с неверным токеном или при ошибке проверки хаб отвечает
`HTTP/1.1 401 Unauthorized` до upgrade. Сокет поднимается, когда в хабе
зарегистрирован `PhoneAdapter` и доступен cloud-сервис хаба (локальный, не
облачная привязка); облачной ретрансляции нет — телефон и хаб должны быть в
одной локальной сети.

## Локальный режим без аккаунта

### Discovery устройств и информер

Android-информер **не участвует в UDP-discovery**: он не рассылает анонс и не
должен появляться в результатах сканирования сети. Информер подключается к
хабу сам через WebSocket `/ws/phone` (см. выше), а телефон находит хаб по
UDP-бекону `12346`.

Discovery на UDP-порту `12345` (`DEVICE_DISCOVERY_PORT`) служит только для
vuesp-устройств (ESP и Android-устройств с HTTP API). Формат анонса — ровно
8 байт, обратной совместимости со старым 5-байтным `0x01` нет:

| Байт | Поле |
| --- | --- |
| `[0]` | тип пакета `0x07` |
| `[1..4]` | device id, big-endian `uint32` (`1..0xfffffffe`) |
| `[5]` | kind: `1` = `esp` (`vuesp_esp`, HTTP-порт по умолчанию 80), `2` = `android` (`vuesp_android`, HTTP-порт по умолчанию 8080) |
| `[6..7]` | HTTP-порт, big-endian `uint16` (`1..65535`) |

### Распознавание и сканирование

Хаб слушает UDP-порт `12345` в `scanDevices`
(`server/modules/devices/api/vuespController.ts`) и разбирает анонсы через
`decodeVuespAnnouncement` (`vuespDiscovery.ts`). Функция принимает ровно
8-байтный пакет типа `0x07` с известным `kind`, портом `1..65535`,
корректным IP-адресом отправителя и `deviceId` в диапазоне `1..0xfffffffe`.
Старый 5-байтный `0x01`, пакеты informer/legacy phone, пакеты другой длины,
неизвестный `kind`, нулевой порт, нулевой и максимальный ID игнорируются.
Результат имеет единый формат `IDiscoveredDevice`:

```json
{
  "command": 98,
  "firmware": [0, 0, 0],
  "deviceId": 1001,
  "name": "vuesp-000003E9",
  "ip": "192.168.1.20",
  "source": "announce",
  "kind": "esp",
  "port": 80
}
```

`GET /api/v1/device/scan/` возвращает массив `IDiscoveredDevice[]`, в котором
только устройства; телефон/информер в результаты не подмешивается.

На странице `/device/list/` кнопка «Сканировать сеть» запрашивает
`/device/scan/`, после чего `mergeDiscoveredDevices`
(`frontend/utils/deviceDiscovery.ts`) убирает уже зарегистрированные
устройства. Дедупликация и сопоставление с реестром учитывают `kind` и
`port`: один и тот же IP или ID с другим `kind`/портом считается другим
устройством. Регистрация phone-записей на результаты сканирования не влияет.

UI `/device/list/` показывает у найденного устройства тип (`ESP`/`Android`),
порт, `IP · deviceId · firmware`; ссылка открывается через
`getDeviceWebUrl(ip, port)` с корректными скобками для IPv6. Кнопка
добавления открывает `DialogAddDevice` с типом (только чтение) и
редактируемым портом из анонса. Запись создаётся `POST /api/v1/device` с
`{ kind, port, deviceId, name, ip, username, password }`, где `kind` и `port`
сохраняются в реестре и используются при подключении (`ws://host:port/esp`,
`http://host:port/default.json`, `http://host:port/fs?file=...`).

Phone-запись (`protocol: 'phone'`) по-прежнему создаётся с
`{ protocol: 'phone', deviceId, name, ip }`, сохраняется с `kind: 'phone'` и
портом по умолчанию `8080`, без секретов, а `firmware` в записи пустой.
`DialogAddDevice` для `protocol: 'phone'` показывает только имя и
нередактируемый `deviceId`, без полей IP, типа, порта, логина и пароля.

Отдельных страниц `/device/informers/*` и маршрутов `/api/v1/informers` в
UI и коде нет; общий список устройств и объектов доступен на `/device/list/`
и `/device/objects/`.

### Локальная mobile-сессия

`POST /api/v1/mobile/session` принимает необязательный `accessToken`:

- пустой или короче 16 символов токен → локальная сессия без обращения к
  облаку (`cloud.localMobileSession()`);
- облако не настроено или проверка/запрос в облако завершились ошибкой →
  локальная сессия;
- валидный access token при облачной привязке → сессия с `userId`/`userName`
  пользователя из облака.

Локальная сессия выдаётся через `issueMobileToken('local', 'Local', ...)` с
`hubId` привязанного хаба, а без облачной привязки — с локальным `localHubId`.
Полученный Bearer-токен затем проверяется `verifyMobileToken` для
`/api/v1/mobile/hub`, `/api/v1/mobile/devices/:deviceId/action` и `/ws/phone`.

Хаб с доступным cloud-сервисом раз в 5 секунд рассылает UDP-бекон на порт
`12346` (`255.255.255.255`) с `type: "vuesp-hub"`, `hubId` (привязанного или
локального), именем, портом и версией `1`. Приложение `LocalHubDiscovery`
слушает `12346` и автоматически спаривается с найденным хабом, если
сохранённого токена ещё нет.

### Хранение токенов и LAN trust

- Локальные и облачные mobile-токены хранятся в `mobile.json` в каталоге
  данных хаба (права `0600`, каталог `0700`). В файле лежат только SHA-256
  хеши токенов, `userId`, `userName`, `createdAt`; сохраняются последние 20
  записей. У локальных токенов `userId: "local"`, `userName: "Local"`.
- В приложении локальный токен хранится в `SharedPreferences` под ключом
  `vuesp.localHub.<hubId>`. Выход из аккаунта не сбрасывает эти локальные
  сессии, поэтому информер и хабы продолжают работать без входа.
- **Безопасность LAN trust.** `POST /api/v1/mobile/session` без access token
  доступен любому устройству в локальной сети, а LAN API хаба работает по
  HTTP без TLS. Любой узел в той же сети может получить локальный
  mobile-токен и управлять хабом. Используйте только доверенную локальную
  сеть, не публикуйте порт хаба в интернет и не делайте port forwarding.
  После получения токен долгоживущий; для отзыва удалите запись из
  `mobile.json` или ограничьте доступ к каталогу данных хаба.

`hello` принимает `deviceId` строкой или числом — raw 32-битный decimal ID
(`parsePhoneDeviceId`, `1..0xfffffffe`). Ответ `hello_ack` возвращает тот же
raw decimal ID строкой. Невалидный ID (ноль, `0xffffffff` или значение больше
`0xfffffffe`, дробное, недесятичное, с префиксом) отклоняется ошибкой
`deviceId must be an unsigned 32-bit integer` без регистрации устройства.
Повторный `hello` с тем же ID переиспользует устройство и закрывает
предыдущее соединение; смена ID на одном транспорте снимает привязку со
старого устройства. При разрыве соединения устройство помечается offline, а
его сущности получают статус `stale`.

`PhoneAdapter` регистрирует устройство в `ObjectRegistry` с raw ID
(`deviceId: "1001"`, `source: "adapter:phone"`), IP из remote address
соединения или телеметрии; имя берётся из `name`, иначе из `model`, иначе
`Android <deviceId>`.

## Протокол WebSocket

Все сообщения — JSON-объекты с полем `type`. Невалидный JSON, объект без
`type` или неизвестный тип получают ответ `{"type":"error","error":"..."}`.

### Клиент → хаб

| `type` | Поля | Назначение |
| --- | --- | --- |
| `hello` | `v?`, `deviceId` (обязателен: string или number, raw 32-битный ID), `name?`, `model?`, `android?`, `app?` | Регистрирует устройство и привязывает транспорт; в ответ приходит `hello_ack`. Обязателен до телеметрии. |
| `telemetry` | `at?`, `system?`, `sensors?` | Частичное обновление состояния; присланные поля мержатся с предыдущими. |
| `command_result` | `requestId`, `ok`, `error?` | Ответ на команду хаба; при `ok: true` адаптер сразу обновляет `screen_brightness`, `tts` или `message`. |
| `ping` | — | Проверка связи; хаб отвечает `pong`. |

Структура `telemetry`:

- `system.battery`: `{ level?: number (0..100), charging?: boolean, temperatureC?: number }`
- `system.screen`: `{ on?: boolean, brightness?: number (0..100) }`
- `system.network`: `{ wifiRssiDbm?: number, wifiSsid?: string, ip?: string }`
- `system.memory`: `{ usedMb?: number, totalMb?: number }`
- `system.storage`: `{ usedMb?: number, totalMb?: number }`
- `system.uptimeMs?`, `system.lastTts?`, `system.lastMessage?`
- `sensors.light?`, `sensors.proximity?`,
  `sensors.accelerometer?: { x?: number, y?: number, z?: number }`

### Хаб → клиент

| `type` | Поля | Назначение |
| --- | --- | --- |
| `hello_ack` | `deviceId`, `name` | Подтверждение регистрации с raw decimal `deviceId`. |
| `command` | `requestId`, `entityKey`, `value` | Команда устройству; клиент обязан ответить `command_result`. |
| `pong` | — | Ответ на `ping`. |
| `error` | `error` | Ошибка протокола или невалидное сообщение. |

Команда ждёт `command_result` не дольше `commandTimeoutMs` (по умолчанию
4000 мс). При закрытии транспорта ожидающие команды завершаются ошибкой
`Device disconnected`, а команды на offline-устройство отклоняются сразу.
Неизвестные и read-only сущности, а также значения неверного типа
отклоняются адаптером до отправки по сокету.

## Сущности и команды

Сущности появляются в реестре объектов после `hello` под raw `deviceId`
(например, `"1001"`). Значение `get` есть только после первого `telemetry` с
этим полем; у read-only сущностей `set` не публикуется и в UI управления нет.

| `entityKey` | Название | Тип | `writable` | Значение / команда |
| --- | --- | --- | --- | --- |
| `battery_level` | Заряд | `info` / `sensor` | нет | число, display `N %` |
| `battery_charging` | Зарядка | `info` / `binary_sensor` | нет | boolean, display `Да`/`Нет` |
| `battery_temperature` | Температура батареи | `info` / `sensor` | нет | число, display `N.N °C` |
| `screen_brightness` | Яркость экрана | `dimmer` | да | `min 0`, `max 100`, `step 1`, `unit %`, `ack: state`; принимает число 0..100 (округляется и ограничивается), на телефоне нужен `WRITE_SETTINGS` |
| `wifi_rssi` | Wi-Fi | `info` / `sensor` | нет | число, display `N dBm` |
| `light` | Освещённость | `info` / `sensor` | нет | число, display `N lx` |
| `tts` | Озвучка | `input` / `text` | да | `ack: none`; непустая строка, показывается последнее значение |
| `message` | Сообщение | `input` / `text` | да | `ack: none`; строка, показывается последнее значение |

## Управление информером

Управление информером идёт через общий раздел «Объекты» —
`/device/objects/`. Там перечислены все устройства реестра объектов, включая
`PhoneAdapter` с raw `deviceId`; в строке устройства видны онлайн-статус, IP,
`deviceId` и число сущностей, а в таблице — значение и статус каждой
сущности.

Для доступных writable-сущностей выводится общий компонент
`frontend/components/device/ObjectControl.vue`:

- `dimmer` — ползунок с шагом и единицей из `constraints` (для
  `screen_brightness` — 0..100 %);
- `input` — текстовое поле и кнопка отправки (для `tts` и `message`);
- `button` — кнопка переключения (для сущностей типа `button` других адаптеров).

Команда уходит запросом `POST /api/v1/actions` с JWT-авторизацией хаба и raw
`deviceId` в теле:

```json
{
  "deviceId": "1001",
  "entityKey": "screen_brightness",
  "value": 60
}
```

Поле `requestId` необязательно. Роли `viewer` получают `403`. Ответ имеет
формат `{ requestId, status, pending, commands, error?, at }`, где `status` —
`accepted`, `confirmed`, `failed` или `timeout`. Для `screen_brightness`
(`ack: state`) хаб ждёт обновления состояния сущности и возвращает
`confirmed`; для `tts` и `message` (`ack: none`) — `accepted` после
подтверждения от телефона. Ошибка и ожидание показываются прямо в строке
сущности.

Отдельной страницы информера и маршрутов `/api/v1/informers` больше нет:
управление и настройка выполняются через общий реестр объектов и config store.

## Веб-панель информера

Настройка экрана информера хранится в config store хаба в секции
`informerDisplays` (одна запись на raw `deviceId` телефона, decimal-строка):

```json
{ "deviceId": "1001", "mode": "tiles" | "preview" | "web", "panelId": null | 1 }
```

Режимы:

- `tiles` — нативные плитки устройства в приложении;
- `preview` — панель превью по раскладке `/dashboard-preview/`;
- `web` — legacy-панель: frontend-страницы `/panels/:id` в hub больше нет
  (удалена), данные панели и зон остаются на API (`/api/v1/panels`,
  `/api/v1/areas`), а отображение идёт через `/display/:id` (мобильная
  страница `frontend/display/index.html`); в мобильном ответе для этого
  режима сохраняется `panelId`.

Админских HTTP-маршрутов для чтения/записи `informerDisplays` и UI-блока
настройки экрана информера сейчас нет. Записи секции ведутся через config
store хаба; мобильное приложение получает только готовую настройку.

### Синхронизация раскладки dashboard-preview

Раскладка страницы `/dashboard-preview/` хранится в config store хаба в
секции `dashboardPreview` и доступна через API админской сессии хаба:

- `GET /api/v1/dashboard-preview/` — `{ tiles }` текущей раскладки или
  `{ tiles: null }`, если она ещё не сохранена;
- `PUT /api/v1/dashboard-preview/` — сохраняет `{ tiles }` (до 100 плиток;
  у плитки обязательны `id`, `type`, `w`, `h` от 1 до 24, опционально `x`,
  `y` и `config`).

При первом открытии страницы локальная раскладка из `localStorage` (ключ
`vuesp.hub.dashboardPreview.v4`) мигрирует в хаб; если локальной раскладки
нет, страница загружает её из хаба. После перетаскивания, изменения размера,
добавления/удаления плитки, сброса раскладки или изменения настроек плитки
раскладка сохраняется и в хаб, и локально.

### Mobile API и страница панели

Для приложения хаб отдаёт настройку через mobile-маршрут (требуется
mobile-токен):

```text
GET /api/v1/mobile/display/:deviceId
```

`:deviceId` — raw ID телефона (decimal-строка, `1001`); пробелы по краям
обрезаются, пустой ID возвращает `400`. Запись ищется в `informerDisplays`
по строковому совпадению `deviceId`. Ответ — `{ deviceId, mode, panelId }`.
Для режима превью возвращается `{ deviceId, mode: "preview", panelId: null }`
без проверки раскладки. Если настройки нет, она невалидна или выбранная
legacy-панель удалена, возвращается откат на плитки
`{ deviceId, mode: "tiles", panelId: null }`.

Раскладка превью отдаётся mobile-маршрутом:

```text
GET /api/v1/mobile/preview
```

Ответ — `{ tiles }` из секции `dashboardPreview` (или `{ tiles: null }`).

В режиме превью приложение открывает в WebView URL с raw `deviceId`:

```text
/display/preview/?token=<mobile-токен>&deviceId=1001
```

Страница `/display/preview/` — отдельная лёгкая standalone-страница
(`frontend/display/preview.html`, `preview.css`, `preview.js`, копируются в
`dist/web/display/` при сборке и отдаются в `server/app/server.ts` до
маршрута `/display/:id/` и SPA-fallback). Она использует plain CSS/JS без
Tailwind 4, поэтому работает в старых Android WebView (например Chromium 81
на Android 10). Вход в хаб не требуется: страница авторизуется mobile-токеном
из query и раз в 1500 мс запрашивает `GET /api/v1/mobile/preview`. Если
раскладка пуста, страница показывает демонстрационную раскладку.

Плитки те же, что на `/dashboard-preview/`: `bms`, `info`, `chart`,
`switch`, `button`, с теми же демо-данными. Сетка адаптивная:

- при ширине `>= 1000px` — 12 колонок с точными `x/y/w/h`;
- при ширине `>= 640px` — 6 колонок;
- на телефоне `< 640px` — 4 колонки: BMS на всю ширину, `info`/`chart` и
  `switch`/`button` по половине.

Legacy-режим `mode: "web"` по-прежнему открывает `/display/<panelId>/`
(`frontend/display/index.html`, `display.css`, `display.js`): страница
опрашивает снимок панели и сущностей (`GET /api/v1/mobile/panels/:id`), а
действия отправляет через `POST /api/v1/mobile/action` с
`{ deviceId, entityKey, value }` (источник `ui`).

### Приложение vuesp-app

- В режиме превью приложение показывает WebView на весь экран; поверх
  остаются кнопка выхода из информера и нативный баннер сообщений.
- Настройка экрана перечитывается периодически (раз в 2 секунды); при
  недоступности хаба или отсутствии валидной настройки приложение
  откатывается на прежние нативные плитки.
- Настройка запрашивается с raw 32-битным ID телефона
  (`GET /api/v1/mobile/display/<rawId>`); режим и раскладка задаются на
  стороне хаба.

### Как включить

1. В хабе откройте «Панель (превью)» (`/dashboard-preview/`) и соберите
   раскладку из плиток — она сохранится в `dashboardPreview`.
2. Запишите настройку `informerDisplays` для raw ID телефона
   (`{ deviceId: "1001", mode: "preview", panelId: null }`) в config store
   хаба; отдельного UI/API для этой записи сейчас нет.
3. Телефон подхватит настройку через пару секунд.

Проверено на реальном телефоне (Mi A2 Lite, Android 10, WebView 81): плитки
превью (BMS, Информация, График, Переключатель, Кнопка) отображаются сеткой.

### Ограничения

- Пока используются демо-данные, как на `/dashboard-preview/`: реальные
  привязки плиток к сущностям и устройствам — следующий шаг. Переключатель и
  кнопка работают локально в демо-режиме.
- Tailwind 4 в старом Android WebView не поддерживается; для телефона
  используется standalone-страница без Tailwind.
- Режим работает только через локальный хаб в той же сети; без доступного
  хаба страница панели не загрузится и приложение откатится на плитки.
- Отдельного admin API/UI для настройки `informerDisplays` нет: секция
  читается мобильным маршрутом из config store, а записывается вне
  веб-интерфейса хаба.

## Тесты

- `tests/shared/phone.test.ts` — `parsePhoneDeviceId`: decimal string/number,
  диапазон `1..0xfffffffe`, обрезка пробелов, отказ для нуля, `0xffffffff`,
  отрицательных, дробных, `> 0xfffffffe`, префиксных и нечисловых значений;
  путь `/ws/phone`.
- `tests/server/phoneAdapter.test.ts` — регистрация по `hello` с raw
  string/number ID, `hello_ack`, метаданные сущностей, телеметрия, команды и
  `command_result`, валидация, таймауты, ping/pong, offline, смена ID на
  транспорте, повторный `requestId`, отказ невалидных ID.
- `tests/server/phoneSocket.test.ts` — авторизация Bearer/query и `401`,
  асинхронная проверка токена, upgrade, регистрация и команды через реальный
  WebSocket, числовой `hello` и отказ невалидным ID, закрытие и чужие upgrade
  пути.
- `tests/server/discovery.test.ts` — `decodeVuespAnnouncement` для
  8-байтного анонса `0x07` (esp/android, big-endian port), граничные ID/порт,
  игнорирование старого `0x01`, informer-пакетов, неизвестного kind, нулевого
  порта и битых пакетов.
- `tests/server/phoneDiscovery.test.ts` — UDP-скан собирает только
  устройства (`esp`/`android`) и игнорирует анонсы/legacy-пакеты информера.
- `tests/shared/device.test.ts` — создание vuesp/phone-записей, `kind`/`port`
  по умолчанию и валидация, `IDiscoveredDevice` с обязательными `kind` и
  `port`.
- `tests/frontend/deviceDiscovery.test.ts` — `mergeDiscoveredDevices`:
  фильтрация зарегистрированных с учётом `kind`/`port`, отсутствие
  phone-объектов в результатах и подавление дубликатов по ID/IP.
- `tests/server/adapters.test.ts` — `AdapterManager` и тегирование
  устройств `source: 'adapter:phone'`.
- `tests/server/deviceRepository.test.ts` — phone-записи с raw numeric
  `device_key`, уникальность ID, отсутствие секретов, граничные ID, update и
  restore.
- `tests/server/deviceRoutes.test.ts` — `POST /api/v1/device` для
  `protocol: 'phone'`, конфликт дублирующего ID (`409`) и `400` для
  невалидных ID.
- `tests/server/mobileRoutes.test.ts` — локальная mobile-сессия без
  `accessToken`/облака и fallback на локальную сессию при отказе облака.
- `tests/server/mobileDisplay.test.ts` — mobile-эндпоинты `/display/:deviceId`
  с raw ID, `/preview`, `/panels/:id` и `/action`, токен, режим `preview`,
  откат при отсутствии/невалидности/удалённой legacy-панели.
- `tests/core/objectRegistry.test.ts` — сохранение `source: 'adapter:phone'`
  при upsert, snapshot и restore.
- `tests/server/vuespObjectAdapter.test.ts` — объекты vuesp-устройств и
  сохранение устройств других адаптеров (phone с raw ID) при reconciliation
  vuesp runtime.
- `tests/server/dashboardPreviewRoutes.test.ts` — `GET`/`PUT`
  `/api/v1/dashboard-preview/`, валидация и хранение раскладки превью.
- `tests/server/panelRoutes.test.ts` — CRUD панелей хаба.

## Ограничения

- Состояние устройств `PhoneAdapter` хранится в памяти: после перезапуска
  хаба телефон снова появится после ближайшего `hello`.
- Наружу отдаются 8 перечисленных сущностей; память, диск, uptime,
  приближение и акселерометр принимаются и хранятся в телеметрии, но пока не
  показываются как сущности.
- Очереди офлайн-команд нет (`queue: false`): команда устройству без активного
  соединения сразу завершается ошибкой.
- Нужно предварительное спаривание с локальным хабом по сети (аккаунт для
  этого не обязателен); облачной доставки команд на телефон нет.
- Без облачной привязки хаб доверяет локальной сети (LAN trust), а LAN API
  работает без TLS — см. предупреждение выше.
