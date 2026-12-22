import { assert, assertEquals } from "jsr:@std/assert@1";
import { promptBlock, RESULTS } from "./Results.ts";

Deno.test("ids are unique, plain words, and no statement names a record or is empty", () => {
  assertEquals(new Set(RESULTS.map((r) => r.id)).size, RESULTS.length);
  for (const r of RESULTS) {
    assert(/^[a-z][a-z-]{2,20}$/.test(r.id), r.id);
    assert(r.text.length > 20 && r.answers.length > 5, r.id);
    assert(!/\bpp-|\bpos-/.test(r.text + r.id), `${r.id} carries a record id`);
    assert(![r.text, r.answers, r.mind ?? ""].some((x) => x.includes("|")), `${r.id} would break the prompt's columns`);
  }
});

Deno.test("the prompt in docs/Agent_Config.md carries exactly this list", async () => {
  const doc = await Deno.readTextFile(new URL("../../../docs/Agent_Config.md", import.meta.url));
  const at = doc.indexOf("Results (id | answers | statement | keep in mind):\n");
  assert(at > 0, "result heading not found in Agent_Config.md");
  const rest = doc.slice(at).split("\n").slice(1);
  const block = rest.slice(0, rest.findIndex((l) => l.startsWith("```"))).map((l) => l.trimEnd()).join("\n");
  assertEquals(block, promptBlock());
});
