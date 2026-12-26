#!/usr/bin/env python3
"""Local sherpa-onnx ASR / piper + GigaEdge TTS sidecar for Vuesp Hub.

Endpoints:
  GET  /health      -> service and model status
  POST /transcribe  -> JSON { pcmBase64, sampleRate?, language?, model? } -> { text }
  POST /vad         -> JSON { pcmBase64, sampleRate? } -> { hasSpeech, speechRatio, segments }
  POST /turn        -> JSON { pcmBase64, sampleRate? } -> { complete, probability }
  POST /synthesize  -> JSON { text, model?, voice?, speed? } -> raw PCM16LE mono + X-Sample-Rate

Environment:
  VOICE_LOCAL_HOST       bind address (default 127.0.0.1)
  VOICE_LOCAL_PORT       bind port (default 8765)
  VOICE_MODELS_DIR       models directory (default ~/.local/share/vuesp-voice/models)
  VOICE_SILERO_VAD_MODEL Silero VAD ONNX path
  VOICE_SMART_TURN_MODEL Smart Turn v3.2 ONNX path
  VOICE_VAD_TRIM         trim leading/trailing silence in /transcribe (default 1)
"""

from __future__ import annotations

import base64
import glob
import json
import logging
import os
import struct
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import numpy as np

_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

try:
    from whisper_features import compute_smart_turn_features
except Exception as exc:  # pragma: no cover - import error is reported at runtime
    compute_smart_turn_features = None  # type: ignore[assignment]
    WHISPER_FEATURES_ERROR: Exception | None = exc
else:
    WHISPER_FEATURES_ERROR = None

try:
    import onnxruntime as ort
except Exception as exc:  # pragma: no cover - import error is reported at runtime
    ort = None  # type: ignore[assignment]
    ORT_IMPORT_ERROR: Exception | None = exc
else:
    ORT_IMPORT_ERROR = None

try:
    import sherpa_onnx
except Exception as exc:  # pragma: no cover - import error is reported at runtime
    sherpa_onnx = None
    IMPORT_ERROR: Exception | None = exc
else:
    IMPORT_ERROR = None

try:
    from piper_tts import PiperVoice, SynthesisConfig
except Exception as exc:  # pragma: no cover - import error is reported at runtime
    try:
        from piper import PiperVoice  # type: ignore[no-redef]
        from piper_tts.config import SynthesisConfig  # type: ignore[no-redef]
    except Exception:
        PiperVoice = None  # type: ignore[assignment,misc]
        SynthesisConfig = None  # type: ignore[assignment,misc]
        PIPER_IMPORT_ERROR: Exception | None = exc
    else:
        PIPER_IMPORT_ERROR = None
else:
    PIPER_IMPORT_ERROR = None


DEFAULT_ASR_MODEL = "sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16"
DEFAULT_TTS_MODEL = "vits-piper-ru_RU-dmitri-medium"
DEFAULT_TTS_VOICE = "dmitri"
GIGAEDGE_MODEL = "gigaedge-ru"
GIGAEDGE_VOICES = ("ru-giga-f01", "ru-giga-m01")
DEFAULT_GIGAEDGE_VOICE = "ru-giga-f01"
GIGAEDGE_TIMEOUT_SECONDS = 25
TARGET_SAMPLE_RATE = 16000
VAD_WINDOW_SAMPLES = 512
VAD_CONTEXT_SAMPLES = 64
VAD_THRESHOLD = 0.5
VAD_MIN_SPEECH_MS = 250
VAD_MIN_SILENCE_MS = 200
VAD_PAD_MS = 200
SMART_TURN_CHUNK_SAMPLES = TARGET_SAMPLE_RATE * 8

HOST = os.environ.get("VOICE_LOCAL_HOST", "127.0.0.1").strip() or "127.0.0.1"
PORT = int(os.environ.get("VOICE_LOCAL_PORT", "8765"))
MODELS_DIR = Path(
    os.environ.get(
        "VOICE_MODELS_DIR",
        str(Path.home() / ".local" / "share" / "vuesp-voice" / "models"),
    )
).expanduser()
KESHA_ENGINE = Path(
    os.environ.get(
        "VOICE_KESHA_ENGINE",
        str(Path.home() / ".local" / "share" / "vuesp-voice" / "kesha" / "kesha-engine"),
    )
).expanduser()
KESHA_CACHE_DIR = Path(
    os.environ.get(
        "VOICE_KESHA_CACHE_DIR",
        str(Path.home() / ".local" / "share" / "vuesp-voice" / "kesha-cache"),
    )
).expanduser()
GIGAEDGE_MODEL_DIR = KESHA_CACHE_DIR / "models" / GIGAEDGE_MODEL
SILERO_VAD_MODEL = Path(
    os.environ.get(
        "VOICE_SILERO_VAD_MODEL",
        str(Path.home() / ".local" / "share" / "vuesp-voice" / "models" / "silero-vad" / "silero_vad.onnx"),
    )
).expanduser()
SMART_TURN_MODEL = Path(
    os.environ.get(
        "VOICE_SMART_TURN_MODEL",
        str(Path.home() / ".local" / "share" / "vuesp-voice" / "models" / "smart-turn" / "smart-turn-v3.2-cpu.onnx"),
    )
).expanduser()
VAD_TRIM_ENABLED = os.environ.get("VOICE_VAD_TRIM", "1").strip().lower() not in ("0", "false", "no", "off")

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    stream=sys.stdout,
)
LOG = logging.getLogger("vuesp-voice-local")


class ServiceError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _safe_model_dir(name: str) -> Path:
    cleaned = name.strip()
    if not cleaned or "/" in cleaned or "\\" in cleaned or cleaned in (".", ".."):
        raise ServiceError(400, "invalid model name")
    directory = (MODELS_DIR / cleaned).resolve()
    root = MODELS_DIR.resolve()
    if directory.parent != root:
        raise ServiceError(400, "invalid model name")
    if not directory.is_dir():
        raise ServiceError(404, f"model directory not found: {cleaned}")
    return directory


def _pick_onnx(directory: Path, prefix: str, prefer_int8: bool) -> Path | None:
    matches = sorted(glob.glob(str(directory / f"{prefix}*.onnx")))
    if not matches:
        return None
    int8 = [item for item in matches if ".int8." in Path(item).name or item.endswith(".int8.onnx")]
    regular = [item for item in matches if item not in int8]
    if prefer_int8 and int8:
        return Path(sorted(int8)[-1])
    if regular:
        return Path(sorted(regular)[-1])
    return Path(sorted(matches)[-1])


def _resolve_asr_model_dir(model: str) -> Path:
    return _safe_model_dir(model or DEFAULT_ASR_MODEL)


def _is_offline_asr_model(model: str) -> bool:
    key = (model or "").strip().lower()
    return "giga-am" in key or "nemo" in key


def _is_whisper_model(model: str) -> bool:
    return "whisper" in (model or "").strip().lower()


def _pick_glob_file(directory: Path, pattern: str, prefer_int8: bool = False) -> Path | None:
    matches = sorted(glob.glob(str(directory / pattern)))
    if not matches:
        return None
    int8 = [
        item for item in matches
        if ".int8." in Path(item).name or Path(item).name.endswith(".int8.onnx")
    ]
    regular = [item for item in matches if item not in int8]
    if prefer_int8 and int8:
        return Path(int8[0])
    if regular:
        return Path(regular[0])
    return Path(matches[0])


def _find_whisper_files(directory: Path) -> tuple[Path, Path, Path] | None:
    encoder = _pick_glob_file(directory, "*encoder*.onnx", prefer_int8=True)
    decoder = _pick_glob_file(directory, "*decoder*.onnx", prefer_int8=True)
    tokens = _pick_glob_file(directory, "*tokens*.txt", prefer_int8=False)
    if not encoder or not decoder or not tokens:
        return None
    return encoder, decoder, tokens


def _resolve_tts_model_dir(model: str | None, voice: str | None) -> tuple[str, Path]:
    if model and model.strip():
        return model.strip(), _safe_model_dir(model)
    voice_key = (voice or DEFAULT_TTS_VOICE).strip().lower()
    if voice_key:
        try:
            candidates = sorted(
                item.name
                for item in MODELS_DIR.iterdir()
                if item.is_dir() and voice_key in item.name.lower()
            )
        except FileNotFoundError:
            candidates = []
        if candidates:
            return candidates[0], _safe_model_dir(candidates[0])
    return DEFAULT_TTS_MODEL, _safe_model_dir(DEFAULT_TTS_MODEL)


def _find_file(directory: Path, names: tuple[str, ...]) -> Path | None:
    for name in names:
        candidate = directory / name
        if candidate.is_file():
            return candidate
    return None


def _resolve_piper_files(directory: Path, model: str) -> tuple[Path, Path]:
    onnx_files = sorted(glob.glob(str(directory / "*.onnx")))
    if not onnx_files:
        raise ServiceError(404, f"piper onnx model not found in model {model}")
    prefer_int8 = "int8" in model.lower()
    int8 = [item for item in onnx_files if ".int8." in Path(item).name or item.endswith(".int8.onnx")]
    regular = [item for item in onnx_files if item not in int8]
    candidates = int8 if prefer_int8 and int8 else (regular or onnx_files)
    onnx = Path(sorted(candidates)[0])
    config = Path(f"{onnx}.json")
    if not config.is_file():
        raise ServiceError(404, f"piper model config not found: {config.name}")
    return onnx, config


def resample_linear(samples: np.ndarray, input_rate: int, output_rate: int) -> np.ndarray:
    if input_rate == output_rate or samples.size == 0:
        return samples
    duration = samples.size / float(input_rate)
    output_size = max(1, int(round(duration * output_rate)))
    positions = np.arange(output_size, dtype=np.float64) * (float(input_rate) / float(output_rate))
    low = np.floor(positions).astype(np.int64)
    fraction = positions - low
    high = np.minimum(low + 1, samples.size - 1)
    low = np.minimum(low, samples.size - 1)
    return (samples[low] * (1.0 - fraction) + samples[high] * fraction).astype(np.float32)


def parse_pcm_request(body: dict[str, Any]) -> tuple[bytes, int]:
    raw_base64 = body.get("pcmBase64")
    if not isinstance(raw_base64, str) or not raw_base64:
        raise ServiceError(400, "pcmBase64 string is required")
    try:
        pcm = base64.b64decode(raw_base64, validate=True)
    except Exception:
        raise ServiceError(400, "pcmBase64 is not valid base64") from None
    raw_rate = body.get("sampleRate", TARGET_SAMPLE_RATE)
    try:
        sample_rate = int(raw_rate)
    except (TypeError, ValueError):
        raise ServiceError(400, "sampleRate must be a number") from None
    if sample_rate <= 0 or sample_rate > 192000:
        raise ServiceError(400, "sampleRate is out of range")
    return pcm, sample_rate


def pcm16_to_float16k(pcm: bytes, sample_rate: int) -> np.ndarray:
    if not pcm:
        return np.zeros((0,), dtype=np.float32)
    usable = pcm[: len(pcm) - (len(pcm) % 2)]
    if not usable:
        return np.zeros((0,), dtype=np.float32)
    samples = np.frombuffer(usable, dtype="<i2").astype(np.float32) / 32768.0
    if sample_rate and sample_rate != TARGET_SAMPLE_RATE:
        samples = resample_linear(samples, sample_rate, TARGET_SAMPLE_RATE)
    return samples.astype(np.float32)


def is_gigaedge_request(model: str | None, voice: str | None) -> bool:
    model_key = (model or "").strip().lower()
    voice_key = (voice or "").strip().lower()
    return model_key.startswith("gigaedge") or voice_key.startswith("ru-giga-")


def parse_wav_to_pcm16(data: bytes) -> tuple[bytes, int]:
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ServiceError(500, "GigaEdge returned an invalid WAV file")
    offset = 12
    audio_format = 0
    channels = 1
    sample_rate = 0
    bits_per_sample = 0
    data_start = -1
    data_size = 0
    while offset + 8 <= len(data):
        chunk_id = data[offset:offset + 4]
        chunk_size = struct.unpack_from("<I", data, offset + 4)[0]
        body = offset + 8
        if chunk_id == b"fmt " and body + 16 <= len(data):
            audio_format, channels, sample_rate, _byte_rate, _block_align, bits_per_sample = struct.unpack_from(
                "<HHIIHH", data, body
            )
        elif chunk_id == b"data":
            data_start = body
            data_size = min(chunk_size, len(data) - body)
            break
        offset = body + chunk_size + (chunk_size % 2)
    if data_start < 0 or sample_rate <= 0:
        raise ServiceError(500, "GigaEdge WAV has no audio data")
    raw = data[data_start:data_start + data_size]
    if not raw:
        raise ServiceError(500, "GigaEdge returned empty audio")
    channels = int(channels)
    if channels <= 0 or channels > 8:
        raise ServiceError(500, f"GigaEdge WAV has invalid channel count: {channels}")
    sample_rate = int(sample_rate)
    if sample_rate <= 0 or sample_rate > 192000:
        raise ServiceError(500, f"GigaEdge WAV has invalid sample rate: {sample_rate}")
    if audio_format == 3:
        if bits_per_sample != 32:
            raise ServiceError(
                500,
                f"GigaEdge float WAV has unsupported bit depth: {bits_per_sample}",
            )
        frame_bytes = 4 * channels
        usable = raw[: len(raw) - (len(raw) % frame_bytes)]
        if not usable:
            raise ServiceError(500, "GigaEdge returned empty audio")
        try:
            samples = np.frombuffer(usable, dtype="<f4").astype(np.float32)
        except ValueError as exc:
            raise ServiceError(500, f"GigaEdge WAV audio could not be decoded: {exc}") from exc
    elif audio_format == 1:
        if bits_per_sample != 16:
            raise ServiceError(
                500,
                f"GigaEdge PCM WAV has unsupported bit depth: {bits_per_sample}",
            )
        frame_bytes = 2 * channels
        usable = raw[: len(raw) - (len(raw) % frame_bytes)]
        if not usable:
            raise ServiceError(500, "GigaEdge returned empty audio")
        try:
            samples = np.frombuffer(usable, dtype="<i2").astype(np.float32) / 32768.0
        except ValueError as exc:
            raise ServiceError(500, f"GigaEdge WAV audio could not be decoded: {exc}") from exc
    else:
        raise ServiceError(
            500,
            f"GigaEdge WAV format is not supported (format={audio_format}, bits={bits_per_sample})",
        )
    if channels > 1:
        frames = samples.size // channels
        if frames <= 0:
            raise ServiceError(500, "GigaEdge returned empty audio")
        samples = samples[: frames * channels].reshape(frames, channels).mean(axis=1)
    if samples.size == 0:
        raise ServiceError(500, "GigaEdge returned empty audio")
    if not np.all(np.isfinite(samples)):
        samples = np.nan_to_num(samples, nan=0.0, posinf=1.0, neginf=-1.0)
    clipped = np.clip(samples, -1.0, 1.0)
    ints = np.where(clipped < 0, clipped * 32768.0, clipped * 32767.0)
    pcm = np.round(ints).astype("<i2").tobytes()
    return pcm, sample_rate


class VoiceService:
    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._asr_load_lock = threading.Lock()
        self._asr_lock = threading.Lock()
        self._asr_offline_load_lock = threading.Lock()
        self._asr_offline_lock = threading.Lock()
        self._asr_whisper_load_lock = threading.Lock()
        self._asr_whisper_lock = threading.Lock()
        self._tts_load_lock = threading.Lock()
        self._tts_lock = threading.Lock()
        self._vad_load_lock = threading.Lock()
        self._vad_lock = threading.Lock()
        self._turn_load_lock = threading.Lock()
        self._turn_lock = threading.Lock()
        self._asr_cache: dict[str, Any] = {}
        self._asr_offline_cache: dict[str, Any] = {}
        self._asr_whisper_cache: dict[tuple[str, str], Any] = {}
        self._tts_cache: dict[str, tuple[Any, int]] = {}
        self._vad_session: Any = None
        self._turn_session: Any = None

    def _require_sherpa(self) -> None:
        if sherpa_onnx is None:
            raise ServiceError(500, f"sherpa_onnx is not installed: {IMPORT_ERROR}")

    def _require_piper(self) -> None:
        if PiperVoice is None:
            raise ServiceError(500, f"piper-tts is not installed: {PIPER_IMPORT_ERROR}")

    def _tts_available(self, model: str) -> bool:
        try:
            model_name, directory = _resolve_tts_model_dir(model, None)
            _resolve_piper_files(directory, model_name)
            return True
        except ServiceError:
            return False

    def _gigaedge_available(self) -> bool:
        return (
            KESHA_ENGINE.is_file()
            and os.access(KESHA_ENGINE, os.X_OK)
            and GIGAEDGE_MODEL_DIR.is_dir()
        )

    def _piper_models(self) -> list[str]:
        if not self.models_dir.is_dir():
            return []
        return sorted(
            item.name
            for item in self.models_dir.iterdir()
            if item.is_dir() and item.name.startswith("vits-piper-")
        )

    def _is_asr_model_dir(self, directory: Path) -> bool:
        if not directory.is_dir():
            return False
        if _find_whisper_files(directory) is not None and not glob.glob(str(directory / "joiner*.onnx")):
            return True
        if not _find_file(directory, ("tokens.txt",)):
            return False
        for prefix in ("encoder", "decoder", "joiner"):
            if not glob.glob(str(directory / f"{prefix}*.onnx")):
                return False
        return True

    def _asr_models(self) -> list[str]:
        if not self.models_dir.is_dir():
            return []
        return sorted(
            item.name
            for item in self.models_dir.iterdir()
            if self._is_asr_model_dir(item)
        )

    def status(self) -> dict[str, Any]:
        default_asr_dir = self.models_dir / DEFAULT_ASR_MODEL
        piper_models = self._piper_models()
        gigaedge_available = self._gigaedge_available()
        asr_models = self._asr_models()
        return {
            "ok": True,
            "asr": {
                "model": DEFAULT_ASR_MODEL,
                "loaded": DEFAULT_ASR_MODEL in self._asr_cache or DEFAULT_ASR_MODEL in self._asr_offline_cache,
                "available": default_asr_dir.is_dir(),
                "availableModels": asr_models,
                "models": asr_models,
            },
            "vad": {
                "engine": "silero",
                "available": self._vad_available(),
                "model": str(SILERO_VAD_MODEL),
            },
            "turn": {
                "engine": "smart-turn",
                "available": self._turn_available(),
                "model": str(SMART_TURN_MODEL),
            },
            "tts": {
                "engine": "piper",
                "model": DEFAULT_TTS_MODEL,
                "voice": DEFAULT_TTS_VOICE,
                "loaded": DEFAULT_TTS_MODEL in self._tts_cache,
                "available": self._tts_available(DEFAULT_TTS_MODEL),
                "engines": {
                    "piper": {
                        "available": PiperVoice is not None and bool(piper_models),
                        "models": piper_models,
                    },
                    "gigaedge": {
                        "available": gigaedge_available,
                        "engine": str(KESHA_ENGINE),
                        "model": GIGAEDGE_MODEL,
                        "modelDir": str(GIGAEDGE_MODEL_DIR),
                        "voices": list(GIGAEDGE_VOICES),
                    },
                },
            },
            "modelsDir": str(self.models_dir),
        }

    def _asr_files(self, model: str) -> tuple[Path, Path, Path, Path]:
        directory = _resolve_asr_model_dir(model)
        tokens = _find_file(directory, ("tokens.txt",))
        if not tokens:
            raise ServiceError(404, f"tokens.txt not found in model {model}")
        prefer_int8 = "int8" in model.lower()
        encoder = _pick_onnx(directory, "encoder", prefer_int8)
        decoder = _pick_onnx(directory, "decoder", prefer_int8)
        joiner = _pick_onnx(directory, "joiner", prefer_int8)
        if not encoder or not decoder or not joiner:
            raise ServiceError(404, f"ASR onnx files not found in model {model}")
        return tokens, encoder, decoder, joiner

    def _load_asr(self, model: str) -> Any:
        self._require_sherpa()
        if model in self._asr_cache:
            return self._asr_cache[model]
        with self._asr_load_lock:
            if model in self._asr_cache:
                return self._asr_cache[model]
            tokens, encoder, decoder, joiner = self._asr_files(model)
            LOG.info("loading streaming ASR model %s", model)
            recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
                tokens=str(tokens),
                encoder=str(encoder),
                decoder=str(decoder),
                joiner=str(joiner),
                num_threads=2,
                sample_rate=TARGET_SAMPLE_RATE,
                feature_dim=80,
                decoding_method="greedy_search",
                provider="cpu",
            )
            self._asr_cache[model] = recognizer
            LOG.info("streaming ASR model %s loaded", model)
            return recognizer

    def _load_asr_offline(self, model: str) -> Any:
        self._require_sherpa()
        if model in self._asr_offline_cache:
            return self._asr_offline_cache[model]
        with self._asr_offline_load_lock:
            if model in self._asr_offline_cache:
                return self._asr_offline_cache[model]
            tokens, encoder, decoder, joiner = self._asr_files(model)
            LOG.info("loading offline ASR model %s", model)
            recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
                tokens=str(tokens),
                encoder=str(encoder),
                decoder=str(decoder),
                joiner=str(joiner),
                model_type="nemo_transducer",
                num_threads=2,
                provider="cpu",
            )
            self._asr_offline_cache[model] = recognizer
            LOG.info("offline ASR model %s loaded", model)
            return recognizer

    def _load_asr_whisper(self, model: str, language: str) -> Any:
        self._require_sherpa()
        raw_language = (language or "").strip()
        requested_language = "" if raw_language.lower() == "auto" else raw_language
        cache_key = (model, requested_language)
        if cache_key in self._asr_whisper_cache:
            return self._asr_whisper_cache[cache_key]
        with self._asr_whisper_load_lock:
            if cache_key in self._asr_whisper_cache:
                return self._asr_whisper_cache[cache_key]
            directory = _resolve_asr_model_dir(model)
            files = _find_whisper_files(directory)
            if files is None:
                raise ServiceError(404, f"Whisper onnx files not found in model {model}")
            encoder, decoder, tokens = files
            LOG.info("loading Whisper ASR model %s (language=%s)", model, requested_language or "auto")
            try:
                recognizer = sherpa_onnx.OfflineRecognizer.from_whisper(
                    encoder=str(encoder),
                    decoder=str(decoder),
                    tokens=str(tokens),
                    language=requested_language,
                    task="transcribe",
                    num_threads=2,
                    provider="cpu",
                )
                language_used = requested_language
            except Exception as exc:
                if requested_language:
                    raise ServiceError(500, f"Whisper model failed to load: {exc}") from exc
                LOG.warning("Whisper auto language failed (%s); falling back to ru", exc)
                recognizer = sherpa_onnx.OfflineRecognizer.from_whisper(
                    encoder=str(encoder),
                    decoder=str(decoder),
                    tokens=str(tokens),
                    language="ru",
                    task="transcribe",
                    num_threads=2,
                    provider="cpu",
                )
                language_used = "ru"
            cache_key = (model, language_used)
            self._asr_whisper_cache[cache_key] = recognizer
            if language_used != requested_language:
                self._asr_whisper_cache[(model, requested_language)] = recognizer
            LOG.info("Whisper ASR model %s loaded", model)
            return recognizer

    def _require_onnxruntime(self) -> None:
        if ort is None:
            raise ServiceError(503, f"onnxruntime is not installed: {ORT_IMPORT_ERROR}")

    def _vad_available(self) -> bool:
        return ort is not None and SILERO_VAD_MODEL.is_file()

    def _turn_available(self) -> bool:
        return (
            ort is not None
            and compute_smart_turn_features is not None
            and SMART_TURN_MODEL.is_file()
        )

    def _load_vad_session(self) -> Any:
        if self._vad_session is not None:
            return self._vad_session
        self._require_onnxruntime()
        if not SILERO_VAD_MODEL.is_file():
            raise ServiceError(503, f"Silero VAD model is not available: {SILERO_VAD_MODEL}")
        with self._vad_load_lock:
            if self._vad_session is None:
                try:
                    options = ort.SessionOptions()
                    options.inter_op_num_threads = 1
                    options.intra_op_num_threads = 1
                    self._vad_session = ort.InferenceSession(
                        str(SILERO_VAD_MODEL),
                        sess_options=options,
                        providers=["CPUExecutionProvider"],
                    )
                except Exception as exc:
                    raise ServiceError(500, f"Silero VAD model failed to load: {exc}") from exc
        return self._vad_session

    def _load_turn_session(self) -> Any:
        if self._turn_session is not None:
            return self._turn_session
        self._require_onnxruntime()
        if compute_smart_turn_features is None:
            raise ServiceError(500, f"Whisper feature extractor is unavailable: {WHISPER_FEATURES_ERROR}")
        if not SMART_TURN_MODEL.is_file():
            raise ServiceError(503, f"Smart Turn model is not available: {SMART_TURN_MODEL}")
        with self._turn_load_lock:
            if self._turn_session is None:
                try:
                    options = ort.SessionOptions()
                    options.inter_op_num_threads = 1
                    options.intra_op_num_threads = 1
                    self._turn_session = ort.InferenceSession(
                        str(SMART_TURN_MODEL),
                        sess_options=options,
                        providers=["CPUExecutionProvider"],
                    )
                except Exception as exc:
                    raise ServiceError(500, f"Smart Turn model failed to load: {exc}") from exc
        return self._turn_session

    def _run_silero_vad(self, samples: np.ndarray) -> np.ndarray:
        session = self._load_vad_session()
        if samples.size == 0:
            return np.zeros((0,), dtype=np.float32)
        frame_count = int(np.ceil(samples.size / float(VAD_WINDOW_SAMPLES)))
        probabilities = np.zeros((frame_count,), dtype=np.float32)
        state = np.zeros((2, 1, 128), dtype=np.float32)
        context = np.zeros((1, VAD_CONTEXT_SAMPLES), dtype=np.float32)
        sr = np.array(TARGET_SAMPLE_RATE, dtype=np.int64)
        with self._vad_lock:
            for frame_index in range(frame_count):
                start = frame_index * VAD_WINDOW_SAMPLES
                end = min(start + VAD_WINDOW_SAMPLES, samples.size)
                chunk = samples[start:end]
                if chunk.size < VAD_WINDOW_SAMPLES:
                    padded = np.zeros((VAD_WINDOW_SAMPLES,), dtype=np.float32)
                    padded[: chunk.size] = chunk
                    chunk = padded
                window = chunk.reshape(1, VAD_WINDOW_SAMPLES).astype(np.float32)
                model_input = np.concatenate((context, window), axis=1).astype(np.float32)
                outputs = session.run(
                    None,
                    {
                        "input": model_input,
                        "state": state,
                        "sr": sr,
                    },
                )
                output = np.asarray(outputs[0], dtype=np.float32)
                state = np.asarray(outputs[1], dtype=np.float32)
                probabilities[frame_index] = float(output.reshape(-1)[0]) if output.size else 0.0
                context = model_input[:, -VAD_CONTEXT_SAMPLES:]
        return probabilities

    def _vad_segments(
        self,
        probabilities: np.ndarray,
        duration_ms: float,
    ) -> tuple[list[dict[str, int]], float]:
        if duration_ms <= 0 or probabilities.size == 0:
            return [], 0.0
        frame_ms = VAD_WINDOW_SAMPLES / float(TARGET_SAMPLE_RATE) * 1000.0
        intervals: list[tuple[float, float]] = []
        current_start: float | None = None
        current_end = 0.0
        for index, probability in enumerate(probabilities):
            start_ms = index * frame_ms
            end_ms = min(duration_ms, (index + 1) * frame_ms)
            if end_ms <= start_ms:
                break
            if float(probability) >= VAD_THRESHOLD:
                if current_start is None:
                    current_start = start_ms
                    current_end = end_ms
                elif start_ms - current_end > VAD_MIN_SILENCE_MS:
                    intervals.append((current_start, current_end))
                    current_start = start_ms
                    current_end = end_ms
                else:
                    current_end = end_ms
        if current_start is not None:
            intervals.append((current_start, current_end))
        kept = [(start, end) for start, end in intervals if end - start >= VAD_MIN_SPEECH_MS]
        if not kept:
            return [], 0.0
        speech_ms = sum(end - start for start, end in kept)
        speech_ratio = min(1.0, max(0.0, speech_ms / duration_ms))
        padded: list[tuple[float, float]] = []
        for start, end in kept:
            pad_start = max(0.0, start - VAD_PAD_MS)
            pad_end = min(duration_ms, end + VAD_PAD_MS)
            if padded and pad_start <= padded[-1][1]:
                padded[-1] = (padded[-1][0], max(padded[-1][1], pad_end))
            else:
                padded.append((pad_start, pad_end))
        segments = [
            {"startMs": int(round(start)), "endMs": int(round(end))}
            for start, end in padded
        ]
        return segments, round(speech_ratio, 4)

    def analyze_vad(self, pcm: bytes, sample_rate: int) -> dict[str, Any]:
        if len(pcm) < 2:
            raise ServiceError(400, "pcm is empty")
        self._require_onnxruntime()
        if not SILERO_VAD_MODEL.is_file():
            raise ServiceError(503, f"Silero VAD model is not available: {SILERO_VAD_MODEL}")
        samples = pcm16_to_float16k(pcm, sample_rate)
        if samples.size == 0:
            return {"hasSpeech": False, "speechRatio": 0.0, "segments": []}
        probabilities = self._run_silero_vad(samples)
        duration_ms = samples.size / float(TARGET_SAMPLE_RATE) * 1000.0
        segments, speech_ratio = self._vad_segments(probabilities, duration_ms)
        return {
            "hasSpeech": bool(segments),
            "speechRatio": speech_ratio,
            "segments": segments,
        }

    def _trim_silence(self, samples: np.ndarray) -> np.ndarray:
        if not VAD_TRIM_ENABLED or samples.size < VAD_WINDOW_SAMPLES or not self._vad_available():
            return samples
        try:
            probabilities = self._run_silero_vad(samples)
            duration_ms = samples.size / float(TARGET_SAMPLE_RATE) * 1000.0
            segments, _ = self._vad_segments(probabilities, duration_ms)
        except ServiceError as exc:
            LOG.debug("Silero VAD skipped for trimming: %s", exc.message)
            return samples
        except Exception as exc:
            LOG.debug("Silero VAD trimming failed: %s", exc)
            return samples
        if not segments:
            return samples
        start_sample = max(0, int(round(segments[0]["startMs"] * TARGET_SAMPLE_RATE / 1000.0)))
        end_sample = min(samples.size, int(round(segments[-1]["endMs"] * TARGET_SAMPLE_RATE / 1000.0)))
        if end_sample <= start_sample or end_sample - start_sample < VAD_WINDOW_SAMPLES:
            return samples
        if start_sample == 0 and end_sample == samples.size:
            return samples
        LOG.debug(
            "Silero VAD trimmed audio: %.1f ms -> %.1f ms",
            duration_ms,
            (end_sample - start_sample) / float(TARGET_SAMPLE_RATE) * 1000.0,
        )
        return samples[start_sample:end_sample]

    def check_turn(self, pcm: bytes, sample_rate: int) -> dict[str, Any]:
        if len(pcm) < 2:
            raise ServiceError(400, "pcm is empty")
        self._require_onnxruntime()
        if compute_smart_turn_features is None:
            raise ServiceError(500, f"Whisper feature extractor is unavailable: {WHISPER_FEATURES_ERROR}")
        if not SMART_TURN_MODEL.is_file():
            raise ServiceError(503, f"Smart Turn model is not available: {SMART_TURN_MODEL}")
        samples = pcm16_to_float16k(pcm, sample_rate)
        if samples.size == 0:
            raise ServiceError(400, "pcm is empty")
        try:
            features = compute_smart_turn_features(samples)
        except Exception as exc:
            raise ServiceError(500, f"Smart Turn feature extraction failed: {exc}") from exc
        session = self._load_turn_session()
        input_features = features.reshape(1, 80, 800).astype(np.float32)
        try:
            with self._turn_lock:
                outputs = session.run(None, {"input_features": input_features})
            raw = np.asarray(outputs[0]).reshape(-1)
            probability = float(raw[0]) if raw.size else 0.0
        except Exception as exc:
            raise ServiceError(500, f"Smart Turn inference failed: {exc}") from exc
        if not np.isfinite(probability):
            probability = 0.0
        probability = min(1.0, max(0.0, probability))
        return {"complete": probability > 0.5, "probability": round(probability, 6)}

    def transcribe(self, pcm: bytes, sample_rate: int, language: str, model: str) -> str:
        if not pcm:
            return ""
        if len(pcm) < 2:
            raise ServiceError(400, "pcm is empty")
        samples = pcm16_to_float16k(pcm, sample_rate)
        samples = self._trim_silence(samples)
        if _is_whisper_model(model):
            recognizer = self._load_asr_whisper(model, language)
            with self._asr_whisper_lock:
                stream = recognizer.create_stream()
                stream.accept_waveform(TARGET_SAMPLE_RATE, samples)
                recognizer.decode_stream(stream)
                result = getattr(stream, "result", None)
                text = result if isinstance(result, str) else getattr(result, "text", "") or ""
            return text.strip()
        if _is_offline_asr_model(model):
            recognizer = self._load_asr_offline(model)
            with self._asr_offline_lock:
                stream = recognizer.create_stream()
                stream.accept_waveform(TARGET_SAMPLE_RATE, samples)
                recognizer.decode_stream(stream)
                result = getattr(stream, "result", None)
                text = result if isinstance(result, str) else getattr(result, "text", "") or ""
            return text.strip()
        recognizer = self._load_asr(model)
        with self._asr_lock:
            stream = recognizer.create_stream()
            stream.accept_waveform(TARGET_SAMPLE_RATE, samples)
            tail = np.zeros(int(0.5 * TARGET_SAMPLE_RATE), dtype=np.float32)
            stream.accept_waveform(TARGET_SAMPLE_RATE, tail)
            while recognizer.is_ready(stream):
                recognizer.decode_stream(stream)
            input_finished = getattr(stream, "input_finished", None)
            if callable(input_finished):
                input_finished()
                while recognizer.is_ready(stream):
                    recognizer.decode_stream(stream)
            text = ""
            get_result_all = getattr(recognizer, "get_result_all", None)
            if callable(get_result_all):
                result = get_result_all(stream)
                if isinstance(result, str):
                    text = result
                else:
                    text = getattr(result, "text", "") or ""
            if not text:
                result = recognizer.get_result(stream)
                if isinstance(result, str):
                    text = result
                else:
                    text = getattr(result, "text", "") or str(result)
        return text.strip()

    def _load_tts(self, model: str) -> tuple[Any, int]:
        self._require_piper()
        if model in self._tts_cache:
            return self._tts_cache[model]
        with self._tts_load_lock:
            if model in self._tts_cache:
                return self._tts_cache[model]
            resolved_model, directory = _resolve_tts_model_dir(model, None)
            onnx, config = _resolve_piper_files(directory, resolved_model)
            LOG.info("loading piper TTS model %s", resolved_model)
            piper_voice = PiperVoice.load(str(onnx), config_path=str(config))
            sample_rate = int(getattr(piper_voice.config, "sample_rate", 0) or 22050)
            self._tts_cache[resolved_model] = (piper_voice, sample_rate)
            LOG.info("piper TTS model %s loaded (sample rate %s)", resolved_model, sample_rate)
            return self._tts_cache[resolved_model]

    def _synthesize_gigaedge(self, text: str, voice: str | None, speed: float) -> tuple[bytes, int]:
        requested_voice = (voice or "").strip() or DEFAULT_GIGAEDGE_VOICE
        if requested_voice not in GIGAEDGE_VOICES:
            raise ServiceError(
                400,
                f"unknown GigaEdge voice: {requested_voice}; expected one of {', '.join(GIGAEDGE_VOICES)}",
            )
        if not KESHA_ENGINE.is_file() or not os.access(KESHA_ENGINE, os.X_OK):
            raise ServiceError(503, f"GigaEdge engine is not available: {KESHA_ENGINE}")
        if not GIGAEDGE_MODEL_DIR.is_dir():
            raise ServiceError(503, f"GigaEdge model is not available: {GIGAEDGE_MODEL_DIR}")

        clamped_rate = min(2.0, max(0.5, float(speed)))
        tmp = tempfile.NamedTemporaryFile(prefix="vuesp-giga-", suffix=".wav", delete=False)
        tmp_path = Path(tmp.name)
        tmp.close()
        try:
            env = {**os.environ, "KESHA_CACHE_DIR": str(KESHA_CACHE_DIR)}
            command = [
                str(KESHA_ENGINE),
                "say",
                "--voice",
                requested_voice,
                "--rate",
                f"{clamped_rate:.3f}",
                "--out",
                str(tmp_path),
            ]
            with self._tts_lock:
                try:
                    completed = subprocess.run(
                        command,
                        input=text.encode("utf-8"),
                        capture_output=True,
                        env=env,
                        timeout=GIGAEDGE_TIMEOUT_SECONDS,
                        check=False,
                    )
                except subprocess.TimeoutExpired as exc:
                    raise ServiceError(
                        504,
                        f"GigaEdge synthesis timed out after {GIGAEDGE_TIMEOUT_SECONDS}s",
                    ) from exc
                except FileNotFoundError as exc:
                    raise ServiceError(503, f"GigaEdge engine not found: {KESHA_ENGINE}") from exc
                except OSError as exc:
                    raise ServiceError(503, f"GigaEdge engine failed to start: {exc}") from exc
            if completed.returncode != 0:
                stderr = completed.stderr.decode("utf-8", errors="replace").strip()
                detail = stderr[:500] if stderr else f"exit code {completed.returncode}"
                raise ServiceError(500, f"GigaEdge synthesis failed: {detail}")
            try:
                wav_data = tmp_path.read_bytes()
            except OSError as exc:
                raise ServiceError(500, f"GigaEdge output could not be read: {exc}") from exc
        finally:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
        if not wav_data:
            raise ServiceError(500, "GigaEdge produced no audio")
        return parse_wav_to_pcm16(wav_data)

    def synthesize(self, text: str, model: str | None, voice: str | None, speed: float) -> tuple[bytes, int]:
        cleaned = text.strip()
        if not cleaned:
            raise ServiceError(400, "text is required")
        if is_gigaedge_request(model, voice):
            return self._synthesize_gigaedge(cleaned, voice, speed)
        resolved_model, _ = _resolve_tts_model_dir(model, voice)
        piper_voice, sample_rate = self._load_tts(resolved_model)
        syn_config = SynthesisConfig(length_scale=1.0 / speed) if speed != 1.0 else None
        with self._tts_lock:
            if syn_config is None:
                chunks = list(piper_voice.synthesize(cleaned))
            else:
                chunks = list(piper_voice.synthesize(cleaned, syn_config=syn_config))
        if not chunks:
            return b"", sample_rate
        pcm = bytearray()
        output_rate = sample_rate
        for chunk in chunks:
            chunk_rate = int(getattr(chunk, "sample_rate", 0) or 0)
            if chunk_rate > 0:
                output_rate = chunk_rate
            pcm.extend(chunk.audio_int16_bytes)
        return bytes(pcm), output_rate


SERVICE: VoiceService | None = None


class VoiceHandler(BaseHTTPRequestHandler):
    server_version = "VuespVoiceLocal/1.0"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        LOG.info("%s - %s", self.address_string(), format % args)

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_error_json(self, status: int, message: str) -> None:
        self._send_json(status, {"error": message})

    def _read_json(self) -> dict[str, Any]:
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            raise ServiceError(400, "invalid Content-Length") from None
        if length <= 0:
            raise ServiceError(400, "request body is required")
        if length > 64 * 1024 * 1024:
            raise ServiceError(413, "request body is too large")
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            raise ServiceError(400, f"invalid JSON: {exc}") from None
        if not isinstance(parsed, dict):
            raise ServiceError(400, "JSON object is expected")
        return parsed

    def do_GET(self) -> None:  # noqa: N802
        try:
            path = self.path.split("?", 1)[0]
            if path in ("/health", "/health/"):
                assert SERVICE is not None
                self._send_json(200, SERVICE.status())
                return
            self._send_error_json(404, "not found")
        except ServiceError as exc:
            self._send_error_json(exc.status, exc.message)
        except Exception as exc:  # pragma: no cover - defensive
            LOG.exception("GET failed")
            self._send_error_json(500, str(exc))

    def do_POST(self) -> None:  # noqa: N802
        assert SERVICE is not None
        try:
            path = self.path.split("?", 1)[0]
            body = self._read_json()
            if path in ("/transcribe", "/transcribe/"):
                self._handle_transcribe(body)
                return
            if path in ("/synthesize", "/synthesize/"):
                self._handle_synthesize(body)
                return
            if path in ("/vad", "/vad/"):
                self._handle_vad(body)
                return
            if path in ("/turn", "/turn/"):
                self._handle_turn(body)
                return
            self._send_error_json(404, "not found")
        except ServiceError as exc:
            self._send_error_json(exc.status, exc.message)
        except Exception as exc:  # pragma: no cover - defensive
            LOG.exception("POST failed")
            self._send_error_json(500, str(exc))

    def _handle_transcribe(self, body: dict[str, Any]) -> None:
        assert SERVICE is not None
        pcm, sample_rate = parse_pcm_request(body)
        language = body.get("language") if isinstance(body.get("language"), str) else "ru"
        model = body.get("model") if isinstance(body.get("model"), str) else DEFAULT_ASR_MODEL
        text = SERVICE.transcribe(pcm, sample_rate, language, model)
        self._send_json(200, {"text": text})

    def _handle_vad(self, body: dict[str, Any]) -> None:
        assert SERVICE is not None
        pcm, sample_rate = parse_pcm_request(body)
        self._send_json(200, SERVICE.analyze_vad(pcm, sample_rate))

    def _handle_turn(self, body: dict[str, Any]) -> None:
        assert SERVICE is not None
        pcm, sample_rate = parse_pcm_request(body)
        self._send_json(200, SERVICE.check_turn(pcm, sample_rate))

    def _handle_synthesize(self, body: dict[str, Any]) -> None:
        assert SERVICE is not None
        text = body.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ServiceError(400, "text string is required")
        model = body.get("model") if isinstance(body.get("model"), str) else None
        voice = body.get("voice") if isinstance(body.get("voice"), str) else None
        raw_speed = body.get("speed", 1.0)
        try:
            speed = float(raw_speed)
        except (TypeError, ValueError):
            raise ServiceError(400, "speed must be a number") from None
        if not np.isfinite(speed) or speed <= 0 or speed > 4:
            raise ServiceError(400, "speed is out of range")
        pcm, sample_rate = SERVICE.synthesize(text, model, voice, speed)
        self.send_response(200)
        self.send_header("Content-Type", "audio/pcm")
        self.send_header("X-Sample-Rate", str(sample_rate))
        self.send_header("Content-Length", str(len(pcm)))
        self.end_headers()
        if pcm:
            self.wfile.write(pcm)


def main() -> int:
    global SERVICE
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    SERVICE = VoiceService(MODELS_DIR)
    if IMPORT_ERROR is not None:
        LOG.warning("sherpa_onnx import failed: %s", IMPORT_ERROR)
    if PIPER_IMPORT_ERROR is not None:
        LOG.warning("piper-tts import failed: %s", PIPER_IMPORT_ERROR)
    server = ThreadingHTTPServer((HOST, PORT), VoiceHandler)
    server.daemon_threads = True
    LOG.info("Vuesp voice-local listening on http://%s:%s (models: %s)", HOST, PORT, MODELS_DIR)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        LOG.info("stopping")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
