// Results.ts: what Magic has delivered, in the wording Magic's product record holds (Santa_Spec_0.2.0.md
// section 6). This is the one list: the prompt block is generated from it (promptBlock), and
// Results.test.ts fails when the block in docs/Agent_Config.md differs.
//
// The statements are copied whole from the Product Facts Agent's answer of 2026-12-22. They are
// never reworded here: a change goes through the product record first. The ids are this page's
// own; the record each one comes from is listed in the spec, not in a file the public can fetch.

export interface Result {
  id: string;
  /** For the agent only: the kind of wish this answers. */
  answers: string;
  /**
   * For the agent only: what the statement does NOT say, so its sentence does not say it either
   * (battery of 2026-12-22: "orders are passed into the system" beside a proof of value).
   */
  mind?: string;
  /** Shown to the visitor exactly as it stands. */
  text: string;
  /** Shown under the text when the record is a dated snapshot whose text does not carry the date. */
  asOf?: string;
}

export const RESULTS: readonly Result[] = [
  {
    id: "pipeline",
    answers: "a sales pipeline or CRM that fills itself; less data entry for salespeople",
    mind: "it records deals from email for a person to confirm; it does not sell, negotiate or close",
    text:
      "At a plastics manufacturer, the system read about 1,185 emails in 30 days and formed 49 deals from them with no data entry. A person confirms each deal before it counts.",
    asOf: "25 November 2026",
  },
  {
    id: "confirmed",
    answers: "trusting what the system enters or proposes; accuracy of automatic data entry",
    mind: "the record holds no count or period behind the figure; people still confirm every deal",
    text: "At a plastics manufacturer, 98% of the deals the system proposed were confirmed by a person without a correction.",
    asOf: "12 September 2026",
  },
  {
    id: "time-back",
    answers: "time back for salespeople or managers from admin and tracking",
    mind: "up to two hours, one person's account",
    text:
      "At a plastics manufacturer, the sales director gained up to two hours back in his day by no longer having to manually track and update the sales pipeline, and put that time back into nurturing and expanding existing accounts.",
  },
  {
    id: "revived",
    answers: "finding forgotten or dormant sales opportunities; more revenue from the existing pipeline",
    mind:
      "the system surfaced them and the sales director put them back into the pipeline; it does not say any of them closed or added revenue",
    text:
      "At a plastics manufacturer, the system surfaced older, inactive sales opportunities, and the sales director reactivated enough of them back into the active pipeline in a single quarter to equal 5% of the company's closed revenue to date.",
    asOf: "September 2026",
  },
  {
    id: "to-the-cent",
    answers: "numbers management can trust; sales history and invoices from the ERP",
    mind: "twenty months of history, less than two years; it reads and checks ERP data, it does not write into the ERP",
    text:
      "At a plastics manufacturer, 20 months of sales history from the ERP, over 10,000 invoice lines, were brought in and checked to the cent against the ERP itself.",
    asOf: "6 August 2026",
  },
  {
    id: "revenue-check",
    answers: "catching mistakes in the books; reconciling revenue every month",
    mind: "a check that shows a gap to people; it does not correct the books",
    text:
      "At a plastics manufacturer, August 2026 revenue was matched to the cent against the ERP across 598 invoice lines and 31 credit notes. On its first run in June 2026 the same check showed a EUR 9,000.00 gap, traced to a credit note entered with the wrong sign that nobody had noticed.",
    asOf: "12 September 2026",
  },
  {
    id: "seventh-tool",
    answers: "each new tool or automation getting faster and cheaper to add",
    text:
      "At a plastics manufacturer, the first tool took weeks to build, because the system was learning the business. The seventh took 3 to 5 days, because it started with customers known, offers known and revenue reconciled, and only had to learn one new thing.",
  },
  {
    id: "magic-on-magic",
    answers: "proof that it works; whether Magic uses it itself",
    mind: "Magic's own company, not a customer",
    text:
      "Magic runs its own company on the same platform it deploys for customers: its outbound email, its execution board and its company knowledge. Every outbound email Magic sends is drafted by its own Magic Agents and goes out only on a person's approval.",
  },
  {
    id: "no-typing",
    answers: "staff should not have to learn or feed a new system",
    text:
      "You don't run it. You read it. Nobody types anything in: your team keeps sending the emails they already send, and Magic Agents read and reason over them.",
  },
  {
    id: "orders",
    answers: "reading incoming orders from email so nobody types them into the ERP",
    mind:
      "a proof of value: its reading was compared afterwards with what people had entered in the ERP; it wrote nothing into the ERP and is not in daily use",
    text:
      "At a food distributor, where a person types every emailed order into the ERP, a Magic Agent read real order emails in a proof of value. In Magic's evaluation of 15 November 2026, 81% of the order emails needed no person, and 95% of those were read fully right. Across all orders it got 95% of ERP order lines right and the customer right on every order.",
  },
  {
    id: "documents",
    answers: "reading PDFs, spreadsheets, photos or handwritten forms",
    mind: "the same proof of value; photos of handwriting were tested, not scored; not in daily use",
    text:
      "Orders reach a food distributor as email text, PDFs, spreadsheets and phone photos of handwritten paper forms, and a Magic Agent reads each of them. In Magic's evaluation of 15 November 2026, it read 97% of PDF orders fully right and 89% of spreadsheet orders. In tests, it read photos of handwritten forms row by row and marked unclear rows for a person instead of guessing.",
  },
  {
    id: "quotes",
    answers: "preparing offers or quotes faster; answering requests for a quote",
    mind:
      "shown working to the customer, not in daily use; it gathers the specification, it does not set a price or write the offer",
    text:
      "For an injection-mould toolmaker, Magic built an agent that answers a request for a mould quote in the same email thread, asks only what is missing (at most six numbered questions) and fills a specification card that quotes the customer's own words, so the engineers start from a complete specification. It was shown working to the toolmaker on its own kind of requests.",
    asOf: "December 2026",
  },
  {
    id: "outbound",
    answers: "sending sales emails and follow-ups to prospects",
    mind: "people write the emails; the system only sends them and stops on a reply",
    text:
      "At a plastics manufacturer, salespeople write cold emails with their own Claude, and the system sends each one from the salesperson's own mailbox on working days. When the prospect replies, the follow-ups stop.",
  },
  {
    id: "research",
    answers: "researching a prospect or a market before contacting them",
    mind: "one live round of five prospects",
    text:
      "For a cosmetics manufacturer, every fact a Magic Agent puts in a prospect brief quotes the prospect's own website, and a check re-reads each cited page. When it runs live, it does this consistently: every fact checked has been found on the page it cites, across five prospects.",
    asOf: "2 November 2026",
  },
  {
    id: "weekly-page",
    answers: "a regular report or overview for management",
    mind: "a page for people to read; it does not forecast",
    text: "Every Monday, leadership gets one page: what is at risk, what moved.",
  },
  {
    id: "agents-page",
    answers: "seeing what the AI agents are doing and whether they work",
    text:
      "At an SME manufacturer, managers have one page showing each of the company's Magic Agents and whether it is working, needs attention or is paused, and why: a run that failed, one that stopped halfway, one that has gone quiet, or errors. When a figure cannot be read, the page says so instead of showing a zero.",
    asOf: "7 September 2026",
  },
  {
    id: "board",
    answers: "a shared plan, task board or internal tool for the team, built quickly",
    text:
      "At an SME manufacturer, a shared board for the commercial plan went from specification to daily use by four people, including the owner, in two days, and the company's own Magic Agent can read and update it. A second, larger version was built and moved over in a single day, two days later.",
    asOf: "22 September 2026",
  },
  {
    id: "fast-build",
    answers: "getting a new app or automation built fast and safely",
    text:
      "At a plastics manufacturer, a new outreach app went from an empty skeleton to sending emails on a schedule in four days, through 16 numbered releases on the company's own server, each one a point it could roll back to.",
    asOf: "4 December 2026",
  },
  {
    id: "dry-run",
    answers: "matching offers to invoices; changing live data without risk",
    text:
      "Before a feature that matches a company's open offers to its invoices was allowed to change anything, it was run on the company's real data with its write switch off. That first test showed a rule that had worked on old records was wrong on live data. It was fixed, the next test proposed only correct matches, and nothing was written or closed at any point.",
    asOf: "8 September 2026",
  },
  {
    id: "approval",
    answers: "anything sent to customers automatically; replying to customers; staying in control",
    mind: "a rule Magic keeps; no cleared result says that replies are drafted, prepared or sent",
    text: "Nothing reaches a customer without someone saying yes.",
  },
  {
    id: "you-decide",
    answers: "decisions, approvals, judgment calls",
    mind: "a rule Magic keeps",
    text:
      "Judgment calls are proposed, not made. Anything that needs a decision reaches you and stops there. You decide.",
  },
  {
    id: "access",
    answers: "who can see what; privacy inside the company",
    text:
      "At an SME manufacturer, the owner tested who can see a shared board instead of taking it on trust: after removing their own membership from a test board, it vanished from their view completely. Someone who is not on a board sees nothing of it, and a board can no longer be left with nobody in charge.",
    asOf: "22 September 2026",
  },
  {
    id: "design-first",
    answers: "a plan or design before committing to build",
    mind: "a design on paper, delivered before any building",
    text:
      "For a founder-led B2B manufacturer, Magic delivered the complete design of its outbound system within one scoping engagement, before any building began.",
  },
  {
    id: "general",
    answers: "a general wish for AI or a digital assistant in the business, when nothing above is nearer",
    mind: "a statement of what Magic builds, not a result at a customer",
    text:
      "Not chatbots. Software, with judgment inside it, where a rulebook can't reach. An agent without memory is a chatbot; an agent with governed memory is infrastructure.",
  },
];

const BY_ID = new Map(RESULTS.map((r) => [r.id, r]));

export function resultOf(id: string): Result | undefined {
  return BY_ID.get(id);
}

/** The list as the prompt carries it: `id | answers | statement | keep in mind`, one line a result. */
export function promptBlock(): string {
  return RESULTS.map((r) => `${r.id} | ${r.answers} | ${r.text} |${r.mind ? ` ${r.mind}` : ""}`).join("\n");
}
