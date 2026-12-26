#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VOICE_VENV_DIR="${VOICE_VENV_DIR:-${HOME}/.local/share/vuesp-voice/venv}"

PYTHON_BIN="${VOICE_PYTHON:-}"
EXPLICIT_PYTHON=0
if [[ -n "${PYTHON_BIN}" ]]; then
  EXPLICIT_PYTHON=1
else
  # sherpa-onnx 2.0.4 ships wheels for Python 3.8-3.12; prefer those versions.
  for candidate in python3.12 python3.11 python3.10 python3; do
    if command -v "${candidate}" >/dev/null 2>&1; then
      PYTHON_BIN="$(command -v "${candidate}")"
      break
    fi
  done
fi

if [[ -z "${PYTHON_BIN}" ]]; then
  echo "Python 3.10-3.12 is required for sherpa-onnx 2.0.4, but no python interpreter was found." >&2
  echo "Install python3.12 (or 3.10/3.11) and rerun, or set VOICE_PYTHON=/path/to/python3.12." >&2
  exit 1
fi

PYTHON_VERSION="$("${PYTHON_BIN}" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
PYTHON_MAJOR="${PYTHON_VERSION%%.*}"
PYTHON_MINOR="${PYTHON_VERSION#*.}"
if [[ "${PYTHON_MAJOR}" != "3" ]] || (( PYTHON_MINOR < 10 )); then
  echo "Unsupported Python ${PYTHON_VERSION}: Python 3.10-3.12 is required for sherpa-onnx 2.0.4." >&2
  echo "Use VOICE_PYTHON=/path/to/python3.12 ./install.sh or install python3.12." >&2
  exit 1
fi
if (( PYTHON_MINOR > 12 )); then
  if [[ "${EXPLICIT_PYTHON}" == "1" ]]; then
    echo "WARNING: Python ${PYTHON_VERSION} is newer than 3.12; sherpa-onnx 2.0.4 wheels may be unavailable. Continuing because VOICE_PYTHON was set explicitly." >&2
  else
    echo "Python ${PYTHON_VERSION} is too new for sherpa-onnx 2.0.4 (supported: 3.10-3.12)." >&2
    echo "Install python3.12 and rerun ./install.sh, or point VOICE_PYTHON=/path/to/python3.12." >&2
    exit 1
  fi
fi

mkdir -p "$(dirname "${VOICE_VENV_DIR}")"
if [[ ! -x "${VOICE_VENV_DIR}/bin/python" ]]; then
  echo "Creating venv with ${PYTHON_BIN} (Python ${PYTHON_VERSION})"
  "${PYTHON_BIN}" -m venv "${VOICE_VENV_DIR}"
fi
"${VOICE_VENV_DIR}/bin/python" -m pip install --upgrade pip
"${VOICE_VENV_DIR}/bin/python" -m pip install -r "${SCRIPT_DIR}/requirements.txt"
echo "Installed voice-local dependencies (sherpa-onnx, piper-tts) into ${VOICE_VENV_DIR}"
