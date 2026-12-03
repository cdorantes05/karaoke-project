"""Turn a frame-by-frame vocal pitch contour into discrete notes.

numpy only, so it can be tested without the heavy models.
"""

from __future__ import annotations

import numpy as np


def hz_to_midi(hz: np.ndarray) -> np.ndarray:
    with np.errstate(divide="ignore", invalid="ignore"):
        return 69 + 12 * np.log2(hz / 440.0)


def loudness_gate(samples: np.ndarray, n_frames: int, hop: int, range_db: float = 35.0) -> np.ndarray:
    """True for frames within range_db of the loud end of the track.

    Frame i covers samples[i*hop : i*hop + 2*hop]; the signal is zero-padded so
    every frame (including the last ones) has samples, keeping the stats NaN-free.
    """
    padded = np.zeros(n_frames * hop + 2 * hop, dtype=np.float64)
    usable = min(len(samples), len(padded))
    padded[:usable] = samples[:usable]
    frames = np.lib.stride_tricks.sliding_window_view(padded, 2 * hop)[::hop][:n_frames]
    db = 10 * np.log10(np.mean(frames**2, axis=1) + 1e-12)
    return db > (np.percentile(db, 99) - range_db)


def median_smooth(values: np.ndarray, voiced: np.ndarray, width: int) -> np.ndarray:
    """Median filter over voiced frames only (unvoiced frames don't drag the pitch)."""
    out = values.copy()
    half = width // 2
    for i in np.flatnonzero(voiced):
        lo, hi = max(0, i - half), min(len(values), i + half + 1)
        window = values[lo:hi][voiced[lo:hi]]
        out[i] = np.median(window)
    return out


def fill_short_gaps(voiced: np.ndarray, max_gap_frames: int) -> np.ndarray:
    """Treat unvoiced dropouts of at most max_gap_frames inside a phrase as voiced."""
    voiced = voiced.copy()
    idx = np.flatnonzero(voiced)
    for a, b in zip(idx[:-1], idx[1:]):
        if 1 < b - a <= max_gap_frames + 1:
            voiced[a + 1 : b] = True
    return voiced


def segment_notes(
    midi: np.ndarray,
    voiced: np.ndarray,
    hop: float,
    *,
    smooth_frames: int = 7,
    hysteresis: float = 0.7,
    max_gap: float = 0.03,
    min_note: float = 0.08,
) -> list[dict]:
    """Split a contour (fractional MIDI per frame, plus a voiced mask) into notes.

    - smooth: median filter to remove pitch-tracker jitter
    - quantise with hysteresis: stay on the current semitone until the pitch moves
      more than `hysteresis` semitones away, so vibrato doesn't flicker between notes
    - short runs (< min_note) are absorbed into a neighbour (glides, scoops) or dropped
    Returns [{start, end, midi}] with midi = rounded median of the note's frames.
    """
    midi = np.asarray(midi, dtype=float)
    voiced = np.asarray(voiced, dtype=bool) & np.isfinite(midi)
    voiced = fill_short_gaps(voiced, int(round(max_gap / hop)))
    # Gap frames got no pitch; interpolate across them.
    if voiced.any():
        good = np.isfinite(midi) & voiced
        midi = np.where(good, midi, np.interp(np.arange(len(midi)), np.flatnonzero(good), midi[good]))
    smooth = median_smooth(midi, voiced, smooth_frames)

    # Hysteresis quantisation into runs of (start_frame, end_frame, semitone).
    runs: list[list[int]] = []
    current = None
    for i in range(len(smooth)):
        if not voiced[i]:
            current = None
            continue
        if current is None or abs(smooth[i] - current) > hysteresis:
            current = int(round(smooth[i]))
            runs.append([i, i + 1, current])
        else:
            runs[-1][1] = i + 1

    # Absorb short runs into an adjacent, touching run (pick the closer pitch).
    min_frames = int(round(min_note / hop))
    changed = True
    while changed:
        changed = False
        for k, (a, b, note) in enumerate(runs):
            if b - a >= min_frames:
                continue
            left = runs[k - 1] if k > 0 and runs[k - 1][1] == a else None
            right = runs[k + 1] if k + 1 < len(runs) and runs[k + 1][0] == b else None
            if left and (not right or abs(left[2] - note) <= abs(right[2] - note)):
                left[1] = b
            elif right:
                right[0] = a
            runs.pop(k)  # isolated blips are dropped
            changed = True
            break

    notes = []
    for a, b, _ in runs:
        notes.append(
            {
                "start": round(a * hop, 3),
                "end": round(b * hop, 3),
                "midi": int(round(float(np.median(midi[a:b])))),
            }
        )
    # Neighbouring runs can round to the same note after re-taking the median; join them.
    merged: list[dict] = []
    for n in notes:
        if merged and merged[-1]["midi"] == n["midi"] and abs(merged[-1]["end"] - n["start"]) < 1e-9:
            merged[-1]["end"] = n["end"]
        else:
            merged.append(n)
    return merged
