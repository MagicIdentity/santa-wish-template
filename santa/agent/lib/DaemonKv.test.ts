// DaemonKv.test.ts: CANONICAL COPY (tools/daemon-kv), held byte-equal beside DaemonKv.ts in
// every app, so each app's own `make check` runs these on its own copy.
//
// The live wrapper against a scripted platform client. The fake platform models the three things
// that matter: a client carries a token minted at construction, the token dies after an hour, and
// `getItem` answers `{error}` for an absent key and for a dead token alike. The "hunt" tests are
// the bug hunt of 2026-12-08 on the first copy (analyst/0.34.1): each was a failing
// reproduction before the fix.

import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  DaemonKv,
  type DaemonKvDeps,
  FakeKv,
  HEALTH_MEMO_MS,
  isStorageUnavailable,
  REMINT_AFTER_MS,
  StorageUnavailable,
} from "./DaemonKv.ts";

const CANARY_KEY = "myapp/health/canary";
const kvWith = (deps: Omit<DaemonKvDeps, "canaryKey">) =>
  new DaemonKv({ canaryKey: CANARY_KEY, ...deps });

const HOUR = 60 * 60_000;

class Platform {
  data = new Map<string, unknown>();
  now = 1_800_000_000_000;
  mints = 0;
  /** when set, every call on every client fails with this text (the store itself is down). */
  down: string | null = null;
  /** when set, `getStorage()` itself rejects. */
  noClient: string | null = null;
  calls: string[] = [];

  getStorage = () => {
    if (this.noClient) return Promise.reject(new Error(this.noClient));
    this.mints++;
    const mintedAt = this.now;
    const dead = () => this.down ?? (this.now - mintedAt >= HOUR ? "token expired" : null);
    const env = <T>(op: string, ok: () => T) => {
      this.calls.push(op);
      const why = dead();
      return Promise.resolve(why ? { error: why } : ok());
    };
    return Promise.resolve({
      getItem: (k: string) =>
        env(
          `get ${k}`,
          () => this.data.has(k) ? { ok: this.data.get(k) } : { error: "no such key" },
        ),
      setItem: (k: string, v: unknown) =>
        env(`set ${k}`, () => (this.data.set(k, v), { ok: true })),
      removeItem: (k: string) => env(`del ${k}`, () => (this.data.delete(k), { ok: true })),
      getItemsLike: (like: string) =>
        env(`list ${like}`, () => ({
          ok: [...this.data].filter(([k]) => k.startsWith(like.replace(/%+$/, ""))).map(([, v]) =>
            v
          ),
        })),
    });
  };
  kv() {
    return kvWith({ getStorage: this.getStorage, now: () => this.now });
  }
}

Deno.test("THE INCIDENT: a process busy for an hour keeps its storage, because the client is renewed", async () => {
  const p = new Platform();
  p.data.set("myapp/config/settings", {
    memory_root: "myapp",
    root_set_by_admin: true,
  });
  const kv = p.kv();
  // One call every four minutes for 75 minutes: the battery's shape, and a busy console's.
  for (let minute = 0; minute <= 75; minute += 4) {
    p.now += 4 * 60_000;
    const s = await kv.get<{ root_set_by_admin: boolean }>("myapp/config/settings");
    assertEquals(s?.root_set_by_admin, true, `settings lost at minute ${minute}`);
  }
  assert(p.mints >= 2, "the client was never renewed");
  assertEquals(kv.snapshot().remints, p.mints - 1);
});

Deno.test("…and WITHOUT renewal the same hour ends in `{error}` on every call (the defect, reproduced)", async () => {
  const p = new Platform();
  p.data.set("k", 1);
  const storage = await p.getStorage(); // one client, kept: what Store.ts did until 0.34.1
  p.now += HOUR;
  assertEquals(await storage.getItem("k"), { error: "token expired" });
});

Deno.test("the client is replaced at 45 minutes, before its token can expire", async () => {
  const p = new Platform();
  const kv = p.kv();
  await kv.set("a", 1);
  p.now += REMINT_AFTER_MS - 1;
  await kv.set("a", 2);
  assertEquals(p.mints, 1);
  p.now += 1;
  await kv.set("a", 3);
  assertEquals(p.mints, 2);
});

Deno.test("an ABSENT key is null, proven by a write: the platform's text is never trusted", async () => {
  const p = new Platform();
  const kv = p.kv();
  assertEquals(await kv.get("myapp/nothing"), null);
  assert(p.data.has(CANARY_KEY), "health was proven by writing the canary");
  assertEquals(kv.snapshot().last_absent_error, "no such key");
  // one proof is not trust: the second absent read is proven too, and the two agree
  assertEquals(await kv.get("myapp/nothing-2"), null);
  // now trusted: within the memo, the next absent read costs no retry, no re-mint, no canary
  const before = p.calls.length;
  const mints = p.mints;
  assertEquals(await kv.get("myapp/nothing-else"), null);
  assertEquals(p.calls.length - before, 1);
  assertEquals(p.mints, mints, "no renewal once the shape is trusted");
});

Deno.test("a FAILED read throws 503 [storage_unavailable]: never null, never a default", async () => {
  const p = new Platform();
  p.data.set("myapp/config/settings", { root_set_by_admin: true });
  const kv = p.kv();
  p.down = "backend unreachable";
  const e = await assertRejects(() => kv.get("myapp/config/settings"), StorageUnavailable);
  assert(isStorageUnavailable(e));
  assert(e.toString().startsWith("503 [storage_unavailable] "), e.toString());
  assert(e.toString().includes("backend unreachable"));
  assertEquals(kv.snapshot().ok, false);
  // it recovers on its own: nothing is poisoned
  p.down = null;
  assertEquals(await kv.get<{ root_set_by_admin: boolean }>("myapp/config/settings"), {
    root_set_by_admin: true,
  });
});

Deno.test("an outage that begins INSIDE the healthy minute throws at once: only the PROVEN absent shape is excused", async () => {
  const p = new Platform();
  p.data.set("k", 1);
  const kv = p.kv();
  await kv.get("k"); // healthy
  assertEquals(await kv.get("gone"), null);
  assertEquals(await kv.get("gone2"), null); // the absent shape is now trusted
  p.down = "backend unreachable";
  // Still inside the minute. A different text is never read as "absent".
  await assertRejects(() => kv.get("k"), StorageUnavailable, "backend unreachable");
});

Deno.test("the absent shape ignores the key, so a platform that names the key costs no extra calls", async () => {
  const p = new Platform();
  // A platform whose "absent" text carries the key name.
  const naming = async () => {
    const st = await p.getStorage();
    return {
      ...st,
      getItem: async (k: string): Promise<unknown> => {
        const r = await st.getItem(k) as { error?: string };
        return r.error === "no such key" ? { error: `no item '${k}'` } : r;
      },
    };
  };
  const kv = kvWith({ getStorage: naming, now: () => p.now });
  assertEquals(await kv.get("myapp/a"), null);
  assertEquals(await kv.get("myapp/a2"), null); // the second proof agrees: trusted
  const before = p.calls.length;
  assertEquals(await kv.get("myapp/b"), null);
  assertEquals(p.calls.length - before, 1, "the second absent key was one read, nothing more");
});

Deno.test("a rejected getStorage() is NOT memoised: the next call tries again", async () => {
  const p = new Platform();
  p.data.set("k", 7);
  const kv = p.kv();
  p.noClient = "DaemonConfig not ready";
  await assertRejects(() => kv.get("k"), StorageUnavailable, "no storage client");
  p.noClient = null;
  assertEquals(await kv.get("k"), 7);
});

Deno.test("writes, deletes and listings throw StorageUnavailable after one retry on a new client", async () => {
  const p = new Platform();
  const kv = p.kv();
  p.down = "backend unreachable";
  await assertRejects(() => kv.set("a", 1), StorageUnavailable, "write of 'a' failed");
  await assertRejects(() => kv.del("a"), StorageUnavailable, "delete of 'a' failed");
  await assertRejects(() => kv.list("myapp/%"), StorageUnavailable, "listing");
  p.down = null;
  assertEquals(
    await kv.list("myapp/nothing/%"),
    [],
    "no match is an empty list, not an error",
  );
});

Deno.test("an expired client heals on the very next call (one retry on a fresh client)", async () => {
  const p = new Platform();
  p.data.set("k", 1);
  // A kv whose own clock never advances renews nothing by age, so only the retry can save it.
  const kv = kvWith({ getStorage: p.getStorage, now: () => 0 });
  await kv.get("k");
  p.now += HOUR; // the platform's clock: the token is now dead
  assertEquals(await kv.get("k"), 1);
  assertEquals(p.mints, 2);
});

Deno.test("health() never throws, and says when storage is down", async () => {
  const p = new Platform();
  const kv = p.kv();
  assertEquals((await kv.health()).ok, true);
  p.down = "backend unreachable";
  p.now += HEALTH_MEMO_MS;
  const h = await kv.health();
  assertEquals(h.ok, false);
  assert(h.last_error!.includes("backend unreachable"));
});

Deno.test("FakeKv fails on demand the way the live wrapper does, and records every write", async () => {
  const kv = new FakeKv();
  await kv.set("a", 1);
  kv.failReads();
  await assertRejects(() => kv.get("a"), StorageUnavailable);
  await assertRejects(() => kv.list("a%"), StorageUnavailable);
  assertEquals((await kv.health()).ok, false);
  kv.failReads(null).failWrites();
  await assertRejects(() => kv.set("a", 2), StorageUnavailable);
  await assertRejects(() => kv.del("a"), StorageUnavailable);
  assertEquals(kv.writes, ["a"], "a refused write is not a write");
  assertEquals(await kv.get("a"), 1);
});

Deno.test("FakeKv get/set/del round-trip and null for absent keys", async () => {
  const kv = new FakeKv();
  assertEquals(await kv.get("k"), null);
  await kv.set("k", { a: 1 });
  assertEquals(await kv.get("k"), { a: 1 });
  await kv.del("k");
  assertEquals(await kv.get("k"), null);
});

// ── Bug hunt 2026-12-08 on the Analyst original (F1 to F7): each was a failing reproduction ──

class FaultyPlatform {
  data = new Map<string, unknown>();
  now = 1_800_000_000_000;
  mints = 0;
  calls: string[] = [];
  getFault: (() => Promise<unknown>) | null = null;
  setBody: unknown = null;
  listBody: unknown = null;
  delFault = 0;
  getStorage = () => {
    this.mints++;
    const mintedAt = this.now;
    const dead = () => (this.now - mintedAt >= HOUR ? "token expired" : null);
    const env = <T>(op: string, ok: () => T) => {
      this.calls.push(op);
      const w = dead();
      return Promise.resolve(w ? { error: w } : ok());
    };
    return Promise.resolve({
      getItem: (k: string) => {
        this.calls.push(`get ${k}`);
        if (this.getFault) return this.getFault();
        return env(
          `g`,
          () => this.data.has(k) ? { ok: this.data.get(k) } : { error: "Item(s) not found" },
        );
      },
      setItem: (k: string, v: unknown) =>
        this.setBody !== null
          ? Promise.resolve(this.setBody)
          : env(`set ${k}`, () => (this.data.set(k, v), { ok: true })),
      removeItem: (k: string) => {
        const had = this.data.delete(k);
        if (this.delFault > 0) {
          this.delFault--;
          return Promise.reject(new TypeError("network connection lost"));
        }
        return env(`del ${k}`, () => had ? { ok: true } : { error: "Item(s) not found" });
      },
      getItemsLike: (_l: string) => Promise.resolve(this.listBody ?? { ok: [] }),
    });
  };
  kv() {
    return kvWith({ getStorage: this.getStorage, now: () => this.now });
  }
}
const proxy504 = () =>
  Promise.reject(new SyntaxError("Unexpected token '<', \"<html><h\"... is not valid JSON"));

Deno.test("hunt F1: a read that throws twice (proxy 504 HTML) rejects even though the canary would land", async () => {
  const p = new FaultyPlatform();
  p.data.set("myapp/config/settings", { root: "prod" });
  const kv = p.kv();
  p.getFault = proxy504;
  await assertRejects(() => kv.get("myapp/config/settings"));
});
Deno.test("hunt F1b: a thrown read is never remembered as the absent shape", async () => {
  const p = new FaultyPlatform();
  p.data.set("myapp/x1", 1);
  p.data.set("myapp/x2", 2);
  const kv = p.kv();
  p.getFault = proxy504;
  try {
    await kv.get("myapp/x1");
  } catch { /* */ }
  p.calls = [];
  const r = await kv.get("myapp/x2").catch((e) => `threw ${e}`);
  assertEquals(
    p.calls.length > 1 || String(r).startsWith("threw"),
    true,
    `got ${JSON.stringify(r)} after ${p.calls.length} call(s)`,
  );
});
Deno.test("hunt F2: a write answered by a body that is neither ok nor error rejects", async () => {
  const p = new FaultyPlatform();
  const kv = p.kv();
  p.setBody = { message: "Internal Server Error" };
  await assertRejects(() => kv.set("k", 1));
});
Deno.test("hunt F2b: a read answered by a non-envelope body rejects", async () => {
  const p = new FaultyPlatform();
  const kv = p.kv();
  p.getFault = () => Promise.resolve({ message: "Bad Gateway" });
  await assertRejects(() => kv.get("myapp/config/settings"));
});
Deno.test("hunt F2c: a read answered by JSON null rejects", async () => {
  const p = new FaultyPlatform();
  const kv = p.kv();
  p.getFault = () => Promise.resolve(null);
  await assertRejects(() => kv.get("myapp/config/settings"));
});
Deno.test("hunt F3: a listing whose ok is not an array (or no envelope) rejects", async () => {
  for (const body of [{ ok: null }, { ok: { rows: [1] } }, { message: "Bad Gateway" }]) {
    const p = new FaultyPlatform();
    const kv = p.kv();
    p.listBody = body;
    await assertRejects(
      () => kv.list("myapp/clf/%"),
      Error,
      undefined,
      JSON.stringify(body),
    );
  }
});
Deno.test("hunt F4: storing null removes the key, so a stored null and an absent key are one fact", async () => {
  const p = new FaultyPlatform();
  p.data.set("k", 1);
  const kv = p.kv();
  await kv.set("k", null);
  assert(!p.data.has("k"));
  assertEquals(await kv.get("k"), null);
  const f = new FakeKv();
  await f.set("k", 1);
  await f.set("k", null);
  assert(!f.store.has("k"));
});
Deno.test("hunt F5: a delete that landed but lost its answer resolves (read-back proves it)", async () => {
  const p = new FaultyPlatform();
  p.data.set("k", 1);
  const kv = p.kv();
  p.delFault = 1;
  await kv.del("k");
  assert(!p.data.has("k"));
});
Deno.test("hunt F6: the fake reads '_' in a LIKE pattern as any one character, as the daemon does", async () => {
  const f = new FakeKv();
  await f.set("myapp/clf/acme-co/1", "other company");
  const rows = await f.list("myapp/clf/acme_co/%");
  assertEquals(rows, ["other company"], "daemon LIKE returns it; FakeKv does not");
});
Deno.test("hunt F7: the fake hands out copies, so a read changed without set is not stored", async () => {
  const f = new FakeKv();
  await f.set("k", { n: 1 });
  const v = await f.get<{ n: number }>("k");
  v!.n = 2;
  assertEquals((await f.get<{ n: number }>("k"))!.n, 1);
});
Deno.test("hunt: falsy and envelope-like values round-trip", async () => {
  const p = new FaultyPlatform();
  const kv = p.kv();
  for (const v of [false, 0, "", [], { error: "x" }, { ok: 5 }, [1, 2]]) {
    await kv.set("k", v);
    assertEquals(await kv.get("k"), v);
  }
});
Deno.test("hunt: clock backwards then forward; an expired token recovers via a fresh retry", async () => {
  const p = new FaultyPlatform();
  p.data.set("k", 1);
  const kv = p.kv();
  await kv.get("k");
  p.now -= 2 * HOUR;
  await kv.get("k");
  p.now += 2 * HOUR + 59 * 60_000; // client minted, now 59m+ actual
  p.now += 2 * 60_000;
  assertEquals(await kv.get("k"), 1);
  await kv.set("k", 2);
  assertEquals(await kv.list("%"), []);
});

Deno.test("hunt nit: a clock that went back does not count as recently healthy", async () => {
  const p = new FaultyPlatform();
  const kv = p.kv();
  assertEquals(await kv.get("myapp/a"), null); // the long way: proves the absent shape
  p.now -= 10 * 60_000;
  p.calls = [];
  assertEquals(await kv.get("myapp/b"), null);
  const reads = p.calls.filter((c) => c.startsWith("get ")).length;
  assert(reads > 1, `answered "absent" after ${reads} read(s), on a health proof from the future`);
});

Deno.test("review: a passing {error} proven once is never trusted, and a trusted shape is never replaced", async () => {
  const p = new FaultyPlatform();
  p.data.set("myapp/settings", { key: "kept" });
  const kv = p.kv();
  /** the store answers "database is locked" to the next `n` reads, then recovers. */
  const lockFor = (n: number) => {
    p.getFault = () => {
      if (--n === 0) p.getFault = null;
      return Promise.resolve({ error: "database is locked" });
    };
  };

  // Twice locked, then the canary lands. Until 2026-12-16 this was believed once as "absent"
  // (the canary's limit). Now a never-written key is read too: it answers the real absent text,
  // so the lock is a failure and the caller hears so.
  lockFor(2);
  await assertRejects(() => kv.get("myapp/settings"), StorageUnavailable, "not what an absent key");
  // The recovered store answers.
  lockFor(1);
  assertEquals(await kv.get<{ key: string }>("myapp/settings"), { key: "kept" });

  // Two proofs agree on the real absent text: trusted.
  assertEquals(await kv.get("myapp/none-1"), null);
  assertEquals(await kv.get("myapp/none-2"), null);
  // A different text proven "absent" now throws: it cannot be told from a failure.
  lockFor(2);
  await assertRejects(() => kv.get("myapp/settings"), StorageUnavailable, "not what an absent key");
  assertEquals(await kv.get<{ key: string }>("myapp/settings"), { key: "kept" });
});

Deno.test("hunt 2026-12-16 (execboard F1): one key answering a steady {error} never seen before is a failure, not absent", async () => {
  const p = new FaultyPlatform();
  p.data.set("myapp/settings", { dual_auth: true });
  // Only this key fails, with a text nobody has proven, while writes still land.
  const real = p.getStorage;
  p.getStorage = async () => {
    const st = await real();
    return {
      ...st,
      getItem: (k: string) =>
        k === "myapp/settings"
          ? Promise.resolve({ error: "database disk image is malformed" })
          : st.getItem(k),
    };
  };
  const kv = p.kv();
  await assertRejects(() => kv.get("myapp/settings"), StorageUnavailable, "not what an absent key");
  // A key that really is absent is still null: proven against a key nobody wrote.
  assertEquals(await kv.get("myapp/none"), null);
  assertEquals(kv.snapshot().last_absent_error, "Item(s) not found");
});

Deno.test("probeAbsent() reads one never-written key and returns the platform's envelope verbatim", async () => {
  const p = new FaultyPlatform();
  const kv = p.kv();
  const probe = await kv.probeAbsent();
  assert(probe.key.startsWith("myapp/health/never-written-"), probe.key);
  assertEquals(probe.envelope, { error: "Item(s) not found" });
  assertEquals(probe.health.ok, true);
  p.getFault = proxy504;
  const thrown = await kv.probeAbsent();
  assert(String((thrown.envelope as { threw: string }).threw).includes("not valid JSON"));
});
