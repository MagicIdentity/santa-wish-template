// Profile.ts: every number and text of this deployment (Santa_Spec_0.2.0.md sections 4 and 7).

export interface Limit {
  max: number;
  windowMs: number;
}

export const PROFILE = {
  company: "Magic",
  website: "https://magic-id.com",

  /**
   * The MCP app id (the <id> in /mcp/rpc/<id>) of the one Magic Agent this app may ask, on this
   * daemon. "" until the Workshop Order Agent is installed: then every letter is refused as "not
   * connected", never answered. Fixed in code because the app's token can call every app on the
   * daemon that publishes tools (Stay probe P3, 2026-12-08).
   */
  agentApp: "C9l-6FOk" as string, // Workshop Order Agent, https://magicid.app/expert/?title=Workshop+Order+Agent (tools/prefix-of.ts)

  /** Named, never the daemon's default (spec section 4; probe S0, 2026-12-22). */
  speechModel: "scribe_v3",
  languages: ["en", "el"] as readonly string[],
  audioTypes: ["audio/webm", "audio/mp4", "audio/ogg"] as readonly string[],
  /** Largest clip accepted, in bytes. Larger is refused, never cut. */
  maxClipBytes: 400_000,
  /** A clip is one phrase. A transcript longer than this is not one phrase, so it is a failure. */
  maxClipText: 400,
  /** Longest clip the provider may report, in seconds. */
  maxClipSeconds: 20,

  /** Longest letter accepted, in characters. Longer is refused, never cut. */
  maxLetter: 600,

  /** Per UTC day, across all callers. The owner sets these (spec section 12). */
  ceilings: { letters: 1000, clips: 8000, requests: 200 },

  /** The one collection the app writes: a visitor's request to be contacted. */
  contact: {
    collection: "santa_contact_requests",
    type: "contact_request",
    maxName: 80,
    maxEmail: 120,
    maxCompany: 80,
  },

  limits: {
    /** Every request to the tab. */
    requests: { max: 600, windowMs: 60_000 },
    clips: { max: 300, windowMs: 60_000 },
    clipsPerCaller: { max: 30, windowMs: 60_000 },
    letters: { max: 60, windowMs: 60_000 },
    lettersPerCaller: { max: 5, windowMs: 60_000 },
    contacts: { max: 30, windowMs: 60_000 },
    contactsPerCaller: { max: 3, windowMs: 3_600_000 },
  } satisfies Record<string, Limit>,
} as const;
