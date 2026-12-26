#!/usr/bin/env python3
"""Smoke test for the local voice sidecar: /health -> /synthesize -> /transcribe."""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import urllib.error
import urllib.request

PHRASE = "Привет, это проверка голосового ассистента."


def request_json(url: str, payload: dict | None = None, timeout: float = 120.0):
    data = None
    headers = {}
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method="POST" if payload is not None else "GET")
    with urllib.request.urlopen(request, timeout=timeout) as response:
        body = response.read()
        return response.status, response.headers, body


def main() -> int:
    parser = argparse.ArgumentParser(description="Smoke test for vuesp voice-local sidecar")
    parser.add_argument(
        "--url",
        default=os.environ.get("VOICE_LOCAL_URL", f"http://127.0.0.1:{os.environ.get('VOICE_LOCAL_PORT', '8765')}"),
    )
    parser.add_argument(
        "--gigaedge",
        action="store_true",
        help="Also synthesize a phrase with GigaEdge (ru-giga-f01, 24 kHz)",
    )
    parser.add_argument(
        "--vad-turn",
        action="store_true",
        help="Also check /vad on speech with silence padding and /turn on the phrase",
    )
    args = parser.parse_args()
    base = args.url.rstrip("/")

    try:
        status, _, body = request_json(f"{base}/health", timeout=10)
        health = json.loads(body.decode("utf-8"))
        if status != 200 or not health.get("ok"):
            raise RuntimeError(f"health check failed: {status} {health}")
        print("health:", json.dumps(health, ensure_ascii=False))

        status, headers, pcm = request_json(f"{base}/synthesize", {"text": PHRASE, "speed": 1.0})
        if status != 200 or not pcm:
            raise RuntimeError(f"synthesize failed: status={status} bytes={len(pcm)}")
        sample_rate = int(headers.get("X-Sample-Rate", "22050"))
        print(f"synthesize: {len(pcm)} bytes, sampleRate={sample_rate}")

        status, _, body = request_json(
            f"{base}/transcribe",
            {
                "pcmBase64": base64.b64encode(pcm).decode("ascii"),
                "sampleRate": sample_rate,
                "language": "ru",
            },
        )
        result = json.loads(body.decode("utf-8"))
        if status != 200 or not isinstance(result.get("text"), str):
            raise RuntimeError(f"transcribe failed: {status} {result}")
        text = result["text"].strip()
        print("transcribe:", text)
        if not text:
            raise RuntimeError("transcribe returned empty text")

        if args.vad_turn:
            silence = b"\x00\x00" * int(sample_rate * 1.5)
            padded_pcm = silence + pcm + silence
            status, _, body = request_json(
                f"{base}/vad",
                {
                    "pcmBase64": base64.b64encode(padded_pcm).decode("ascii"),
                    "sampleRate": sample_rate,
                },
            )
            vad = json.loads(body.decode("utf-8"))
            if status != 200:
                raise RuntimeError(f"vad failed: {status} {vad}")
            if (
                not isinstance(vad.get("hasSpeech"), bool)
                or not isinstance(vad.get("speechRatio"), (int, float))
                or not isinstance(vad.get("segments"), list)
            ):
                raise RuntimeError(f"vad returned unexpected shape: {vad}")
            print("vad:", json.dumps(vad, ensure_ascii=False))

            status, _, body = request_json(
                f"{base}/turn",
                {
                    "pcmBase64": base64.b64encode(pcm).decode("ascii"),
                    "sampleRate": sample_rate,
                },
            )
            turn = json.loads(body.decode("utf-8"))
            if status != 200:
                raise RuntimeError(f"turn failed: {status} {turn}")
            if (
                not isinstance(turn.get("complete"), bool)
                or not isinstance(turn.get("probability"), (int, float))
            ):
                raise RuntimeError(f"turn returned unexpected shape: {turn}")
            print("turn:", json.dumps(turn, ensure_ascii=False))

        if args.gigaedge:
            status, headers, giga_pcm = request_json(
                f"{base}/synthesize",
                {"text": PHRASE, "speed": 1.0, "model": "gigaedge-ru", "voice": "ru-giga-f01"},
            )
            if status != 200 or not giga_pcm:
                raise RuntimeError(f"gigaedge synthesize failed: status={status} bytes={len(giga_pcm)}")
            giga_rate = int(headers.get("X-Sample-Rate", "0"))
            print(f"gigaedge: {len(giga_pcm)} bytes, sampleRate={giga_rate}")
            if giga_rate != 24000:
                raise RuntimeError(f"gigaedge returned unexpected sample rate: {giga_rate}")
        return 0
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        print(f"HTTP error {exc.code}: {detail}", file=sys.stderr)
        return 1
    except Exception as exc:
        print(f"Smoke test failed: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
