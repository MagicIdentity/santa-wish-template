import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { appendContact, contactSchema, freeze, isFrozen, MemoryError, setupRow } from "./Memory.ts";

function deps(answers: Array<[number, unknown]>) {
  const calls: Array<{ url: string; body: Record<string, unknown>; token: string }> = [];
  const f = ((url: string, init: RequestInit) => {
    calls.push({
      url,
      body: JSON.parse(init.body as string),
      token: (init.headers as Record<string, string>)["x-tabserver-token"],
    });
    const [status, body] = answers.shift() ?? [500, null];
    return Promise.resolve(new Response(body === null ? "oops" : JSON.stringify(body), { status }));
  }) as unknown as typeof fetch;
  return { d: { daemon: "https://d", mint: (c: string) => Promise.resolve(`t-${c}`), fetch: f }, calls };
}
const ROW = {
  id: "cr-1",
  created_at: "t",
  name: "n",
  email: "e@x.io",
  company: "",
  letter: "l",
  results: "",
  lang: "",
};

Deno.test("append sends the row under its own id on the write token", async () => {
  const { d, calls } = deps([[200, { ok: { id: "cr-1" } }]]);
  await appendContact(d, "c", "t", ROW);
  assertEquals(calls[0].url, "https://d/ai/structured/append");
  assertEquals(calls[0].token, "t-write_memory");
  assertEquals(calls[0].body, { collection: "c", type: "t", object: ROW, options: { id: "cr-1" } });
});

Deno.test("a write refused with HTTP 200 and {error}, a bad status, or no JSON is a failure", async () => {
  for (
    const answer of [[200, { error: "Access denied" }], [422, { error: 'missing "email"' }], [200, null], [200, {}], [
      200,
      { ok: null },
    ]]
  ) {
    const { d } = deps([answer as [number, unknown]]);
    await assertRejects(() => appendContact(d, "c", "t", ROW), MemoryError);
  }
});

Deno.test("frozen is only the daemon's own true; freeze believes the read-back, not its receipt", async () => {
  assertEquals(await isFrozen(deps([[200, { ok: { frozen: true } }]]).d, "c"), true);
  assertEquals(await isFrozen(deps([[200, { ok: {} }]]).d, "c"), false);
  assertEquals(await isFrozen(deps([[200, { ok: { frozen: "true" } }]]).d, "c"), false);
  await assertRejects(() => isFrozen(deps([[403, { error: "no" }]]).d, "c"), MemoryError);
  const at = new Date("2026-12-23T10:00:00Z");
  const { d, calls } = deps([[200, { ok: {} }], [200, { ok: { frozen: true } }], [200, { ok: { frozen: false } }]]);
  assertEquals(await freeze(d, "c", "t", at), false);
  assertEquals(calls.map((c) => c.url.split("/").pop()), ["append", "freeze_schema", "schema"]);
  assertEquals(calls[0].body.object, setupRow(at));
  assertEquals(calls[1].body.schema, contactSchema("t"));
  assertEquals(calls[2].token, "t-read_memory");
  // The first write failing stops setup: nothing is frozen on a collection that may not exist.
  const failed = deps([[200, { error: "Access denied" }]]);
  await assertRejects(() => freeze(failed.d, "c", "t", at), MemoryError);
  assertEquals(failed.calls.length, 1);
});
