#!/usr/bin/env bash
set -euo pipefail

VOICE_MODELS_DIR="${VOICE_MODELS_DIR:-${HOME}/.local/share/vuesp-voice/models}"
SILERO_TARGET="${VOICE_MODELS_DIR}/silero-vad/silero_vad.onnx"
SILERO_URL="https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx"
SILERO_SHA256="f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31"

SMART_TURN_TARGET="${VOICE_MODELS_DIR}/smart-turn/smart-turn-v3.2-cpu.onnx"
SMART_TURN_URL="https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx"
SMART_TURN_SHA256="2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f"

download_model() {
  local name="$1"
  local url="$2"
  local target="$3"
  local expected="$4"
  local actual=""
  local tmp=""

  if [[ -f "${target}" ]] && printf '%s  %s\n' "${expected}" "${target}" | sha256sum -c - >/dev/null 2>&1; then
    echo "Model already present: ${name}"
    return
  fi

  mkdir -p "$(dirname "${target}")"
  tmp="${target}.tmp.$$"
  echo "Downloading ${name}..."
  if ! curl -fL --retry 3 --retry-delay 2 -o "${tmp}" "${url}"; then
    rm -f "${tmp}"
    echo "Failed to download ${name}" >&2
    exit 1
  fi
  actual="$(sha256sum "${tmp}" | awk '{print $1}')"
  if [[ "${actual}" != "${expected}" ]]; then
    rm -f "${tmp}"
    echo "SHA256 mismatch for ${name}: expected ${expected}, got ${actual}" >&2
    exit 1
  fi
  mv "${tmp}" "${target}"
  echo "Installed ${name}"
}

download_model "Silero VAD" "${SILERO_URL}" "${SILERO_TARGET}" "${SILERO_SHA256}"
download_model "Smart Turn v3.2" "${SMART_TURN_URL}" "${SMART_TURN_TARGET}" "${SMART_TURN_SHA256}"

echo "VAD/Turn models directory: ${VOICE_MODELS_DIR}"
