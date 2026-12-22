// Wish.ts: the check on the agent's reply (Santa_Spec_0.2.0.md section 5). Pure.
//
// What leaves this module: the letter's OWN characters where the agent pointed, a strength from a
// fixed list, a result from Results.ts in its stored wording, and, on "done" and "close" only, one
// sentence the agent wrote. That sentence is checked for form: length, no digit, no link, no
// address. Form is all this can check. Whether the sentence is true is not checked here; the
// prompt, the battery and the cleared result beside it stand against that (spec section 5).
// A reply that fails any check is refused whole (WishError). It is never repaired.

import { resultOf } from "./Results.ts";

export const STRENGTHS = ["done", "close", "not_done"] as const;
export type Strength = typeof STRENGTHS[number];
export const MAX_WISHES = 4;
export const MAX_LINE = 220;
export const MIN_LINE = 12;

/**
 * What a visitor may see of a result: the fields the page shows. `answers` and `mind` are notes for
 * the agent and never leave the tab (2026-12-22: both reached the browser in every reply).
 */
export interface ShownResult {
  id: string;
  text: string;
  asOf?: string;
}

export interface Wish {
  heard: string;
  strength: Strength;
  /** Present on "done" and "close". */
  result?: ShownResult;
  /** The agent's own sentence; present on "done" and "close". */
  line?: string;
}

export class WishError extends Error {}

/** Greek letters to the Latin letters they are mistaken for, after lowercasing (lesson 41). */
const LOOKALIKE: Record<string, string> = {
  "α": "a",
  "β": "b",
  "ε": "e",
  "ζ": "z",
  "η": "h",
  "ι": "i",
  "κ": "k",
  "μ": "m",
  "ν": "n",
  "ο": "o",
  "ρ": "p",
  "τ": "t",
  "υ": "y",
  "χ": "x",
  "ς": "σ",
};

interface Folded {
  text: string;
  /** For each folded character, where its source character starts and ends in the original. */
  from: number[];
  to: number[];
}

/**
 * Folds case, accents, look-alike letters, punctuation and runs of white space, and remembers
 * where each folded character came from, so a match can be shown in the letter's own characters.
 * Punctuation counts as a space: speech to text puts in hyphens and "..." where the speaker paused,
 * and an agent quoting the words without them is still quoting the letter (2026-12-22: the owner's
 * spoken letter was refused 2 times in 4 on "δημιουργήσουνε- Μία").
 */
export function fold(s: string): Folded {
  let text = "";
  const from: number[] = [];
  const to: number[] = [];
  let i = 0;
  for (const ch of s) {
    const end = i + ch.length;
    const plain = ch.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    for (const c of plain) {
      const f = /[\s\p{P}]/u.test(c) ? " " : (LOOKALIKE[c] ?? c);
      if (f === " " && (text === "" || text.endsWith(" "))) continue;
      text += f;
      for (let k = 0; k < f.length; k++) {
        from.push(i);
        to.push(end);
      }
    }
    i = end;
  }
  return { text, from, to };
}

/** The letter's own characters where `phrase` is found, or null when it is not in the letter. */
export function locate(letter: Folded, original: string, phrase: string): string | null {
  const needle = fold(phrase).text.trim();
  if (!needle) return null;
  const at = letter.text.indexOf(needle);
  if (at < 0) return null;
  return original.slice(letter.from[at], letter.to[at + needle.length - 1]).trim();
}

function keys(o: Record<string, unknown>, allowed: readonly string[], required: readonly string[], where: string) {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new WishError(`${where}: unknown key "${k}"`);
  for (const k of required) if (!(k in o)) throw new WishError(`${where}: missing "${k}"`);
}

function row(v: unknown, where: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new WishError(`${where}: not an object`);
  return v as Record<string, unknown>;
}

/** The agent's sentence, or a WishError naming the form rule it breaks. */
export function checkLine(v: unknown, where: string): string {
  if (typeof v !== "string") throw new WishError(`${where}: line is not text`);
  const line = v.trim();
  if (line.length < MIN_LINE || line.length > MAX_LINE) {
    throw new WishError(`${where}: line is not ${MIN_LINE} to ${MAX_LINE} characters`);
  }
  if (/[\r\n\t]/.test(line)) throw new WishError(`${where}: line has a line break`);
  if (/\p{N}/u.test(line)) throw new WishError(`${where}: line has a digit`);
  if (/@|:\/\/|www\.|[<>{}\[\]`|\\]/i.test(line)) {
    throw new WishError(`${where}: line has a link, an address or markup`);
  }
  return line;
}

export function checkWishes(reply: string, letter: string): Wish[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.trim());
  } catch {
    throw new WishError("reply is not one JSON object");
  }
  const top = row(parsed, "reply");
  keys(top, ["wishes"], ["wishes"], "reply");
  if (!Array.isArray(top.wishes)) throw new WishError("wishes must be a list");
  if (top.wishes.length > MAX_WISHES) throw new WishError(`more than ${MAX_WISHES} wishes`);

  const folded = fold(letter);
  return top.wishes.map((v, i): Wish => {
    const where = `wishes[${i}]`;
    const r = row(v, where);
    keys(r, ["heard_as", "strength", "result", "line"], ["heard_as", "strength", "result"], where);
    if (typeof r.heard_as !== "string" || !r.heard_as.trim()) throw new WishError(`${where}: heard_as is not text`);
    const heard = locate(folded, letter, r.heard_as);
    if (heard === null) throw new WishError(`${where}: heard_as is not in the letter`);
    if (typeof r.strength !== "string" || !(STRENGTHS as readonly string[]).includes(r.strength)) {
      throw new WishError(`${where}: strength is not one of the list`);
    }
    const strength = r.strength as Strength;
    if (strength === "not_done") {
      // "We have not done this" carries nothing of the agent's and no result beside it.
      if (r.result !== null) throw new WishError(`${where}: not_done carries a result`);
      if (r.line !== undefined && r.line !== null && r.line !== "") {
        throw new WishError(`${where}: not_done carries a line`);
      }
      return { heard, strength };
    }
    const result = typeof r.result === "string" ? resultOf(r.result) : undefined;
    if (!result) throw new WishError(`${where}: result is not in the list`);
    const shown: ShownResult = { id: result.id, text: result.text };
    if (result.asOf) shown.asOf = result.asOf;
    return { heard, strength, result: shown, line: checkLine(r.line, where) };
  });
}
