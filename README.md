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

Pick a song and press Start (wear headphones so the mic doesn't hear the music). Start turns the microphone on by itself, and Pause or the end of the song turns it off again; if you switched the mic on yourself first, it stays on. Your pitch is drawn over the piano roll in green/yellow/red, the meter shows how far you are from the song's note, and a score builds up as you go. Replay from the start for a fresh score. Each run is recorded from the microphone only, never the song audio or the melody synth. **Listen back** plays your voice on its own, with your pitch line replaying on the roll, and **Save recording** downloads it. With **✨ Studio voice** ticked (the default), a few seconds after each take the app makes a studio version: every note is moved onto the song's note (in whatever octave you sang), keeping your vibrato and expression, then given the EQ, compression and reverb a recording engineer would add. **🎶 With the music** plays it over the instrumental (or the melody synth for songs without one); **Save** downloads the voice on its own. Untick Studio voice to hear the original. To hear yourself *while* you sing, pick your mic under **Input** and your headphones under **Output**, then tick **🎧 Live autotune**: your voice comes back about 25 ms later, autotuned onto the song's notes with the same pop studio sound (or snapped to the nearest note when no song is playing), and it goes quiet while you listen back to a take. Use wired headphones: speakers feed back into the mic, and Bluetooth adds a noticeable delay. Choosing the output needs Chrome or Edge; other browsers use the system output. With speakers instead of headphones the mic will pick up some of the music. Recordings stay in the browser and are never uploaded. The first 80 ms of each note are ignored so sliding into a note isn't penalised, and singing in a different octave counts.

## Pitch Hero mode

Press **🎤 Pitch Hero** (or **G**) to play the song as a game, Guitar Hero-style but with your voice. The notes come down a highway, one lane per semitone (low notes left, high notes right, octaves share a colour), each with its syllable on it. Your voice is the glowing **YOU** marker on the strike line: sing to move it into the note's lane as the note arrives, and hold it there for as long as the note lasts. Sparks fly while you're on the note, and when a note ends it is judged **PERFECT**, **GREAT**, **OK** or **MISS** by how much of it you held in tune (any octave counts). Each frame on the note earns points. Hits build a streak, and every 6 in a row raise the multiplier, up to x4. A miss breaks the streak, and the **CROWD** meter rises and falls with how you're doing. Singing a note up to 120 ms late still counts. At the end, the results show your points, 1–5 stars, the judgment counts and your best streak, next to the usual karaoke score and coach. Your high score for each song is saved in this browser. The mode stays on between visits. The game logic is in `src/hero/game.js` (tested in `test/hero.test.js`), and the highway is drawn by `src/hero/highway.js`.

## Results, personal bests and the AI coach

Sing a song through to the end and the results screen comes up: your score, how many of the notes you sang along to were hit, whether you tend to sing sharp or flat, your best line and the one to work on, your personal best ("NEW PERSONAL BEST!" when you beat it) and your recent scores. Each song's best also shows in the song list. Scores stay in this browser (localStorage) and are never uploaded. The results stay up until you press **S** or click them; if a song is reserved, it starts about 15 seconds later.

Under the results, an **AI vocal coach** gives two or three sentences of tips. The browser sends only the run's numbers and the two lyric lines to the dev server's `/api/coach`, which asks Claude through Harvard's HUIT Bedrock gateway, so the API key never reaches the browser. It needs these in `.env` (see `.env.example`): `HUIT_BEDROCK_API_KEY` (your HUIT API Portal key, with the AWS Bedrock API enabled), `HUIT_BEDROCK_BASE_URL=https://apis.huit.harvard.edu/ais-bedrock-llm` and `HUIT_BEDROCK_MODEL` (e.g. `us.anthropic.claude-sonnet-4-6`). Restart `npm run dev` after changing `.env`. Without a key or a network connection the results still work and the coach says it's unavailable.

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

**Lyrics** (after the audio extraction above): paste the words into `public/songs/<id>/lyrics.txt`, one sung line per line of text, then:

```bash
tools/extract/.venv/bin/python tools/extract/align_lyrics.py my-song
```

This finds when each word is sung in `vocals.mp3` (torchaudio's MMS_FA forced aligner; the first run downloads about 1.2 GB), splits the words into syllables and writes `lyrics.json`. When the song loads, the app puts each syllable on the note being sung at that moment. Both lyrics files are gitignored because lyrics are usually copyrighted. Tests: `cd tools/extract && .venv/bin/python -m unittest`.

If a stretch comes out squashed (usually where ad-libs or backing vocals overlap the lead), leave out the overlapping lines and pin sections with time anchors: a line like `# @3:16` (or `# @196`) in `lyrics.txt` makes everything after it align only from that time on.

To check a melody's timing, play the song and watch the lyrics: each syllable should light up as it's sung on the instrumental. If everything is early or late, adjust `offset` in `melody.json`.

## Layout

- `src/pitch/notes.js`: frequency ↔ MIDI ↔ note name and cents (pure math)
- `src/pitch/tracker.js`: Web Audio mic/test-tone input + pitch detection (pitchy, McLeod Pitch Method), silence/noise gating, median smoothing
- `src/pitch/livetune.js`, `livetune.worklet.js`: the same correction streamed live in an AudioWorklet, for Live autotune
- `src/melody/melody.js`: melody.json validation, note lookup by time, lyric lines, chord → single-line cleanup
- `src/melody/player.js`, `roll.js`, `src/reference.js`: reference playback (synth + stems on one clock), piano roll, lyrics
- `src/pitch/autotune.js`, `autotune.worker.js`: pitch correction of a take (pitch track → target note → TD-PSOLA pitch shift), run in a worker
- `src/pitch/voicefx.js`: studio vocal chain (EQ, compressor, reverb), live and rendered into the take
- `src/melody/score.js`: compares the sung pitch with the target note (octave-agnostic, ±25¢ good / ±50¢ close) and scores each note
- `src/melody/results.js`: the results screen's numbers (best and worst lyric lines, run summary), the per-song score history, and the coach's request and prompt
- `server/coach.js`, `vite.config.js`: the dev server's `POST /api/coach`, which calls Claude through the HUIT Bedrock gateway (`@anthropic-ai/bedrock-sdk`, pinned below 1.0 because 1.x sends an API version Bedrock only accepts for Claude 4.7 and later)
- `src/main.js`: live readout, tuning meter (against the song's note while a song plays), 8-second pitch history graph
- `tools/midi-to-melody.js`: MIDI → melody.json
- `tools/extract/`: audio → melody.json pipeline (`extract_melody.py`, `segment.py`) and lyric timing (`align_lyrics.py`, `lyrics.py`)

API keys live in `.env` (gitignored). To set up on a new machine, copy `.env.example` to `.env` and fill in the keys.
