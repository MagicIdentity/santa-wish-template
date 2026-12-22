// RateFloor.ts: caps on the tokenless routes (lesson 132: "keep a rate floor on every anonymous
// route"). A sliding window per key, held in the tab's memory. Same as Stay's (from bravo).
//
// In memory on purpose: a restarted tab forgets its windows, which at worst lets one extra burst
// through. The floor bounds damage; it does not authenticate anyone (rule 4a.4). Spend is bounded
// by the daily ceiling in storage, not by this.

import type { Limit } from "./Profile.ts";

export class RateFloor {
  #hits = new Map<string, number[]>();

  /** Records the hit and says whether it is within the limit. A refused hit is not counted. */
  allow(key: string, limit: Limit, now: number): boolean {
    const since = now - limit.windowMs;
    const kept = (this.#hits.get(key) ?? []).filter((t) => t > since);
    if (kept.length >= limit.max) {
      this.#hits.set(key, kept);
      return false;
    }
    kept.push(now);
    this.#hits.set(key, kept);
    if (this.#hits.size > 50_000) this.#sweep(now);
    return true;
  }

  #sweep(now: number) {
    for (const [k, ts] of this.#hits) if (!ts.some((t) => t > now - 10 * 60_000)) this.#hits.delete(k);
  }
}

/**
 * The caller's address, for the per-caller floor. When the daemon passes none, every such caller
 * shares one key: that is stricter, never looser, so it is a safe fallback for a limit.
 */
export function callerKey(headers: Headers): string {
  const fwd = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return fwd || headers.get("x-real-ip")?.trim() || "unknown";
}
