#!/usr/bin/env bash
set -euo pipefail

VOICE_KESHA_DIR="${VOICE_KESHA_DIR:-${HOME}/.local/share/vuesp-voice/kesha}"
VOICE_KESHA_CACHE_DIR="${VOICE_KESHA_CACHE_DIR:-${HOME}/.local/share/vuesp-voice/kesha-cache}"
KESHA_VERSION="${KESHA_VERSION:-v2.13.0}"
ENGINE_URL="${KESHA_ENGINE_URL:-https://github.com/drakulavich/kesha-voice-kit/releases/download/${KESHA_VERSION}/kesha-engine-linux-x64}"
ENGINE_PATH="${VOICE_KESHA_DIR}/kesha-engine"
MODEL_DIR="${VOICE_KESHA_CACHE_DIR}/models/gigaedge-ru"
HF_REPO="drakulavich/gigaedge-tts-ru"
HF_REVISION="0b6d567ae88685474b1cac4e4b25c5706f50d8c4"

mkdir -p "${VOICE_KESHA_DIR}" "$(dirname "${MODEL_DIR}")"

if [[ -x "${ENGINE_PATH}" ]]; then
  echo "kesha-engine already present: ${ENGINE_PATH}"
else
  echo "Downloading kesha-engine ${KESHA_VERSION}..."
  TMP_ENGINE="$(mktemp "${VOICE_KESHA_DIR}/.kesha-engine.XXXXXX")"
  trap 'rm -f "${TMP_ENGINE}"' EXIT
  curl -fL --retry 3 --retry-delay 2 -o "${TMP_ENGINE}" "${ENGINE_URL}"
  chmod +x "${TMP_ENGINE}"
  mv "${TMP_ENGINE}" "${ENGINE_PATH}"
  trap - EXIT
  echo "Installed kesha-engine: ${ENGINE_PATH}"
fi

if [[ -d "${MODEL_DIR}" ]] && [[ -f "${MODEL_DIR}/config.yaml" ]] && [[ -f "${MODEL_DIR}/models/decoder.onnx" ]]; then
  echo "GigaEdge model already present: ${MODEL_DIR}"
else
  echo "Downloading GigaEdge model ${HF_REPO}@${HF_REVISION}..."
  TMP_MODEL_DIR="$(mktemp -d)"
  trap 'rm -rf "${TMP_MODEL_DIR}"' EXIT
  FILES="$(python3 - "${HF_REPO}" "${HF_REVISION}" <<'PY'
import json
import sys
import urllib.request

repo, revision = sys.argv[1], sys.argv[2]
url = f"https://huggingface.co/api/models/{repo}/revision/{revision}"
with urllib.request.urlopen(url, timeout=30) as response:
    data = json.load(response)
for sibling in data.get("siblings", []):
    name = sibling.get("rfilename")
    if name and name != ".gitattributes":
        print(name)
PY
)"
  if [[ -z "${FILES}" ]]; then
    echo "Failed to list files for ${HF_REPO}@${HF_REVISION}" >&2
    exit 1
  fi
  while IFS= read -r file; do
    [[ -z "${file}" ]] && continue
    mkdir -p "${TMP_MODEL_DIR}/$(dirname "${file}")"
    echo "  ${file}"
    curl -fL --retry 3 --retry-delay 2 -o "${TMP_MODEL_DIR}/${file}" \
      "https://huggingface.co/${HF_REPO}/resolve/${HF_REVISION}/${file}"
  done <<< "${FILES}"
  rm -rf "${MODEL_DIR}"
  mkdir -p "$(dirname "${MODEL_DIR}")"
  mv "${TMP_MODEL_DIR}" "${MODEL_DIR}"
  trap - EXIT
  echo "Installed GigaEdge model: ${MODEL_DIR}"
fi

echo "GigaEdge engine: ${ENGINE_PATH}"
echo "GigaEdge cache: ${VOICE_KESHA_CACHE_DIR}"
