// Contact.ts: a visitor asks Magic to get in touch (Santa_Spec_0.2.0.md sections 4 and 7). The
// order of the checks is the spec's: fields, switch, rate floors, frozen collection, daily
// ceiling, the write, then the alert. Pure apart from its deps.
//
// The visitor is told "sent" only when the row was written. A failed alert does not undo that:
// it is logged and noted for the owner panel, because the row is there to be read.

import { type ContactRow } from "./Memory.ts";
import { PROFILE } from "./Profile.ts";
import { RateFloor } from "./RateFloor.ts";
import { resultOf } from "./Results.ts";
import { isStorageUnavailable, type Store, utcDay } from "./Store.ts";
import { MAX_WISHES, STRENGTHS } from "./Wish.ts";

export type ContactReason = "fields" | "closed" | "busy" | "daily_limit" | "storage" | "not_ready" | "failed";
export type ContactOutcome = { ok: true; id: string } | { ok: false; reason: ContactReason; text: string };

export interface ContactDeps {
  store: Store;
  floor: RateFloor;
  /** True only when the daemon reports the collection frozen. Throws when that cannot be read. */
  ready: () => Promise<boolean>;
  append: (row: ContactRow) => Promise<void>;
  /** Sends the alert and answers how many devices got it. */
  push: (id: string) => Promise<number>;
  now: () => Date;
  log: (line: string) => void;
}

const SORRY = `We could not send this. Please write to us through ${PROFILE.website}.`;
const TEXT: Record<Exclude<ContactReason, "fields">, string> = {
  closed: "The workshop is closed at the moment.",
  busy: "Too many requests just now. Please try again later.",
  daily_limit: SORRY,
  storage: SORRY,
  not_ready: SORRY,
  failed: SORRY,
};
const refuse = (reason: Exclude<ContactReason, "fields">): ContactOutcome => ({
  ok: false,
  reason,
  text: TEXT[reason],
});
const fields = (text: string): ContactOutcome => ({ ok: false, reason: "fields", text });

const text = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : null);

/** The row id for a request id: the same form sent twice is the same row. */
export async function rowId(requestId: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(requestId)));
  return `cr-${[...d].slice(0, 10).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export async function contact(d: ContactDeps, body: unknown, caller: string): Promise<ContactOutcome> {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const c = PROFILE.contact;

  if (typeof b.request_id !== "string" || !/^[A-Za-z0-9-]{16,64}$/.test(b.request_id)) {
    return fields("Please reload the page and try again.");
  }
  const name = text(b.name);
  if (!name || name.length < 2 || name.length > c.maxName) return fields("Please give your name.");
  const email = text(b.email);
  if (!email || email.length > c.maxEmail || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/.test(email)) {
    return fields("Please give one email address we can answer.");
  }
  const company = b.company === undefined || b.company === null ? "" : text(b.company);
  if (company === null || company.length > c.maxCompany) {
    return fields(`Please keep the company name under ${c.maxCompany} characters.`);
  }
  if (typeof b.letter !== "string" || !b.letter.trim() || b.letter.length > PROFILE.maxLetter) {
    return fields("The letter is missing. Please send your wish to the workshop first.");
  }
  if (b.lang !== "en" && b.lang !== "el" && b.lang !== "") return fields("Please reload the page and try again.");
  // What the page showed the visitor, so the reader knows what was already answered. It comes
  // from the page, so every part is checked against the lists.
  if (!Array.isArray(b.results) || b.results.length > MAX_WISHES) {
    return fields("Please reload the page and try again.");
  }
  const shown: string[] = [];
  for (const r of b.results as unknown[]) {
    const o = (typeof r === "object" && r !== null ? r : {}) as Record<string, unknown>;
    if (typeof o.strength !== "string" || !(STRENGTHS as readonly string[]).includes(o.strength)) {
      return fields("Please reload the page and try again.");
    }
    if (o.strength === "not_done") {
      shown.push("none:not_done");
      continue;
    }
    if (typeof o.id !== "string" || !resultOf(o.id)) return fields("Please reload the page and try again.");
    shown.push(`${o.id}:${o.strength}`);
  }

  let open: boolean;
  try {
    open = await d.store.open();
  } catch (e) {
    d.log(`[contact] refused: switch unreadable, ${msg(e)}`);
    return refuse("storage");
  }
  if (!open) return refuse("closed");

  const at = d.now();
  if (!d.floor.allow(`contacts:${caller}`, PROFILE.limits.contactsPerCaller, at.getTime())) return refuse("busy");
  if (!d.floor.allow("contacts", PROFILE.limits.contacts, at.getTime())) return refuse("busy");

  try {
    if (!(await d.ready())) {
      d.log("[contact] refused: the collection is not frozen (run setup in the owner panel)");
      return refuse("not_ready");
    }
  } catch (e) {
    d.log(`[contact] refused: collection state unreadable, ${msg(e)}`);
    return refuse("not_ready");
  }

  const day = utcDay(at);
  let taken: { ok: boolean; count: number };
  try {
    taken = await d.store.take(day, "requests", PROFILE.ceilings.requests);
  } catch (e) {
    d.log(`[contact] refused: ceiling ${isStorageUnavailable(e) ? "unreadable" : "failed"}, ${msg(e)}`);
    return refuse("storage");
  }
  if (!taken.ok) {
    d.log(`[contact] refused: daily ceiling ${PROFILE.ceilings.requests} reached on ${day}`);
    return refuse("daily_limit");
  }

  const id = await rowId(b.request_id);
  const row: ContactRow = {
    id,
    created_at: at.toISOString(),
    name,
    email,
    company,
    letter: b.letter,
    results: shown.join(","),
    lang: b.lang,
  };
  try {
    await d.append(row);
  } catch (e) {
    d.log(`[contact] WRITE FAILED ${day} #${taken.count} ${id}: ${msg(e)}`);
    return refuse("failed");
  }
  // No name, address or letter in the log: the id is enough to find the row.
  d.log(`[contact] ${day} #${taken.count} written ${id}`);

  try {
    const sent = await d.push(id);
    await d.store.setAlert({ at: at.toISOString(), sent });
    if (sent === 0) d.log(`[contact] ALERT reached no device for ${id}: none is enrolled`);
  } catch (e) {
    d.log(`[contact] ALERT FAILED for ${id}: ${msg(e)}`);
    try {
      await d.store.setAlert({ at: at.toISOString(), error: msg(e) });
    } catch (e2) {
      d.log(`[contact] alert note not saved: ${msg(e2)}`);
    }
  }
  return { ok: true, id };
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
