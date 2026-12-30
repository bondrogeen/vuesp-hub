# Запуск хаба в режиме разработки

Документ описывает локальный запуск headless-хаба и web UI с горячей
перезагрузкой. Для desktop-оболочки Electron по-прежнему используется
`npm run dev` (`electron-forge start`), это не headless-хаб.

## Быстрый старт

```bash
cp .env.example .env   # затем задайте VUESP_SECRET_KEY (openssl rand -hex 32)
npm run dev:hub
```

Открывайте UI в разработке по адресу `http://localhost:5173`.

`npm run dev:hub` поднимает одной командой две части:

- API-сервер на `http://127.0.0.1:8888` с автоперезапуском при изменении
  `server/**`, `shared/**` и `src/**` (esbuild watch + node);
- Vite dev server UI на `http://localhost:5173` с HMR — запросы `/api/v1`,
  `/proxy`, `/modules` и `/ws/` проксируются на `8888`.

## Скрипты

| Команда | Что делает |
|---|---|
| `npm run dev:hub` | API-сервер (`8888`) + Vite dev server UI (`5173`) одной командой |
| `npm run dev:server` | только API-сервер с автоперезапуском (порт `8888`, `.env` подхватывается) |
| `npm run dev:web` | только Vite dev server UI (`5173`); нужен запущенный API на `8888` (`npm run hub` или `npm run dev:server`) |
| `npm run dev` | Electron desktop dev (`electron-forge start`), не headless-хаб |
| `npm run build:hub` → `npm run hub` | обычный запуск без dev-режима: сборка и запуск на `http://127.0.0.1:8888` |

## Что перезапускается

- Изменения фронтенда применяются через HMR без перезапуска сервера.
- Изменения серверного кода пересобираются watcher'ом, API-сервер
  перезапускается автоматически.
- Изменения в `.cjs`-раннерах (`module-runner.cjs`, `script-runner.cjs`,
  `voice-worker.cjs`) тоже перезапускают dev-сервер.

## Проверка на планшете или телефоне (LAN)

Vite слушает `0.0.0.0:5173` и разрешает внешние хосты, а API-запросы идут
через прокси Vite на `8888`. Чтобы хаб был доступен из локальной сети,
в `hub/.env` должен быть указан `VUESP_HOST=0.0.0.0`:

```dotenv
VUESP_HOST=0.0.0.0
```

После этого откройте с планшета или телефона `http://<ip-компьютера>:5173`.

## Занятый порт 8888

Если порт `8888` уже занят (например, запущен `npm run hub`), dev-сервер не
стартует. Остановите старый процесс и повторите запуск.
