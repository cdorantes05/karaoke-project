// The karaoke "TV screen": lyrics shown the way early-2000s karaoke machines did —
// three rolling lines in chunky outlined letters (a line that's been sung is swapped
// straight away for the one after next, so the next lines are always up), each syllable wiping from
// the "still to sing" colour to the "sung" colour in time with the song, a title
// card before the singing starts, countdown dots after long breaks, and a chrome
// info bar along the bottom.

const LINES_PER_PAGE = 3;
const TITLE_CARD_UNTIL = 3; // show the title card until this long before the first line
const COUNTDOWN = 4; // dots shown this many seconds before a line that follows a long break
const BREAK = 5; // a gap at least this long before a line gets countdown dots

/**
 * Which lyric lines are on screen at song time t, by row: an array of LINES_PER_PAGE line
 * indices (null = empty row). Line k always sits in row k % LINES_PER_PAGE, and the screen
 * shows the line being sung (or coming up next) and the ones after it, so the moment a line's
 * last syllable has been sung its row switches to the line after next and the singer can read
 * ahead. After the last line, the last few stay up.
 */
export function visibleLines(lines, t, rows = LINES_PER_PAGE) {
  const n = lines.length;
  const first = Math.max(0, Math.min(currentLine(lines, t), n - rows));
  const out = new Array(Math.min(rows, n)).fill(null);
  for (let k = first; k < Math.min(first + rows, n); k++) out[k % rows] = k;
  return out;
}

/** The line being sung or coming up next at song time t (lines.length after the last one). */
function currentLine(lines, t) {
  const i = lines.findIndex((l) => t < l.end);
  return i < 0 ? lines.length : i;
}

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export class KaraokeScreen {
  /**
   * @param {{ lyrics: HTMLElement, bar: HTMLElement, clock: HTMLElement }} els
   */
  constructor(els) {
    this.els = els;
    this.melody = null;
    this.lines = [];
    this.view = null; // what's on screen: "title", "empty" or the line indices by row
    this.syllables = []; // { el, start, end, p } for the page on screen
    this.dots = null; // the countdown element on the page on screen
    this.dotsShown = -1;
  }

  /** A new song: melody (for title/artist) and its lyricLines(). */
  setSong(melody, lines) {
    this.melody = melody;
    this.lines = lines;
    this.view = null;
    const who = melody.artist ? ` · ${melody.artist}` : "";
    this.els.bar.textContent = `♪ ${melody.title}${who} ♪`;
    this.render(0);
  }

  /** Called with the song time on every frame. */
  render(t, duration = 0) {
    if (!this.melody) return;
    if (duration) this.els.clock.textContent = `${fmt(t)} / ${fmt(duration)}`;
    const { lines } = this;
    if (lines.length === 0) return this.show("empty", () => this.titleCard("(no lyrics for this song)"));
    if (t < lines[0].start - TITLE_CARD_UNTIL) return this.show("title", () => this.titleCard());

    const rows = visibleLines(lines, t);
    this.show(rows.join(","), () => this.pageView(rows));

    for (const s of this.syllables) {
      const p = t >= s.end ? 1 : t <= s.start ? 0 : (t - s.start) / (s.end - s.start);
      if (Math.abs(p - s.p) > 0.002) {
        s.p = p;
        s.el.style.setProperty("--p", p.toFixed(3));
      }
    }
    this.renderCountdown(t);
  }

  show(view, build) {
    if (view === this.view) return;
    this.view = view;
    this.syllables = [];
    this.dots = null;
    this.dotsShown = -1;
    this.els.lyrics.replaceChildren(...build());
  }

  titleCard(note) {
    const title = document.createElement("div");
    title.className = "ktitle";
    title.textContent = this.melody.title;
    const parts = [title];
    if (this.melody.artist) {
      const by = document.createElement("div");
      by.className = "kartist";
      by.textContent = `in the style of ${this.melody.artist}`;
      parts.push(by);
    }
    if (note) {
      const n = document.createElement("div");
      n.className = "knote";
      n.textContent = note;
      parts.push(n);
    }
    return parts;
  }

  pageView(indices) {
    const dots = document.createElement("div");
    dots.className = "kdots";
    this.dots = dots;
    const rows = [dots];
    for (const i of indices) {
      const row = document.createElement("div");
      row.className = "kline";
      rows.push(row);
      if (i === null) {
        row.textContent = "\u00a0"; // keeps the other rows where they are
        continue;
      }
      const line = this.lines[i];
      for (const n of line.notes) {
        if (!n.lyric) continue;
        // "Twin-" + "kle" -> "Twinkle": a trailing hyphen joins the syllable to the next one.
        const joins = n.lyric.endsWith("-");
        const text = joins ? n.lyric.slice(0, -1) : n.lyric;
        const span = document.createElement("span");
        span.className = "ksyl";
        span.textContent = text;
        span.dataset.text = text;
        span.style.setProperty("--p", "0");
        row.append(span);
        if (!joins) row.append(" "); // spaces between spans so long lines can wrap
        this.syllables.push({ el: span, start: n.start, end: n.end, p: 0 });
      }
    }
    return rows;
  }

  /** ● ● ● ● counting down to a line that comes in after a long break. */
  renderCountdown(t) {
    if (!this.dots) return;
    const lines = this.lines;
    const i = currentLine(lines, t);
    let shown = 0;
    if (i < lines.length) {
      const gapBefore = i === 0 ? Infinity : lines[i].start - lines[i - 1].end;
      const left = lines[i].start - t;
      if (gapBefore >= BREAK && left > 0 && left <= COUNTDOWN) shown = Math.ceil(left);
    }
    if (shown === this.dotsShown) return;
    this.dotsShown = shown;
    this.dots.textContent = shown ? "● ".repeat(shown).trim() : " ";
  }
}
