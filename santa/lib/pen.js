// pen.js: writes text on the letter one character at a time, in the order it was given.

const MS_PER_CHAR = 28;

export class Pen {
  /** `area` is the letter's textarea; `onChange` runs after every character. */
  constructor(area, onChange) {
    this.area = area;
    this.onChange = onChange;
    this.queue = [];
    this.busy = false;
    this.run = 0;
  }
  /** Characters waiting to be written, so the page can count them against the letter's limit. */
  get pending() {
    return this.queue.reduce((n, s) => n + s.length, 0);
  }
  write(text) {
    if (!text) return;
    this.queue.push(text);
    if (!this.busy) this.#go();
  }
  /** Stops at once and forgets what was waiting. */
  clear() {
    this.queue = [];
    this.run++;
    this.busy = false;
  }
  async #go() {
    const run = ++this.run;
    this.busy = true;
    while (this.queue.length && run === this.run) {
      const text = this.queue.shift();
      for (const ch of text) {
        if (run !== this.run) return;
        this.area.value += ch;
        this.onChange();
        await new Promise((r) => setTimeout(r, MS_PER_CHAR));
      }
    }
    if (run === this.run) this.busy = false;
  }
}
