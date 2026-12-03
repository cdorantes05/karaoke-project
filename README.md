# Karaoke project

A karaoke website that helps the singer hit the right note: live pitch detection from the mic, compared against the song's melody, with real-time feedback.

Final project for TDM 155 AI (rough draft Wed Dec 9, final Mon Dec 14, 5:00 p.m.).

## Setup

```bash
npm install
npm run dev     # http://localhost:5173
npm test        # unit tests for pitch math, detection and melody files
```

Use Chrome or Safari and allow microphone access. "Test tone" plays a known frequency so you can check the detector without singing.

## Adding songs

Each song lives in `public/songs/<id>/melody.json` (format documented at the top of `src/melody/melody.js`) and is listed in `public/songs/index.json`. Audio files are gitignored: only use recordings you have the rights to.

**From a MIDI file** (simple path):

```bash
node tools/midi-to-melody.js song.mid --list
```

```bash
node tools/midi-to-melody.js song.mid --id my-song --title "My Song" --artist "Someone" --track 2
```

**From a studio recording** (AI path: Demucs separates the vocals, CREPE tracks their pitch, then the contour is split into notes):

```bash
/opt/homebrew/bin/python3.12 -m venv tools/extract/.venv && tools/extract/.venv/bin/pip install -r tools/extract/requirements.txt
```

```bash
tools/extract/.venv/bin/python tools/extract/extract_melody.py song.mp3 --id my-song --title "My Song" --artist "Someone"
```

This writes `melody.json` (notes plus the singer's exact 10 ms pitch contour) and `original.mp3`, `instrumental.mp3`, `vocals.mp3`. Use `--crepe-model tiny` for a faster, rougher run. Segmentation tests: `cd tools/extract && .venv/bin/python -m unittest`.

To check a melody, pick the song in the **Reference melody** panel and play it with **Melody synth** on and **Audio: Vocals only**. The synth should land on the singer's notes. If everything is early or late, adjust `offset` in `melody.json`.

## Layout

- `src/pitch/notes.js`: frequency ↔ MIDI ↔ note name and cents (pure math)
- `src/pitch/tracker.js`: Web Audio mic/test-tone input + pitch detection (pitchy, McLeod Pitch Method), silence/noise gating, median smoothing
- `src/melody/melody.js`: melody.json validation, note lookup by time, lyric lines, chord → single-line cleanup
- `src/melody/player.js`, `roll.js`, `src/reference.js`: reference playback (synth + stems on one clock), piano roll, lyrics
- `src/main.js`: live readout, tuning meter, 8-second pitch history graph
- `tools/midi-to-melody.js`: MIDI → melody.json
- `tools/extract/`: audio → melody.json pipeline (`extract_melody.py`, `segment.py`)

API keys live in `.env` (gitignored). To set up on a new machine, copy `.env.example` to `.env` and fill in the keys.
