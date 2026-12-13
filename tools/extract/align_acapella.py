"""Line up a separately sourced a cappella (vocals-only) recording with a song's stems.

    tools/extract/.venv/bin/python tools/extract/align_acapella.py before-he-cheats acapella.wav

An official or fan-made a cappella has much cleaner backing vocals than the vocal stem Demucs
pulls out of the full mix, but uploads are rarely in sync with the album track: they start at a
different moment, have instrumental gaps cut out, or run slightly fast or slow. This finds that
timing map by matching the a cappella against public/songs/<id>/vocals.mp3 (made by
extract_melody.py) and writes acapella.mp3 with the same timeline as instrumental.mp3.
separate_backing.py then takes the harmonies from it instead of from vocals.mp3.

Steps: Demucs removes any instruments left in the upload (e.g. a "vocals and keys" version);
each sung 2 s window of the song is located in the a cappella by cross-correlating mel
spectrograms; windows that agree form segments (one per stretch between cuts), each fitted with a
straight line so a small speed difference is followed; cuts are placed at the quietest moment
between segments and the a cappella is resampled onto the song's clock.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np

from extract_melody import ROOT, SAMPLE_RATE, load_audio, log, pick_devices, save_mp3, separate

FEAT_RATE = 22050
HOP = 256
FPS = FEAT_RATE / HOP
WIN_S, STEP_S = 2.0, 0.5
VOICED_DB = -35.0  # windows of vocals.mp3 quieter than this have nothing to match
GOOD_SCORE = 0.6  # minimum match for a window to count
SAME_LAG_S = 0.15  # windows within this of a segment's lag belong to it
MIN_WINDOWS = 4  # shorter runs are treated as mismatches
SHORT_RUN = 20  # a run this short between two that agree is a repeat matched in the wrong place
FADE_S = 0.02


def features(mono: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(unit-norm mean-removed log-mel frames (64, n), frame level in dB (n,))."""
    import librosa

    m = librosa.power_to_db(librosa.feature.melspectrogram(y=mono, sr=FEAT_RATE, hop_length=HOP, n_mels=64))
    m -= m.mean(axis=0, keepdims=True)
    m /= np.linalg.norm(m, axis=0, keepdims=True) + 1e-6
    level = librosa.amplitude_to_db(librosa.feature.rms(y=mono, hop_length=HOP)[0], ref=1.0)
    return m.astype(np.float32), level


def window_lags(ref: np.ndarray, ref_level: np.ndarray, aca: np.ndarray, max_lag_s: float):
    """For each sung window of the song: (time s, best lag s, score). Lag = a cappella time - song time."""
    from scipy.signal import fftconvolve

    win, step, max_lag = int(WIN_S * FPS), int(STEP_S * FPS), int(max_lag_s * FPS)
    out = []
    for s0 in range(0, ref.shape[1] - win, step):
        if ref_level[s0:s0 + win].mean() < VOICED_DB:
            continue
        lo, hi = max(0, s0 - max_lag), min(aca.shape[1], s0 + win + max_lag)
        if hi - lo < win:
            continue
        seg = ref[:, s0:s0 + win]
        # Correlation of the window with every position of the a cappella excerpt, summed over bands.
        corr = sum(fftconvolve(aca[b, lo:hi], seg[b, ::-1], mode="valid") for b in range(seg.shape[0])) / win
        k = int(np.argmax(corr))
        out.append((s0 / FPS, (lo + k - s0) / FPS, float(corr[k])))
    return out


def segments(lags: list[tuple[float, float, float]]) -> list[dict]:
    """Group consecutive well-matched windows with the same lag; fit each with lag = a*t + b."""
    good = [(t, lag) for t, lag, score in lags if score >= GOOD_SCORE]
    runs: list[list[tuple[float, float]]] = []
    for t, lag in good:
        if runs and abs(lag - np.median([l for _, l in runs[-1][-8:]])) <= SAME_LAG_S:
            runs[-1].append((t, lag))
        else:
            runs.append([(t, lag)])
    runs = [r for r in runs if len(r) >= MIN_WINDOWS]
    lag_of = lambda r: float(np.median([l for _, l in r]))
    # A short run whose neighbours agree with each other matched a repeat of the same part (e.g.
    # another chorus) elsewhere in the a cappella: drop it.
    while True:
        stray = [i for i in range(1, len(runs) - 1) if len(runs[i]) < SHORT_RUN
                 and abs(lag_of(runs[i - 1]) - lag_of(runs[i + 1])) <= SAME_LAG_S
                 and abs(lag_of(runs[i]) - lag_of(runs[i - 1])) > SAME_LAG_S]
        if not stray:
            break
        del runs[stray[0]]
    # A run interrupted by a few stray windows comes back with the same lag: merge it.
    merged: list[list[tuple[float, float]]] = []
    for r in runs:
        if merged and abs(lag_of(r) - lag_of(merged[-1])) <= SAME_LAG_S:
            merged[-1].extend(r)
        else:
            merged.append(r)
    segs = []
    for r in merged:
        t, lag = np.array(r).T
        a, b = np.polyfit(t, lag, 1) if len(r) >= 10 and t[-1] - t[0] > 30 else (0.0, float(np.median(lag)))
        resid = lag - (a * t + b)
        segs.append({"start": t[0], "end": t[-1] + WIN_S, "a": float(a), "b": float(b),
                     "windows": len(r), "spread": float(np.abs(resid).max())})
    return segs


def cut_points(segs: list[dict], ref_level: np.ndarray, duration: float) -> list[float]:
    """Song times where each segment hands over to the next: the quietest frame between them."""
    cuts = [0.0]
    for prev, nxt in zip(segs, segs[1:]):
        lo, hi = int(prev["end"] * FPS) - int(WIN_S * FPS), int(nxt["start"] * FPS) + int(WIN_S * FPS)
        lo, hi = max(lo, 0), max(min(hi, len(ref_level)), lo + 1)
        cuts.append((lo + int(np.argmin(ref_level[lo:hi]))) / FPS)
    cuts.append(duration)
    return cuts


def render(aca: np.ndarray, segs: list[dict], cuts: list[float], n: int) -> np.ndarray:
    """Resample the a cappella onto the song's clock, segment by segment, with short crossfades."""
    out = np.zeros((aca.shape[0], n), dtype=np.float32)
    src_t = np.arange(aca.shape[1]) / SAMPLE_RATE
    fade = int(FADE_S * SAMPLE_RATE)
    for seg, c0, c1 in zip(segs, cuts, cuts[1:]):
        i0, i1 = max(0, int(c0 * SAMPLE_RATE) - fade), min(n, int(c1 * SAMPLE_RATE) + fade)
        t = np.arange(i0, i1) / SAMPLE_RATE
        at = t + seg["a"] * t + seg["b"]
        gain = np.ones(i1 - i0, dtype=np.float32)
        if c0 > 0:
            gain[:2 * fade] = np.linspace(0, 1, 2 * fade)
        if c1 < n / SAMPLE_RATE:
            gain[-2 * fade:] = np.linspace(1, 0, 2 * fade)
        for ch in range(aca.shape[0]):
            out[ch, i0:i1] += gain * np.interp(at, src_t, aca[ch], left=0.0, right=0.0)
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("id", help="song folder under public/songs/ (needs vocals.mp3)")
    parser.add_argument("acapella", type=Path, help="the a cappella recording (any format ffmpeg reads)")
    parser.add_argument("--max-lag", type=float, default=90.0, help="largest offset to search, seconds (default 90)")
    parser.add_argument("--no-demucs", action="store_true", help="skip removing instruments from the a cappella")
    parser.add_argument("--device", default="auto", help="Demucs device: auto, cpu, cuda or mps")
    args = parser.parse_args()

    import librosa

    song_dir = ROOT / "public" / "songs" / args.id
    vocals_path = song_dir / "vocals.mp3"
    if not vocals_path.exists():
        parser.error(f"{vocals_path} not found; run extract_melody.py first")

    ref = load_audio(vocals_path)
    aca = load_audio(args.acapella)
    if not args.no_demucs:
        log(f"Removing any instruments from the a cappella with Demucs ({aca.shape[1] / SAMPLE_RATE:.0f} s)...")
        aca, _ = separate(aca, pick_devices(args.device)[0])

    log("Matching the a cappella against the song's vocals...")
    to_feat = lambda x: librosa.resample(x.mean(0), orig_sr=SAMPLE_RATE, target_sr=FEAT_RATE)
    ref_f, ref_level = features(to_feat(ref))
    aca_f, _ = features(to_feat(aca))
    lags = window_lags(ref_f, ref_level, aca_f, args.max_lag)
    segs = segments(lags)
    if not segs:
        log("No part of the a cappella matched the song's vocals: is it the same recording?")
        return 1
    duration = ref.shape[1] / SAMPLE_RATE
    cuts = cut_points(segs, ref_level, duration)
    for seg, c0, c1 in zip(segs, cuts, cuts[1:]):
        drift = f", speed {1 + seg['a']:.4f}x" if seg["a"] else ""
        log(f"  song {c0:6.1f}-{c1:6.1f} s  <- a cappella {c0 + seg['a'] * c0 + seg['b']:6.1f} s on "
            f"(offset {seg['b']:+.2f} s{drift}; {seg['windows']} windows, within {seg['spread']:.2f} s)")
    matched = sum(score >= GOOD_SCORE for _, _, score in lags)
    log(f"{matched} of {len(lags)} sung windows matched ({100 * matched / max(len(lags), 1):.0f}%).")

    out = render(aca, segs, cuts, ref.shape[1])
    peak = float(np.abs(out).max())
    if peak > 0.99:
        out *= 0.99 / peak
    save_mp3(song_dir / "acapella.mp3", out)
    log(f"Wrote {(song_dir / 'acapella.mp3').relative_to(ROOT)}. Next: separate_backing.py {args.id}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
