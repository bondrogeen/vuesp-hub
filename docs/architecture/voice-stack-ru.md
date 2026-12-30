# Голосовой стек хаба

Голосовой ассистент Vuesp Hub обслуживает WebSocket `/ws/voice` (протокол v2).
Внешние устройства (ESP32, Android, USB-устройства, веб-клиенты) подключаются
к хабу напрямую; хаб всегда работает как единственный оркестратор сессии:
распознавание речи, LLM, вызов MCP-инструментов и синтез речи выполняются
силами хаба и подключённых сервисов. Legacy-режим `gateway` и проксирование
во внешний шлюз GigaEdge (`VUESP_VOICE_GATEWAY_URL` / `VUESP_VOICE_GATEWAY_TOKEN`)
удалены. GigaEdge остаётся только одним из TTS-провайдеров/моделей и внешним
Assist-клиентом MCP-эндпоинта.

Настройки провайдеров и профили устройств задаются в UI хаба и хранятся в
`voice.json` и `voice-profiles.json` (headless) или в `electron-store` с
именами `voice` и `voice-profiles` (desktop). Изменения настроек и профилей
применяются на лету: хаб перечитывает настройки, пересобирает провайдеров и
отправляет открытой сессии свежий `ready` без разрыва WebSocket (см.
«Живая перезагрузка настроек и профилей»).

## Схема

```
устройство / браузер
        │  WebSocket /ws/voice (JSON + PCM16LE 16 кГц)
        ▼
Vuesp Hub — voice module
  ├─ auth: сессионная cookie/Bearer или VUESP_VOICE_TOKEN
  ├─ hello handshake (5 с) → upsert endpoint → профиль → effective settings
  ├─ sessionRegistry: одна активная сессия на endpoint
  └─ orchestrator (server/modules/voice/orchestrator.ts)
        ├─ ASR: локальный рантайм хаба (worker_threads + sherpa-onnx-node:
        │       streaming zipformer, offline GigaAM v4 ru-en,
        │       Parakeet TDT v3/Ultra, Whisper) или OpenAI-compatible
        ├─ VAD/Turn: встроенный RMS/silenceMs; опциональный checkTurn
        │       (локальный ASR его не предоставляет)
        ├─ LLM: OpenAI-compatible /chat/completions (vLLM, llama.cpp,
        │       LM Studio, LocalAI, облако) или нативный Ollama /api/chat
        │       └─ function calling → MCP tools хаба
        └─ TTS: локальный рантайм хаба (piper через компонент
                 piper-phonemize, 4 русских голоса; GigaEdge через
                 kesha-engine, только linux-x64) или OpenAI-compatible
```

Локальный голос (`asr.provider = "sherpa"`, `tts.provider = "sherpa" |
"gigaedge"`) выполняется в JS/Node внутри хаба: клиент
`server/modules/voice/localRuntime.ts` общается через `worker_threads` с
воркером `server/modules/voice/voice-worker.cjs`, использующим
`sherpa-onnx-node@2.0.4` (Apache-2.0, нативный addon в зависимостях хаба).
Отдельный HTTP-сервис, порт `8765` и системный Python для этого не нужны.
VAD/Turn (Silero VAD, Smart Turn) из legacy-сайдкара в MVP не перенесены.

Оркестратор (`server/modules/voice/orchestrator.ts`) сам сегментирует входной
аудиопоток, вызывает ASR, собирает диалог с LLM, при необходимости выполняет
инструменты умного дома через MCP и озвучивает ответ через TTS (если выбран
вывод `hub`). Провайдеры создаются фабрикой `createVoiceProviders`
(`server/modules/voice/providers.ts`) по эффективным настройкам сессии,
описанным в `shared/voiceSettings.ts` и `shared/voiceProfiles.ts`.

### MCP-инструменты

Набор инструментов умного дома описан в `server/modules/voice/mcp.ts` и
доступен двумя способами:

- HTTP MCP-эндпоинт `POST /api/v1/voice/mcp/assist` (JSON-RPC 2.0) —
  используется внешними Assist-клиентами (Home Assistant Assist и подобными);
- function-calling в оркестраторе: при `llm.toolsEnabled = true` инструменты
  передаются в `/chat/completions` как `tools`, а вызовы `tool_calls`
  выполняются напрямую через `callVoiceTool`.

Инструменты читают состояние устройств (`homeassistant__GetLiveContext`) и
управляют устройствами через логический слой и `ActionService`
(`HassTurnOn`/`HassTurnOff`, позиции, яркость, климат, медиа и т. д.).
Ответы инструментов возвращаются в LLM как сообщения `role: "tool"`; за один
ход выполняется не более 4 раундов вызова инструментов.

Перед ходом оркестратор загружает живые сущности через `deps.loadEntities()`.
System prompt не зависит от текущих показаний: базовый `systemPrompt` плюс
компактный блок `Устройства (имя | зона)` со строками `- Имя | Зона` (и
инструкция по управлению). Показания датчиков в system prompt больше не
входят: текущее сообщение пользователя дополняется префиксом
`Актуальные показания датчиков: ...` только для доменов `sensor` и
`binary_sensor`. В истории диалога сохраняется именно пользовательский текст
с этим префиксом, поэтому системный префикс с инструментами и устройствами
остаётся кэш-совместимым между ходами — это держит промпт прогретым и снижает
задержку на удалённом Ollama. История тоже сделана кэш-совместимой: при
достижении лимита `historyTurns` она очищается целиком перед записью нового
хода, а не сдвигается скользящим окном (сдвиг меняет начало промпта и
инвалидирует кэш удалённой LLM; при тёплом кэше ответы держатся в районе 2–5 с
вместо ~20 с). Вопросы о показаниях модель отвечает по строке состояний, поэтому
`homeassistant__GetLiveContext` в LLM не передаётся. Если загрузка не удалась
или список пуст, контекст не добавляется.

LLM видит 4 коротких алиаса инструментов, сопоставленных реальным MCP-тулзам:
`turn_on` → `intent__HassTurnOn`, `turn_off` → `intent__HassTurnOff`,
`set_light` → `light__HassLightSet`, `set_position` →
`intent__HassSetPosition`. Описания алиасов даны коротко по-русски, чтобы
модель уверенно выбирала `set_light` для команд яркости («потише», «ярче»,
«притуши», «на N%»). Схема алиасов содержит только `name` и `area` (у
`set_light` — ещё `brightness`, у `set_position` — `position`), без `domain`,
и фильтруется по доступным доменам сущностей (`light`/`switch`/`cover`/`valve`
для включения/выключения, `light` для яркости, `cover`/`valve` для позиции).
При пустом списке сущностей или ошибке загрузки передаются все 4 алиаса как
фолбэк; если сущности есть, но управляемых доменов среди них нет, список
инструментов пуст. При выполнении и в трассировке алиас сопоставляется обратно
реальному имени инструмента, а сообщение `role: "tool"` сохраняет имя алиаса.
В LLM результат инструмента возвращается в компактном виде
`{"success":true}` или `{"success":false,"error":...}`, тогда как в трассировке
сохраняется полный результат. Если модель вместо `tool_calls` выводит вызов
инструмента JSON-текстом в `content` (`{"name":...,"arguments":...}`, иногда в
блоке кода markdown), оркестратор распознаёт его и выполняет как обычный вызов
инструмента.

Перед выполнением tool-call оркестратор нормализует аргументы (`object` →
`name`), проверяет, что алиас входит в доступный набор, и для команд
управления (кроме `set_light`) с непустым `name` сверяет, что найденные
`filterTargets` сущности упомянуты в тексте пользователя либо команда
обобщённая (`все`, `устройства`, ...). Если цель не найдена или не
соответствует тексту, вызов отклоняется с ошибкой «Устройство не найдено»,
`deps.execute` не вызывается, модель получает сообщение `role: "tool"` с
ошибкой и отвечает отказом. Если модель вернула пустой `content` без
tool-call в первом раунде, ассистент отвечает «Не понял команду. Повторите,
пожалуйста.».

Для wildcard-команд с глаголом и словом `все`/`всё` (например, «Алекса, выключи
все реле», «выключи все устройства», «включи всё в зале») при
`llm.toolsEnabled = true` перед LLM работает детерминированный fast-path: при
указании зоны она уходит в `area`, общий объект
(«устройства», «всё») даёт автозаполнение `{}`, конкретный объект вроде «реле» —
в `name`. Команда сразу выполняется через `callVoiceTool` без вызова LLM, в
трассировке помечается алиасом `planned`, ответ — «Готово.» или «Не удалось
выполнить команду.». Инструкция инструментов в промпте содержит конкретные
примеры для нескольких устройств и яркости: вызывать инструмент один раз с
общей частью названия в `name` (например, «выключи все реле» → один `turn_off`
с `{"name":"Реле"}`, «выключи все устройства» → `{}`, «сделай свет в зале
потише» → `set_light` с `{"name":"Свет","area":"Зал","brightness":30}`,
«поставь свет на 50%» → `set_light` с `{"name":"Свет","brightness":50}`), а
также правило отказа: если подходящего устройства или инструмента нет, не
вызывать другой инструмент и не подменять устройство, а ответить, что не
умеешь это сделать.

Для `turn_on`/`turn_off` при wildcard/автозаполнении `{}` или нескольких
найденных сущностях выполнение терпимо к частичным сбоям: недоступные и
офлайн-устройства перечисляются в `data.failed`, а остальные команды всё равно
выполняются (при частичном успехе). Для одного явного устройства сохраняется
строгая семантика «всё или ничего» с ошибкой при сбое.

При поиске целей `filterTargets` нормализует латинские/кириллические
гомоглифы, учитывает русские окончания (стемминг), нечёткое совпадение имени
и зоны, алиасы сущностей, а значения `all`/`все` (и другие формы слова «весь»)
в `name`, `area` и `domain` трактует как шаблон «любой». `name` авторитетен:
`area` сужает найденные по имени совпадения, если это возможно, иначе
используются совпадения по имени вместе с фильтром `domain`. Если `name`
похож на домен (`light`, `switch`, ...), он трактуется как фильтр по домену.

## Протокол `/ws/voice` v2

Транспорт — WebSocket по пути `/ws/voice`. Авторизация при upgrade (если у
хаба включена авторизация):

- cookie сессии хаба или `Authorization: Bearer <сессия>` — для браузера и
  устройств с токеном пользователя (пользователь с обязательной сменой
  пароля отклоняется);
- `Authorization: Bearer <VUESP_VOICE_TOKEN>` — отдельный токен голосового
  модуля (если задан).

Протокол описан в `shared/voiceProtocol.ts`
(`VOICE_PROTOCOL_VERSION = 2`). Запросы с неверным или отсутствующим hello
отклоняются.

### Handshake: `hello`

Сразу после открытия WebSocket клиент обязан в течение 5 секунд отправить
текстовый JSON-кадр `hello`. Бинарный кадр, невалидный JSON, сообщение с
другим `type`, несовместимая версия или неверные поля до завершения
handshake приводят к ответу
`{"type":"error","code":"invalid_hello","message":"..."}` и закрытию
соединения с кодом `1008`. Если голосовой оркестратор/каталог устройств не
подключён, сервер отвечает `error` с кодом `not_configured` и закрывает
соединение с кодом `1011`.

Пример `hello` для веб-клиента:

```json
{
  "type": "hello",
  "protocol": 2,
  "deviceId": "web:5b2f2f39-7d4f-4b2f-9d6b-0b4f8d7c1a11",
  "deviceKind": "web",
  "model": "vuesp-hub-web",
  "name": "Веб-интерфейс",
  "firmware": "1.0.0",
  "capabilities": {
    "audio": {
      "input": { "format": "pcm16", "sampleRate": 16000 },
      "output": { "format": "pcm16", "sampleRates": [8000, 16000, 22050, 24000, 44100, 48000] }
    },
    "tts": { "local": false },
    "display": { "text": true },
    "transport": "web"
  }
}
```

Обязательные и необязательные поля:

- `type`: строго `"hello"`, `protocol`: строго `2`;
- `deviceId`: строка `[A-Za-z0-9._:-]{1,128}`;
- `deviceKind`: `esp32` | `android` | `usb` | `web` | `custom`;
- `model`: непустая строка до 128 символов;
- `name?`, `firmware?`: необязательные строки, обрезаются по краям, 1..128
  символов; `name` используется как отображаемое имя endpoint;
- `capabilities.audio.input`: `{ format: "pcm16", sampleRate }`, частота —
  целое 8000..48000;
- `capabilities.audio.output`: `{ format: "pcm16", sampleRates }` — непустой
  массив целых частот 8000..48000; при нормализации дубликаты удаляются и
  массив сортируется по возрастанию;
- `capabilities.tts`: `{ local: boolean, engines?: string[] }`; `local`
  означает, что устройство умеет само синтезировать речь по тексту;
  `engines` — необязательный список локальных движков (строки, дубликаты
  удаляются);
- `capabilities.wakeWord?`: `{ local: boolean, phrases?: string[] }`;
- `capabilities.display?`: `{ text?: boolean }`;
- `capabilities.transport?`: `ws` | `usb` | `web`.

Неизвестные поля верхнего уровня и capabilities игнорируются. После
валидации `hello` хаб:

1. регистрирует/обновляет endpoint с id `${deviceKind}:${deviceId}` (при
   повторном подключении сохраняются `profileId` и `firstSeenAt`, обновляются
   `model`, `name`/`firmware` при наличии и `capabilities`, выставляется
   `lastSeenAt`);
2. вычисляет эффективные настройки: глобальные настройки поверх overrides
   профиля endpoint (если `profileId != null`), иначе глобальные настройки;
3. если эффективный `tts.output === "client"`, а
   `capabilities.tts.local !== true`, принудительно включает `hub` и пишет
   предупреждение в лог;
4. создаёт провайдеров и сессию оркестратора, регистрирует активную сессию
   (новая сессия для того же endpoint закрывает предыдущую);
5. сразу отправляет `ready`.

### Клиент → сервер

- `{"type":"activate"}` — начать прослушивание (после wake word или ручного
  триггера); в ответ приходит `listening`. Повторный `activate` прерывает
  текущую генерацию и сбрасывает VAD;
- `{"type":"text","text":"..."}` — передать текст запроса без аудио;
  прерывает текущую генерацию, отправляет `request` с новым `turnId`, затем
  `answer` и TTS-события (фразы отмены обрабатываются отдельно, см.
  «Отмена по голосовой фразе»);
- `{"type":"cancel"}` — прервать текущую генерацию LLM/TTS, сбросить захват и
  вернуть полный `ready` v2;
- `{"type":"speech_end"}` — сообщить о конце фразы (push-to-talk или
  локальный VAD). Если захват активен и хаб не занят обработкой хода, при
  отсутствии речи pre-roll повышается до фразы (трасса `vad speech_start` с
  `hint: true`), затем запускается проверка Smart Turn (`checkTurn`, если
  доступна) либо сразу финализация фразы в ASR — без ожидания
  `maxUtteranceMs`;
- binary — PCM16LE, 16 кГц, моно; принимается только в режиме прослушивания
  после `activate` и не во время обработки хода; конец фразы можно обозначить
  сообщением `speech_end`.

### Готовность: `ready`

Сервер отправляет `ready` при старте сессии, после `cancel` и после
восстановления после ошибки:

```json
{
  "type": "ready",
  "protocol": 2,
  "sessionId": "0b8e7c20-7e11-4c47-bc3f-5a6e9f2f6c11",
  "endpointId": "web:5b2f2f39-7d4f-4b2f-9d6b-0b4f8d7c1a11",
  "cancel": true,
  "profile": {
    "id": "home",
    "name": "Дом",
    "ttsOutput": "hub",
    "tts": {
      "provider": "sherpa",
      "model": "vits-piper-ru_RU-dmitri-medium",
      "voice": "dmitri",
      "sampleRate": 22050
    }
  }
}
```

- `protocol` — версия протокола (`2`), `sessionId` — id сессии,
  `endpointId` — id endpoint в реестре;
- `cancel: true` — capability: клиент может присылать `cancel`;
- `profile.id`/`profile.name` — назначенный профиль `${id}`/`${name}`; если
  endpoint не назначен профиль, используется `id: "default"`, `name: "Default"`;
- `profile.ttsOutput` — фактический режим вывода TTS (`hub` | `client` |
  `none`) с учётом fallback;
- `profile.tts` — эффективные параметры TTS-провайдера
  (`provider`, `model`, `voice`, `sampleRate`).

### Сервер → клиент

- `ready` — см. выше;
- `listening` — подтверждение `activate`;
- `request` — распознанный текст запроса: `{ type: "request", text, turnId }`;
- `answer` — текст ответа ассистента:
  `{ type: "answer", text, tts, turnId }`, где `tts` — фактический режим
  вывода (`hub` | `client` | `none`). Отправляется перед TTS;
- `tts_start` — начало озвучивания хабом:
  `{ type: "tts_start", sampleRate, turnId }` (только при `hub` и наличии
  синтезированного аудио);
- binary — PCM16LE, 16 бит, моно, частота из `tts_start` (только `hub`);
- `tts_end` — конец озвучивания ответа: `{ type: "tts_end", turnId }`.
  Отправляется всегда после `answer`/озвучивания, в том числе в режимах
  `client`/`none`;
- `error` — ошибка: `{ type: "error", code, message, turnId? }`. WebSocket при
  этом не разрывается: для ошибок хода (`asr_error`, `llm_error`,
  `tts_error`) оркестратор через 1,5 с присылает полный `ready` v2 (если
  сессия не была отменена/перезапущена).

`turnId` присваивается каждому пользовательскому запросу (`t_1`, `t_2`, ...)
в рамках сессии и используется для корреляции `request`, `answer`,
`tts_start`, `tts_end` и `error` (включая ошибочные ходы ASR).

### Режимы вывода TTS (`tts.output`)

Настройка `tts.output` задаётся глобально в настройках голоса и может быть
переопределена в профиле endpoint:

- `hub` (по умолчанию) — хаб сам вызывает TTS-провайдер, отправляет
  `answer` с `tts: "hub"`, затем `tts_start`, PCM-чанки и `tts_end`. Подходит
  для устройств без локального синтеза и веб-интерфейса;
- `client` — хаб не вызывает TTS-провайдер и не отправляет аудио: сразу после
  `answer` с `tts: "client"` приходит `tts_end`. Клиент озвучивает текст сам
  (ESP32/Android с локальным TTS, если в `hello` указано
  `capabilities.tts.local: true`). Если endpoint объявил `tts.local: false`,
  хаб принудительно переключает режим на `hub` (fallback) и логирует
  предупреждение; в `ready` и `answer` клиент видит уже `hub`;
- `none` — текст приходит в `answer` с `tts: "none"`, провайдер TTS не
  вызывается, аудио не отправляется, сразу приходит `tts_end`. Подходит для
  устройств с экраном или тихого режима.

Веб-клиент `/voice/` отправляет `capabilities.tts.local: false`, поэтому
выбранный для него профиль с `client` автоматически работает через `hub`.
Устройства ESP32/Android могут заявить `local: true` и получить текстовый
режим `client`; сценарий прошивки/приложения должен подтверждать локальный
TTS в `hello`.

### Живая перезагрузка настроек и профилей

- `sessionHost.reload()` перечитывает `settings.get()`, обновляет endpoint из
  `hello` (`profilesStore.upsertEndpoint(hello)`) и `resolveSettings`, применяет
  fallback `client → hub`, пересобирает профили и провайдеров, вызывает
  `orchestrator.reload({ settings, providers, profile })`, обновляет активную
  сессию в `sessionRegistry.update()` и пишет трассу `session/reload`;
- `orchestrator.reload()` подменяет settings/providers/profile/`ttsOutput` и
  отправляет свежий `ready`; сессия и WebSocket остаются открытыми, без
  disconnect/close;
- `deviceBridge.reload()` и `wsProxy.reload()` делегируют перезагрузку своим
  `sessionHost`;
- роуты настроек вызывают `onChange` после успешного
  `PUT /api/v1/voice/settings`, роуты профилей — `onReload` после успешных
  изменений профилей и endpoints;
- `scheduleVoiceReload` в `server/app/server.ts` объединяет перезагрузку с
  дебаунсом ~50 мс и вызывает и bridge, и proxy; отложенный таймер очищается
  при shutdown;
- локальный воркер голоса загружает новые ASR/TTS-модели лениво при первом
  запросе, поэтому первый ответ после смены модели может быть медленнее.

### VAD и сессия оркестратора

Входной поток считается PCM16LE 16 кГц моно. Параметры VAD берутся из
`effective settings.vad`:

- `threshold` — порог RMS для определения речи (по умолчанию 150);
- `silenceMs` — тишина после речи, после которой фраза завершается (или
  запускается опциональная проверка `checkTurn`, если провайдер её
  поддерживает; по умолчанию 900 мс);
- `maxUtteranceMs` — максимальная длительность фразы (по умолчанию 12000 мс).

Перед началом речи оркестратор держит pre-roll 300 мс, чтобы не потерять
начало слова. Если речи нет дольше `maxUtteranceMs`, буфер сбрасывается.
После завершения фразы аудио уходит в ASR; распознанный текст приходит
клиенту как `request` с `turnId`, затем запускается LLM и озвучивание.

Встроенные провайдеры ASR (`sherpa` и `openai`) не предоставляют `checkTurn`,
поэтому при достижении `silenceMs` фраза сразу финализируется и уходит в ASR.
Оркестратор по-прежнему поддерживает опциональный `checkTurn` в интерфейсе
`IAsrProvider` (таймаут 1.5 с) со снимком накопленного PCM:

- `complete: false` — фраза не завершена: `silenceMs` сбрасывается в 0,
  оркестратор остаётся в прослушивании и при следующей тишине проверяет снова;
- `complete: true` или `null` (модель недоступна/ошибка/таймаут) — фраза
  финализируется и уходит в ASR;
- если во время проверки пришла новая речь — проверка отменяется
  (`AbortController` + токен), `silenceMs` сбрасывается, запись продолжается;
  тишина во время проверки накапливается без повторного запуска и без
  финализации;
- при достижении `maxUtteranceMs` фраза финализируется сразу, не дожидаясь
  `checkTurn`;
- `activate`/`cancel`/`text`/обрыв сокета/сброс VAD отменяют текущую проверку,
  поэтому поздний ответ не может запустить финализацию.

Явное событие `speech_end` от клиента завершает фразу досрочно: при
активном захвате и отсутствии обработки оно либо запускает `checkTurn` (если
провайдер его поддерживает), либо сразу финализирует utterance в ASR; если
речь ещё не начиналась, pre-roll повышается до фразы с трассой
`vad speech_start` и `hint: true`. Это позволяет не ждать `maxUtteranceMs`
при push-to-talk.

Если `checkTurn` отсутствует (в том числе у встроенных провайдеров),
поведение прежнее: по `silenceMs` фраза сразу завершается. VAD/Turn (Silero
VAD, Smart Turn) из старого сайдкара в MVP не перенесены и хабом не
используются; они остались только в legacy-инструменте
`services/voice-local` (см. одноимённый раздел).

Перед отправкой `llm.done` и `answer` текст ответа очищается
`clampSpokenAnswer`: удаляются markdown-разметка, маркеры списков и переводы
строк, длина ограничивается 2 предложениями и 200 символами (обрезка по
границе слова с завершающей пунктуацией).

При режиме `hub` TTS-ответ режется на фрагменты по знакам конца предложения
или по 300 символов и отправляется через прогрессивный producer/consumer:
`TTS_CHUNK_BYTES = 8192` байта на чанк, старт после накопления
`TTS_PREBUFFER_MS = 3000` мс аудио, опережение воспроизведения не более
`TTS_PACING_LEAD_MS = 700` мс и пауза после каждого чанка не менее
`TTS_MIN_SEND_INTERVAL_MS = 50` мс; между чанками проверяется отмена,
трассировочные поля сохраняются. Перед первым аудиочанком отправляется
`tts_start` с частотой из TTS-провайдера (либо `settings.tts.sampleRate`),
после последнего — `tts_end` с тем же `turnId`. В режимах `client`/`none`
провайдер TTS не вызывается: после `answer` сразу отправляется `tts_end`.

TTS-обёртка провайдера прогоняет PCM через `limitTtsPcm(pcm)`: пик PCM16LE
ограничивается 16000 (тихие голоса не усиливаются, громкие аттенюируются),
чтобы не перегружать ЦАП/усилитель.

Отмена текущей генерации и озвучивания выполняется по любому из событий:

- `cancel` от клиента — прерывает запрос к LLM/TTS, сбрасывает захват и
  отправляет полный `ready` v2;
- новый `activate` — также прерывает текущую генерацию и начинает новое
  прослушивание (`listening`);
- `text` — прерывает предыдущую генерацию и запускает новый текстовый ход;
- обрыв WebSocket — сессия закрывается, текущие запросы отменяются;
- новое подключение того же endpoint — предыдущая активная сессия
  закрывается через `sessionRegistry`.

### Отмена по голосовой фразе

Распознанные фразы отмены сравниваются с набором `CANCEL_PHRASES`:
`отмена`, `отмени`, `отменить`, `стоп`, `хватит`, `замолчи`, `прекрати`,
`выключись`, `достаточно`, `отбой`, `заверши диалог`, `отмена диалога`,
`хватит слушать`, `остановись`, `перестань`, `останови`, `остановить`,
`закончи`, `закончить`, `помолчи`, `не надо`, `тише`, `тихо`, `до свидания`,
`пока`, `отключись`, `отключи`.

`normalizeCancelPhrase` приводит текст к нижнему регистру, обрезает
пунктуацию и лишние пробелы и удаляет отдельно стоящее `пожалуйста`. При
совпадении (в финализации ASR и в запросе `text`) хаб не отправляет
`request`, не вызывает LLM/TTS, сразу присылает пустой `answer`
(`text: ''`, `tts: 'none'`) и `tts_end`, пишет трассу `input/cancel` и
завершает ход (`finishTurn`).

Для ошибок ASR/LLM/TTS предусмотрены короткие голосовые заглушки, а после
`error` оркестратор восстанавливает готовность полным `ready` v2.

## Мост устройств `/esp`

Помимо `/ws/voice`, хаб поддерживает подключение ESP32-устройств через
WebSocket `/esp` (`server/modules/voice/deviceBridge.ts`,
`core/application/deviceRuntime.ts`, клиент `vuespDevice.ts`):

- хаб выступает WebSocket-клиентом к `/esp` устройства; при `open` runtime
  отправляет `{"type":"voice_open"}`;
- устройство отвечает `hello` v2; из него определяются профиль и
  `endpointId` вида `esp32:<id>`;
- хаб → устройство: управляющие текстовые JSON-сообщения v2 и аудио
  бинарными кадрами `[0xFF, 0x01, ...PCM16LE]`, PCM режется на чанки
  ≤1024 байта;
- устройство → хаб: события `voice-text` и `voice-audio` (бинарный с
  префиксом) пересылаются во вход оркестратора как клиентские;
- закрытие или ошибка соединения закрывает голосовую сессию;
- мост разделяет с `/ws/voice` `sessionHost`, `profilesStore`,
  `sessionRegistry` и трассу; для одного endpoint активна одна сессия;
- структура `Device` в протоколе `/esp` несёт статус ассистента и
  диагностику: `audioUnderruns`, `audioUnderrunMs`, `audioPlayedBytes`,
  `resetReason`, `freeHeap`, `minFreeHeap`, `audioMaxGapMs`, `audioI2sErrors`;
- отдельного HTTP API ассистента у устройства нет (`/api/assistant*`
  удалены).

## Профили голоса и endpoints

Профили позволяют переопределять настройки голоса для конкретных устройств
без изменения глобальных настроек. Типы и правила слияния описаны в
`shared/voiceProfiles.ts`; хранилище и REST API — в
`server/modules/voice/profilesStore.ts` и `profileRoutes.ts`.

### Модель данных

`IVoiceProfile`:

```ts
interface IVoiceProfile {
  id: string;        // slug из name: [a-z0-9._-], при совпадении суффикс -2, -3...
  name: string;      // 1..64 символа
  overrides: IVoiceProfileOverrides;
}
```

`IVoiceProfileOverrides` содержит только необязательные секции
`asr`, `tts`, `llm`, `vad` и `historyTurns`. Внутри секций допустимы
следующие ключи (остальные отклоняются как неизвестные):

- `asr`: `provider`, `url`, `model`, `language`, `apiKey`, `customWords`,
  `replacements`;
- `tts`: `provider`, `url`, `model`, `voice`, `sampleRate` (8000..48000),
  `output` (`hub` | `client` | `none`), `apiKey`;
- `llm`: `provider`, `url`, `model`, `apiKey`, `systemPrompt`, `temperature`
  (0..2), `toolsEnabled`, `topP` (0..1), `maxTokens` (0..32768), `numCtx`
  (0..262144), `keepAlive`, `extraHeaders`, `extraBody`;
- `vad`: `silenceMs` (200..5000), `maxUtteranceMs` (1000..60000),
  `threshold` (1..5000);
- `historyTurns`: 0..20.

Валидация проверяет типы и диапазоны ключей, а также то, что итоговые
слитые настройки проходят `validateVoiceSettingsInput`.

`IVoiceEndpoint`:

```ts
interface IVoiceEndpoint {
  id: string;               // `${deviceKind}:${deviceId}`
  deviceId: string;
  deviceKind: 'esp32' | 'android' | 'usb' | 'web' | 'custom';
  model: string;
  name: string;
  firmware?: string;
  capabilities: IVoiceCapabilities;
  profileId: string | null; // null = глобальные настройки по умолчанию
  firstSeenAt: string;      // ISO-время первого подключения
  lastSeenAt: string;       // ISO-время последнего hello
}
```

`IVoiceActiveSession` (только в памяти, не сохраняется):

```ts
interface IVoiceActiveSession {
  sessionId: string;
  endpointId: string;
  deviceId: string;
  deviceKind: ...;
  model: string;
  name: string;
  profileId: string | null;
  profileName: string;      // "Default", если профиль не назначен
  ttsOutput: 'hub' | 'client' | 'none'; // фактический режим с fallback
  connectedAt: string;      // ISO
}
```

### Правила слияния настроек

`mergeVoiceSettings(defaultSettings, overrides)` вызывает
`normalizeVoiceSettings(overrides, defaultSettings)`. Для endpoint без
профиля (`profileId: null` или профиль не найден) возвращаются нормализованные
глобальные настройки. Для назначенного профиля overrides накладываются поверх
текущих глобальных настроек (глобальные значения служат базой и для
`apiKey`).

Правила `apiKey` при слиянии/сохранении:

- отсутствующее поле или пустая строка сохраняют текущий ключ, если провайдер
  не менялся;
- строка с непустым значением заменяет ключ;
- `apiKey: null` очищает ключ;
- при смене провайдера или origin URL (схема/хост/порт) сохранённый ключ
  очищается, если новый ключ не передан явно.

### Хранение

- headless (`src/headless.ts`): JSON-файл `voice-profiles.json` в
  `dataDirectory`, ключи верхнего уровня `profiles` (массив `IVoiceProfile`)
  и `endpoints` (объект `{ [endpointId]: IVoiceEndpoint }`); атомарная запись
  с правами `0600`;
- desktop (`src/main.ts`): `electron-store` с именем `voice-profiles` и теми
  же ключами `profiles`/`endpoints`;
- активные сессии хранятся только в памяти процесса
  (`createVoiceSessionRegistry`).

Удалить профиль, назначенный хотя бы одному endpoint, нельзя — API отвечает
`409` с кодом `PROFILE_IN_USE`. Удалить endpoint с активной WebSocket-сессией
нельзя — `409` с кодом `ENDPOINT_ACTIVE`. При назначении профиля
`profileId: null` сбрасывает привязку к глобальным настройкам.

### REST API профилей и endpoints

Роутер `createVoiceProfilesRouter` монтируется в защищённом `apiRouter` хаба
по пути `/api/v1/voice` (та же `sessionGuard`-авторизация
`requireSameOrigin`/сессия/`requirePasswordChanged`, что у `/voice/settings`).

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/v1/voice/profiles` | `{ profiles, endpoints, activeSessions, defaultSettings }` (настройки без `apiKey`) |
| `POST` | `/api/v1/voice/profiles` | создать профиль: `{ name, overrides? }` → `201 { profile }` |
| `PUT` | `/api/v1/voice/profiles/:id` | изменить `{ name?, overrides? }` → `{ profile }` |
| `DELETE` | `/api/v1/voice/profiles/:id` | удалить → `{ ok: true }`; `409 PROFILE_IN_USE`, если назначен |
| `GET` | `/api/v1/voice/endpoints` | `{ endpoints, activeSessions }` |
| `PUT` | `/api/v1/voice/endpoints/:id` | изменить `{ profileId?: string\|null, name?: string }` → `{ endpoint }` |
| `DELETE` | `/api/v1/voice/endpoints/:id` | удалить → `{ ok: true }`; `409 ENDPOINT_ACTIVE`, если сессия активна |
| `POST` | `/api/v1/voice/endpoints/assign` | массовое назначение `{ profileId: string\|null, endpointIds?, deviceKind?, model? }` → `{ updated, endpoints }` |

Особенности API:

- `POST /endpoints/assign` применяет фильтры `endpointIds`, `deviceKind` и
  `model` совместно (логическое И); без фильтров назначает профиль всем
  endpoint; `profileId: null` сбрасывает профиль;
- ошибки валидации/ссылок возвращаются как `{ error, code? }`: `400`
  (`INVALID_PROFILE`, `INVALID_ENDPOINT`, `INVALID_ASSIGN`), `404`
  (`PROFILE_NOT_FOUND`, `ENDPOINT_NOT_FOUND`), `409` (`PROFILE_IN_USE`,
  `ENDPOINT_ACTIVE`);
- `id` endpoint содержит двоеточие (`web:uuid`), поэтому в URL его нужно
  кодировать (`encodeURIComponent`);
- `override`/`profileId` в `PUT /profiles/:id` и `PUT /endpoints/:id`
  необязательны; для endpoint требуется хотя бы одно из полей `profileId`
  или `name`;
- UI-страница `/voice/devices/` использует `GET /profiles` (сразу отдаёт
  `profiles`, `endpoints`, `activeSessions`, `defaultSettings`),
  `POST/PUT/DELETE /profiles`, `PUT/DELETE /endpoints/:id` и
  `POST /endpoints/assign` (см. раздел «Страницы UI»);
- после успешных изменений профилей и endpoints роуты вызывают `onReload`,
  поэтому открытые сессии получают обновлённый профиль на лету.

## Настройки и API

Настройки описаны в `shared/voiceSettings.ts` (`IVoiceSettings`):

- `asr`: `provider` (`sherpa` | `openai`), `url`, `model`, `language`,
  `apiKey`, `customWords`, `replacements` (по умолчанию `sherpa`, `url: ""`,
  `sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16`, `ru`).
  `sherpa` — локальный провайдер без URL (при нормализации `url`
  принудительно пустой); `openai` — OpenAI-compatible сервис, для него
  `url` обязателен. Для `sherpa` доступны streaming-модели
  `sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16`,
  `sherpa-onnx-streaming-zipformer-small-ru-vosk-2025-08-16`,
  билингвальная offline-модель GigaAM v4 ru-en
  `sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28` (RU+EN,
  смешанные фразы, пунктуация, MIT; в локальном воркере грузится как
  offline NeMo transducer), модели Parakeet
  `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` и
  `sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8` (offline NeMo transducer,
  25 европейских языков, включая русский, автоопределение языка, CC-BY-4.0
  с указанием авторства; ставятся из `/voice/models/`), а также модели
  Whisper `sherpa-onnx-whisper-<variant>` (`tiny`, `base`, `small`, `turbo`;
  в воркере загружаются как offline Whisper);
- `tts`: `provider` (`sherpa` | `openai` | `gigaedge`), `url`, `model`, `voice`,
  `sampleRate`, `output` (`hub` | `client` | `none`, по умолчанию `hub`),
  `apiKey` (по умолчанию `sherpa`, `url: ""`,
  `vits-piper-ru_RU-dmitri-medium`, `dmitri`, `22050`, `output: "hub"`).
  `sherpa` — локальный piper без URL (нужен компонент `piper-phonemize`,
  см. «Локальный голосовой рантайм»); `gigaedge` — локальный `kesha-engine`
  без URL, только на `linux-x64`; `openai` — OpenAI-compatible сервис с
  обязательным `url`. Для `sherpa` доступны четыре локальных piper-голоса
  `dmitri`, `irina`, `denis`, `ruslan`
  (`vits-piper-ru_RU-<voice>-medium`, 22050 Гц); для `gigaedge` — модель
  `gigaedge-ru`, голоса `ru-giga-f01` (женский) и `ru-giga-m01` (мужской),
  24 кГц;
- `llm`: `provider` (`openai` | `ollama`), `url`, `model`, `apiKey`,
  `systemPrompt`, `temperature`, `toolsEnabled`, `topP`, `maxTokens`, `numCtx`,
  `keepAlive`, `extraHeaders`, `extraBody` (по умолчанию `openai`,
  `http://127.0.0.1:11434/v1`, `qwen2.5:7b-instruct`, `temperature: 0.3`,
  `toolsEnabled: true`, `topP: 1`, `maxTokens: 0`, `numCtx: 0`, `keepAlive: ""`,
  `extraHeaders: ""`, `extraBody: ""`). Валидация формата:
  `topP` — число 0..1; `maxTokens` — 0..32768; `numCtx` — 0..262144;
  `keepAlive` — пустая строка или длительность вида `5m`, `30s`, `500ms`,
  `-1`; `extraHeaders` — JSON-объект со строковыми значениями
  (`content-type` и `authorization` из `extraHeaders` игнорируются и не могут
  переопределить заголовки провайдера); `extraBody` — JSON-объект.
  `openai` — OpenAI-compatible `/chat/completions`, `ollama` — нативный
  `/api/chat` и `/api/tags` (из URL для `ollama` удаляются хвостовые `/v1` и
  `/api`, так что URL можно указывать с `/v1` или без);
- `vad`: `silenceMs`, `maxUtteranceMs`, `threshold`;
- `historyTurns` — число последних пар «запрос/ответ» в памяти сессии (по
  умолчанию 6, максимум 20).

Поля `mode`/`TVoiceMode` и режим `gateway` удалены из настроек, каталога
провайдеров и API.

Формат настроек версионирован: `VOICE_SETTINGS_SCHEMA_VERSION = 2` в
`shared/voiceSettings.ts`; в хранилище лежит `{ schemaVersion: 2, settings }`.
При несовпадении версии или старом формате хаб сбрасывает настройки на
дефолты без миграции и не читает старые поля.

Хранение:

- headless (`src/headless.ts`) — JSON-настройки в `voice.json` в каталоге
  данных хаба (ключ `voice` хранит `{ schemaVersion, settings }`);
- desktop (`src/main.ts`) — `electron-store` с именем `voice` (ключ `voice`).

REST API (`server/modules/voice/settingsRoutes.ts`, монтируется под
сессионной авторизацией `/api/v1/voice/settings`):

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/v1/voice/settings` | вернуть `settings` и `catalog` |
| `PUT` | `/api/v1/voice/settings` | сохранить настройки (`{ settings }` или объект настроек) |
| `POST` | `/api/v1/voice/settings/test` | проверить доступность ASR, TTS и LLM (можно с overrides) |

Особенности API:

- `apiKey` никогда не возвращается: в ответе `apiKey: ""` и флаг
  `hasApiKey`;
- пустая строка `apiKey` сохраняет текущий ключ, если провайдер не менялся;
- `apiKey: null` очищает сохранённый ключ;
- при смене провайдера или origin URL сохранённый ключ очищается, если новый
  не передан;
- `POST /test` опрашивает провайдеров с общим таймаутом 6 с и возвращает
  `{ results: { asr, tts, llm } }`, где у каждого результат
  `{ ok, message? }`. Тело необязательно: оно может содержать `settings`
  или объект настроек с любыми из полей `asr`, `tts`, `llm`, `vad`,
  `historyTurns` — они накладываются поверх сохранённых настроек
  (`withTestOverrides`). Пустое тело (в том числе `{}`) проверяет сохранённые
  настройки. Страница `/voice/llm/` через этот механизм проверяет только
  `llm` с текущими значениями формы (включая `apiKey: null` при очистке
  ключа).
- После успешного `PUT /voice/settings` роут вызывает `onChange`, запускающий
  живую перезагрузку сессий (см. «Живая перезагрузка настроек и профилей»).

### API лаборатории

Роутер `server/modules/voice/labRoutes.ts` монтируется по пути
`/api/v1/voice/lab` под общей сессионной авторизацией (`sessionGuard`:
`requireSameOrigin`, `requireAuth`, `requirePasswordChanged`) — так же, как
`/api/v1/voice/settings`.

| Метод | Путь | Назначение |
| --- | --- | --- |
| `POST` | `/api/v1/voice/lab/tts` | синтез текста в WAV |
| `POST` | `/api/v1/voice/lab/asr` | распознавание PCM в текст |
| `POST` | `/api/v1/voice/lab/asr/models` | список моделей ASR-провайдера |
| `POST` | `/api/v1/voice/lab/llm/chat` | пробный запрос к LLM |
| `POST` | `/api/v1/voice/lab/llm/models` | список моделей LLM-провайдера |

`POST /api/v1/voice/lab/tts` принимает JSON `{ text, provider?, url?, model?,
voice?, sampleRate?, apiKey? }`:

- `text` обязателен, обрезается по краям, не длиннее 4000 символов;
- `provider` — `sherpa` | `openai` | `gigaedge`;
- `url`, `model`, `voice` — непустые строки; `apiKey` — непустая строка (пустая
  игнорируется, сохранённый ключ не затирается);
- `sampleRate` — число в диапазоне 8000..48000;
- переданные поля накладываются на сохранённые настройки TTS
  (`normalizeVoiceSettings`), пустые `model`/`voice` (и пустой `url` для
  `openai`) в итоге дают `400`; локальным провайдерам `sherpa`/`gigaedge`
  URL не требуется;
- успешный ответ — WAV (`Content-Type: audio/wav`, `Cache-Control: no-store`)
  с заголовком `X-Sample-Rate` (частота из провайдера, иначе из настроек);
- ошибки: `400` — невалидное тело или пустые обязательные поля, `502` —
  ошибка провайдера или пустое аудио, `504` — таймаут провайдера.

`POST /api/v1/voice/lab/asr` принимает JSON `{ pcmBase64, sampleRate?,
language?, provider?, url?, model?, apiKey? }`:

- `pcmBase64` — base64 от PCM16LE (длина в байтах чётная), непустой, не
  больше 10 МБ (`MAX_PCM_BYTES`);
- `sampleRate` — по умолчанию 16000, допустимо 8000..48000 (округляется);
- `language` — строка до 64 символов;
- `provider` — `sherpa` | `openai`; `url`, `model`, `apiKey` — как в TTS
  (для локального `sherpa` URL не требуется, для `openai` пустой `url` даёт
  `400`);
- overrides накладываются на сохранённые настройки ASR;
- ответ — `{ text }`; ошибки `400`/`502`/`504` аналогичны `/tts`.

`POST /api/v1/voice/lab/asr/models` принимает необязательный JSON с overrides
`{ provider?, url?, model?, apiKey? }`:

- для `sherpa` возвращает модели, найденные локальным воркером в `modelsDir`
  (`{ models }`), URL не требуется;
- для `openai` читает `GET {url}/models` (`data[].id`); пустой `url` даёт
  `400`, ошибки провайдера — `502`/`504`.

`POST /api/v1/voice/lab/llm/chat` принимает `{ messages, llm? }`:

- `messages` — непустой массив до 20 сообщений `{ role: "user" | "assistant",
  content }`, последнее сообщение — `user`, суммарная длина контента до 20000
  символов;
- `llm` — необязательные overrides настроек LLM (валидируются как секция
  `llm` в `validateVoiceSettingsInput` и накладываются поверх сохранённых);
- системный prompt берётся из эффективных настроек LLM; ответ — `{ content }`;
- ошибки: `400` — невалидное тело или пустые `url`/`model`, `502`/`504` —
  ошибка/таймаут провайдера.

`POST /api/v1/voice/lab/llm/models` принимает необязательный JSON с overrides
`{ provider?, url?, model?, apiKey?, extraHeaders? }` (пустое тело проверяет
сохранённые настройки LLM):

- `provider` — `openai` | `ollama`; `url` — непустая строка; `model` —
  строка; `apiKey` — строка или `null`; `extraHeaders` — JSON-объект со
  строковыми значениями;
- overrides накладываются на сохранённые настройки LLM через
  `normalizeVoiceSettings`;
- список берётся у провайдера: `openai` читает `GET {url}/models`
  (`data[].id`), `ollama` — `GET {url}/api/tags` (`models[].name`); для
  `ollama` дополнительно отдаётся `loaded` (из `GET {url}/api/ps`);
- успешный ответ — `{ models: string[], loaded?: string[] }`; ошибки: `400` —
  невалидное тело или пустой `url`/не задан URL, `502` — ошибка провайдера
  или провайдер не поддерживает список моделей, `504` — таймаут провайдера.

Ограничение размера тела: `createJsonBodyParser` в `server/app/server.ts`
использует `express.json({ limit: '15mb' })` для путей с префиксом
`/api/v1/voice/lab/` (константа `VOICE_LAB_JSON_LIMIT`), для остальных —
стандартный лимит. При превышении (в том числе при base64 PCM больше 15 МБ
JSON) обработчик ошибок отвечает `413 { error: 'Payload too large' }`;
невалидный JSON — `400 { error: 'Invalid JSON' }`.

### API менеджера моделей

Каталог и типы моделей описаны в `shared/voiceModels.ts` (встроенный
`VOICE_MODEL_CATALOG`): ASR — zipformer small RU int8/fp32, GigaAM v4 RU+EN,
Parakeet TDT 0.6B v3 и Parakeet Ultra (25 языков, CC-BY-4.0, free),
Whisper tiny/base/small/turbo; TTS — русские голоса piper `dmitri`, `denis`,
`irina`, `ruslan` и GigaEdge (`ru-giga-f01`/`ru-giga-m01`); LLM — Ollama-модели
`qwen2.5:7b-instruct`, `qwen3:8b`, `llama3.1:8b`, `mistral:7b`, `gemma2:9b` и
BYOL-записи `llm-custom-byol`, `asr-custom-byol`, `tts-custom-byol`.
Каждая запись содержит тип, движок, лицензию (`license.commercial`:
`yes`/`no`/`check`, `requiresAcceptance`, `notes`), цену
(`free`/`paid`/`byol`), размер, языки, теги и источник (`archive`, `files`,
`gigaedge`, `ollama`, `external`).

Менеджер `server/modules/voice/modelManager.ts` и роутер
`server/modules/voice/modelRoutes.ts` монтируются в защищённом `apiRouter`
хаба по пути `/api/v1/voice/models` (та же сессионная авторизация
`sessionGuard`, что у `/voice/settings` и `/voice/lab`).

Пути и состояние:

- модели — `VOICE_MODELS_DIR` или `~/.local/share/vuesp-voice/models`;
- GigaEdge — `VOICE_KESHA_ENGINE` (по умолчанию
  `~/.local/share/vuesp-voice/kesha/kesha-engine`) и `VOICE_KESHA_CACHE_DIR`
  (по умолчанию `~/.local/share/vuesp-voice/kesha-cache`);
- состояние (`acceptedLicenses`, `customModels`, кэш удалённого каталога) —
  `voice-models-state.json` в `dataDirectory` (или
  `~/.local/share/vuesp-voice`), атомарная запись с правами `0600`;
- компоненты (например, `piper-phonemize`) — `<stateDir>/components`, где
  `stateDir` — `dataDirectory` хаба, иначе `~/.local/share/vuesp-voice`;
- URL Ollama — опция/`VUESP_OLLAMA_URL`, настройки LLM или
  `http://127.0.0.1:11434`;
- лимит загрузки — `VUESP_VOICE_MODEL_MAX_UPLOAD_MB` (по умолчанию 8192 МБ);
- удалённый каталог — `VUESP_VOICE_MODEL_CATALOG_URL` (записи строго
  валидируются и накладываются поверх встроенных; при ошибке кэш не
  обновляется).

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/v1/voice/models/` | обзор: `catalog`, `installed`, `system`, `operations` |
| `GET` | `/api/v1/voice/models/catalog` | `{ catalog }` (встроенный + удалённый кэш) |
| `POST` | `/api/v1/voice/models/catalog/refresh` | обновить удалённый каталог, ответ `{ catalog }` |
| `GET` | `/api/v1/voice/models/system` | CPU/ядра/RAM/диск/GPU, доступность Ollama, `modelsDir` |
| `POST` | `/api/v1/voice/models/install` | установить запись каталога: `{ id, acceptLicense? }` → 202 `{ operation }` |
| `POST` | `/api/v1/voice/models/install-url` | скачать архив/GGUF по URL: `{ url, token?, id?, name?, kind, engine, acceptLicense? }` → 202 `{ operation }` |
| `POST` | `/api/v1/voice/models/upload` | raw-тело (`application/octet-stream`), мета в query `kind`, `engine`, `filename`, `id?`, `name?`, `acceptLicense?` → 201 `{ operation, installed }` |
| `POST` | `/api/v1/voice/models/import` | импорт пути на сервере (каталог, архив, GGUF): `{ path, id?, name?, kind, engine, licenseName?, acceptLicense? }` → 202 `{ operation }` |
| `POST` | `/api/v1/voice/models/ollama/pull` | `{ model }` → 202 `{ operation }` (NDJSON-прогресс Ollama) |
| `POST` | `/api/v1/voice/models/ollama/delete` | `{ name }` → `{ ok: true }` |
| `DELETE` | `/api/v1/voice/models/:id` | удалить установленную модель → `{ ok: true }` |
| `GET` | `/api/v1/voice/models/operations/:id` | состояние операции `IVoiceModelOperation` |

Особенности:

- лицензии с `requiresAcceptance` требуют `acceptLicense: true` (или ранее
  принятой лицензии в state); иначе `409 { error, code:
  "LICENSE_ACCEPTANCE_REQUIRED", license, id }`;
- базовые модели (`base: true`) удалить нельзя — `409
  BASE_MODEL_PROTECTED`; удаление проверяет, что путь находится внутри
  `modelsDir` (или кэша GigaEdge), и не следует по symlink;
- архивы проверяются до и после распаковки (запрещены абсолютные пути, `..`,
  symlink/hardlink); установка загрузок сверяет SHA-256 (если задан),
  валидирует файлы под `kind`/`engine` и возвращает `409 ALREADY_INSTALLED`
  при повторе;
- для `gigaedge` менеджер скачивает `kesha-engine` и файлы модели
  `drakulavich/gigaedge-tts-ru` (pinned revision) в кэш; GigaEdge доступен
  только на `linux-x64`: на других платформах установка из каталога,
  `install-url`, `upload` и `import` возвращают
  `501 { code: "UNSUPPORTED_PLATFORM" }`, а установленный GigaEdge не
  обнаруживается;
- GGUF-файлы для `ollama` сохраняются в `models/llm/<id>/model.gguf` и
  импортируются командой `ollama create`; для `llama.cpp` файл остаётся в
  `modelsDir` (подключение — через OpenAI-compatible сервер на `/voice/llm/`);
- операции `install`/`upload`/`import`/`ollama-pull` выполняются в фоне с
  прогрессом (`status`, `phase`, `percent`, `receivedBytes`, `totalBytes`,
  `message`, `error`, `result`); в памяти хранится до 100 последних операций,
  фронтенд опрашивает `GET /operations/:id` каждые ~700 мс;
- ошибки ожидаемых сценариев возвращаются JSON с `status`, `error`, `code`
  и деталями (например, `license`); внутренние ошибки — 500 без утечки
  подробностей.

### API компонентов

Роутер `server/modules/voice/componentRoutes.ts` смонтирован в защищённом
`apiRouter` по пути `/api/v1/voice/components` (та же сессионная авторизация,
что у `/voice/settings`):

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/v1/voice/components/piper-phonemize` | статус `{ installed, supported, version, platform, path?, license }` |
| `POST` | `/api/v1/voice/components/piper-phonemize/install` | скачать и установить компонент → тот же статус |

`piper-phonemize-node@1.6.1` — опциональный компонент локального
piper-синтеза (лицензия GPL-3.0-or-later). В установщик хаба и npm-пакет он не
входит: скачивается по требованию (~9,4 МБ) с закреплённых URL npm registry с
проверкой sha512 и распаковывается в
`<voice-root>/components/piper-phonemize/1.6.1/node_modules/...`, где
`<voice-root>` — `dataDirectory` хаба, иначе `~/.local/share/vuesp-voice`.
Устанавливается из UI (блок «Компонент локального синтеза» на странице
«Голосовой ассистент» → Синтез при провайдере `sherpa`, кнопка «Установить»)
или автоматически при первом синтезе piper: воркер отвечает
`component_missing`, клиент `localRuntime.ts` устанавливает компонент и
повторяет запрос. Ошибки: `501 UNSUPPORTED_PLATFORM` — платформа не
поддерживается, `502 DOWNLOAD_FAILED`/`INTEGRITY_MISMATCH` — ошибка загрузки
или проверки sha512, `500 INSTALL_FAILED` — неполный/неустановленный пакет.
Модели piper/ASR по-прежнему скачиваются из каталога `/voice/models/`
(`server/modules/voice/modelManager.ts`) и в runtime не входят.

### Трассировка и отладка

- `GET /api/v1/voice/trace` — события голосовой трассы; query-параметры
  `afterId`, `limit` (по умолчанию 200, максимум 500), `sessionId`,
  `endpointId`;
- `DELETE /api/v1/voice/trace` — очистить трассу;
- события хранятся в кольцевом буфере на 500 записей в памяти, секреты в них
  маскируются; трасса покрывает и сессии `/ws/voice`, и мост устройств
  `/esp`;
- эндпоинт закрыт общей сессионной авторизацией хаба.

### Страницы UI

Голосовой раздел разделён на страницы, связанные общей навигацией
`frontend/components/voice/VoiceSectionNav.vue` (`/voice/`, `/voice/asr/`,
`/voice/tts/`, `/voice/llm/`, `/voice/models/`, `/voice/devices/`,
`/voice/debug/`, `/voice/settings/`). Доступ наследуется от права `voice` (`/voice`): все
дочерние пути `/voice/*` закрыты тем же разрешением в
`frontend/utils/access.ts`.

- `/voice/` (`frontend/pages/voice/index.vue`) — живой ассистент: кнопка
  разговора с микрофоном, текстовый ввод, лента диалога, индикатор
  состояния, отмена текущего ответа, переподключение WebSocket и включение
  звука при блокировке автоплея. При открытии WebSocket страница сразу
  отправляет `hello` v2: стабильный deviceId `web:<uuid>` в `localStorage`,
  `deviceKind: "web"`, `model: "vuesp-hub-web"`, capabilities с PCM16
  16 кГц на входе, набором частот 8000..48000 на выходе,
  `tts.local: false`, `display.text: true`, `transport: "web"`. Страница
  обрабатывает `ready` v2, `answer.tts` (`client`/`none` не ждут аудио и
  завершают ответ по `tts_end`) и показывает ошибки `error`. Изменения
  настроек и профиля применяются на лету: хаб присылает свежий `ready` без
  переподключения.
- `/voice/asr/` (`frontend/pages/voice/asr.vue`) — настройки ASR (провайдер,
  модель, язык, API-ключ, словарь; URL показывается только для `openai`) и
  запись с микрофона → текст в
  режиме push-to-talk: кнопку удерживают во время речи (pointer или
  Space/Enter), после отпускания запись останавливается и PCM автоматически
  уходит в `POST /api/v1/voice/lab/asr`; максимальная длительность — 60 с с
  авто-стопом и отправкой. Если отпустить кнопку до завершения
  `getUserMedia`, запись отменяется без отправки. Распознанный текст
  показывается в `VoiceCodeBlock` (стиль блока кода с контрастным текстом в
  тёмной теме и кнопкой копирования с запасным путём через
  `document.execCommand`). Во время записи счётчик секунд показывается
  визуально, а live-region объявляет статус без секунд.
- `/voice/tts/` (`frontend/pages/voice/tts.vue`, панель
  `frontend/components/voice/VoiceTtsPanel.vue`) — настройки TTS (провайдер,
  модель, голос, sampleRate, `output` — `hub`/`client`/`none`, API-ключ,
  сохранение; URL показывается только для `openai`) и синтез: текст →
  `POST /api/v1/voice/lab/tts` → WAV, прослушивание через `<audio>` и
  скачивание (`voice-lab.wav`), с показом частоты, размера и длительности.
  При смене провайдера форма сама подставляет дефолты модели/голоса/частоты
  (`sherpa`: `vits-piper-ru_RU-dmitri-medium` / `dmitri` / 22050; `openai`:
  `tts-1` / `alloy` / 24000; `gigaedge`: `gigaedge-ru` / `ru-giga-f01` /
  24000); у локальных провайдеров URL не требуется и остаётся пустым.
  Подсказки голосов зависят от провайдера (`sherpa`: `dmitri`, `irina`,
  `denis`, `ruslan`; `openai`: `alloy`, `nova`; `gigaedge`: `ru-giga-f01`,
  `ru-giga-m01`); выбор подсказки модели/голоса синхронизирует второе поле,
  для `gigaedge` выводится подсказка о голосах и частоте 24 кГц. При
  провайдере `sherpa` показывается блок «Компонент локального синтеза»
  (`piper-phonemize`): статус, лицензия и кнопка «Установить»
  (`GET/POST /api/v1/voice/components/piper-phonemize[/install]`).
- `/voice/llm/` (`frontend/pages/voice/llm.vue`) — настройки LLM (провайдер
  `openai`/`ollama`, URL, модель, temperature, `topP`, `maxTokens`, а для
  `ollama` также `numCtx` и `keepAlive`, API-ключ, systemPrompt,
  `toolsEnabled`, JSON-поля `extraHeaders`/`extraBody`, сохранение) и проверка
  связи: кнопка отправляет текущие значения формы в
  `POST /api/v1/voice/settings/test` и показывает результат `llm`. В форме
  есть шаблоны подключения (Ollama локально, llama.cpp, vLLM, LM Studio,
  LocalAI, OpenAI), подсказка для внешнего Ollama (`OLLAMA_HOST=0.0.0.0:11434`,
  URL можно с `/v1` или без) и для `openai` (URL обычно с `/v1`). Кнопка
  «Загрузить модели» вызывает `POST /api/v1/voice/lab/llm/models` с текущими
  `provider`/`url`/`model`/`apiKey`/`extraHeaders` и показывает список моделей
  сервера. `extraHeaders` и `extraBody` проверяются на корректность JSON/типов
  до сохранения и проверки связи. Общие элементы страниц — `VoiceSectionNav`,
  `VoiceHintButtons`, `VoiceApiKeyField`, `VoiceCodeBlock`.
- `/voice/models/` (`frontend/pages/voice/models.vue`) — управление
  локальными моделями: системная сводка (CPU, RAM, GPU, диск, Ollama,
  `modelsDir`), установленные модели с фильтром по типу и удалением через
  `VDialog` (базовые защищены), каталог с фильтрами по типу/цене и
  установкой/загрузкой/покупкой/BYOL-подсказками, форма добавления своей
  модели (файл через XHR-загрузку с прогрессом, URL с эфемерным токеном,
  путь на сервере, Ollama pull; чекбокс прав/лицензии), блок Ollama и
  список операций с прогрессом. После завершения операций обновляется
  `GET /api/v1/voice/models/`. На страницах ASR/TTS/LLM рядом с выбором
  модели есть ссылка «Управление моделями» на `/voice/models/`.
- `/voice/debug/` (`frontend/pages/voice/debug.vue`, пункт навигации
  `voice.nav.debug`) — просмотр голосовой трассы: опрос
  `GET /api/v1/voice/trace` примерно раз в секунду с `limit=200`, группировка
  по сессиям и ходам, очистка через диалог (`DELETE`). Показывает события
  сессий `/ws/voice` и моста `/esp`.
- `/voice/settings/` (`frontend/pages/voice/settings.vue`) — параметры VAD
  (`silenceMs`, `maxUtteranceMs`, `threshold`), `historyTurns`, сохранение и
  проверка всех провайдеров (`POST /api/v1/voice/settings/test` с пустым
  телом — по сохранённым настройкам).
- `/voice/devices/` (`frontend/pages/voice/devices.vue`) — управление
  голосовыми профилями и устройствами. Страница загружает
  `GET /api/v1/voice/profiles`, показывает кнопку обновления; изменения
  профилей и назначений применяются к открытым сессиям на лету. Раздел профилей: список с краткой сводкой overrides (TTS,
  ASR/LLM/VAD/история — бейджами), количеством назначенных устройств,
  созданием (кнопка «Добавить профиль»), редактированием и удалением через
  `VDialog` (409 `PROFILE_IN_USE` показывается в диалоге). Редактор профиля
  управляет только TTS: чекбокс «Переопределить TTS» (при выключенном
  `overrides.tts` не сохраняется), провайдер/голос/модель/частота/URL и
  `output` (`hub`/`client`/`none`), а для внешнего `openai` — API-ключ
  (пустое поле не переопределяет ключ, очистка отправляет `null`); ASR, LLM,
  VAD и история сохраняются из существующего профиля и не редактируются.
  Раздел устройств: строки с индикатором онлайн/офлайн по
  `activeSessions`, именем, типом (`esp32`/`android`/`usb`/`web`/`custom`),
  моделью, `deviceId`, прошивкой, сводкой capabilities (PCM sampleRates и
  бейджи локального TTS/wake word/экрана), временем подключения или
  последней активности, фактическим `ttsOutput` активной сессии (с учётом
  fallback `client → hub`). Профиль устройства меняется через
  `PUT /endpoints/:id` (`profileId` или `null`); удаление доступно только для
  офлайн-устройств (для онлайн кнопка отключена, 409 `ENDPOINT_ACTIVE`
  показывается в диалоге). Над списком — панель массового назначения:
  фильтр типа устройств («Все устройства»/ESP32/Android/USB/Web/Другое) и
  профиля, отправка `POST /endpoints/assign` с `updated` в сообщении.
  Известные коды ошибок API (`PROFILE_IN_USE`, `ENDPOINT_ACTIVE`, `INVALID_*`,
  `*_NOT_FOUND`) переводятся в понятные сообщения, остальные показывают
  `error.message`.

Микрофон в браузере (`getUserMedia`) работает только в безопасном контексте
— по HTTPS или на `localhost`. При открытии хаба по LAN-IP (например,
`http://192.168.x.x:8888/voice/`) браузер блокирует `getUserMedia`, и запись
с микрофона на `/voice/` и `/voice/asr/` недоступна (страницы это
проверяют через `isSecureContext` и показывают подсказку).

## Локальный голосовой рантайм

Локальные ASR и TTS выполняются в JS/Node внутри хаба, без Python-сайдкара и
отдельного HTTP-порта:

- клиент `server/modules/voice/localRuntime.ts` держит один ленивый
  `worker_threads`-воркер `server/modules/voice/voice-worker.cjs` на набор
  каталогов (`modelsDir`, `componentsDir`, `keshaEngine`, `keshaCache`);
  запросы идут через `postMessage` (таймаут 60 с, health — 10 с), отмена — по
  `AbortSignal`, `shutdown()` завершает воркер при остановке хаба;
- воркер использует `sherpa-onnx-node@2.0.4` (Apache-2.0, нативный addon под
  платформы, в зависимостях хаба). Поддерживаемые модели:
  - ASR: streaming zipformer, offline NeMo/GigaAM (`nemo_transducer`),
    Whisper (`sherpa-onnx-whisper-<variant>`);
  - TTS: piper (VITS, голоса `dmitri`, `irina`, `denis`, `ruslan`) и
    GigaEdge через `kesha-engine` (`child_process`, бинарь только
    `linux-x64`, голоса `ru-giga-f01`/`ru-giga-m01`);
- модели ASR/piper скачиваются из каталога `/voice/models/`
  (`server/modules/voice/modelManager.ts`) в `modelsDir` и в runtime не
  входят; по умолчанию `~/.local/share/vuesp-voice/models` (или
  `VOICE_MODELS_DIR`); GigaEdge-движок и кэш моделей — в
  `~/.local/share/vuesp-voice/kesha/kesha-engine` и `kesha-cache`
  (`VOICE_KESHA_ENGINE`, `VOICE_KESHA_CACHE_DIR`); `GigaEdge` ограничен
  `linux-x64` (проверка в воркере и `modelManager`);
- `piper-phonemize-node@1.6.1` — опциональный компонент локального
  piper-синтеза (GPL-3.0-or-later), не входит в установщик и скачивается по
  требованию (~9,4 МБ) с pinned URL/sha512 в
  `<voice-root>/components/piper-phonemize/1.6.1/node_modules/...`
  (`<voice-root>` — `dataDirectory` хаба или `~/.local/share/vuesp-voice`).
  Устанавливается из UI (блок «Компонент локального синтеза» в «Голосовой
  ассистент» → Синтез, кнопка «Установить») или автоустанавливается при
  первом синтезе piper; API —
  `GET/POST /api/v1/voice/components/piper-phonemize[/install]`;
- VAD/Turn (Silero VAD, Smart Turn) из старого сайдкара в MVP не перенесены:
  оркестратор использует встроенный RMS/`silenceMs` и опциональный
  `checkTurn` (локальный ASR его не предоставляет);
- `127.0.0.1:8765` хабом не используется; дефолтные URL локальных
  провайдеров (`sherpa`, `gigaedge`) пустые, URL обязателен только для
  `openai`.

## Legacy/dev-инструмент `services/voice-local`

Раздел описывает **legacy/dev-инструмент**: хаб больше не использует
`services/voice-local`, локальный голос выполняется в JS-воркере хаба (см.
«Локальный голосовой рантайм»). Python, venv и HTTP-порт `8765` для работы
хаба не нужны; сам сайдкар в поставку (npm-пакет и desktop-сборку) не входит.
Инструкции ниже сохранены для автономного запуска и отладки legacy-сайдкара.

Для его автономного запуска требуется Python 3.10–3.12. Сайдкар реализован
на `sherpa-onnx` (ASR), `piper-tts` (TTS), `kesha-engine` (GigaEdge TTS), а
также Silero VAD и Smart Turn.

```bash
cd services/voice-local
./install.sh          # venv в ~/.local/share/vuesp-voice/venv
./fetch-models.sh     # модели piper/ASR в ~/.local/share/vuesp-voice/models
./install-gigaedge.sh # kesha-engine и модель GigaEdge в ~/.local/share/vuesp-voice/kesha*
./run.sh              # запуск на 127.0.0.1:8765
```

Проверка: `smoke_test.py` (через venv Python, при запущенном сервисе);
`smoke_test.py --gigaedge` дополнительно синтезирует фразу через GigaEdge
(`ru-giga-f01`) и проверяет частоту 24 кГц.

Модели по умолчанию:

- ASR: `sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16`
  (streaming zipformer); `fetch-models.sh` также ставит
  `sherpa-onnx-streaming-zipformer-small-ru-vosk-2025-08-16` и
  билингвальную offline-модель GigaAM v4 ru-en
  `sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28`
  (русская и английская речь, включая смешанные фразы; MIT). Offline-модели
  (`giga-am`/`nemo` в имени) сайдкар распознаёт через
  `OfflineRecognizer.from_transducer(..., model_type="nemo_transducer")`.
  Parakeet TDT 0.6B v3 и Parakeet Ultra (`sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`,
  `sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8`; 25 европейских языков,
  включая русский, автоопределение языка; CC-BY-4.0 с указанием авторства)
  ставятся из каталога на `/voice/models/` и грузятся тем же offline NeMo
  transducer; поле `language` для них игнорируется. Whisper-модели
  `sherpa-onnx-whisper-<variant>` (файлы
  `*encoder*.onnx`, `*decoder*.onnx`, `*tokens*.txt`, предпочтительно
  `.int8.onnx`) загружаются через
  `OfflineRecognizer.from_whisper(..., language=<ru|en|""|auto>)`; пустой
  `language` включает автоопределение с откатом на `ru`;
- TTS piper: `vits-piper-ru_RU-dmitri-medium` (голос `dmitri`, 22050 Гц);
  `fetch-models.sh` также ставит голоса `irina`, `denis`, `ruslan`
  (`vits-piper-ru_RU-<voice>-medium`);
- TTS GigaEdge: модель `gigaedge-ru`, голоса `ru-giga-f01` (женский) и
  `ru-giga-m01` (мужской), выход 24 кГц. `install-gigaedge.sh` скачивает
  `kesha-engine` (release `v2.13.0`, `kesha-engine-linux-x64`) и модель
  `drakulavich/gigaedge-tts-ru` (pinned revision) в
  `$VOICE_KESHA_CACHE_DIR/models/gigaedge-ru`; скрипт идемпотентен.
  `kesha-engine` — MIT; модель распространяется как `mit-and-others`:
  голосовые графы под MIT, остальные файлы сохраняют свои лицензии
  (Apache-2.0, MIT, CC BY-SA 4.0, BSD-style, CC0), полный перечень — в
  `NOTICE` и каталоге `licenses/` внутри каталога модели.

Переменные окружения: `VOICE_LOCAL_HOST` / `VOICE_LOCAL_PORT` (по умолчанию
`127.0.0.1:8765`), `VOICE_VENV_DIR`, `VOICE_MODELS_DIR`, `VOICE_KESHA_ENGINE`
(путь к `kesha-engine`, по умолчанию `~/.local/share/vuesp-voice/kesha/kesha-engine`),
`VOICE_KESHA_CACHE_DIR` (кэш моделей GigaEdge, по умолчанию
`~/.local/share/vuesp-voice/kesha-cache`), `VOICE_SILERO_VAD_MODEL` (по
умолчанию `~/.local/share/vuesp-voice/models/silero-vad/silero_vad.onnx`),
`VOICE_SMART_TURN_MODEL` (по умолчанию
`~/.local/share/vuesp-voice/models/smart-turn/smart-turn-v3.2-cpu.onnx`),
`VOICE_VAD_TRIM` (`1` — обрезать тишину в `/transcribe`, `0` — отключить);
`install-gigaedge.sh` дополнительно понимает `VOICE_KESHA_DIR`.
`fetch-vad.sh` идемпотентно скачивает Silero VAD (MIT) и Smart Turn v3.2
(BSD-2-Clause) с проверкой sha256; при отсутствии файлов VAD/Turn опциональны
(`503` на `/vad` и `/turn`, распознавание работает без обрезки тишины).
Подробности, пример systemd-юнита и формат моделей — в
[`services/voice-local/README.md`](../../services/voice-local/README.md).

Эндпоинты:

- `GET /health` — состояние моделей ASR/TTS/VAD/Turn; в `tts` есть `engine`,
  `model`, `voice`, `loaded`, `available`, а также `engines`: `piper`
  (`available`, `models`) и `gigaedge` (`available`, `engine`, `model`,
  `modelDir`, `voices`), плюс `modelsDir`; в `asr` есть `availableModels` /
  `models` — список найденных моделей (стриминговых zipformer, offline GigaAM,
  Parakeet и Whisper); `vad` — `{ engine: 'silero', available, model }`,
  `turn` — `{ engine: 'smart-turn', available, model }`;
- `POST /transcribe` — тело `{ pcmBase64, sampleRate, language, model }`,
  ответ `{ text }`; сервис сам приводит PCM к 16 кГц; для Whisper `language`
  может быть `ru`, `en`, пустым или `auto`; при доступном Silero VAD и
  `VOICE_VAD_TRIM != 0` обрезает ведущую/хвостовую тишину (~200 мс padding),
  не трогая внутренние паузы (при ошибке/отсутствии речи — исходный PCM);
- `POST /vad` — тело `{ pcmBase64, sampleRate }`, ответ
  `{ hasSpeech, speechRatio, segments: [{ startMs, endMs }] }` (Silero VAD v5,
  окно 512 + 64 контекста, порог 0.5, minSpeech 250 мс, minSilence 200 мс,
  padding 200 мс); `400` — ошибка входа, `503` — модель недоступна;
- `POST /turn` — тело `{ pcmBase64, sampleRate }`, ответ
  `{ complete, probability }` (Smart Turn v3.2, порог 0.5, последние 8 с с
  left-pad, Whisper log-mel 80×800); `400` — ошибка входа, `503` — модель
  недоступна;
- `POST /synthesize` — тело `{ text, model, voice, speed }`, ответ — сырой
  PCM16LE моно с заголовком `X-Sample-Rate`. Для piper `voice` выбирает модель
  по подстроке, если `model` не указан; для GigaEdge укажите
  `model: "gigaedge-ru"` или `voice: "ru-giga-f01"`/`"ru-giga-m01"`
  (по умолчанию `ru-giga-f01`), скорость ограничивается 0.5–2.0, ответ
  приходит с `X-Sample-Rate: 24000`.

Чтобы добавить другой голос или модель, распакуйте её в
`$VOICE_MODELS_DIR/<имя-модели>`: для ASR (zipformer/GigaAM/Parakeet) нужны
`tokens.txt`, `encoder*.onnx`, `decoder*.onnx`, `joiner*.onnx`; для Whisper —
`*encoder*.onnx`, `*decoder*.onnx`, `*tokens*.txt`; для TTS — `*.onnx` и
`*.onnx.json` с одинаковой основой имени. Затем укажите имя модели в
настройках голоса хаба или установите её со страницы `/voice/models/`.

## Пример LLM на Ollama

Ollama можно подключить нативным провайдером (рекомендуется, поддерживает
`num_ctx`, `keep_alive` и `/api/tags`) или через OpenAI-compatible API:

```bash
ollama serve
ollama pull qwen2.5:7b-instruct
```

В настройках LLM на `/voice/llm/`:

- шаблон «Ollama (локально)» или провайдер `Ollama`;
- URL `http://127.0.0.1:11434` (допускается и с `/v1` — для провайдера
  `ollama` суффикс нормализуется);
- модель `qwen2.5:7b-instruct`.

Для внешнего Ollama на другом хосте запустите его с
`OLLAMA_HOST=0.0.0.0:11434` и укажите IP/порт сервера в URL (например,
`http://192.168.11.107:11434` в локальной сети). Через `llm.extraBody` можно
передать опции Ollama, например `{"options":{"num_thread":4}}`: на хосте с
8 vCPU (4 физических ядра) это избавляет от переподписки потоков и сокращает
задержку, а `keepAlive: "-1"` держит модель и кэш промпта прогретыми. Значение
`num_thread` зависит от ядер хоста (для 2 vCPU использовалось `2`). Шаблоны
формы также включают llama.cpp, vLLM, LM Studio, LocalAI и OpenAI (провайдер
`OpenAI-compatible`, URL обычно заканчивается на `/v1`). Ключ, если он нужен,
задаётся в поле `apiKey`. Кнопка «Загрузить модели» запрашивает список
моделей у сервера (`POST /api/v1/voice/lab/llm/models`).

## Переменные окружения

В `.env.example` хаба:

- `VUESP_VOICE_TOKEN` — Bearer-токен для MCP-эндпоинта
  `/api/v1/voice/mcp/assist`, он же принимается WebSocket `/ws/voice`;
- `VUESP_VOICE_ALLOW_OPEN=1` — явно разрешает MCP-эндпоинт без токена;
- `VUESP_VOICE_GATEWAY_URL` / `VUESP_VOICE_GATEWAY_TOKEN` удалены вместе с
  legacy gateway-режимом и больше не используются.

## Ограничения MVP

- Одновременно активен один провайдер каждого типа (ASR, TTS, LLM).
- История диалога хранится в памяти WebSocket-соединения и не переживает
  переподключение; её длина ограничена `historyTurns`.
- LLM вызывается без стриминга: ответ целиком получается, затем режется на
  фрагменты и озвучивается.
- Локальные модели ASR/TTS и LLM требуют заметных CPU/RAM; на слабом хабе
  используйте внешние OpenAI-compatible сервисы.
- Смена глобальных настроек и профилей применяется на лету: открытые сессии
  получают свежий `ready` без переподключения. Новые локальные ASR/TTS-модели
  в воркере загружаются лениво, поэтому первый ответ после смены модели может
  быть медленнее.
- VAD/Turn (Silero VAD, Smart Turn) в MVP не перенесены в локальный
  JS-рантайм: используется RMS/`silenceMs`, опциональный `checkTurn`
  локальным ASR не предоставляется.
- GigaEdge TTS поддерживается только на `linux-x64`; на других платформах
  установка модели возвращает `501 UNSUPPORTED_PLATFORM`, а синтез недоступен.
- Компонент `piper-phonemize` не входит в поставку и ставится по требованию
  (нужен для локального piper-синтеза).
- Для одного endpoint активна только одна WebSocket-сессия: новое
  подключение закрывает предыдущее.
- Режим `tts.output: "client"` выполняется только для endpoints с
  `capabilities.tts.local: true`; иначе хаб принудительно использует `hub`.
- Профили и endpoints не синхронизируются между хабами; управление ими
  выполняется на странице `/voice/devices/` или через REST API.

## Безопасность

- REST API настроек `/api/v1/voice/settings`, профилей/endpoints
  `/api/v1/voice/profiles` и `/api/v1/voice/endpoints`, трассировки
  `/api/v1/voice/trace`, лаборатории `/api/v1/voice/lab` и менеджера моделей
  `/api/v1/voice/models` закрыты общей сессионной авторизацией хаба
  (`requireSameOrigin`, `requireAuth`, `requirePasswordChanged`).
- JSON-лимит 15 МБ действует только для `/api/v1/voice/lab/*`, чтобы
  передавать записанный PCM в base64; превышение возвращает `413`.
- WebSocket `/ws/voice` проверяет сессионную cookie/Bearer или отдельный
  `VUESP_VOICE_TOKEN`; до авторизации и hello-обмена кадры не принимаются.
- MCP-эндпоинт `/api/v1/voice/mcp/assist` смонтирован до session guard и
  использует собственный Bearer `VUESP_VOICE_TOKEN`; без токена он отвечает
  `503`, если не задан `VUESP_VOICE_ALLOW_OPEN=1`.
- Локальный голосовой воркер хаба не открывает сетевых портов. Legacy-сайдкар
  `services/voice-local` (хабом не используется) слушает только loopback
  (`127.0.0.1:8765`) и не предназначен для публикации в сеть.
- API ключи провайдеров не возвращаются клиенту (только `hasApiKey`) и
  маскируются в публичном представлении настроек и `defaultSettings` профилей.
