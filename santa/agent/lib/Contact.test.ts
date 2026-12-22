import { assertEquals } from "jsr:@std/assert@1";
import { contact, type ContactDeps, rowId } from "./Contact.ts";
import type { ContactRow } from "./Memory.ts";
import { PROFILE } from "./Profile.ts";
import { RateFloor } from "./RateFloor.ts";
import { ALERT_KEY, FakeKv, OPEN_KEY, Store } from "./Store.ts";

const NOW = new Date("2026-12-23T10:00:00Z");
const DAY_KEY = "santa/day/2026-12-23/requests";
const BODY = {
  request_id: "3f2a9c1e-77aa-4c1d-9b0e-5d2f6a7b8c9d",
  name: "  Maria   Pappa ",
  email: "maria@example.com",
  company: "Example Mills",
  letter: "An assistant for our sales",
  lang: "en",
  results: [{ id: "pipeline", strength: "done" }, { strength: "not_done" }],
};

function deps(over: Partial<ContactDeps> = {}, kv = new FakeKv()) {
  const rows: ContactRow[] = [];
  const pushed: string[] = [];
  const logs: string[] = [];
  const d: ContactDeps = {
    store: new Store(kv),
    floor: new RateFloor(),
    ready: () => Promise.resolve(true),
    append: (r) => {
      rows.push(r);
      return Promise.resolve();
    },
    push: (id) => {
      pushed.push(id);
      return Promise.resolve(1);
    },
    now: () => NOW,
    log: (l) => logs.push(l),
    ...over,
  };
  return { d, kv, rows, pushed, logs };
}
async function opened(): Promise<FakeKv> {
  const kv = new FakeKv();
  await kv.set(OPEN_KEY, true);
  return kv;
}
const reason = (o: Awaited<ReturnType<typeof contact>>) => (o.ok ? "" : o.reason);

Deno.test("writes one tidy row, counts it, alerts with the id only, and logs no personal detail", async () => {
  const { d, kv, rows, pushed, logs } = deps({}, await opened());
  const o = await contact(d, BODY, "a");
  const id = await rowId(BODY.request_id);
  assertEquals(o, { ok: true, id });
  assertEquals(rows, [{
    id,
    created_at: NOW.toISOString(),
    name: "Maria Pappa",
    email: "maria@example.com",
    company: "Example Mills",
    letter: BODY.letter,
    results: "pipeline:done,none:not_done",
    lang: "en",
  }]);
  assertEquals(pushed, [id]);
  assertEquals(await kv.get(DAY_KEY), 1);
  assertEquals(await kv.get(ALERT_KEY), { at: NOW.toISOString(), sent: 1 });
  assertEquals(logs.some((l) => /maria|Pappa|Example|assistant/i.test(l)), false);
});

Deno.test("the same request sent twice has the same row id", async () => {
  const { d, rows } = deps({}, await opened());
  await contact(d, BODY, "a");
  await contact(d, BODY, "a");
  assertEquals(rows[0].id, rows[1].id);
  assertEquals((await rowId("another-request-id-000")) === rows[0].id, false);
});

Deno.test("bad fields are refused before anything is read or written", async () => {
  const kv = await opened();
  kv.failReads();
  const { d, rows } = deps({}, kv);
  for (
    const change of [
      { request_id: "short" },
      { request_id: undefined },
      { name: "M" },
      { name: "x".repeat(81) },
      { email: "maria" },
      { email: "a@b" },
      { email: "a@b.com, c@d.com" },
      { email: "x".repeat(120) + "@example.com" },
      { company: "x".repeat(81) },
      { company: 5 },
      { letter: "" },
      { letter: "x".repeat(PROFILE.maxLetter + 1) },
      { lang: "fr" },
      { results: "pipeline" },
      { results: [{ id: "teleport", strength: "done" }] },
      { results: [{ id: "pipeline", strength: "sure" }] },
      { results: [1, 2, 3, 4, 5].map(() => ({ strength: "not_done" })) },
    ]
  ) {
    assertEquals(reason(await contact(d, { ...BODY, ...change }, "a")), "fields", JSON.stringify(change));
  }
  assertEquals(reason(await contact(d, null, "a")), "fields");
  assertEquals(rows, []);
});

Deno.test("company is optional", async () => {
  const { d, rows } = deps({}, await opened());
  const { company: _c, ...rest } = BODY;
  assertEquals((await contact(d, rest, "a")).ok, true);
  assertEquals(rows[0].company, "");
});

Deno.test("closed, unreadable switch, not frozen, unreadable state: nothing is written or counted", async () => {
  const closed = deps();
  assertEquals(reason(await contact(closed.d, BODY, "a")), "closed");
  const kv = await opened();
  kv.failReads();
  assertEquals(reason(await contact(deps({}, kv).d, BODY, "a")), "storage");
  const notFrozen = deps({ ready: () => Promise.resolve(false) }, await opened());
  assertEquals(reason(await contact(notFrozen.d, BODY, "a")), "not_ready");
  const unread = deps({ ready: () => Promise.reject(new Error("403")) }, await opened());
  assertEquals(reason(await contact(unread.d, BODY, "a")), "not_ready");
  for (const x of [closed, notFrozen, unread]) {
    assertEquals(x.rows, []);
    assertEquals(await x.kv.get(DAY_KEY), null);
  }
});

Deno.test("the fourth request in an hour from one caller is refused; another caller is not", async () => {
  const { d, rows } = deps({}, await opened());
  for (let i = 0; i < 3; i++) assertEquals((await contact(d, BODY, "a")).ok, true);
  assertEquals(reason(await contact(d, BODY, "a")), "busy");
  assertEquals((await contact(d, BODY, "b")).ok, true);
  assertEquals(rows.length, 4);
});

Deno.test("the daily ceiling refuses and writes nothing", async () => {
  const kv = await opened();
  await kv.set(DAY_KEY, PROFILE.ceilings.requests);
  const { d, rows } = deps({}, kv);
  assertEquals(reason(await contact(d, BODY, "a")), "daily_limit");
  assertEquals(rows, []);
});

Deno.test("a failed write is a failure to the visitor and sends no alert", async () => {
  const { d, pushed, logs } = deps(
    { append: () => Promise.reject(new Error("append HTTP 200: Access denied")) },
    await opened(),
  );
  const o = await contact(d, BODY, "a");
  assertEquals(reason(o), "failed");
  assertEquals(!o.ok && o.text.includes("could not send"), true);
  assertEquals(pushed, []);
  assertEquals(logs.some((l) => l.includes("WRITE FAILED")), true);
});

Deno.test("a failed or unheard alert leaves the request sent, and is noted for the owner", async () => {
  const failed = deps({ push: () => Promise.reject(new Error("push HTTP 500")) }, await opened());
  assertEquals((await contact(failed.d, BODY, "a")).ok, true);
  assertEquals((await failed.kv.get<{ error: string }>(ALERT_KEY))?.error, "push HTTP 500");
  assertEquals(failed.logs.some((l) => l.includes("ALERT FAILED")), true);
  const none = deps({ push: () => Promise.resolve(0) }, await opened());
  assertEquals((await contact(none.d, BODY, "a")).ok, true);
  assertEquals((await none.kv.get<{ sent: number }>(ALERT_KEY))?.sent, 0);
  assertEquals(none.logs.some((l) => l.includes("reached no device")), true);
});
