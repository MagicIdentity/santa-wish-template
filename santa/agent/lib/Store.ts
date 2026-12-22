// Store.ts: the app's wiring of the standard storage wrapper (tools/daemon-kv README, step 2),
// and every storage key the app uses. App storage is one key space per daemon (lesson 207), so
// every key starts with `santa/`. A failed read throws; nothing here turns it into a default,
// because a spend stop that reads zero on failure is a stop that fails open.

import { DaemonKv as StandardKv, type DaemonKvDeps, type Kv, type StorageLike } from "./DaemonKv.ts";
export { FakeKv, isStorageUnavailable, StorageUnavailable } from "./DaemonKv.ts";
export type { Kv } from "./DaemonKv.ts";

export const APP_KEY = "santa";
export const CANARY_KEY = `${APP_KEY}/health/canary`;
export const OPEN_KEY = `${APP_KEY}/settings/open`;
export const ALERT_KEY = `${APP_KEY}/health/alert`;

/** How the last push alert went: the owner panel shows it, so a silent alert is seen. */
export interface AlertNote {
  at: string;
  sent?: number;
  error?: string;
}

/** What a daily ceiling counts: letters sent to the agent, clips sent to speech to text, contact requests written. */
export type Counter = "letters" | "clips" | "requests";
const dayKey = (day: string, counter: Counter) => `${APP_KEY}/day/${day}/${counter}`;

export class DaemonKv extends StandardKv {
  constructor(deps: Partial<DaemonKvDeps> = {}) {
    super({
      canaryKey: CANARY_KEY,
      getStorage: () =>
        import("$webdaemon").then(async ({ Lifecycle }) => await Lifecycle.getStorage() as unknown as StorageLike),
      ...deps,
    });
  }
}

/** The UTC day a time falls on, as YYYY-MM-DD: the daily ceilings reset at midnight UTC. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export class Store {
  constructor(readonly kv: Kv) {}

  /** Never set means closed: that is the shipped state, not a guess. */
  async open(): Promise<boolean> {
    return (await this.kv.get<boolean>(OPEN_KEY)) === true;
  }
  setOpen(open: boolean): Promise<void> {
    return this.kv.set(OPEN_KEY, open);
  }

  async alert(): Promise<AlertNote | null> {
    return (await this.kv.get<AlertNote>(ALERT_KEY)) ?? null;
  }
  setAlert(note: AlertNote): Promise<void> {
    return this.kv.set(ALERT_KEY, note);
  }

  /** Counted today. An absent key is a day with none yet; a failed read throws. */
  async countOn(day: string, counter: Counter): Promise<number> {
    const n = await this.kv.get<number>(dayKey(day, counter));
    return typeof n === "number" ? n : 0;
  }

  /**
   * Counts one against the day's ceiling, before the paid call, so one that fails there still
   * counts (lesson 14). Returns false, writing nothing, when the day is full.
   *
   * Read then write, not atomic: two at the same moment can both read N and both write N+1, so
   * the count can fall short. The per-minute floors bound how far past the ceiling that can go
   * (spec section 7).
   */
  async take(day: string, counter: Counter, ceiling: number): Promise<{ ok: boolean; count: number }> {
    const count = await this.countOn(day, counter);
    if (count >= ceiling) return { ok: false, count };
    await this.kv.set(dayKey(day, counter), count + 1);
    return { ok: true, count: count + 1 };
  }
}
