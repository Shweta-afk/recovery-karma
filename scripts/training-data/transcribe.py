"""Local transcription worker for scripts/training-data/build-dataset.ts.

Runs an OPEN speech model (faster-whisper) on this computer: no audio or text leaves the machine.
Reads one audio file path per line on stdin, writes one JSON line per file on stdout:
  {"path": ..., "language": "hi", "channels": [[{"start":0.0,"end":2.1,"text":"..."}], ...]}
Two-channel recordings are transcribed per channel (agent and borrower are usually on separate
channels); mono files give one channel. Errors come back as {"path": ..., "error": "..."}.

Setup: pip install -r scripts/training-data/requirements.txt
"""

import argparse
import json
import os
import sys

import av
import numpy as np
from faster_whisper import WhisperModel, decode_audio


def channel_count(path: str) -> int:
    with av.open(path) as f:
        return f.streams.audio[0].codec_context.channels


def transcribe(model: WhisperModel, audio, language):
    segments, info = model.transcribe(
        audio,
        language=language,
        beam_size=1,
        vad_filter=True,
        condition_on_previous_text=False,
    )
    out = []
    for s in segments:
        text = s.text.strip()
        if text:
            out.append({"start": round(s.start, 2), "end": round(s.end, 2), "text": text})
    return out, info.language


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--model", default="large-v3-turbo")
    p.add_argument("--language", default=None, help="hi / mr / en; default: detect per file")
    p.add_argument("--device", default="auto")
    p.add_argument("--compute-type", default="int8")
    args = p.parse_args()

    model = WhisperModel(
        args.model,
        device=args.device,
        compute_type=args.compute_type,
        cpu_threads=os.cpu_count() or 4,
    )
    print(json.dumps({"ready": True, "model": args.model}), flush=True)

    for line in sys.stdin:
        path = line.strip()
        if not path:
            continue
        try:
            if channel_count(path) >= 2:
                left, right = decode_audio(path, sampling_rate=16000, split_stereo=True)
                # Some "stereo" files carry the same mix on both sides: treat those as mono.
                if np.allclose(left, right, atol=1e-3):
                    chans = [left]
                else:
                    chans = [left, right]
            else:
                chans = [decode_audio(path, sampling_rate=16000)]
            results, lang = [], None
            for audio in chans:
                segs, detected = transcribe(model, audio, args.language)
                results.append(segs)
                lang = lang or detected
            print(json.dumps({"path": path, "language": lang, "channels": results}, ensure_ascii=False), flush=True)
        except Exception as e:  # noqa: BLE001 - one bad file must not stop the run
            print(json.dumps({"path": path, "error": str(e)[:300]}), flush=True)


if __name__ == "__main__":
    main()
