# JWT-авторизация hub

Hub защищает HTTP API, `/proxy` и Socket.IO локальной авторизацией по сессии.
Статические файлы web UI и страница логина остаются публичными.

## Учётная запись и пользователи

- При первом запуске создаётся `admin` с паролем `admin` и флагом
  `mustChangePassword`; до смены пароля защищённые страницы API отвечают
  `403 PASSWORD_CHANGE_REQUIRED`, а Socket.IO отклоняет подключение.
- Пользователи хранятся в `<data-dir>/users.json` (права `0600`); пароль
  хранится scrypt-хешем (`scrypt$<salt>$<hash>`), в открытом виде нигде не
  сохраняется.
- Роли: `admin`, `user`, `viewer`. Доступ к страницам UI настраивается
  ролью по умолчанию или переопределяется для конкретного пользователя;
  правила по ролям хранятся в `<data-dir>/access.json`.
- Управление пользователями — только для роли `admin`:
  - `GET /api/v1/users` — список пользователей;
  - `POST /api/v1/users` — создание (`username`, `password`, `role`,
    опционально `pages`);
  - `PATCH /api/v1/users/:id` — смена логина, пароля, роли и доступа к
    страницам;
  - `DELETE /api/v1/users/:id` — удаление (нельзя удалить себя или
    последнего администратора).
- Доступ к страницам:
  - `GET /api/v1/access` — правила доступа по ролям;
  - `GET /api/v1/access/me` — эффективные страницы текущего пользователя;
  - `PUT /api/v1/access` — изменение правил (только `admin`).

## Сессия, JWT и cookie

- Сессионный JWT подписывается HMAC-SHA256, срок жизни 7 дней.
- Секрет берётся из `VUESP_JWT_SECRET` или создаётся в
  `<data-dir>/jwt.secret` (права `0600`).
- `POST /api/v1/auth/login` выдаёт JWT и устанавливает HttpOnly-cookie
  `SESSION_COOKIE` (`vuesp_session`, `SameSite=Strict`, `Path=/`; `Secure`
  добавляется за HTTPS или при `VUESP_COOKIE_SECURE=1`).
- Запросы принимают токен из cookie или из заголовка
  `Authorization: Bearer <jwt>`. Для state-changing запросов с cookie
  проверяется same-origin (`requireSameOrigin`); Bearer-клиенты без `Origin`
  продолжают работать.
- Браузер не хранит сам JWT в `localStorage`: в web UI там лежит только
  несекретный профиль пользователя (`vuesp-auth-profile`) для синхронной
  проверки роли при отрисовке.
- Для модулей выпускаются короткоживущие module token (5 минут, `aud:
  module`, привязка к `mid`), которые не принимаются как сессия хаба.

## API

```http
POST /api/v1/auth/login
Content-Type: application/json

{"username":"admin","password":"admin"}
```

Ответ:

```json
{
  "token": "<jwt>",
  "user": {
    "id": 1,
    "username": "admin",
    "role": "admin",
    "pages": null,
    "mustChangePassword": true
  }
}
```

Ответ также содержит `Set-Cookie: vuesp_session=<jwt>; HttpOnly; SameSite=Strict`.

- `GET /api/v1/auth/status` — `{ defaultCredentials: boolean }`, признак
  входа с паролем по умолчанию.
- `GET /api/v1/auth/me` — текущий пользователь.
- `POST /api/v1/auth/logout` — очищает cookie сессии.
- `POST /api/v1/auth/change-password` — смена собственного пароля
  (`currentPassword`, `newPassword` от 6 символов), сбрасывает
  `mustChangePassword` и выдаёт новую сессию.

Без токена API отвечает `401 {"error":"Unauthorized"}`.

### Rate limiting

`POST /api/v1/auth/login` защищён `RateLimiter`: не более 10 неудачных
попыток за 5 минут на пару `IP + username`, после чего вход блокируется на
15 минут с ответом `429` и заголовком `Retry-After`. Успешный вход сбрасывает
счётчик.

## Socket.IO

Токен передаётся в handshake (`auth.token`), заголовке `Authorization` или
cookie `vuesp_session`:

```ts
io('/ws/device', { auth: { token } })
```

Middleware проверяет токен для `/ws/device` и `/ws/serial` и отклоняет
соединение при `mustChangePassword`. Модульные сокеты (например,
`/modules/video/cameras/ws/stream/`) проверяют короткоживущий module token
через IPC.

## Web UI

- `/auth/login` — страница входа; при входе с паролем по умолчанию
  выполняется переход на `/auth/change-password/`.
- Router guard перенаправляет на логин, если профиля сессии нет.
- После успешного входа выполняется переход на исходный маршрут.
- В сайдбаре есть кнопка `Sign out`, которая вызывает `/api/v1/auth/logout`
  и возвращает на логин.
- При `401` от API профиль очищается и происходит переход на
  `/auth/login`; при `403 PASSWORD_CHANGE_REQUIRED` — на
  `/auth/change-password/`.

## Ограничения текущего этапа

- Нет refresh-токенов и отзыва отдельных сессий (JWT живёт до истечения
  срока, logout очищает только cookie на клиенте).
- Для LAN-доступа без TLS cookie и трафик идут по HTTP — используйте
  доверенную сеть, SSH-туннель или reverse proxy с HTTPS.
