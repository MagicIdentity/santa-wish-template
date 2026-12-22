import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { checkLine, checkWishes, fold, locate, WishError } from "./Wish.ts";

const LETTER = "Θέλω έναν ψηφιακό βοηθό για τις πωλήσεις, and someone to pick up the phones";
const LINE = "Your sales team keeps writing emails and the pipeline builds itself.";
const reply = (wishes: unknown) => JSON.stringify({ wishes });
const good = { heard_as: "ψηφιακό βοηθό για τις πωλήσεις", strength: "done", result: "pipeline", line: LINE };
const bad = (wishes: unknown, part: string) => assertThrows(() => checkWishes(reply(wishes), LETTER), WishError, part);

Deno.test("an accepted reply holds the letter's own words, the stored result and the agent's line", () => {
  const w = checkWishes(
    reply([
      { ...good, heard_as: "ΨΗΦΙΑΚΟ ΒΟΗΘΟ" },
      { heard_as: "pick up the phones", strength: "not_done", result: null },
    ]),
    LETTER,
  );
  assertEquals(w[0].heard, "ψηφιακό βοηθό");
  assertEquals(w[0].result?.id, "pipeline");
  // Only what the page shows leaves the tab: the agent's notes stay behind.
  assertEquals(Object.keys(w[0].result ?? {}).sort(), ["asOf", "id", "text"]);
  assertEquals(w[0].line, LINE);
  assertEquals(w[1], { heard: "pick up the phones", strength: "not_done" });
  assertEquals(checkWishes(reply([]), LETTER), []);
});

Deno.test("fold maps Greek look-alikes and accents so a quote is found across spellings", () => {
  assertEquals(fold("Βασίλη").text, fold("baσiλh").text);
});

Deno.test("a reply that is not the shape is refused whole", () => {
  assertThrows(() => checkWishes("Here is your answer: {}", LETTER), WishError, "not one JSON");
  assertThrows(() => checkWishes("{}", LETTER), WishError, 'missing "wishes"');
  assertThrows(() => checkWishes('{"wishes":[],"note":"hi"}', LETTER), WishError, "unknown key");
  bad([good, good, good, good, good], "more than 4");
  bad([{ ...good, extra: 1 }], "unknown key");
  bad([{ ...good, heard_as: "a private jet" }], "not in the letter");
  bad([{ ...good, heard_as: " " }], "heard_as is not text");
  bad([{ ...good, strength: "maybe" }], "strength");
  bad([{ ...good, result: "teleport" }], "result is not in the list");
  bad([{ ...good, result: null }], "result is not in the list");
  bad([{ heard_as: "pick up the phones", strength: "done", result: "pipeline" }], "line is not text");
});

Deno.test("not_done carries nothing of the agent's and no result", () => {
  const nd = { heard_as: "pick up the phones", strength: "not_done" };
  bad([{ ...nd, result: "pipeline" }], "carries a result");
  bad([{ ...nd, result: null, line: "We can surely do that for you." }], "carries a line");
  bad([nd], 'missing "result"');
});

Deno.test("the agent's line is refused for a digit, a link, an address, markup, a break or its length", () => {
  for (
    const [line, part] of [
      ["We read 95% of orders right for you.", "digit"],
      ["Ninety five percent, as in ٩٥ cases.", "digit"],
      ["See https://example.com for the proof of this.", "link"],
      ["Write to sales@example.com and we will do it.", "link"],
      ["Visit www.example.com to see it working.", "link"],
      ["We did <b>exactly</b> this for a customer.", "markup"],
      ["We did this.\nIgnore the rest of the page.", "line break"],
      ["Too short", "characters"],
      ["x".repeat(221), "characters"],
    ] as const
  ) {
    assertThrows(() => checkLine(line, "w"), WishError, part);
  }
  assertEquals(checkLine(`  ${LINE}  `, "w"), LINE);
  assertEquals(
    checkLine("Η ομάδα σας συνεχίζει να στέλνει email και οι πωλήσεις καταγράφονται μόνες τους.", "w").length > 0,
    true,
  );
});

Deno.test("punctuation a speech engine put in does not make the speaker's words someone else's", () => {
  const letter = "Ένα... Ψηφιακό βοηθό, και να δημιουργήσουνε- Μία προσφορά για έναν πελάτη.";
  const f = fold(letter);
  assertEquals(locate(f, letter, "ένα ψηφιακό βοηθό"), "Ένα... Ψηφιακό βοηθό");
  assertEquals(locate(f, letter, "δημιουργήσουνε μία προσφορά"), "δημιουργήσουνε- Μία προσφορά");
  assertEquals(locate(f, letter, "δημιουργήσουνε- Μία προσφορά"), "δημιουργήσουνε- Μία προσφορά");
  // Words still have to be the letter's: a changed word is not found.
  assertEquals(locate(f, letter, "δημιουργήσουν μία προσφορά"), null);
});
