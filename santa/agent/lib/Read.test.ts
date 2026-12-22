import { assertEquals } from "jsr:@std/assert@1";
import { PROFILE } from "./Profile.ts";
import { RateFloor } from "./RateFloor.ts";
import { read, type ReadDeps } from "./Read.ts";
import { FakeKv, OPEN_KEY, Store } from "./Store.ts";

const NOW = new Date("2026-12-23T10:00:00Z");
const DAY_KEY = "santa/day/2026-12-23/letters";
const LETTER = "2 trains for the twins and some chocolate";
const REPLY = JSON.stringify({
  wishes: [
    {
      heard_as: "2 trains for the twins",
      strength: "close",
      result: "board",
      line: "A shared plan for your team is close to this.",
    },
    { heard_as: "some chocolate", strength: "not_done", result: null },
  ],
});

function deps(over: Partial<ReadDeps> = {}, kv = new FakeKv()) {
  const asked: string[] = [];
  const logs: string[] = [];
  const d: ReadDeps = {
    store: new Store(kv),
    floor: new RateFloor(),
    agentApp: "AgEnT123",
    relay: (l) => {
      asked.push(l);
      return Promise.resolve(REPLY);
    },
    now: () => NOW,
    log: (l) => logs.push(l),
    ...over,
  };
  return { d, kv, asked, logs };
}

async function opened(): Promise<FakeKv> {
  const kv = new FakeKv();
  await kv.set(OPEN_KEY, true);
  return kv;
}

const reason = (o: Awaited<ReturnType<typeof read>>) => (o.ok ? "" : o.reason);

Deno.test("reads when open, counts the letter, passes it unchanged, returns the checked wishes", async () => {
  const { d, kv, asked } = deps({}, await opened());
  const o = await read(d, { letter: `  ${LETTER}  ` }, "a");
  assertEquals(o.ok && o.wishes[0].result?.id, "board");
  assertEquals(o.ok && o.wishes[1], { heard: "some chocolate", strength: "not_done" });
  assertEquals(asked, [`  ${LETTER}  `]);
  assertEquals(await kv.get(DAY_KEY), 1);
});

Deno.test("closed by default: nothing relayed or counted", async () => {
  const { d, kv, asked } = deps();
  assertEquals(reason(await read(d, { letter: LETTER }, "a")), "closed");
  assertEquals(asked, []);
  assertEquals(await kv.get(DAY_KEY), null);
});

Deno.test("empty and too long are refused before anything is read; the limit itself is accepted", async () => {
  const kv = await opened();
  kv.failReads();
  const { d } = deps({}, kv);
  for (const body of [null, {}, { letter: "" }, { letter: "   " }, { letter: 5 }]) {
    assertEquals(reason(await read(d, body, "a")), "empty");
  }
  assertEquals(reason(await read(d, { letter: "x".repeat(PROFILE.maxLetter + 1) }, "a")), "too_long");
  const ok = deps({ relay: () => Promise.resolve('{"wishes":[]}') }, await opened());
  assertEquals((await read(ok.d, { letter: "x".repeat(PROFILE.maxLetter) }, "a")).ok, true);
});

Deno.test("switch unreadable: refused as storage", async () => {
  const kv = await opened();
  kv.failReads();
  const { d, asked } = deps({}, kv);
  assertEquals(reason(await read(d, { letter: LETTER }, "a")), "storage");
  assertEquals(asked, []);
});

Deno.test("no agent installed: not_connected, nothing counted", async () => {
  const { d, kv } = deps({ agentApp: "" }, await opened());
  assertEquals(reason(await read(d, { letter: LETTER }, "a")), "not_connected");
  assertEquals(await kv.get(DAY_KEY), null);
});

Deno.test("daily ceiling: the letter after the last one allowed is refused", async () => {
  const kv = await opened();
  await kv.set(DAY_KEY, PROFILE.ceilings.letters - 1);
  const { d, asked } = deps({}, kv);
  assertEquals((await read(d, { letter: LETTER }, "a")).ok, true);
  assertEquals(reason(await read(d, { letter: LETTER }, "b")), "daily_limit");
  assertEquals(asked.length, 1);
});

Deno.test("ceiling unreadable or unwritable: refused as storage, nothing relayed", async () => {
  for (const fail of ["reads", "writes"] as const) {
    const kv = await opened();
    const { d, asked } = deps({}, kv);
    const store = new Store(kv);
    d.store = {
      open: () => store.open(),
      take: (day: string, counter: "letters", c: number) => {
        fail === "reads" ? kv.failReads() : kv.failWrites();
        return store.take(day, counter, c);
      },
    } as unknown as Store;
    assertEquals(reason(await read(d, { letter: LETTER }, "a")), "storage", fail);
    assertEquals(asked, [], fail);
  }
});

Deno.test("per-caller floor: the sixth letter in a minute from one caller is refused", async () => {
  const { d } = deps({}, await opened());
  for (let i = 0; i < 5; i++) assertEquals((await read(d, { letter: LETTER }, "a")).ok, true);
  assertEquals(reason(await read(d, { letter: LETTER }, "a")), "busy");
  assertEquals((await read(d, { letter: LETTER }, "b")).ok, true);
});

Deno.test("relay failure: refused as agent, still counted, never an answer", async () => {
  const { d, kv } = deps({ relay: () => Promise.reject(new Error("agent HTTP 502")) }, await opened());
  assertEquals(reason(await read(d, { letter: LETTER }, "a")), "agent");
  assertEquals(await kv.get(DAY_KEY), 1);
});

Deno.test("a reply that fails the check is refused whole, and the log holds no letter text", async () => {
  const { d, logs } = deps({ relay: () => Promise.resolve("Dear child, ho ho ho! " + LETTER) }, await opened());
  const o = await read(d, { letter: LETTER }, "a");
  assertEquals(reason(o), "unreadable");
  assertEquals(logs.some((l) => l.includes("trains") || l.includes("ho ho")), false);
});
