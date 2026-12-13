"""Split a song's vocal stem into the lead singer and the backing vocals (harmonies).

    tools/extract/.venv/bin/python tools/extract/separate_backing.py before-he-cheats need-you-now

Runs a karaoke separation model (Mel-Band RoFormer, via audio-separator) on
public/songs/<id>/acapella.mp3 when there is one (a clean a cappella lined up by
align_acapella.py), otherwise on vocals.mp3, which extract_melody.py made. The model keeps the
lead and removes it; what it removes from the vocal stem is the harmonies. Writes backing.mp3 next to
the other stems and adds "backing" to melody.json's audio list, so the app can play the
harmonies under the singer's take. The first run downloads the model (~900 MB).
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MODEL = "mel_band_roformer_karaoke_aufr33_viperx_sdr_10.1956.ckpt"
MODEL_DIR = Path.home() / ".cache" / "audio-separator"


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def backing_file(outputs: list[str], out_dir: Path) -> Path:
    """The output that isn't the lead vocal. The karaoke model names the lead "Vocals" and the
    rest "Instrumental" (here: the harmonies, since the input has no instruments)."""
    paths = [Path(p) if Path(p).is_absolute() else out_dir / p for p in outputs]
    rest = [p for p in paths if "(vocals)" not in p.name.lower()]
    if len(rest) != 1:
        raise RuntimeError(f"couldn't tell which output is the backing vocals: {[p.name for p in paths]}")
    return rest[0]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("ids", nargs="+", help="song folders under public/songs/")
    args = parser.parse_args()
    if not shutil.which("ffmpeg"):
        parser.error("ffmpeg is required (brew install ffmpeg)")

    from audio_separator.separator import Separator  # slow import; after argument checks

    with tempfile.TemporaryDirectory() as tmp:
        separator = Separator(output_dir=tmp, model_file_dir=str(MODEL_DIR), output_format="WAV")
        log(f"Loading {MODEL} (first run downloads it)...")
        separator.load_model(model_filename=MODEL)
        for song_id in args.ids:
            song_dir = ROOT / "public" / "songs" / song_id
            vocals, melody_path = song_dir / "vocals.mp3", song_dir / "melody.json"
            if not vocals.exists() or not melody_path.exists():
                log(f"{song_id}: no vocals.mp3 or melody.json; run extract_melody.py first. Skipped.")
                continue
            if (song_dir / "acapella.mp3").exists():
                vocals = song_dir / "acapella.mp3"  # cleaner harmonies than the stem Demucs separated
            log(f"{song_id}: separating lead and backing vocals from {vocals.name}...")
            backing = backing_file(separator.separate(str(vocals)), Path(tmp))
            out = song_dir / "backing.mp3"
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(backing), "-b:a", "192k", str(out)], check=True)
            for p in Path(tmp).iterdir():
                p.unlink()
            melody = json.loads(melody_path.read_text())
            melody.setdefault("audio", {})["backing"] = "backing.mp3"
            melody_path.write_text(json.dumps(melody, separators=(",", ":")) + "\n")
            log(f"{song_id}: wrote {out.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
