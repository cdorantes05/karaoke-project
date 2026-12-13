// The karaoke machine's song book: every song has a 4-digit number, picked from a Song Select
// menu on the TV screen (arrow keys or clicks) or typed on the keypad, and songs can be reserved
// so the next one starts when the current one ends.

const FIRST_NUMBER = 1001;
const SCORE_DELAY = 5000; // ms the score stays up after a song ends, before the list or the next song
const NEXT_SONG_DELAY = 3000; // ms the next reserved song's title card shows before it starts

/** Song numbers in list order: 1001, 1002, ... */
export function numberSongs(songs) {
  return songs.map((s, i) => ({ ...s, number: String(FIRST_NUMBER + i) }));
}

/** The song whose number starts with what's been typed so far (exact match first). */
export function matchNumber(songs, typed) {
  if (!typed) return null;
  return songs.find((s) => s.number === typed) ?? songs.find((s) => s.number.startsWith(typed)) ?? null;
}

export class SongBook {
  /**
   * els: { menu, list, entry, queue, led, queueLed }
   * hooks: { load(id): Promise, start(), busy(): boolean }: load a song (title card up, not
   * playing), start the loaded song from the top, and whether a song or take is playing now.
   */
  constructor(els, hooks) {
    this.els = els;
    this.hooks = hooks;
    this.songs = [];
    this.index = 0; // highlighted row
    this.typed = ""; // digits typed on the keypad
    this.queue = []; // reserved song ids
    this.currentId = null;
    this.nextTimer = null;
    document.addEventListener("keydown", (e) => this.onKey(e));
  }

  setSongs(songs) {
    this.songs = numberSongs(songs);
    this.renderList();
  }

  get isOpen() {
    return !this.els.menu.hidden;
  }

  open() {
    this.els.menu.hidden = false;
    this.renderList();
  }

  close() {
    this.els.menu.hidden = true;
    this.typed = "";
    this.renderEntry();
  }

  toggle() {
    this.isOpen ? this.close() : this.open();
  }

  /** The machine loaded this song (from here or elsewhere): show its number. */
  showCurrent(id) {
    this.currentId = id;
    const i = this.songs.findIndex((s) => s.id === id);
    if (i >= 0) this.index = i;
    this.renderEntry();
    this.renderList();
  }

  digit(d) {
    this.typed = (this.typed + d).slice(-4);
    const match = matchNumber(this.songs, this.typed);
    if (match) this.index = this.songs.indexOf(match);
    if (!this.isOpen) this.open();
    this.renderEntry();
    this.renderList();
  }

  clear() {
    this.typed = "";
    this.renderEntry();
  }

  move(delta) {
    if (!this.songs.length) return;
    if (!this.isOpen) return this.open();
    this.index = (this.index + delta + this.songs.length) % this.songs.length;
    this.typed = "";
    this.renderEntry();
    this.renderList();
  }

  /** ENTER: sing the highlighted song, or reserve it when something is already playing. */
  async enter() {
    const song = this.songs[this.index];
    if (!song) return;
    if (this.hooks.busy()) return this.reserve();
    this.close();
    await this.hooks.load(song.id);
  }

  reserve() {
    const song = this.songs[this.index];
    if (!song) return;
    this.queue.push(song.id);
    this.typed = "";
    this.renderEntry();
    this.renderList();
  }

  /** The song on the machine finished: after the score has been up a moment, start the next
   * reserved song, or show the song list. Skipped if the singer has moved on by then. */
  songEnded() {
    clearTimeout(this.nextTimer);
    const ended = this.currentId;
    this.nextTimer = setTimeout(() => {
      if (this.hooks.busy() || this.currentId !== ended) return;
      const next = this.queue.shift();
      this.renderList();
      if (!next) return this.open();
      this.close();
      this.hooks.load(next).then(() => {
        this.nextTimer = setTimeout(() => !this.hooks.busy() && this.currentId === next && this.hooks.start(), NEXT_SONG_DELAY);
      });
    }, SCORE_DELAY);
  }

  renderEntry() {
    const { entry, led } = this.els;
    const current = this.songs.find((s) => s.id === this.currentId);
    const shown = this.typed ? this.typed.padEnd(4, "-") : current?.number ?? "----";
    led.textContent = shown;
    led.classList.toggle("typing", !!this.typed);
    entry.textContent = `No. ${this.typed ? this.typed.padEnd(4, "-") : this.songs[this.index]?.number ?? "----"}`;
  }

  renderList() {
    const { list, queue, queueLed } = this.els;
    list.replaceChildren(
      ...this.songs.map((s, i) => {
        const row = document.createElement("li");
        row.className = "kmenu-row";
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(i === this.index));
        if (i === this.index) row.classList.add("selected");
        if (s.id === this.currentId) row.classList.add("current");
        const reserved = this.queue.filter((id) => id === s.id).length;
        row.innerHTML = `<span class="kmenu-no"></span><span class="kmenu-song"></span><span class="kmenu-artist"></span>`;
        row.children[0].textContent = s.number;
        row.children[1].textContent = s.title + (reserved ? ` ♦${reserved > 1 ? reserved : ""}` : "");
        row.children[2].textContent = s.artist ?? "";
        // First click highlights, a click on the highlighted row sings it.
        row.addEventListener("click", () => {
          if (this.index === i) return this.enter();
          this.index = i;
          this.typed = "";
          this.renderEntry();
          this.renderList();
        });
        return row;
      }),
    );
    list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
    const numbers = this.queue.map((id) => this.songs.find((s) => s.id === id)?.number).filter(Boolean);
    queue.textContent = `RESERVED: ${numbers.length ? numbers.join("  ") : "none"}`;
    queueLed.textContent = String(this.queue.length).padStart(2, "0");
  }

  /** Typing on the computer keyboard works like the machine's remote. */
  onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    const key = e.key;
    let handled = true;
    if (/^[0-9]$/.test(key)) this.digit(key);
    else if (key === "Backspace") this.clear();
    else if (key === "ArrowUp" && this.isOpen) this.move(-1);
    else if (key === "ArrowDown" && this.isOpen) this.move(1);
    else if (key === "Enter" && this.isOpen && tag !== "BUTTON") this.enter();
    else if (key === "Escape" && this.isOpen) this.close();
    else if (key === "r" || key === "R") this.reserve();
    else if (key === "s" || key === "S") this.toggle();
    else handled = false;
    if (handled) e.preventDefault();
  }
}
