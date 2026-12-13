// The karaoke "TV screen": lyrics shown the way early-2000s karaoke machines did —
// pages of up to three lines in chunky outlined letters, each syllable wiping from
// the "still to sing" colour to the "sung" colour in time with the song, a title
// card before the singing starts, countdown dots after long breaks, and a chrome
// info bar along the bottom.

const LINES_PER_PAGE = 3;
const LEAD_IN = 1.5; // seconds before a line starts that it counts as the current line
const TITLE_CARD_UNTIL = 3; // show the title card until this long before the first line
const COUNTDOWN = 4; // dots shown this many seconds before a line that follows a long break
const BREAK = 5; // a gap at least this long before a line gets countdown dots

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export class KaraokeScreen {
  /**
   * @param {{ lyrics: HTMLElement, bar: HTMLElement, clock: HTMLElement }} els
   */
  constructor(els) {
    this.els = els;
    this.melody = null;
    this.lines = [];
    this.view = null; // what's on screen: "title", "empty" or the page number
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

    let index = lines.findIndex((l) => t < l.end + 0.3 && t >= l.start - LEAD_IN);
    if (index < 0) index = lines.findIndex((l) => l.start > t);
    if (index < 0) index = lines.length - 1; // after the last line: leave the last page up
    const page = Math.floor(index / LINES_PER_PAGE);
    this.show(page, () => this.pageView(page));

    for (const s of this.syllables) {
      const p = t >= s.end ? 1 : t <= s.start ? 0 : (t - s.start) / (s.end - s.start);
      if (Math.abs(p - s.p) > 0.002) {
        s.p = p;
        s.el.style.setProperty("--p", p.toFixed(3));
      }
    }
    this.renderCountdown(t, page);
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

  pageView(page) {
    const first = page * LINES_PER_PAGE;
    const dots = document.createElement("div");
    dots.className = "kdots";
    this.dots = dots;
    const rows = [dots];
    for (const line of this.lines.slice(first, first + LINES_PER_PAGE)) {
      const row = document.createElement("div");
      row.className = "kline";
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
      rows.push(row);
    }
    return rows;
  }

  /** ● ● ● ● counting down to a line that comes in after a long break. */
  renderCountdown(t, page) {
    if (!this.dots) return;
    const lines = this.lines;
    const first = page * LINES_PER_PAGE;
    let shown = 0;
    for (let i = first; i < Math.min(first + LINES_PER_PAGE, lines.length); i++) {
      const gapBefore = i === 0 ? Infinity : lines[i].start - lines[i - 1].end;
      const left = lines[i].start - t;
      if (gapBefore >= BREAK && left > 0 && left <= COUNTDOWN) {
        shown = Math.ceil(left);
        break;
      }
    }
    if (shown === this.dotsShown) return;
    this.dotsShown = shown;
    this.dots.textContent = shown ? "● ".repeat(shown).trim() : " ";
  }
}
