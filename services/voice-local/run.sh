#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VOICE_VENV_DIR="${VOICE_VENV_DIR:-${HOME}/.local/share/vuesp-voice/venv}"
VOICE_MODELS_DIR="${VOICE_MODELS_DIR:-${HOME}/.local/share/vuesp-voice/models}"
VOICE_LOCAL_HOST="${VOICE_LOCAL_HOST:-127.0.0.1}"
VOICE_LOCAL_PORT="${VOICE_LOCAL_PORT:-8765}"

export VOICE_MODELS_DIR VOICE_LOCAL_HOST VOICE_LOCAL_PORT
exec "${VOICE_VENV_DIR}/bin/python" "${SCRIPT_DIR}/server.py"
