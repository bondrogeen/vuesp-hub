# Vuesp voice-local

> **Legacy/dev-инструмент.** Хаб больше не использует этот Python-сайдкар и
> в поставку (npm-пакет и desktop-сборку) он не входит. Локальный голос хаба
> выполняется на Node через `sherpa-onnx-node` и `voice-worker.cjs`
> (`worker_threads`), без Python и отдельного сервиса или порта `8765`.
> Python, venv и HTTP-порт `127.0.0.1:8765` нужны только для автономного
> запуска и отладки самого сайдкара.

Локальный сайдкар (legacy) для автономного запуска: ASR на `sherpa-onnx` (streaming zipformer, offline NeMo GigaAM v4, Parakeet и Whisper), VAD на Silero VAD, определение конца реплики на Smart Turn v3.2, TTS на `piper-tts` (VITS/piper) и `GigaEdge` (`kesha-engine`) на одном HTTP-порту `127.0.0.1:8765`.

## Установка

Для автономного запуска сайдкара требуется Python 3.10-3.12: для `sherpa-onnx==2.0.4` нет wheel под более новые версии (например, 3.14). `install.sh` сам выбирает подходящий интерпретатор из `python3.12`, `python3.11`, `python3.10`, `python3`; можно указать явно через `VOICE_PYTHON`.

```bash
cd services/voice-local
./install.sh          # venv в ~/.local/share/vuesp-voice/venv (или $VOICE_VENV_DIR)
./fetch-models.sh     # piper-модели в ~/.local/share/vuesp-voice/models (или $VOICE_MODELS_DIR)
./install-gigaedge.sh # kesha-engine и модель GigaEdge в ~/.local/share/vuesp-voice/kesha*
./fetch-vad.sh        # Silero VAD и Smart Turn v3.2 в ~/.local/share/vuesp-voice/models
```

Модели Parakeet TDT 0.6B v3 и Parakeet Ultra (`sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`, `sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8`; 25 европейских языков, включая русский; offline NeMo через `sherpa-onnx`, лицензия CC-BY-4.0 с указанием авторства) устанавливаются из каталога на странице `/voice/models/` (в `fetch-models.sh` не входят).

`fetch-models.sh` ставит две русские streaming ASR-модели (`sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16` и `sherpa-onnx-streaming-zipformer-small-ru-vosk-2025-08-16`), билингвальную offline-модель GigaAM v4 ru-en (`sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28`, RU+EN, MIT, поддерживает английские и смешанные фразы, с пунктуацией), а также Whisper (`sherpa-onnx-whisper-<variant>` при наличии в `$VOICE_MODELS_DIR`: `tiny`, `base`, `small`, `turbo`) и четыре русских голоса piper: `dmitri`, `irina`, `denis`, `ruslan` (`vits-piper-ru_RU-<voice>-medium`). В хабе выбор голоса — полями модели/голоса в UI (раздел «Голосовой ассистент» → Синтез); в автономном legacy-сайдкаре голос передаётся в запросе `/synthesize`.

`install-gigaedge.sh` скачивает `kesha-engine` (release `v2.13.0`, `kesha-engine-linux-x64`) и модель `drakulavich/gigaedge-tts-ru` (pinned revision, кэш `$VOICE_KESHA_CACHE_DIR/models/gigaedge-ru`). Доступны голоса `ru-giga-f01` (женский) и `ru-giga-m01` (мужской), выход 24 кГц. Скрипт идемпотентен: уже установленные файлы пропускаются.

`fetch-vad.sh` идемпотентно скачивает и проверяет по sha256 ONNX-модели `silero-vad/silero_vad.onnx` (Silero VAD, MIT) и `smart-turn/smart-turn-v3.2-cpu.onnx` (Smart Turn v3.2, BSD-2-Clause). Если файлов нет, сайдкар работает без VAD/Turn: `/vad` и `/turn` возвращают 503, а распознавание продолжает работать без обрезки тишины.

Если нужного Python нет в `PATH`:

```bash
VOICE_PYTHON=python3.12 ./install.sh
```

Переменные окружения:

- `VOICE_VENV_DIR` — каталог Python venv, по умолчанию `~/.local/share/vuesp-voice/venv`;
- `VOICE_MODELS_DIR` — каталог моделей piper/ASR, по умолчанию `~/.local/share/vuesp-voice/models`;
- `VOICE_KESHA_ENGINE` — путь к `kesha-engine`, по умолчанию `~/.local/share/vuesp-voice/kesha/kesha-engine`;
- `VOICE_KESHA_CACHE_DIR` — кэш моделей GigaEdge, по умолчанию `~/.local/share/vuesp-voice/kesha-cache`;
- `VOICE_LOCAL_HOST` / `VOICE_LOCAL_PORT` — адрес и порт сервиса, по умолчанию `127.0.0.1:8765`;
- `VOICE_SILERO_VAD_MODEL` — путь к ONNX Silero VAD, по умолчанию `~/.local/share/vuesp-voice/models/silero-vad/silero_vad.onnx`;
- `VOICE_SMART_TURN_MODEL` — путь к ONNX Smart Turn v3.2, по умолчанию `~/.local/share/vuesp-voice/models/smart-turn/smart-turn-v3.2-cpu.onnx`;
- `VOICE_VAD_TRIM` — обрезать ведущую/хвостовую тишину в `/transcribe` при наличии Silero VAD (`1` по умолчанию, `0` — отключить).

Для TTS используется пакет `piper-tts==1.9.2`; языковые данные espeak-ng поставляются вместе с ним. Модель piper должна содержать файл `<имя>.onnx` и рядом `<имя>.onnx.json` (например, `ru_RU-dmitri-medium.onnx` и `ru_RU-dmitri-medium.onnx.json`).

## Запуск

```bash
./run.sh
```

Скрипт запускает `server.py` из venv с переменными по умолчанию. Проверка (в другом терминале, через venv python, пока сервис запущен `./run.sh`):

```bash
VOICE_VENV_DIR="${VOICE_VENV_DIR:-${HOME}/.local/share/vuesp-voice/venv}"
"${VOICE_VENV_DIR}/bin/python" smoke_test.py
# дополнительно проверить /vad и /turn:
"${VOICE_VENV_DIR}/bin/python" smoke_test.py --vad-turn
```

Пример systemd-юнита:

```ini
[Unit]
Description=Vuesp voice-local ASR/TTS
After=network.target

[Service]
ExecStart=/home/user/.local/share/vuesp-voice/venv/bin/python /opt/vuesp-voice-local/server.py
Environment=VOICE_LOCAL_HOST=127.0.0.1
Environment=VOICE_LOCAL_PORT=8765
Environment=VOICE_MODELS_DIR=/home/user/.local/share/vuesp-voice/models
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

## API

### `GET /health`

```json
{
  "ok": true,
  "asr": {
    "model": "sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16",
    "loaded": false,
    "available": true,
    "availableModels": [
      "sherpa-onnx-streaming-zipformer-small-ru-vosk-2025-08-16",
      "sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16",
      "sherpa-onnx-whisper-tiny"
    ]
  },
  "vad": {
    "engine": "silero",
    "available": true,
    "model": "/home/user/.local/share/vuesp-voice/models/silero-vad/silero_vad.onnx"
  },
  "turn": {
    "engine": "smart-turn",
    "available": true,
    "model": "/home/user/.local/share/vuesp-voice/models/smart-turn/smart-turn-v3.2-cpu.onnx"
  },
  "tts": {
    "engine": "piper",
    "model": "vits-piper-ru_RU-dmitri-medium",
    "voice": "dmitri",
    "loaded": false,
    "available": true,
    "engines": {
      "piper": { "available": true, "models": ["vits-piper-ru_RU-dmitri-medium", "..."] },
      "gigaedge": {
        "available": true,
        "engine": "/home/user/.local/share/vuesp-voice/kesha/kesha-engine",
        "model": "gigaedge-ru",
        "voices": ["ru-giga-f01", "ru-giga-m01"]
      }
    }
  },
  "modelsDir": "/home/user/.local/share/vuesp-voice/models"
}
```

### `POST /transcribe`

Тело: `{ "pcmBase64": "...", "sampleRate": 16000, "language": "ru", "model": "..." }`.
PCM — int16 little-endian mono; сервис сам приводит частоту к 16 кГц. Ответ: `{ "text": "..." }`.
Если доступна модель Silero VAD и `VOICE_VAD_TRIM` не равен `0`, перед распознаванием обрезается ведущая и хвостовая тишина (с запасом ~200 мс, внутренние паузы сохраняются). Если речь не найдена или VAD недоступен/ошибся, используется исходный PCM — распознавание не ломается.

Streaming-модели zipformer работают через `OnlineRecognizer` (с хвостовой тишиной для завершения фразы). Модели с `giga-am`/`nemo` в имени (GigaAM v4 ru-en, Parakeet TDT v3/Ultra) загружаются как offline `OfflineRecognizer.from_transducer(..., model_type="nemo_transducer")`. GigaAM распознаёт русскую и английскую речь, включая смешанные фразы; Parakeet TDT v3/Ultra поддерживают 25 европейских языков, включая русский, и определяют язык автоматически (лицензия CC-BY-4.0 — требуется указание авторства). Модели Whisper (`sherpa-onnx-whisper-*`, файлы `*encoder*.onnx`, `*decoder*.onnx`, `*tokens*.txt`) загружаются через `OfflineRecognizer.from_whisper(..., language=<ru|en|>)`; пустой `language` или `auto` включает автоопределение языка с откатом на `ru`.

### `POST /vad`

Тело: `{ "pcmBase64": "...", "sampleRate": 16000 }` (PCM16LE mono; частота приводится к 16 кГц).
Ответ: `{ "hasSpeech": true, "speechRatio": 0.55, "segments": [{ "startMs": 1300, "endMs": 5600 }] }`.
Silero VAD v5 (окно 512 сэмплов + 64 сэмпла контекста, порог 0.5, минимальная речь 250 мс, минимальная тишина 200 мс, padding сегментов 200 мс). Если модель недоступна — `503`; ошибки входа — `400`.

### `POST /turn`

Тело: `{ "pcmBase64": "...", "sampleRate": 16000 }`.
Ответ: `{ "complete": true, "probability": 0.99 }` — Smart Turn v3.2 (порог 0.5, последние 8 секунд записи с left-pad нулями, Whisper log-mel 80×800). Если модель недоступна — `503`; ошибки входа — `400`.

### `POST /synthesize`

Тело: `{ "text": "...", "model": "...", "voice": "dmitri", "speed": 1 }`.
Ответ: сырой `audio/pcm` (PCM16LE mono) с заголовком `X-Sample-Rate`. Для piper поле `voice` выбирает модель по подстроке, если `model` не указан (`dmitri` → `vits-piper-ru_RU-dmitri-medium`).

Для GigaEdge укажите `model: "gigaedge-ru"` или `voice: "ru-giga-f01"` / `"ru-giga-m01"` (если голос не указан — `ru-giga-f01`). Сервис запускает `kesha-engine say --voice <voice> --rate <speed> --out <tmp.wav>`, читает WAV (float32/24 кГц или PCM16), приводит к PCM16LE mono и возвращает `X-Sample-Rate: 24000`. `speed` ограничивается 0.5–2.0.

Проверка GigaEdge:

```bash
"${VOICE_VENV_DIR}/bin/python" smoke_test.py --gigaedge
"${VOICE_VENV_DIR}/bin/python" smoke_test.py --vad-turn
```

## Другие модели и голоса

Скачайте и распакуйте нужную модель в `$VOICE_MODELS_DIR/<имя-модели>`:

- ASR (zipformer streaming, GigaAM v4 ru-en и Parakeet TDT v3/Ultra offline NeMo): нужны `tokens.txt`, `encoder*.onnx`, `decoder*.onnx`, `joiner*.onnx`;
- ASR (Whisper): нужны `*encoder*.onnx`, `*decoder*.onnx` и файл токенов `*tokens*.txt` (предпочтительны `.int8.onnx`);
- TTS (piper): нужны `*.onnx` и `*.onnx.json` с тем же именем основы (например, `ru_RU-dmitri-medium.onnx` + `ru_RU-dmitri-medium.onnx.json`); `tokens.txt`/`espeak-ng-data` из тарбола не обязательны для piper.

## Лицензии моделей VAD/Turn

- Silero VAD (`silero-vad/silero_vad.onnx`) — MIT (`snakers4/silero-vad`);
- Smart Turn v3.2 (`smart-turn/smart-turn-v3.2-cpu.onnx`) — BSD-2-Clause (`pipecat-ai/smart-turn-v3`), Whisper-признаки адаптированы из pipecat (BSD-2, частично Apache-2.0/HuggingFace Transformers, см. `whisper_features.py`).

## GigaEdge и лицензии

`kesha-engine` распространяется по MIT; модель `drakulavich/gigaedge-tts-ru` — `mit-and-others`: голосовые графы под MIT, остальные файлы сохраняют свои лицензии (Apache-2.0, MIT, CC BY-SA 4.0, BSD-style, CC0). Полный перечень — в `NOTICE` и каталоге `licenses/` внутри `$VOICE_KESHA_CACHE_DIR/models/gigaedge-ru`.

Хаб берёт модели из своего каталога моделей (по умолчанию `~/.local/share/vuesp-voice/models` или `VOICE_MODELS_DIR`); новую модель для хаба проще установить со страницы `/voice/models/`. Для автономного запуска legacy-сайдкара передайте имя модели в запросе (поле `model`, а для piper — при необходимости `voice`).
