"""Extract the studio vocal melody from a song recording.

    tools/extract/.venv/bin/python tools/extract/extract_melody.py song.mp3 --id my-song --title "My Song" --artist "Someone"

Steps:
 1. Demucs (htdemucs) separates the recording into vocals and the instrumental.
 2. torchcrepe tracks the vocal pitch every 10 ms.
 3. segment.py turns the pitch contour into notes.
Writes public/songs/<id>/ with melody.json, instrumental.mp3, vocals.mp3 and original.mp3,
and adds the song to public/songs/index.json. Run from the project root.

Only use recordings you have the rights to use; the audio files are gitignored.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torchaudio.functional as AF
import torchcrepe
from demucs.apply import apply_model
from demucs.pretrained import get_model

from segment import hz_to_midi, loudness_gate, segment_notes

SAMPLE_RATE = 44100
CREPE_RATE = 16000
HOP_SECONDS = 0.01
ROOT = Path(__file__).resolve().parents[2]


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def load_audio(path: Path) -> np.ndarray:
    """Decode any format ffmpeg understands to float32 stereo, shape (2, samples)."""
    cmd = ["ffmpeg", "-v", "error", "-i", str(path), "-f", "f32le", "-ac", "2", "-ar", str(SAMPLE_RATE), "-"]
    raw = subprocess.run(cmd, check=True, capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).T.copy()


def save_mp3(path: Path, audio: np.ndarray) -> None:
    """Encode (channels, samples) float32 to MP3 with ffmpeg."""
    channels = audio.shape[0]
    cmd = ["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ac", str(channels), "-ar", str(SAMPLE_RATE),
           "-i", "-", "-b:a", "192k", str(path)]
    subprocess.run(cmd, input=np.ascontiguousarray(audio.T, dtype=np.float32).tobytes(), check=True)


def pick_devices(name: str) -> tuple[str, str]:
    """(demucs device, crepe device). On Apple Silicon CREPE runs ~17x faster on MPS;
    Demucs stays on CPU there because some of its ops are unsupported on MPS."""
    if name != "auto":
        return name, name
    if torch.cuda.is_available():
        return "cuda", "cuda"
    if torch.backends.mps.is_available():
        return "cpu", "mps"
    return "cpu", "cpu"


def separate(audio: np.ndarray, device: str) -> tuple[np.ndarray, np.ndarray]:
    """Return (vocals, instrumental), each (2, samples)."""
    model = get_model("htdemucs")
    model.eval()
    wav = torch.from_numpy(audio)
    ref = wav.mean(0)
    mean, std = ref.mean(), ref.std() + 1e-8
    with torch.no_grad():
        sources = apply_model(model, ((wav - mean) / std)[None], device=device, split=True, overlap=0.25,
                              progress=True)[0]
    sources = sources * std + mean
    vocals_idx = model.sources.index("vocals")
    vocals = sources[vocals_idx]
    instrumental = sources.sum(0) - vocals
    return vocals.numpy(), instrumental.numpy()


def track_pitch(vocals: np.ndarray, device: str, model: str) -> tuple[np.ndarray, np.ndarray]:
    """Return (midi per 10 ms frame, voiced mask)."""
    mono = torch.from_numpy(vocals.mean(0))[None]
    mono16 = AF.resample(mono, SAMPLE_RATE, CREPE_RATE)
    hop = int(CREPE_RATE * HOP_SECONDS)
    pitch, periodicity = torchcrepe.predict(
        mono16, CREPE_RATE, hop, fmin=65.0, fmax=1100.0, model=model, batch_size=512,
        device=device, return_periodicity=True,
    )
    periodicity = torchcrepe.filter.median(periodicity, 3)
    pitch = pitch[0].cpu().numpy()
    periodicity = periodicity[0].cpu().numpy()

    # Loudness gate: Demucs leaves faint instrument bleed in the vocal stem.
    loud = loudness_gate(mono16[0].numpy(), len(pitch), hop)

    # torchcrepe suggests ~0.21; 0.3 trims a little more breath and bleed.
    voiced = (periodicity >= 0.3) & loud
    return hz_to_midi(pitch), voiced


def update_index(song_id: str, title: str, artist: str) -> None:
    path = ROOT / "public" / "songs" / "index.json"
    index = json.loads(path.read_text()) if path.exists() else []
    entry = {"id": song_id, "title": title, "artist": artist}
    for i, song in enumerate(index):
        if song["id"] == song_id:
            index[i] = {**song, **entry}
            break
    else:
        index.append(entry)
    path.write_text(json.dumps(index, indent=2) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("audio", type=Path, help="the studio recording (mp3, wav, m4a, ...)")
    parser.add_argument("--id", required=True, help="folder name under public/songs/ (lowercase, dashes)")
    parser.add_argument("--title", help="song title (default: the id)")
    parser.add_argument("--artist", default="")
    parser.add_argument("--crepe-model", choices=["full", "tiny"], default="full",
                        help="full is more accurate; tiny is much faster")
    parser.add_argument("--device", default="auto", help="auto, cpu, cuda or mps")
    parser.add_argument("--reuse-stems", action="store_true",
                        help="skip Demucs and reuse vocals.mp3/instrumental.mp3 from an earlier run")
    args = parser.parse_args()

    if not re.fullmatch(r"[a-z0-9-]+", args.id):
        parser.error("--id may only use lowercase letters, digits and dashes")
    if not args.audio.exists():
        parser.error(f"{args.audio} not found")
    if not shutil.which("ffmpeg"):
        parser.error("ffmpeg is required (brew install ffmpeg)")

    out_dir = ROOT / "public" / "songs" / args.id
    out_dir.mkdir(parents=True, exist_ok=True)
    demucs_device, crepe_device = pick_devices(args.device)
    title = args.title or args.id

    stems = [out_dir / name for name in ("original.mp3", "instrumental.mp3", "vocals.mp3")]
    if args.reuse_stems:
        missing = [p.name for p in stems if not p.exists()]
        if missing:
            parser.error(f"--reuse-stems: {', '.join(missing)} not found in {out_dir}")
        log("Reusing stems from the earlier run")
        vocals = load_audio(out_dir / "vocals.mp3")
    else:
        log(f"Loading {args.audio.name}")
        audio = load_audio(args.audio)
        log(f"{audio.shape[1] / SAMPLE_RATE:.1f} s of audio. Separating vocals with Demucs on {demucs_device} "
            "(first run downloads the model)...")
        vocals, instrumental = separate(audio, demucs_device)
        vocal_db = 20 * np.log10(np.sqrt(np.mean(vocals**2)) + 1e-12)
        mix_db = 20 * np.log10(np.sqrt(np.mean(audio**2)) + 1e-12)
        if vocal_db < mix_db - 25:
            log(f"WARNING: the vocal stem is {mix_db - vocal_db:.0f} dB quieter than the mix. Demucs found little "
                "or no lead vocal, so the melody below will be unreliable.")
        log("Writing audio files")
        save_mp3(stems[0], audio)
        save_mp3(stems[1], instrumental)
        save_mp3(stems[2], vocals)

    log(f"Tracking vocal pitch with CREPE ({args.crepe_model}) on {crepe_device}...")
    midi, voiced = track_pitch(vocals, crepe_device, args.crepe_model)

    log("Segmenting notes")
    notes = segment_notes(midi, voiced, HOP_SECONDS)
    if not notes:
        log("No sung notes found. Is there a lead vocal in this recording?")
        return 1
    contour = [round(float(m), 2) if v else None for m, v in zip(midi, voiced)]

    melody = {
        "version": 1,
        "title": title,
        "artist": args.artist,
        "source": "audio-extraction",
        "audio": {"original": "original.mp3", "instrumental": "instrumental.mp3", "vocals": "vocals.mp3"},
        "offset": 0,
        "notes": notes,
        "contour": {"hop": HOP_SECONDS, "midi": contour},
    }
    (out_dir / "melody.json").write_text(json.dumps(melody, separators=(",", ":")) + "\n")
    update_index(args.id, title, args.artist)

    low, high = min(n["midi"] for n in notes), max(n["midi"] for n in notes)
    log(f"Done: {len(notes)} notes, range MIDI {low}-{high}, {voiced.mean() * 100:.0f}% of frames voiced.")
    log(f"Wrote {out_dir.relative_to(ROOT)}/. Open the app and pick '{title}' to check it against the vocal.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
