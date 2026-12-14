// The karaoke machine's song book: songs are picked from a Song Select menu on the TV screen
// (arrow keys or clicks), and songs can be reserved so the next one starts when the current one ends.

const SCORE_DELAY = 15000; // ms the results stay up after a song ends before the next reserved song
const NEXT_SONG_DELAY = 3000; // ms the next reserved song's title card shows before it starts

export class SongBook {
  /**
   * els: { menu, list, queue, queueLed, unreserve? }: unreserve is a button, enabled only
   * while the highlighted song is in the queue
   * hooks: { load(id): Promise, start(), busy(): boolean, opened?() }: load a song (title card up, not
   * playing), start the loaded song from the top, whether a song or take is playing now, and
   * (optional) told when the list opens, so whatever was on the screen can make way.
   */
  constructor(els, hooks) {
    this.els = els;
    this.hooks = hooks;
    this.songs = [];
    this.index = 0; // highlighted row
    this.queue = []; // reserved song ids
    this.currentId = null;
    this.nextTimer = null;
    this.bests = {}; // songId -> best score (0..100), shown in the list
    document.addEventListener("keydown", (e) => this.onKey(e));
  }

  setSongs(songs) {
    this.songs = songs;
    this.renderList();
  }

  /** songId -> the singer's best score, shown next to each song. */
  setBests(bests) {
    this.bests = bests ?? {};
    this.renderList();
  }

  get isOpen() {
    return !this.els.menu.hidden;
  }

  open() {
    this.els.menu.hidden = false;
    this.hooks.opened?.();
    this.renderList();
  }

  close() {
    this.els.menu.hidden = true;
  }

  toggle() {
    this.isOpen ? this.close() : this.open();
  }

  /** The machine loaded this song (from here or elsewhere): mark it in the list. */
  showCurrent(id) {
    this.currentId = id;
    const i = this.songs.findIndex((s) => s.id === id);
    if (i >= 0) this.index = i;
    this.renderList();
  }

  move(delta) {
    if (!this.songs.length) return;
    if (!this.isOpen) return this.open();
    this.index = (this.index + delta + this.songs.length) % this.songs.length;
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
    this.renderList();
  }

  /** Take the highlighted song back out of the queue (its latest reservation, if it's in there twice). */
  unreserve() {
    const song = this.songs[this.index];
    const at = song ? this.queue.lastIndexOf(song.id) : -1;
    if (at < 0) return;
    this.queue.splice(at, 1);
    this.renderList();
  }

  /** The song on the machine finished: if a song is reserved, start it once the results have
   * been up a while; otherwise the results stay up until the singer opens the list (S).
   * Skipped if the singer has moved on by then. */
  songEnded() {
    clearTimeout(this.nextTimer);
    if (!this.queue.length) return;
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
        row.innerHTML = `<span class="kmenu-song"></span><span class="kmenu-artist"></span>`;
        row.children[0].textContent = s.title + (reserved ? ` ♦${reserved > 1 ? reserved : ""}` : "");
        row.children[1].textContent = s.artist ?? "";
        if (Number.isFinite(this.bests[s.id])) {
          const best = document.createElement("span");
          best.className = "kmenu-best";
          best.textContent = `BEST ${this.bests[s.id]}`;
          best.title = "Your best score for this song";
          row.append(best);
        }
        // First click highlights, a click on the highlighted row sings it.
        row.addEventListener("click", () => {
          if (this.index === i) return this.enter();
          this.index = i;
          this.renderList();
        });
        return row;
      }),
    );
    list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
    const titles = this.queue.map((id) => this.songs.find((s) => s.id === id)?.title).filter(Boolean);
    queue.textContent = `RESERVED: ${titles.length ? titles.join(" · ") : "none"}`;
    queueLed.textContent = String(this.queue.length).padStart(2, "0");
    if (this.els.unreserve) this.els.unreserve.disabled = !this.queue.includes(this.songs[this.index]?.id);
  }

  /** Typing on the computer keyboard works like the machine's remote. */
  onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    const key = e.key;
    let handled = true;
    if (key === "ArrowUp" && this.isOpen) this.move(-1);
    else if (key === "ArrowDown" && this.isOpen) this.move(1);
    else if (key === "Enter" && this.isOpen && tag !== "BUTTON") this.enter();
    else if (key === "Escape" && this.isOpen) this.close();
    else if (key === "r" || key === "R") this.reserve();
    else if (key === "u" || key === "U") this.unreserve();
    else if (key === "s" || key === "S") this.toggle();
    else handled = false;
    if (handled) e.preventDefault();
  }
}
