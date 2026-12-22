// Hear.ts: what happens to one audio clip, in the spec's order (section 4): language, type and
// size, switch, rate floors, daily clip ceiling, speech to text. Pure apart from its deps.
//
// A refusal never carries text, and a failure is reported as a failure: nothing here turns a
// failed read, a closed switch or a failed transcription into an empty or made-up phrase. An
// empty transcript IS a result (silence), and is returned as empty.

import { PROFILE } from "./Profile.ts";
import { RateFloor } from "./RateFloor.ts";
import { isStorageUnavailable, type Store, utcDay } from "./Store.ts";

export type HearReason =
  | "language"
  | "type"
  | "size"
  | "closed"
  | "busy"
  | "daily_limit"
  | "storage"
  | "speech";

export type HearOutcome =
  | { ok: true; text: string }
  | { ok: false; reason: HearReason; text: string };

export interface Heard {
  text: string;
  seconds: number;
}

export interface HearDeps {
  store: Store;
  floor: RateFloor;
  transcribe: (bytes: Uint8Array, type: string, language: string) => Promise<Heard>;
  now: () => Date;
  log: (line: string) => void;
}

const TEXT: Record<HearReason, string> = {
  language: "Choose English or Greek.",
  type: "This browser records in a format the workshop cannot read. Please type your letter instead.",
  size: "That was too long to hear in one go. Please pause between wishes.",
  closed: "The workshop is closed at the moment.",
  busy: "The workshop is busy. Try again in a minute.",
  daily_limit: "The workshop has heard all the wishes it can take today. Please come back tomorrow.",
  storage: "The workshop could not check its limits just now, so it did not listen. Please try again shortly.",
  speech: "The workshop could not hear that. Please say it again.",
};

const refuse = (reason: HearReason): HearOutcome => ({ ok: false, reason, text: TEXT[reason] });

/**
 * CONTAINMENT (spec section 4, step 5): scribe_v3 writes a sound it hears as a tag in square
 * brackets, and the platform has no option to turn that off. Square-bracketed spans are removed.
 * The cause is the provider's; delete this when /ai/transcribe can switch the tags off.
 */
export function stripSoundTags(text: string): string {
  return text.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
}

export async function hear(
  d: HearDeps,
  clip: { language: string; type: string; bytes: Uint8Array },
  caller: string,
): Promise<HearOutcome> {
  if (!PROFILE.languages.includes(clip.language)) return refuse("language");
  if (!PROFILE.audioTypes.includes(clip.type)) return refuse("type");
  if (!clip.bytes.length || clip.bytes.length > PROFILE.maxClipBytes) return refuse("size");

  let open: boolean;
  try {
    open = await d.store.open();
  } catch (e) {
    d.log(`[hear] refused: switch unreadable, ${msg(e)}`);
    return refuse("storage");
  }
  if (!open) return refuse("closed");

  const t = d.now().getTime();
  if (!d.floor.allow(`clips:${caller}`, PROFILE.limits.clipsPerCaller, t)) return refuse("busy");
  if (!d.floor.allow("clips", PROFILE.limits.clips, t)) return refuse("busy");

  const day = utcDay(d.now());
  let taken: { ok: boolean; count: number };
  try {
    taken = await d.store.take(day, "clips", PROFILE.ceilings.clips);
  } catch (e) {
    d.log(`[hear] refused: ceiling ${isStorageUnavailable(e) ? "unreadable" : "failed"}, ${msg(e)}`);
    return refuse("storage");
  }
  if (!taken.ok) {
    d.log(`[hear] refused: daily ceiling ${PROFILE.ceilings.clips} reached on ${day}`);
    return refuse("daily_limit");
  }

  try {
    const heard = await d.transcribe(clip.bytes, clip.type, clip.language);
    if (typeof heard.text !== "string") throw new Error("no text in the answer");
    if (!Number.isFinite(heard.seconds) || heard.seconds < 0 || heard.seconds > PROFILE.maxClipSeconds) {
      throw new Error(`durationSeconds ${heard.seconds} is not a clip's length`);
    }
    const text = stripSoundTags(heard.text);
    if (text.length > PROFILE.maxClipText) throw new Error(`transcript of ${text.length} characters is not one phrase`);
    d.log(
      `[hear] ${day} #${taken.count} ${clip.language} ${clip.bytes.length} bytes ${
        heard.seconds.toFixed(1)
      } s, ${text.length} chars`,
    );
    return { ok: true, text };
  } catch (e) {
    d.log(`[hear] failed ${day} #${taken.count}: ${msg(e)}`);
    return refuse("speech");
  }
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
