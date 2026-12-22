// DaemonKv.ts: the standard storage wrapper for a Magic app's tab agent (tools/daemon-kv).
//
// CANONICAL COPY. Every app holds this file byte-equal in its own agent/lib/, with
// DaemonKv.test.ts beside it; `deno run --allow-read tools/daemon-kv/check.ts` fails on drift.
// Fix it here, run the tests here, then copy to every app in check.ts. Nothing app-specific
// belongs in this file: the app passes its platform loader and its canary key (README).
//
// Why it exists (DEPLOY_LESSONS 161; bug hunt 2026-12-08): the platform's storage calls return
// the response JSON and drop the HTTP status. `getItem` answers `{error}` for an absent key AND
// for a failed read, and one storage client carries one token that dies after an hour. An app
// that reads `{error}` as "not set" falls back to defaults on an outage and then writes those
// defaults over what was stored. The disciplines:
//  - A READ that fails THROWS `503 [storage_unavailable] ...`. "Absent" is `null`, and only
//    after the daemon's own `{error}` survives a retry on a new client AND a canary write lands
//    AND, until a text is trusted, a key nobody wrote answers the same text.
//  - A WRITE that fails THROWS. Only a body shaped `{ok: ...}` is a success.
//  - A failed DELETE is settled by reading the key back. Storing `null` deletes the key.
//  - A listing that is not an array throws; an empty listing is `[]`.
//  - The client is RENEWED at 45 minutes, and a failed mint is never kept.
//  - get/set are HTTPS round-trips, so never call them in a per-item loop.
//  - A LIKE pattern's `_` matches any one character on the daemon; FakeKv does the same.

/**
 * Storage could not be read or written. Its text starts with a status code because that is
 * how this platform turns a thrown value into an HTTP status (`AbstractHandler.handler`
 * sends `e.toString()`), so a caller gets a real 503 and a reason, never a default.
 */
export class StorageUnavailable extends Error {
  constructor(readonly detail: string) {
    super(`503 [storage_unavailable] ${detail}`);
    this.name = "StorageUnavailable";
  }
  override toString(): string {
    return this.message;
  }
}

export const isStorageUnavailable = (e: unknown): e is StorageUnavailable =>
  e instanceof StorageUnavailable;

/** What a process knows about its own storage client. Shown on the admin `/status`, never a secret. */
export interface KvHealth {
  ok: boolean;
  checked_at: string | null;
  /** age of the client in use; `null` before the first call. */
  client_age_s: number | null;
  /** how many times this process replaced its client. */
  remints: number;
  /** the platform's own text for a key that was absent, as last seen. */
  last_absent_error: string | null;
  /** the last failure, with what was being done. */
  last_error: string | null;
}

export interface Kv {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  /** SQL-LIKE listing, e.g. `myapp/run/%`. Returns the VALUES (platform contract:
   * `getItemsLike` returns a list of values, not [key,value] pairs). */
  list<T = unknown>(likePattern: string): Promise<T[]>;
  /** Prove storage answers, by a write. Never throws: an unhealthy store is `ok: false`. */
  health(): Promise<KvHealth>;
}

// ── Live implementation (only this file touches Lifecycle storage) ──────────────

export interface StorageLike {
  getItem(key: string): Promise<unknown>;
  setItem(key: string, value: unknown): Promise<unknown>;
  removeItem(key: string): Promise<unknown>;
  getItemsLike(keylike: string): Promise<unknown>;
}

/**
 * What one storage call came to. Only a body shaped `{ok: …}` is a success, and only a body shaped
 * `{error: …}` is the daemon's own refusal (`envelope: true`), the one answer that can mean "absent".
 * A thrown request, a non-JSON reply (an HTML 504 from the proxy) or any other body is a failure that
 * can never mean "absent" (bug hunt 2026-12-08, F1 and F2: these were read as absent or as success).
 */
type Outcome = { ok: true; value: unknown } | {
  ok: false;
  text: string;
  envelope: boolean;
};

const has = (r: unknown, k: string): boolean =>
  r !== null && typeof r === "object" && !Array.isArray(r) &&
  k in (r as Record<string, unknown>);

function judge(r: unknown): Outcome {
  if (has(r, "error")) {
    return {
      ok: false,
      text: String((r as { error: unknown }).error),
      envelope: true,
    };
  }
  if (has(r, "ok")) return { ok: true, value: (r as { ok: unknown }).ok };
  let shown: string;
  try {
    shown = JSON.stringify(r) ?? String(r);
  } catch {
    shown = String(r);
  }
  return {
    ok: false,
    text: `unexpected answer: ${shown.slice(0, 200)}`,
    envelope: false,
  };
}

/** Replace the client this long after it was made. The token it carries lasts an hour. */
export const REMINT_AFTER_MS = 45 * 60_000;
/** How long one proof of health excuses the next `{error}` as "absent". */
export const HEALTH_MEMO_MS = 60_000;
export interface DaemonKvDeps {
  /** a NEW platform Storage client each call: in an app, `() => Lifecycle.getStorage()`. */
  getStorage: () => Promise<StorageLike>;
  /** the key the health proof writes, under the app's own prefix (`<app>/health/canary`).
   * Holds a timestamp; nothing reads it. */
  canaryKey: string;
  now?: () => number;
}

export class DaemonKv implements Kv {
  #getStorage: () => Promise<StorageLike>;
  #now: () => number;
  #client: { storage: StorageLike; mintedAt: number } | null = null;
  #healthyAt: number | null = null;
  #remints = 0;
  #lastAbsentError: string | null = null;
  /** the shape of the platform's "absent" answer, TRUSTED once two canary proofs agreed on it. */
  #absentShape: string | null = null;
  /** a shape proven once, waiting for a second proof to agree before it is trusted. */
  #candidateShape: string | null = null;
  #lastError: string | null = null;
  /** how many never-written keys this process has named, so two in one millisecond differ. */
  #probes = 0;

  readonly canaryKey: string;

  constructor(deps: DaemonKvDeps) {
    this.#getStorage = deps.getStorage;
    this.canaryKey = deps.canaryKey;
    this.#now = deps.now ?? Date.now;
  }

  /** The client in use, replaced when old or when `fresh` is asked. A failed mint is
   * NEVER kept: the old code memoised the promise, so one rejection poisoned the process. */
  async #storage(fresh = false): Promise<StorageLike> {
    const c = this.#client;
    if (c && !fresh && this.#now() - c.mintedAt < REMINT_AFTER_MS) {
      return c.storage;
    }
    let storage: StorageLike;
    try {
      storage = await this.#getStorage();
    } catch (e) {
      throw this.#failed(`no storage client: ${String(e)}`);
    }
    if (c) this.#remints++;
    this.#client = { storage, mintedAt: this.#now() };
    return storage;
  }

  #failed(detail: string): StorageUnavailable {
    this.#lastError = `${new Date(this.#now()).toISOString()} ${detail}`.slice(
      0,
      500,
    );
    this.#healthyAt = null;
    return new StorageUnavailable(detail);
  }

  /** One call on the current client (or a NEW one), judged. A success marks storage healthy. */
  async #once(
    op: (s: StorageLike) => Promise<unknown>,
    fresh: boolean,
  ): Promise<Outcome> {
    const storage = await this.#storage(fresh);
    let o: Outcome;
    try {
      o = judge(await op(storage));
    } catch (e) {
      // An invalid key or value throws before any request: that is the caller's bug.
      if (/^DaemonStorage: Invalid/.test(String(e))) throw e;
      o = { ok: false, text: `request failed: ${String(e)}`, envelope: false };
    }
    if (o.ok) this.#healthyAt = this.#now();
    return o;
  }

  /** One call, and on a failure one more on a NEW client. Returns the last outcome. */
  async #twice(op: (s: StorageLike) => Promise<unknown>): Promise<Outcome> {
    const first = await this.#once(op, false);
    return first.ok ? first : await this.#once(op, true);
  }

  #recentlyHealthy(): boolean {
    if (this.#healthyAt === null) return false;
    const age = this.#now() - this.#healthyAt;
    return age >= 0 && age < HEALTH_MEMO_MS; // a clock that went back proves nothing
  }

  /** An error text with the key taken out, so "no item a" and "no item b" compare equal. */
  #shape(err: string, key: string): string {
    return err.split(key).join("<key>");
  }

  /**
   * `{error}` on a read means "absent" OR "broken", and the platform's texts for the two are
   * not documented. So no text is trusted until storage has PROVEN it: after an `{error}`
   * the read is repeated on a new client, and if it still answers `{error}` a canary is written.
   * The canary landing proves token and store are fine, so the key was simply not there, and
   * THAT error's shape is remembered as what "absent" looks like. The canary failing is an
   * outage, and the caller hears so.
   *
   * Only the daemon's own `{error}` envelope can ever mean absent. A request that threw or a
   * body of any other shape is a failure on every path: it never reaches the canary and is
   * never remembered as the absent shape (a canary proves the store can be WRITTEN, not that a
   * read which could not be parsed was empty).
   *
   * A canary can also land between two failures that pass (a store that answered "database is
   * locked" twice, then recovered). So one proof never makes a text trusted: a shape is trusted
   * only when two separate proofs agree on it. Once a shape is trusted, a proof with ANOTHER
   * text throws (the read cannot be told from a failure) and drops the trust, so a wrongly
   * trusted shape costs one honest throw, never a minute of "absent" (review 2026-12-08).
   *
   * The shortcut: while storage was healthy within the last minute, an `{error}` of the
   * TRUSTED absent shape is "absent" at once, with no second call and no write. Any other
   * text always goes the long way, so an expired token or a dead store is never read as an
   * absent key, inside the minute or out of it.
   *
   * A key that holds `null` reads as `null`, the same as an absent key: `set` never stores one.
   */
  async get<T = unknown>(key: string): Promise<T | null> {
    const first = await this.#once((s) => s.getItem(key), false);
    if (first.ok) return (first.value ?? null) as T | null;
    if (
      first.envelope && this.#recentlyHealthy() &&
      this.#shape(first.text, key) === this.#absentShape
    ) return null;

    const second = await this.#once((s) => s.getItem(key), true);
    if (second.ok) return (second.value ?? null) as T | null;
    if (!second.envelope) {
      throw this.#failed(`read of '${key}' failed: ${second.text}`);
    }

    const w = await this.#once(
      (s) => s.setItem(this.canaryKey, this.#stamp()),
      false,
    );
    if (!w.ok) {
      throw this.#failed(
        `read of '${key}' failed (${second.text}) and the health write failed (${w.text})`,
      );
    }
    const shape = this.#shape(second.text, key);
    if (this.#absentShape === null) {
      // Nothing is trusted yet, so this text is compared with what a key that CANNOT exist
      // answers right now. A key with its own steady failure (a text nobody has proven) is a
      // failure, not absent (bug hunt 2026-12-16, execboard F1). One read, only until trust.
      const probe = this.#neverWrittenKey();
      const n = await this.#once((s) => s.getItem(probe), false);
      if (n.ok || !n.envelope) {
        throw this.#failed(
          `read of '${key}' answered '${second.text}', and the never-written key '${probe}' ` +
            `answered ${n.ok ? "a value" : `'${n.text}'`}, so absent cannot be proven`,
        );
      }
      if (this.#shape(n.text, probe) !== shape) {
        throw this.#failed(
          `read of '${key}' answered '${second.text}', which is not what an absent key answers ` +
            `('${n.text}')`,
        );
      }
    }
    if (this.#absentShape !== null && shape !== this.#absentShape) {
      this.#absentShape = null;
      this.#candidateShape = shape;
      throw this.#failed(
        `read of '${key}' answered '${second.text}', which is not what an absent key answers ` +
          `('${this.#lastAbsentError}')`,
      );
    }
    if (this.#absentShape === null) {
      if (this.#candidateShape === shape) this.#absentShape = shape;
      else this.#candidateShape = shape;
    }
    this.#lastAbsentError = second.text;
    return null;
  }

  #stamp(): string {
    return new Date(this.#now()).toISOString();
  }

  /** Storing `null` (or `undefined`) removes the key, so "holds null" and "absent" are one fact. */
  async set(key: string, value: unknown): Promise<void> {
    if (value === null || value === undefined) return await this.del(key);
    const o = await this.#twice((s) => s.setItem(key, value));
    if (!o.ok) throw this.#failed(`write of '${key}' failed: ${o.text}`);
  }

  /**
   * A delete whose answer is not `{ok}` is checked by reading the key back: if it is absent (by
   * the same proof `get` uses), the delete is done. That covers a first delete that landed but
   * lost its answer before the retry, and an `{error}` for a key that was already gone, whatever
   * the platform answers for that.
   */
  async del(key: string): Promise<void> {
    const o = await this.#twice((s) => s.removeItem(key));
    if (o.ok) return;
    let gone: boolean;
    try {
      gone = (await this.get(key)) === null;
    } catch (e) {
      if (!isStorageUnavailable(e)) throw e;
      throw this.#failed(
        `delete of '${key}' failed: ${o.text}; the read-back failed too (${e.detail})`,
      );
    }
    if (!gone) throw this.#failed(`delete of '${key}' failed: ${o.text}`);
  }

  /** A listing that matches nothing is `{ok: []}`, so anything but an array is a failure. */
  async list<T = unknown>(likePattern: string): Promise<T[]> {
    const o = await this.#twice((s) => s.getItemsLike(likePattern));
    if (!o.ok) throw this.#failed(`listing '${likePattern}' failed: ${o.text}`);
    if (!Array.isArray(o.value)) {
      throw this.#failed(
        `listing '${likePattern}' failed: not a list (${typeof o.value})`,
      );
    }
    return o.value as T[];
  }

  async health(): Promise<KvHealth> {
    let ok = this.#recentlyHealthy();
    if (!ok) {
      try {
        await this.set(this.canaryKey, this.#stamp());
        ok = true;
      } catch (e) {
        if (!isStorageUnavailable(e)) {
          this.#lastError = `${this.#stamp()} health write threw: ${String(e)}`
            .slice(0, 500);
        }
      }
    }
    return this.snapshot(ok);
  }

  /** A key under the app's own prefix that nobody ever wrote: the canary's folder, a fresh name. */
  #neverWrittenKey(): string {
    this.#probes++;
    return this.canaryKey.replace(
      /[^/]*$/,
      `never-written-${this.#now().toString(36)}-${this.#probes}`,
    );
  }

  /**
   * ONE raw read of a key nobody ever wrote, returned as the platform sent it, with no retry
   * and no canary: the envelope is the point. Shown on an admin route, it writes down the text
   * the platform uses for "absent", which is undocumented. Never throws.
   */
  async probeAbsent(): Promise<{ key: string; envelope: unknown; health: KvHealth }> {
    const key = this.#neverWrittenKey();
    let envelope: unknown;
    try {
      envelope = await (await this.#storage()).getItem(key);
    } catch (e) {
      envelope = { threw: String(e) };
    }
    return { key, envelope, health: await this.health() };
  }

  /** The diagnostics without touching storage. */
  snapshot(ok = this.#recentlyHealthy()): KvHealth {
    return {
      ok,
      checked_at: this.#healthyAt === null ? null : new Date(this.#healthyAt).toISOString(),
      client_age_s: this.#client ? Math.round((this.#now() - this.#client.mintedAt) / 1000) : null,
      remints: this.#remints,
      last_absent_error: this.#lastAbsentError,
      last_error: this.#lastError,
    };
  }
}

// ── Fake for tests ───────────────────────────────────────────────────────────────

/**
 * SQL LIKE as the daemon's listing reads a pattern: `%` is any run, `_` is ANY ONE character.
 * `slugKey` turns every unsafe character into `_`, so a listing under a sanitised segment can
 * also match its neighbours (`acme_co/%` matches `acme-co/…`); the fake shows that, as the
 * daemon would, instead of matching the prefix literally (bug hunt 2026-12-08, F6).
 */
export function likeToRegExp(likePattern: string): RegExp {
  const body = [...likePattern].map((c) =>
    c === "%" ? ".*" : c === "_" ? "." : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  ).join("");
  return new RegExp(`^${body}$`, "s");
}

export class FakeKv implements Kv {
  store = new Map<string, unknown>();
  /** every key written or deleted, in order: what a test reads to prove NOTHING was. */
  writes: string[] = [];
  #readFault: string | null = null;
  #writeFault: string | null = null;

  /** Reads and listings throw `StorageUnavailable`, as the live wrapper does in an outage. */
  failReads(text: string | null = "storage is down (fake)"): this {
    this.#readFault = text;
    return this;
  }
  failWrites(text: string | null = "storage is down (fake)"): this {
    this.#writeFault = text;
    return this;
  }
  get<T = unknown>(key: string): Promise<T | null> {
    if (this.#readFault) {
      return Promise.reject(
        new StorageUnavailable(`read of '${key}' failed: ${this.#readFault}`),
      );
    }
    // A copy, as the daemon gives: changing what `get` returned never changes what is stored.
    return Promise.resolve(
      (this.store.has(key) ? structuredClone(this.store.get(key)) : null) as
        | T
        | null,
    );
  }
  set(key: string, value: unknown): Promise<void> {
    if (this.#writeFault) {
      return Promise.reject(
        new StorageUnavailable(`write of '${key}' failed: ${this.#writeFault}`),
      );
    }
    this.writes.push(key);
    if (value === null || value === undefined) this.store.delete(key); // as DaemonKv.set
    else this.store.set(key, structuredClone(value));
    return Promise.resolve();
  }
  del(key: string): Promise<void> {
    if (this.#writeFault) {
      return Promise.reject(
        new StorageUnavailable(
          `delete of '${key}' failed: ${this.#writeFault}`,
        ),
      );
    }
    this.writes.push(key);
    this.store.delete(key);
    return Promise.resolve();
  }
  list<T = unknown>(likePattern: string): Promise<T[]> {
    if (this.#readFault) {
      return Promise.reject(
        new StorageUnavailable(
          `listing '${likePattern}' failed: ${this.#readFault}`,
        ),
      );
    }
    const re = likeToRegExp(likePattern);
    const out: T[] = [];
    for (const [k, v] of this.store) {
      if (re.test(k)) out.push(structuredClone(v) as T);
    }
    return Promise.resolve(out);
  }
  health(): Promise<KvHealth> {
    const ok = !this.#readFault && !this.#writeFault;
    return Promise.resolve({
      ok,
      checked_at: ok ? new Date(0).toISOString() : null,
      client_age_s: 0,
      remints: 0,
      last_absent_error: null,
      last_error: this.#readFault ?? this.#writeFault,
    });
  }
}
