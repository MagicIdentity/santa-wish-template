import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { relay, type RelayDeps, RelayError } from "./Relay.ts";

// deno-lint-ignore no-explicit-any
type Call = { url: string; body: any };

function fakeFetch(replies: unknown[]): { f: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const f = ((url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    const r = replies.shift();
    return Promise.resolve(new Response(typeof r === "string" ? r : JSON.stringify(r)));
  }) as unknown as typeof fetch;
  return { f, calls };
}

const ok = (answer: string, extra: Record<string, unknown> = {}) => ({
  jsonrpc: "2.0",
  id: 1,
  result: { content: [{ type: "text", text: answer }], structuredContent: { answer, conversationId: "c1", ...extra } },
});

const base = (f: typeof fetch): RelayDeps => ({
  daemon: "https://hq.example",
  agentApp: "AgEnT123",
  allowed: ["AgEnT123"],
  mint: () => Promise.resolve("tok"),
  fetch: f,
});

Deno.test("asks the fixed agent's chat tool in a new conversation", async () => {
  const { f, calls } = fakeFetch([ok(" Answer. ")]);
  assertEquals(await relay(base(f), "What is Magic?"), "Answer.");
  assertEquals(calls[0].url, "https://hq.example/mcp/rpc/AgEnT123");
  assertEquals(calls[0].body.params, { name: "chat", arguments: { question: "What is Magic?" } });
});

Deno.test("continues a truncated answer in the same conversation", async () => {
  const { f, calls } = fakeFetch([ok("Part one ", { truncated: true }), ok("part two.")]);
  assertEquals(await relay(base(f), "Q"), "Part one part two.");
  assertEquals(calls[1].body.params.arguments.conversationId, "c1");
});

Deno.test("an agent not in the allowed list is refused before any call", async () => {
  const { f, calls } = fakeFetch([]);
  await assertRejects(() => relay({ ...base(f), agentApp: "Other" }, "Q"), RelayError, "not allowed");
  await assertRejects(() => relay({ ...base(f), agentApp: "", allowed: [] }, "Q"), RelayError, "not allowed");
  assertEquals(calls.length, 0);
});

Deno.test("errors, refusals, non-JSON and empty answers all throw", async () => {
  for (
    const r of [
      { jsonrpc: "2.0", id: 1, error: { code: -1, message: "Missing capability: chat" } },
      { jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "no" }] } },
      { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "no structured" }] } },
      "<html>gateway timeout</html>",
      ok("   "),
    ]
  ) {
    const { f } = fakeFetch([r]);
    await assertRejects(() => relay(base(f), "Q"), RelayError);
  }
});
