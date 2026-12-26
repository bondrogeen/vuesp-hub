#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VOICE_MODELS_DIR="${VOICE_MODELS_DIR:-${HOME}/.local/share/vuesp-voice/models}"
mkdir -p "${VOICE_MODELS_DIR}"

MODELS=(
  "sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16|https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16.tar.bz2"
  "sherpa-onnx-streaming-zipformer-small-ru-vosk-2025-08-16|https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-small-ru-vosk-2025-08-16.tar.bz2"
  "sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28|https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28.tar.bz2"
  "vits-piper-ru_RU-dmitri-medium|https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-ru_RU-dmitri-medium.tar.bz2"
  "vits-piper-ru_RU-irina-medium|https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-ru_RU-irina-medium.tar.bz2"
  "vits-piper-ru_RU-denis-medium|https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-ru_RU-denis-medium.tar.bz2"
  "vits-piper-ru_RU-ruslan-medium|https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-ru_RU-ruslan-medium.tar.bz2"
)

TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "${TMP_DIR}"; }
trap cleanup EXIT

for entry in "${MODELS[@]}"; do
  NAME="${entry%%|*}"
  URL="${entry#*|}"
  TARGET="${VOICE_MODELS_DIR}/${NAME}"
  if [[ -d "${TARGET}" ]] && [[ -n "$(ls -A "${TARGET}" 2>/dev/null)" ]]; then
    echo "Model already present: ${NAME}"
    continue
  fi
  echo "Downloading ${NAME}..."
  ARCHIVE="${TMP_DIR}/${NAME}.tar.bz2"
  curl -fL --retry 3 --retry-delay 2 -o "${ARCHIVE}" "${URL}"
  rm -rf "${TARGET}"
  tar -xjf "${ARCHIVE}" -C "${VOICE_MODELS_DIR}"
  if [[ ! -d "${TARGET}" ]]; then
    echo "Expected model directory was not extracted: ${TARGET}" >&2
    exit 1
  fi
  echo "Installed ${NAME}"
done

echo "Models directory: ${VOICE_MODELS_DIR}"
