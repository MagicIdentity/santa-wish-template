// v1.ts: the santa tab (Santa_Spec_0.2.0.md). Thin routes; every decision is in agent/lib.
//
// Tokenless, on purpose (lesson 132; spec section 10):
//   GET  /version            the one VERSION constant and this process's start time
//   POST /hear?lang=en|el    one audio clip in, its words out (agent/lib/Hear.ts)
//   POST /wish               { letter } in, checked wishes out (agent/lib/Read.ts)
//   POST /contact            a request to be contacted, written as one row (agent/lib/Contact.ts)
//   OPTIONS                  CORS preflight
// Owner only (Magic token, capability `manage`, this daemon's owner, rule 4a.1):
//   GET  /admin/status       switch, today's counts, ceilings, collection state, last alert
//   POST /admin/open         { open: boolean }
//   POST /admin/setup        freezes the contact collection and reads the state back
//
// The tab writes one collection (contact requests) and reads none of its rows. It keeps nothing
// about a clip, or about a letter that is not sent with a request.

import { Lifecycle, Token } from "$webdaemon";
import { contact } from "./lib/Contact.ts";
import { hear, type Heard } from "./lib/Hear.ts";
import { appendContact, freeze, isFrozen, type MemoryDeps } from "./lib/Memory.ts";
import { PROFILE } from "./lib/Profile.ts";
import { callerKey, RateFloor } from "./lib/RateFloor.ts";
import { read } from "./lib/Read.ts";
import { relay } from "./lib/Relay.ts";
import { DaemonKv, isStorageUnavailable, Store, utcDay } from "./lib/Store.ts";

export const VERSION = "0.2.0";
const PID = crypto.randomUUID().slice(0, 8);
const STARTED = new Date().toISOString();

class Refusal extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const lifecycle = Lifecycle.getInstance();
const kv = new DaemonKv();
const store = new Store(kv);
const floor = new RateFloor();

function daemon(): string {
  const { system } = Lifecycle.getConfig() as unknown as { system: { party: string; protocol?: string } };
  return `${system.protocol ?? "https:"}//${system.party}`;
}

async function tokenFor(capability: string): Promise<string> {
  const { system: { source, party } } = Lifecycle.getConfig();
  return (await Lifecycle.getTokenFor({ [source]: capability }, party)).asSignedBase64();
}

const memory: MemoryDeps = { daemon: "", mint: (capability) => tokenFor(capability) };
const mem = (): MemoryDeps => ({ ...memory, daemon: daemon() });

/**
 * Whether the contact collection is frozen. "Yes" is remembered for this process, because a
 * freeze is not undone by the app; "no" and "could not read" are asked again every time.
 */
let frozenSeen = false;
async function contactReady(): Promise<boolean> {
  if (frozenSeen) return true;
  frozenSeen = await isFrozen(mem(), PROFILE.contact.collection);
  return frozenSeen;
}

/** One alert to the owner's enrolled devices, carrying the row id only (Dev Expert, ref-alert). */
async function pushAlert(id: string): Promise<number> {
  const { system: { source } } = Lifecycle.getConfig();
  const r = await fetch(`${daemon()}/push`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-tabserver-token": await tokenFor("push") },
    body: JSON.stringify({
      title: "New request from the Christmas card",
      body: "A visitor asked Magic to get in touch. The row is in santa_contact_requests.",
      url: `${source}#request=${id}`,
      tag: `santa-${id}`,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || typeof j?.ok?.sent !== "number") {
    throw new Error(`push HTTP ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  }
  return j.ok.sent;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept",
  "cache-control": "no-store",
};

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...CORS, "content-type": "application/json; charset=utf-8" },
  });
}

/** One clip to the daemon's speech to text, on the tab's own token (as Stay's agent/v1.ts). */
async function transcribe(bytes: Uint8Array, type: string, language: string): Promise<Heard> {
  const q = new URLSearchParams({ language, model: PROFILE.speechModel });
  const r = await fetch(`${daemon()}/ai/transcribe?${q}`, {
    method: "POST",
    headers: { "x-tabserver-token": await tokenFor("transcribe_audio"), "content-type": type },
    body: bytes as BodyInit,
    signal: AbortSignal.timeout(20_000),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.ok) throw new Error(`transcribe HTTP ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  // An answer with no text or no length is a failure, never "" or 0 (Hear.ts checks both).
  return { text: j.ok.text, seconds: typeof j.ok.durationSeconds === "number" ? j.ok.durationSeconds : NaN };
}

async function owner(request: Request): Promise<void> {
  const { system: { party, source } } = Lifecycle.getConfig();
  const token = Token.from(request);
  if (!token) throw new Refusal(401, "Sign in to manage the workshop");
  await token.verifySignatory();
  if (token.getParty() !== party) throw new Refusal(401, `Token audience should be '${party}'`);
  let ok = false;
  try {
    ok = Boolean(token.hasCapability(source, "manage"));
  } catch { /* not granted */ }
  if (!ok) throw new Refusal(403, "Token lacks 'manage' on this app");
  if (token.getCounterparty() !== party) throw new Refusal(403, "Only this daemon's owner may manage the workshop");
}

async function route(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^.*\/tab\/[^/]+\/[^/]+/, "").replace(/^.*\/v1(?=\/)/, "") || "/";
  const m = request.method;

  // ── Tokenless ────────────────────────────────────────────────────────────
  if (m === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (!floor.allow("requests", PROFILE.limits.requests, Date.now())) {
    return json(429, { error: "The workshop is busy. Try again in a minute.", reason: "busy" });
  }
  if (m === "GET" && path === "/version") return json(200, { ok: { version: VERSION, pid: PID, started: STARTED } });

  if (m === "POST" && path === "/hear") {
    // The type comes from the recorder, never from a default (lesson 269).
    const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > PROFILE.maxClipBytes) {
      return json(200, { error: "That was too long to hear in one go.", reason: "size" });
    }
    const bytes = new Uint8Array(await request.arrayBuffer());
    const out = await hear(
      { store, floor, transcribe, now: () => new Date(), log: (line) => console.log(line) },
      { language: url.searchParams.get("lang") ?? "", type, bytes },
      callerKey(request.headers),
    );
    return json(200, out.ok ? { ok: { text: out.text } } : { error: out.text, reason: out.reason });
  }

  if (m === "POST" && path === "/wish") {
    const raw = await request.text();
    if (raw.length > 8_000) return json(413, { error: "Body too large" });
    let body: unknown = null;
    try {
      body = JSON.parse(raw);
    } catch { /* read() refuses a body with no letter */ }
    const out = await read(
      {
        store,
        floor,
        agentApp: PROFILE.agentApp,
        relay: (letter) =>
          relay({
            daemon: daemon(),
            agentApp: PROFILE.agentApp,
            allowed: [PROFILE.agentApp].filter(Boolean),
            mint: () => tokenFor("use_app_tools"),
          }, letter),
        now: () => new Date(),
        log: (line) => console.log(line),
      },
      body,
      callerKey(request.headers),
    );
    return json(200, out.ok ? { ok: { wishes: out.wishes, ms: out.ms } } : { error: out.text, reason: out.reason });
  }

  if (m === "POST" && path === "/contact") {
    const raw = await request.text();
    if (raw.length > 8_000) return json(413, { error: "Body too large" });
    let body: unknown = null;
    try {
      body = JSON.parse(raw);
    } catch { /* contact() refuses a body with no fields */ }
    const out = await contact(
      {
        store,
        floor,
        ready: contactReady,
        append: (row) => appendContact(mem(), PROFILE.contact.collection, PROFILE.contact.type, row),
        push: pushAlert,
        now: () => new Date(),
        log: (line) => console.log(line),
      },
      body,
      callerKey(request.headers),
    );
    return json(200, out.ok ? { ok: { sent: true } } : { error: out.text, reason: out.reason });
  }

  // ── Owner only ───────────────────────────────────────────────────────────
  if (path.startsWith("/admin/")) {
    await owner(request);
    if (m === "GET" && path === "/admin/status") {
      const day = utcDay(new Date());
      return json(200, {
        ok: {
          version: VERSION,
          pid: PID,
          started: STARTED,
          open: await store.open(),
          connected: Boolean(PROFILE.agentApp),
          speechModel: PROFILE.speechModel,
          day,
          today: {
            letters: await store.countOn(day, "letters"),
            clips: await store.countOn(day, "clips"),
            requests: await store.countOn(day, "requests"),
          },
          // Read from the daemon each time. A failed read is shown as its error, never as "no".
          contact: await isFrozen(mem(), PROFILE.contact.collection).then(
            (frozen) => ({ frozen }),
            (e) => ({ error: e instanceof Error ? e.message : String(e) }),
          ),
          alert: await store.alert(),
          ceilings: PROFILE.ceilings,
          storage: await kv.health(),
        },
      });
    }
    if (m === "POST" && path === "/admin/setup") {
      // Freeze, then believe only the read-back (les-201 note of 2026-12-14).
      const c = PROFILE.contact;
      let already = false;
      try {
        already = await isFrozen(mem(), c.collection);
      } catch (e) {
        console.log(`[admin] setup: state unreadable before freeze, ${e instanceof Error ? e.message : e}`);
      }
      const frozen = already || await freeze(mem(), c.collection, c.type, new Date());
      console.log(`[admin] setup: ${c.collection} frozen=${frozen} (already=${already})`);
      if (!frozen) throw new Refusal(500, "The collection did not read back as frozen");
      return json(200, { ok: { frozen, already } });
    }
    if (m === "POST" && path === "/admin/open") {
      const body = await request.json().catch(() => null) as { open?: unknown } | null;
      if (typeof body?.open !== "boolean") throw new Refusal(400, "Send { open: true } or { open: false }");
      await store.setOpen(body.open);
      console.log(`[admin] open set to ${body.open}`);
      return json(200, { ok: { open: await store.open() } });
    }
  }

  return json(404, { error: `No route ${m} ${path} [${VERSION}]` });
}

async function handler(request: Request): Promise<Response> {
  if (Lifecycle.shouldHandle(request)) return await lifecycle.handler(request);
  try {
    return await route(request);
  } catch (e) {
    if (e instanceof Refusal) return json(e.status, { error: e.message });
    if (isStorageUnavailable(e)) return json(503, { error: "The app's storage did not answer. Try again shortly." });
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[santa]", msg);
    return json(500, { error: msg });
  }
}

console.log(`[start] pid=${PID} version=${VERSION} at=${STARTED}`);
Deno.serve({ port: 0 }, handler);
