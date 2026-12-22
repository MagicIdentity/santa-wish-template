// Relay.ts: one letter to the Workshop Order Agent (copied from publicagent) over its MCP chat tool (spec section 3, step 4).
// Taken from Stay's Turn.ts. The agent is fixed in code: the app's use_app_tools token can call
// every app on this daemon that publishes tools, so nothing a caller sends chooses the URL or tool.
//
// Every question starts a new conversation: strangers share nothing, and no two calls share one
// conversation at once (lesson 258). The question is passed as it came (rule 4a.2: no model and no
// rewriting in a relay); the agent's prompt treats it as text from the public.

const TOOL = "chat";
const MAX_CONTINUES = 2;
const TIMEOUT_MS = 55_000; // under the 60 s proxy ceiling (lesson 63)

export interface RelayDeps {
  daemon: string;
  agentApp: string;
  allowed: readonly string[];
  mint: () => Promise<string>; // a use_app_tools token
  fetch?: typeof fetch;
}

export class RelayError extends Error {}

interface ChatReply {
  answer: string;
  conversationId: string;
  truncated: boolean;
}

async function chatOnce(d: RelayDeps, question: string, conversationId: string): Promise<ChatReply> {
  const f = d.fetch ?? fetch;
  const args: Record<string, unknown> = { question };
  if (conversationId) args.conversationId = conversationId;
  const r = await f(`${d.daemon}/mcp/rpc/${d.agentApp}`, {
    method: "POST",
    headers: { "x-tabserver-token": await d.mint(), "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: TOOL, arguments: args } }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await r.text();
  // deno-lint-ignore no-explicit-any
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    throw new RelayError(`agent HTTP ${r.status}, not JSON: ${text.slice(0, 200)}`);
  }
  if (j?.error) throw new RelayError(`agent error: ${JSON.stringify(j.error).slice(0, 300)}`);
  const sc = j?.result?.structuredContent;
  if (j?.result?.isError || !sc || typeof sc.answer !== "string") {
    const said = j?.result?.content?.[0]?.text ?? JSON.stringify(j?.result ?? j).slice(0, 300);
    throw new RelayError(`agent refused: ${String(said).slice(0, 300)}`);
  }
  return {
    answer: sc.answer,
    conversationId: typeof sc.conversationId === "string" ? sc.conversationId : conversationId,
    truncated: Boolean(sc.truncated || sc.partial),
  };
}

/** Asks once in a new conversation, and continues a truncated answer in that conversation (lesson 254). */
export async function relay(d: RelayDeps, question: string): Promise<string> {
  if (!d.agentApp || !d.allowed.includes(d.agentApp)) {
    throw new RelayError(`agent ${d.agentApp || "(none)"} is not allowed in code`);
  }
  let reply = await chatOnce(d, question, "");
  let answer = reply.answer;
  for (let i = 0; reply.truncated && i < MAX_CONTINUES; i++) {
    reply = await chatOnce(d, "Continue exactly where your last answer stopped.", reply.conversationId);
    answer += reply.answer;
  }
  if (!answer.trim()) throw new RelayError("agent gave an empty answer");
  return answer.trim();
}
