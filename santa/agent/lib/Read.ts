// Read.ts: what happens to one letter, in the spec's order (Santa_Spec_0.2.0.md section 4): length
// cap, switch, rate floors, daily letter ceiling, relay to the Workshop Order Agent, check of its
// reply (Wish.ts).
// Pure apart from its deps, so every refusal is tested.
//
// A refusal never carries a wish, and a failure is reported as a failure.

import { checkWishes, type Wish, WishError } from "./Wish.ts";
import { PROFILE } from "./Profile.ts";
import { RateFloor } from "./RateFloor.ts";
import { isStorageUnavailable, type Store, utcDay } from "./Store.ts";

export type ReadReason =
  | "empty"
  | "too_long"
  | "closed"
  | "busy"
  | "daily_limit"
  | "storage"
  | "not_connected"
  | "agent"
  | "unreadable";

export type ReadOutcome =
  | { ok: true; wishes: Wish[]; ms: number }
  | { ok: false; reason: ReadReason; text: string };

export interface ReadDeps {
  store: Store;
  floor: RateFloor;
  /** PROFILE.agentApp in the tab; "" means no agent is installed yet. */
  agentApp: string;
  relay: (letter: string) => Promise<string>;
  now: () => Date;
  log: (line: string) => void;
}

const TEXT: Record<ReadReason, string> = {
  empty: "The letter is empty. Say or write what you wish for your business.",
  too_long: `The letter is longer than ${PROFILE.maxLetter} characters. Please shorten it.`,
  closed: "The workshop is closed at the moment.",
  busy: "The workshop is busy. Try again in a minute.",
  daily_limit: "The workshop has read all the letters it can take today. Please come back tomorrow.",
  storage: "The workshop could not check its limits just now, so it did not read the letter. Please try again shortly.",
  not_connected: "The workshop is not open yet.",
  agent: "The workshop could not read the letter just now. Please try again.",
  unreadable: "The workshop could not read that. Please try again.",
};

const refuse = (reason: ReadReason): ReadOutcome => ({ ok: false, reason, text: TEXT[reason] });

export async function read(d: ReadDeps, body: unknown, caller: string): Promise<ReadOutcome> {
  const letter = (body as { letter?: unknown } | null)?.letter;
  if (typeof letter !== "string" || !letter.trim()) return refuse("empty");
  if (letter.length > PROFILE.maxLetter) return refuse("too_long");

  let open: boolean;
  try {
    open = await d.store.open();
  } catch (e) {
    d.log(`[wish] refused: switch unreadable, ${msg(e)}`);
    return refuse("storage");
  }
  if (!open) return refuse("closed");

  const started = d.now().getTime();
  if (!d.floor.allow(`letters:${caller}`, PROFILE.limits.lettersPerCaller, started)) return refuse("busy");
  if (!d.floor.allow("letters", PROFILE.limits.letters, started)) return refuse("busy");

  if (!d.agentApp) return refuse("not_connected");

  const day = utcDay(d.now());
  let taken: { ok: boolean; count: number };
  try {
    taken = await d.store.take(day, "letters", PROFILE.ceilings.letters);
  } catch (e) {
    d.log(`[wish] refused: ceiling ${isStorageUnavailable(e) ? "unreadable" : "failed"}, ${msg(e)}`);
    return refuse("storage");
  }
  if (!taken.ok) {
    d.log(`[wish] refused: daily ceiling ${PROFILE.ceilings.letters} reached on ${day}`);
    return refuse("daily_limit");
  }

  let reply: string;
  try {
    reply = await d.relay(letter);
  } catch (e) {
    d.log(`[wish] relay failed ${day} #${taken.count}: ${msg(e)}`);
    return refuse("agent");
  }
  try {
    const wishes = checkWishes(reply, letter);
    const ms = d.now().getTime() - started;
    const by = (s: string) => wishes.filter((w) => w.strength === s).length;
    d.log(
      `[wish] ${day} #${taken.count} letter ${letter.length} chars, ${by("done")} done, ${by("close")} close, ` +
        `${by("not_done")} not done, ${ms} ms`,
    );
    return { ok: true, wishes, ms };
  } catch (e) {
    if (!(e instanceof WishError)) throw e;
    // The reason only: the reply may hold the letter's words, which are never logged.
    d.log(`[wish] reply refused ${day} #${taken.count}: ${msg(e)} (reply ${reply.length} chars)`);
    return refuse("unreadable");
  }
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
