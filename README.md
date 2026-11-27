# Karaoke project

A karaoke website that helps the singer hit the right note: live pitch detection from the mic, compared against the song's melody, with real-time feedback.

Final project for TDM 155 AI (rough draft Wed Dec 9, final Mon Dec 14, 5:00 p.m.).

## Setup

```bash
npm install
npm run dev     # http://localhost:5173
npm test        # unit tests for pitch math and detection
```

Use Chrome or Safari and allow microphone access. "Test tone" plays a known frequency so you can check the detector without singing.

### Layout

- `src/pitch/notes.js`: frequency ↔ MIDI ↔ note name and cents (pure math)
- `src/pitch/tracker.js`: Web Audio mic/test-tone input + pitch detection (pitchy, McLeod Pitch Method), silence/noise gating, median smoothing
- `src/main.js`: live readout, tuning meter, 8-second pitch history graph

API keys live in `.env` (gitignored). To set up on a new machine, copy `.env.example` to `.env` and fill in the keys.
