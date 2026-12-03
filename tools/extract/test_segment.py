"""Tests for segment.py: python -m unittest discover -s tools/extract"""

import unittest

import numpy as np

from segment import fill_short_gaps, loudness_gate, segment_notes

HOP = 0.01


def frames(seconds: float) -> int:
    return int(round(seconds / HOP))


class SegmentNotesTest(unittest.TestCase):
    def build(self, parts):
        """parts: list of (seconds, midi or None, vibrato_semitones)."""
        midi, voiced = [], []
        for seconds, note, vibrato in parts:
            n = frames(seconds)
            t = np.arange(n) * HOP
            if note is None:
                midi.extend([np.nan] * n)
                voiced.extend([False] * n)
            else:
                midi.extend(note + vibrato * np.sin(2 * np.pi * 5.5 * t))
                voiced.extend([True] * n)
        return np.array(midi), np.array(voiced)

    def test_steady_notes_with_vibrato_gap_and_glide(self):
        midi, voiced = self.build(
            [
                (0.20, None, 0),
                (0.50, 60, 0.0),
                (0.10, None, 0),  # breath between syllables
                (0.60, 62, 0.4),  # wide vibrato, must stay one note
                (0.05, 64.5, 0),  # quick scoop up: too short to be its own note
                (0.40, 67, 0.1),
            ]
        )
        midi[frames(1.6)] = np.nan  # one-frame tracker dropout inside the last note
        voiced[frames(1.6)] = False

        notes = segment_notes(midi, voiced, HOP)
        self.assertEqual([n["midi"] for n in notes], [60, 62, 67])
        self.assertAlmostEqual(notes[0]["start"], 0.20, delta=0.02)
        self.assertAlmostEqual(notes[0]["end"], 0.70, delta=0.02)
        self.assertAlmostEqual(notes[1]["start"], 0.80, delta=0.02)
        self.assertAlmostEqual(notes[2]["end"], 1.85, delta=0.02)

    def test_repeated_note_split_by_consonant_stays_two_notes(self):
        midi, voiced = self.build([(0.3, 60, 0), (0.05, None, 0), (0.3, 60, 0)])
        notes = segment_notes(midi, voiced, HOP)
        self.assertEqual(len(notes), 2)

    def test_isolated_blip_is_dropped(self):
        midi, voiced = self.build([(0.3, None, 0), (0.04, 70, 0), (0.3, None, 0)])
        self.assertEqual(segment_notes(midi, voiced, HOP), [])

    def test_slightly_flat_singer_rounds_to_nearest_note(self):
        midi, voiced = self.build([(0.5, 59.7, 0.05)])
        self.assertEqual([n["midi"] for n in segment_notes(midi, voiced, HOP)], [60])

    def test_loudness_gate_handles_track_end_and_quiet_parts(self):
        hop = 160
        loud = np.sin(np.arange(hop * 50) * 0.1)
        quiet = 0.001 * loud  # -60 dB: instrument bleed in the vocal stem
        samples = np.concatenate([loud, quiet])
        # More frames than the audio covers, like CREPE's padded output.
        gate = loudness_gate(samples, 102, hop)
        self.assertEqual(len(gate), 102)
        self.assertTrue(gate[:49].all())
        self.assertFalse(gate[51:].any())

    def test_fill_short_gaps(self):
        v = np.array([1, 0, 0, 1, 0, 0, 0, 0, 1], dtype=bool)
        self.assertEqual(fill_short_gaps(v, 2).tolist(), [True] * 4 + [False] * 4 + [True])


if __name__ == "__main__":
    unittest.main()
