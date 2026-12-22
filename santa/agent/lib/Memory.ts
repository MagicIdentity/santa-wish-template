// Memory.ts: the three memory calls the app makes, for its one collection (Santa_Spec_0.2.0.md
// section 7). Shapes from the Dev Expert, 2026-12-22 (ai/structured append, freeze_schema, schema),
// probed on hq by the owner route /admin/setup before any visitor's row is written.
//
// A rejected write can come back as HTTP 200 with {error} (les-8), so the body decides, never the
// status alone. Nothing here turns a failure into "written" or "frozen".

export class MemoryError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface MemoryDeps {
  daemon: string;
  mint: (capability: "write_memory" | "read_memory") => Promise<string>;
  fetch?: typeof fetch;
}

export async function memoryCall(
  d: MemoryDeps,
  capability: "write_memory" | "read_memory",
  endpoint: string,
  body: unknown,
): Promise<Record<string, unknown>> {
  const r = await (d.fetch ?? fetch)(`${d.daemon}/ai/structured/${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-tabserver-token": await d.mint(capability) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const j = await r.json().catch(() => null) as { ok?: unknown; error?: unknown } | null;
  if (!r.ok || !j || j.error !== undefined || typeof j.ok !== "object" || j.ok === null) {
    throw new MemoryError(`${endpoint} HTTP ${r.status}: ${JSON.stringify(j).slice(0, 300)}`, r.status);
  }
  return j.ok as Record<string, unknown>;
}

/** The frozen schema of the contact collection: every field a string and required (les-201, les-243). */
export const CONTACT_FIELDS = ["id", "created_at", "name", "email", "company", "letter", "results", "lang"] as const;
export type ContactRow = Record<typeof CONTACT_FIELDS[number], string>;

export function contactSchema(type: string) {
  const fields = Object.fromEntries(CONTACT_FIELDS.map((f) => [f, { types: ["string"], required: true }]));
  return { types: { [type]: { fields } } };
}

/** Whether the collection is frozen, as the daemon reports it. Throws when it cannot be read. */
export async function isFrozen(d: MemoryDeps, collection: string): Promise<boolean> {
  const s = await memoryCall(d, "read_memory", "schema", { collection });
  return s.frozen === true;
}

/**
 * The row setup writes first. A collection exists only after its first write, and one that does
 * not exist cannot be frozen (probed on hq, 2026-12-22: "Structured memory not found"). The row
 * says what it is, so nobody reads it as a request.
 */
export function setupRow(at: Date): ContactRow {
  return {
    id: "setup",
    created_at: at.toISOString(),
    name: "(setup row, not a request)",
    email: "none",
    company: "",
    letter: "Written by the owner panel so that this collection exists and its schema could be frozen.",
    results: "",
    lang: "",
  };
}

/**
 * Makes the collection exist, freezes it with the contact schema, then reads the state back and
 * believes only that. Run by the owner before the switch is opened; /contact refuses until the
 * daemon reports the collection frozen, so no visitor's row can be the first write.
 */
export async function freeze(d: MemoryDeps, collection: string, type: string, at: Date): Promise<boolean> {
  await appendContact(d, collection, type, setupRow(at));
  await memoryCall(d, "write_memory", "freeze_schema", { collection, schema: contactSchema(type) });
  return await isFrozen(d, collection);
}

/** One row, with its own id, so the same request written twice is one row (upsert on id). */
export async function appendContact(d: MemoryDeps, collection: string, type: string, row: ContactRow): Promise<void> {
  await memoryCall(d, "write_memory", "append", { collection, type, object: row, options: { id: row.id } });
}
