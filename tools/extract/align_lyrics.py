"""Time pasted lyrics against a song's separated vocals.

    tools/extract/.venv/bin/python tools/extract/align_lyrics.py <song-id>

Reads public/songs/<id>/lyrics.txt (one sung line per line of text) and vocals.mp3 from an
earlier extract_melody.py run, finds when each word is sung with torchaudio's MMS_FA
forced aligner (wav2vec2 CTC; the first run downloads ~1.2 GB), splits words into
syllables and writes public/songs/<id>/lyrics.json. The app attaches each syllable to the
melody note sung at that time. lyrics.txt and lyrics.json are gitignored: lyrics are
usually copyrighted, so they stay on this machine. Run from the project root.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torchaudio

from lyrics import Word, parse_sections

ROOT = Path(__file__).resolve().parents[2]
CHUNK_SECONDS = 20  # wav2vec2 attention cost grows with length, so run the model in pieces


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def load_mono(path: Path, rate: int) -> torch.Tensor:
    cmd = ["ffmpeg", "-v", "error", "-i", str(path), "-f", "f32le", "-ac", "1", "-ar", str(rate), "-"]
    raw = subprocess.run(cmd, check=True, capture_output=True).stdout
    return torch.from_numpy(np.frombuffer(raw, dtype=np.float32).copy())[None]


def emissions(model, wave: torch.Tensor, rate: int, device: str) -> torch.Tensor:
    """Log-probabilities per frame over the whole song, shape (1, frames, tokens)."""
    step = CHUNK_SECONDS * rate
    parts = []
    with torch.inference_mode():
        for start in range(0, wave.shape[1], step):
            chunk = wave[:, start:start + step]
            if chunk.shape[1] < rate // 10:
                break
            out, _ = model(chunk.to(device))
            parts.append(out.cpu())
    return torch.cat(parts, dim=1)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("id", help="song folder under public/songs/")
    parser.add_argument("--device", default="cpu", help="cpu or mps")
    args = parser.parse_args()

    song_dir = ROOT / "public" / "songs" / args.id
    lyrics_path, vocals_path = song_dir / "lyrics.txt", song_dir / "vocals.mp3"
    for p in (lyrics_path, vocals_path):
        if not p.exists():
            parser.error(f"{p.relative_to(ROOT)} not found")

    try:
        sections = parse_sections(lyrics_path.read_text(encoding="utf-8"))
    except ValueError as e:
        parser.error(str(e))
    words: list[Word] = [w for _, lines in sections for line in lines for w in line]
    if not words:
        parser.error(f"{lyrics_path.relative_to(ROOT)} has no lyrics yet")
    log(f"{sum(len(lines) for _, lines in sections)} lines, {len(words)} words"
        + (f", {len(sections)} sections" if len(sections) > 1 else ""))

    bundle = torchaudio.pipelines.MMS_FA
    rate = bundle.sample_rate
    log("Loading the aligner (first run downloads the model)...")
    model = bundle.get_model(with_star=True).to(args.device).eval()
    tokenizer, aligner = bundle.get_tokenizer(), bundle.get_aligner()

    wave = load_mono(vocals_path, rate)
    log(f"Running it over {wave.shape[1] / rate:.0f} s of vocals")
    emission = emissions(model, wave, rate, args.device)
    seconds_per_frame = wave.shape[1] / rate / emission.shape[1]

    # Each section (split at "# @m:ss" anchors) is aligned only against its own stretch of audio.
    bounds = [round(start / seconds_per_frame) for start, _ in sections] + [emission.shape[1]]
    spans, offsets = [], []
    for (start, lines), first, last in zip(sections, bounds, bounds[1:]):
        if first >= emission.shape[1]:
            parser.error(f"time anchor at {start:.1f} s is past the end of the vocals")
        # "*" lets the aligner skip sung bits that aren't in lyrics.txt (ad-libs, backing vocals)
        # between lines instead of stretching real words over them.
        transcript = ["*"]
        for line in lines:
            transcript += [w.norm for w in line] + ["*"]
        aligned = aligner(emission[0, first:last], tokenizer(transcript))
        section_spans = [s for s, token in zip(aligned, transcript) if token != "*"]
        spans += section_spans
        offsets += [first] * len(section_spans)

    syllables, scores = [], []
    for word, word_spans, offset in zip(words, spans, offsets):
        # word_spans: one TokenSpan per character of word.norm
        scores.append(float(np.mean([s.score for s in word_spans])))
        for k, ((a, b), text) in enumerate(zip(word.spans, word.syllables)):
            chars = word_spans[a:b] or word_spans[-1:]
            syllables.append({
                "t": round((offset + chars[0].start) * seconds_per_frame, 3),
                "end": round((offset + chars[-1].end) * seconds_per_frame, 3),
                "text": text,
                **({"newLine": True} if word.new_line and k == 0 else {}),
            })

    out = {"version": 1, "source": "lyrics.txt aligned with MMS_FA", "syllables": syllables}
    (song_dir / "lyrics.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n",
                                         encoding="utf-8")
    weak = sum(s < 0.2 for s in scores)
    log(f"Done: {len(syllables)} syllables, {syllables[0]['t']:.1f}–{syllables[-1]['end']:.1f} s, "
        f"mean word confidence {np.mean(scores):.2f}, {weak} words below 0.2.")
    log(f"Wrote {(song_dir / 'lyrics.json').relative_to(ROOT)}. Pick the song in the app to check the timing.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
