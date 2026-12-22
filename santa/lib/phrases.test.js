import { assertEquals } from "jsr:@std/assert@1";
import { CUT, Cutter } from "./phrases.js";

/** Feeds 50 ms frames; `levels` is a list of [level, ms]. Returns the actions with their times. */
function run(levels) {
  const c = new Cutter(CUT, 0);
  const out = [];
  let t = 0;
  for (const [level, ms] of levels) {
    const end = t + ms;
    while (t < end) {
      t += 50;
      const a = c.feed(level, t);
      if (a !== "none") {
        out.push(`${a}@${t}`);
        c.reset(t);
      }
    }
  }
  return out;
}

Deno.test("a phrase is sent after the pause that follows it", () => {
  assertEquals(run([[0.2, 2000], [0, 1000]]), ["send@2700"]);
});

Deno.test("silence is dropped, never sent", () => {
  assertEquals(run([[0, 7000]]), ["drop@3000", "drop@6000"]);
});

Deno.test("a click shorter than the voice minimum is not speech", () => {
  assertEquals(run([[0, 500], [0.5, 100], [0, 3000]]), ["drop@3000"]);
});

Deno.test("speech with no pause is cut at the maximum", () => {
  assertEquals(run([[0.2, 13000]]), ["send@12000"]);
});

Deno.test("silence before the phrase stays in its clip; two phrases are two clips", () => {
  assertEquals(run([[0, 1000], [0.2, 1000], [0, 800], [0.2, 1000], [0, 800]]), ["send@2700", "send@4500"]);
});

Deno.test("a short breath inside a phrase does not cut it", () => {
  assertEquals(run([[0.2, 1000], [0, 400], [0.2, 1000], [0, 800]]), ["send@3100"]);
});
