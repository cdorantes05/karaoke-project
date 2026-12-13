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

## Singing along

Start the microphone, pick a song and press Play (wear headphones so the mic doesn't hear the music). Your pitch is drawn over the piano roll in green/yellow/red, the meter shows how far you are from the song's note, and a score builds up as you go. Replay from the start for a fresh score. Each run is recorded from the microphone only, never the song audio or the melody synth. **Listen back** plays your voice on its own, with your pitch line replaying on the roll, and **Save recording** downloads it. With **✨ Studio voice** ticked (the default), a few seconds after each take the app makes a studio version: every note is moved onto the song's note (in whatever octave you sang), keeping your vibrato and expression, then given the EQ, compression and reverb a recording engineer would add. **🎶 With the music** plays it over the instrumental (or the melody synth for songs without one); **Save** downloads the voice on its own. Untick Studio voice to hear the original. To sound like that *while* you sing, tick **🎧 Hear yourself in tune** under Your voice (wired headphones only: speakers feed back into the mic, and Bluetooth adds a noticeable delay). Your voice comes back about 25 ms later, corrected and with the same studio effects, or snapped to the nearest note when no song is playing. It's muted while you listen back to a take. With speakers instead of headphones the mic will pick up some of the music. Recordings stay in the browser and are never uploaded. The first 80 ms of each note are ignored so sliding into a note isn't penalised, and singing in a different octave counts.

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

**Harmonies** (after the audio extraction above): split the vocal stem into the lead and the backing vocals, so listen-back can play the original singers' harmonies under your take (toggle **🎼 Harmonies**):

```bash
tools/extract/.venv/bin/python tools/extract/separate_backing.py my-song
```

This runs a karaoke separation model (Mel-Band RoFormer via audio-separator; the first run downloads about 900 MB to `~/.cache/audio-separator`) on `vocals.mp3`, writes `backing.mp3` and adds it to `melody.json`. It takes a few minutes per song on CPU.

For cleaner harmonies, start from an a cappella (vocals-only) version of the song instead. It doesn't have to be in sync with the album track: `align_acapella.py` removes any leftover instruments with Demucs, finds the offset, any cut sections and small speed differences by matching it against `vocals.mp3`, and writes `acapella.mp3` on the instrumental's timeline. `separate_backing.py` then uses that instead of `vocals.mp3`:

```bash
tools/extract/.venv/bin/python tools/extract/align_acapella.py my-song acapella.wav
```

```bash
tools/extract/.venv/bin/python tools/extract/separate_backing.py my-song
```

**Lyrics** (after the audio extraction above): paste the words into `public/songs/<id>/lyrics.txt`, one sung line per line of text, then:

```bash
tools/extract/.venv/bin/python tools/extract/align_lyrics.py my-song
```

This finds when each word is sung in `vocals.mp3` (torchaudio's MMS_FA forced aligner; the first run downloads about 1.2 GB), splits the words into syllables and writes `lyrics.json`. When the song loads, the app puts each syllable on the note being sung at that moment. Both lyrics files are gitignored because lyrics are usually copyrighted. Tests: `cd tools/extract && .venv/bin/python -m unittest`.

If a stretch comes out squashed (usually where ad-libs or backing vocals overlap the lead), leave out the overlapping lines and pin sections with time anchors: a line like `# @3:16` (or `# @196`) in `lyrics.txt` makes everything after it align only from that time on.

To check a melody, pick the song in the **Reference melody** panel and play it with **Melody synth** on and **Audio: Vocals only**. The synth should land on the singer's notes. If everything is early or late, adjust `offset` in `melody.json`.

## Layout

- `src/pitch/notes.js`: frequency ↔ MIDI ↔ note name and cents (pure math)
- `src/pitch/tracker.js`: Web Audio mic/test-tone input + pitch detection (pitchy, McLeod Pitch Method), silence/noise gating, median smoothing
- `src/melody/melody.js`: melody.json validation, note lookup by time, lyric lines, chord → single-line cleanup
- `src/melody/player.js`, `roll.js`, `src/reference.js`: reference playback (synth + stems on one clock), piano roll, lyrics
- `src/pitch/autotune.js`, `autotune.worker.js`: pitch correction of a take (pitch track → target note → TD-PSOLA pitch shift), run in a worker
- `src/pitch/livetune.js`, `livetune.worklet.js`: the same correction streamed live in an AudioWorklet, for hearing yourself in tune
- `src/pitch/voicefx.js`: studio vocal chain (EQ, compressor, reverb), live and rendered into the take
- `src/melody/score.js`: compares the sung pitch with the target note (octave-agnostic, ±25¢ good / ±50¢ close) and scores each note
- `src/main.js`: live readout, tuning meter (against the song's note while a song plays), 8-second pitch history graph
- `tools/midi-to-melody.js`: MIDI → melody.json
- `tools/extract/`: audio → melody.json pipeline (`extract_melody.py`, `segment.py`), harmonies (`separate_backing.py`) and lyric timing (`align_lyrics.py`, `lyrics.py`)

API keys live in `.env` (gitignored). To set up on a new machine, copy `.env.example` to `.env` and fill in the keys.
