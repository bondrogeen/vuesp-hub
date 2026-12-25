# Релизы desktop-приложения

Документ описывает сборку и публикацию desktop-пакетов `vuesp-hub`
(Linux deb, Windows Squirrel installer, macOS universal zip), подписанные
манифесты обновлений и APT-репозиторий.

## Как запустить релиз

Релиз управляется тегом, как в device-проектах: поднимать версию в
`package.json` и коммитить её перед релизом не нужно.

1. Поставьте тег на нужный коммит и отправьте его в `origin` — подходит
   любой тег, например `v2.0.2` или `V2.0.2`:

   ```bash
   git tag v2.0.2
   git push origin v2.0.2
   ```

2. Workflow `.github/workflows/release.yml` возьмёт версию из тега (ведущая
   `v`/`V` отбрасывается) и перед сборкой пропишет её в `package.json` рабочей
   копии через `npm pkg set version=...` — без коммита и push. Поэтому
   `app.getVersion()`, поле `Version` в `.deb`, `appVersion` в манифестах и
   имена артефактов используют версию тега.
3. Workflow соберёт и опубликует:
   - `test` — `npm ci`, `typecheck`, `lint`, `test`, `build:hub`;
   - `linux` — `.deb` (`vuesp-hub_<version>_amd64.deb`) + `manifest-linux-x64.json`;
   - `windows` — Squirrel Setup `.exe` + `manifest-win32-x64.json`;
   - `macos` — universal `.zip` + `manifest-darwin-x64.json` и
     `manifest-darwin-arm64.json` (оба указывают на один universal-архив);
   - `release` — GitHub Release для тега со всеми артефактами и манифестами;
   - `apt` — обновляет APT-репозиторий в ветке `gh-pages` (только для тегов).

`workflow_dispatch` собирает те же артефакты и создаёт **черновик** релиза.
Необязательный вход `tag` задаёт тег релиза (`vX.Y.Z` или `X.Y.Z`); если он не
задан, используется тег `v<version из package.json>`. Публикация APT при ручном
запуске не выполняется.

Ручной запуск workflow требует настроенного GitHub Pages: источник —
ветка `gh-pages`, каталог `/ (root)`. Публичный адрес APT:
`https://bondrogeen.github.io/vuesp-hub/apt` (позже можно подключить custom
domain и обновить URL в манифестах/инструкции).

## Секреты GitHub

- `UPDATE_SIGNING_KEY` — **обязательный**. Приватный Ed25519-ключ в PEM
  (содержимое файла) или путь к файлу. Если секрет не задан, jobs сборки
  падают с явной ошибкой.
- `APT_GPG_PRIVATE_KEY` / `APT_GPG_KEY_ID` — опционально для подписи APT
  (`Release.gpg` + `InRelease`). Без них репозиторий остаётся неподписанным и
  используется с `[trusted=yes]`.
- `APT_GPG_PASSPHRASE` — опционально, passphrase для GPG-ключа APT.

## Ключи и публичный ключ

```bash
node scripts/release/generate-keys.mjs
```

Скрипт создаёт:

- публичный ключ — `resources/update-public-key.pem` (коммитится в репозиторий
  и встраивается в desktop-сборку);
- приватный ключ — по умолчанию
  `/home/brg/vuesp-hub-release/update-signing-key.pem` (права `600`, вне
  репозитория). Путь можно изменить через `--private-key <path>`, `--out`
  или `UPDATE_SIGNING_KEY_PATH`.

Повторный запуск перезаписывает файлы только с `--force`. Приватный ключ
не печатается в выводе и не должен попадать в git.

## Манифест обновления

```bash
UPDATE_SIGNING_KEY=/home/brg/vuesp-hub-release/update-signing-key.pem \
node scripts/release/make-manifest.mjs \
  --platform linux-x64 \
  --artifact out/make/deb/x64/vuesp-hub_2.0.1_amd64.deb \
  --url https://github.com/bondrogeen/vuesp-hub/releases/download/v2.0.1/vuesp-hub_2.0.1_amd64.deb \
  --out release-assets/manifest-linux-x64.json
```

Скрипт считает `sha256` и `size`, формирует `IReleaseManifest`
(`appVersion`, `channel: stable`, `releasedAt`, `platform`, `url`, `sha256`,
`size`, `dataSchema: 1`, `moduleApiVersion: 1`, `cloudProtocol: 1`,
опционально `notesUrl`) и подписывает Ed25519. Канонический JSON (без
`signature`, рекурсивно отсортированные ключи) совпадает с
`canonicalManifest()` из
`server/modules/update/application/releaseService.ts`.

Манифесты публикуются как ассеты GitHub Release:

```text
https://github.com/bondrogeen/vuesp-hub/releases/latest/download/manifest-<platform>-<arch>.json
```

В desktop-сборку через Vite `define` встраиваются:

- `__VUESP_UPDATE_MANIFEST_TEMPLATE__` — шаблон
  `https://github.com/bondrogeen/vuesp-hub/releases/latest/download/manifest-__PLATFORM__-__ARCH__.json`;
- `__VUESP_UPDATE_PUBLIC_KEY__` — содержимое `resources/update-public-key.pem`.

В `src/main.ts` при старте подставляются `linux-x64`, `win32-x64`,
`darwin-x64` или `darwin-arm64` по `process.platform`/`process.arch`.
Приоритет источников обновления: переменные окружения
(`VUESP_UPDATE_MANIFEST_URL`, `VUESP_UPDATE_PUBLIC_KEY`) → `settings.json`
(`update.manifestUrl`, `update.publicKey`) → встроенные значения.

## APT-репозиторий

```bash
node scripts/release/build-apt-repo.mjs \
  --out apt-publish \
  --deb out/make/deb/x64/vuesp-hub_2.0.1_amd64.deb
```

Скрипт создаёт `apt/` внутри `--out`: пул `pool/main/v/vuesp-hub/`,
`dists/stable/main/binary-amd64/{Packages,Packages.gz,Release}` и
`dists/stable/Release`. Существующие `.deb` в пуле сохраняются при
пересборке. Метаданные читаются через `dpkg-deb -f`.

Подключение на Linux (пока репозиторий не подписан GPG):

```bash
echo "deb [trusted=yes] https://bondrogeen.github.io/vuesp-hub/apt stable main" | sudo tee /etc/apt/sources.list.d/vuesp-hub.list
sudo apt update
sudo apt install vuesp-hub
```

При наличии `APT_GPG_PRIVATE_KEY`/`APT_GPG_KEY_ID` workflow подписывает
`Release` → `Release.gpg` и `InRelease`; после этого `[trusted=yes]` можно
убрать, а ключ публиковать отдельно.

## Как обновляются desktop-сборки

- **Linux**: `.deb` из APT-репозитория (или скачивание с GitHub Release).
  Desktop-процесс не выполняет self-update; проверка манифеста показывает
  доступную версию и ссылку на скачивание.
- **Windows**: Squirrel installer пока ставится вручную; автообновление
  Squirrel можно включить позже, после настройки подписи кода.
- **macOS**: universal `.zip` скачивается и устанавливается вручную до
  появления подписи/нотаризации.

Ограничения: Windows/macOS jobs проверяются только в CI; установщики пока не
подписаны кодом; APT-репозиторий неподписан, пока не заданы GPG-секреты;
universal macOS-сборка может потребовать замены на отдельные `x64`/`arm64`
сборки, если объединение нативных модулей окажется несовместимым.
