import { assertEquals } from "jsr:@std/assert@1";
import { hear, type HearDeps, stripSoundTags } from "./Hear.ts";
import { PROFILE } from "./Profile.ts";
import { RateFloor } from "./RateFloor.ts";
import { FakeKv, OPEN_KEY, Store } from "./Store.ts";

const NOW = new Date("2026-12-23T10:00:00Z");
const DAY_KEY = "santa/day/2026-12-23/clips";
const clip = (over: Record<string, unknown> = {}) => ({
  language: "en",
  type: "audio/mp4",
  bytes: new Uint8Array(2000),
  ...over,
});

function deps(over: Partial<HearDeps> = {}, kv = new FakeKv()) {
  const sent: string[] = [];
  const logs: string[] = [];
  const d: HearDeps = {
    store: new Store(kv),
    floor: new RateFloor(),
    transcribe: (_b, type, language) => {
      sent.push(`${type} ${language}`);
      return Promise.resolve({ text: "two trains for the twins", seconds: 2.3 });
    },
    now: () => NOW,
    log: (l) => logs.push(l),
    ...over,
  };
  return { d, kv, sent, logs };
}

async function opened(): Promise<FakeKv> {
  const kv = new FakeKv();
  await kv.set(OPEN_KEY, true);
  return kv;
}

const reason = (o: Awaited<ReturnType<typeof hear>>) => (o.ok ? "" : o.reason);

Deno.test("hears when open, counts the clip, names the language", async () => {
  const { d, kv, sent } = deps({}, await opened());
  const o = await hear(d, clip({ language: "el", type: "audio/webm" }), "a");
  assertEquals(o, { ok: true, text: "two trains for the twins" });
  assertEquals(sent, ["audio/webm el"]);
  assertEquals(await kv.get(DAY_KEY), 1);
});

Deno.test("closed by default: nothing sent, nothing counted", async () => {
  const { d, kv, sent } = deps();
  assertEquals(reason(await hear(d, clip(), "a")), "closed");
  assertEquals(sent, []);
  assertEquals(await kv.get(DAY_KEY), null);
});

Deno.test("language, type and size are refused before anything is read", async () => {
  const kv = await opened();
  kv.failReads();
  const { d, sent } = deps({}, kv);
  assertEquals(reason(await hear(d, clip({ language: "fr" }), "a")), "language");
  assertEquals(reason(await hear(d, clip({ language: "" }), "a")), "language");
  assertEquals(reason(await hear(d, clip({ type: "audio/wav" }), "a")), "type");
  assertEquals(reason(await hear(d, clip({ type: "" }), "a")), "type"); // never defaulted (lesson 269)
  assertEquals(reason(await hear(d, clip({ bytes: new Uint8Array(0) }), "a")), "size");
  assertEquals(reason(await hear(d, clip({ bytes: new Uint8Array(PROFILE.maxClipBytes + 1) }), "a")), "size");
  assertEquals(sent, []);
});

Deno.test("switch unreadable: refused as storage, never treated as open", async () => {
  const kv = await opened();
  kv.failReads();
  const { d, sent } = deps({}, kv);
  assertEquals(reason(await hear(d, clip(), "a")), "storage");
  assertEquals(sent, []);
});

Deno.test("daily ceiling: the clip after the last one allowed is refused and not sent", async () => {
  const kv = await opened();
  await kv.set(DAY_KEY, PROFILE.ceilings.clips - 1);
  const { d, sent } = deps({}, kv);
  assertEquals((await hear(d, clip(), "a")).ok, true);
  assertEquals(reason(await hear(d, clip(), "b")), "daily_limit");
  assertEquals(sent.length, 1);
  assertEquals(await kv.get(DAY_KEY), PROFILE.ceilings.clips);
});

Deno.test("ceiling unreadable or unwritable: refused as storage, nothing sent", async () => {
  for (const fail of ["reads", "writes"] as const) {
    const kv = await opened();
    const { d, sent } = deps({}, kv);
    const store = new Store(kv);
    d.store = {
      open: () => store.open(),
      take: (day: string, counter: "clips", c: number) => {
        fail === "reads" ? kv.failReads() : kv.failWrites();
        return store.take(day, counter, c);
      },
    } as unknown as Store;
    assertEquals(reason(await hear(d, clip(), "a")), "storage", fail);
    assertEquals(sent, [], fail);
  }
});

Deno.test("per-caller floor: the clip past the limit in a minute is refused, another caller goes on", async () => {
  const { d } = deps({}, await opened());
  for (let i = 0; i < PROFILE.limits.clipsPerCaller.max; i++) assertEquals((await hear(d, clip(), "a")).ok, true);
  assertEquals(reason(await hear(d, clip(), "a")), "busy");
  assertEquals((await hear(d, clip(), "b")).ok, true);
});

Deno.test("a failed transcription is a failure, still counted, never text", async () => {
  const bad: Array<HearDeps["transcribe"]> = [
    () => Promise.reject(new Error("HTTP 502")),
    () => Promise.resolve({ text: undefined as unknown as string, seconds: 2 }),
    () => Promise.resolve({ text: "hello", seconds: NaN }), // no length: never "0 seconds"
    () => Promise.resolve({ text: "hello", seconds: 400 }),
    () => Promise.resolve({ text: "x".repeat(PROFILE.maxClipText + 1), seconds: 5 }),
  ];
  for (const transcribe of bad) {
    const { d, kv } = deps({ transcribe }, await opened());
    const o = await hear(d, clip(), "a");
    assertEquals(o.ok ? o.text : o.reason, "speech");
    assertEquals(await kv.get(DAY_KEY), 1);
  }
});

Deno.test("silence is a result: empty text, not an error", async () => {
  const { d } = deps({ transcribe: () => Promise.resolve({ text: "", seconds: 4 }) }, await opened());
  assertEquals(await hear(d, clip(), "a"), { ok: true, text: "" });
});

Deno.test("sound tags are removed (probe S0, real text)", async () => {
  assertEquals(stripSoundTags("[παρατεταμένος ήχος]"), "");
  assertEquals(stripSoundTags("two trains [laughter] and a bike"), "two trains and a bike");
  const { d } = deps(
    { transcribe: () => Promise.resolve({ text: "[παρατεταμένος ήχος]", seconds: 4 }) },
    await opened(),
  );
  assertEquals(await hear(d, clip({ language: "el" }), "a"), { ok: true, text: "" });
});

Deno.test("the log never holds what was said", async () => {
  const { d, logs } = deps({}, await opened());
  await hear(d, clip(), "a");
  assertEquals(logs.some((l) => l.includes("trains")), false);
});
