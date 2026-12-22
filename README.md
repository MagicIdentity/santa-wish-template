# A wish for your business: voice wish page on the Magic Agent platform

A public page where a visitor speaks (or types) a wish for their business, in English or Greek.
A Magic Agent reads the wish and answers with results the company has really delivered,
and says plainly when it has not done something yet. A visitor can then ask to be contacted.

Magic built it for its Christmas 2026 card. It is shared here as a template: the page, the tab
behind it and the agent's setup are all in this repo.

## How it works

```
visitor (no sign-in)
  -> santa.html            the page: microphone, handwriting font, result cards
  -> tab v1 (agent/v1.ts)  POST /hear  : the daemon's speech to text, one phrase at a time
                           POST /wish  : asks one Magic Agent (Expert) over MCP `chat`
                           POST /contact: stores a request to be contacted, alerts the owner
  -> Magic Agent           reads the letter, answers JSON only: wishes, strength, result id, one line
  -> agent/lib/Wish.ts     checks every reply before the page sees it
```

What keeps it honest and safe:

- **The agent never writes the facts.** It may only pick result ids from `agent/lib/Results.ts`.
  The page shows the stored text for that id. The agent's own sentence is checked for length,
  digits, links and promises before it is shown (`agent/lib/Wish.ts`).
- **`heard_as` must be the visitor's own words.** A reply quoting words that are not in the
  letter is refused, so the agent cannot invent what the visitor asked.
- **A malformed reply is an error, never a made-up answer.**
- **Open to visitors with no token on purpose**, behind a switch that ships closed, per-caller
  rate floors and daily ceilings (`agent/lib/Profile.ts`). Every `/admin/` route allows only the
  daemon's owner.
- **Storage goes through `agent/lib/DaemonKv.ts`**: a failed read throws, it never becomes
  "not set".

## Files

| Path | What it is |
|---|---|
| `santa/santa.html`, `santa.js`, `santa.css` | The page (the only file with `<link rel="webdaemon">`) |
| `santa/lib/` | Phrase splitting and the handwriting pen, with tests |
| `santa/santa.yml` | The app manifest: scopes, grants (`public: [wish]`), the tab |
| `santa/agent/v1.ts` | The tab: routes, CORS, owner checks |
| `santa/agent/lib/Profile.ts` | Every number and text of one deployment: company, agent id, limits |
| `santa/agent/lib/Results.ts` | The results the agent may choose from |
| `santa/agent/lib/*.test.ts` | Tests (`deno test -A` in `santa/`) |
| `santa/fonts/` | Mynerve (SIL Open Font License, see `OFL-Mynerve.txt`) |
| `docs/Agent_Config.md` | The Magic Agent: install settings, model and the full prompt |

## Make it yours

1. **Results.** Replace `santa/agent/lib/Results.ts` with your own results. Each needs an `id`, the
   `text` the page shows, what it `answers`, and a `mind` note for the agent on what it does not
   claim. Only use results you can stand behind; dates go in `asOf`.
2. **Prompt.** Print the new result block and paste it over the old one in `docs/Agent_Config.md`
   (`Results.test.ts` fails while they differ), then change the company description at the top of
   the prompt. From `santa/`:
   `deno eval 'import { promptBlock } from "./agent/lib/Results.ts"; console.log(promptBlock())'`
3. **Profile.** In `santa/agent/lib/Profile.ts` set `company`, `website`, the limits, and leave
   `agentApp` as `""` for now.
4. **Agent.** On your daemon, create an Expert with the title, model and prompt from
   `docs/Agent_Config.md`. Set the model before its first chat. Tick no tools. Copy its MCP app id
   into `agentApp`. Until then every letter is refused as "not connected".
5. **Deploy.** Put the `santa/` folder on your daemon's drive, under `/drive/apps/<app>/`, and open
   `<app>.html` from the shell to install it. Rename `santa.html` to your app's name if you like.
6. **Open it.** Launch the page from the shell as the owner: the owner panel shows the switch,
   today's counts and the contact collection. Run setup once, then open the workshop.
7. **Check from outside** with no sign-in: the page loads, `/version` answers, a letter returns
   cards, a bad contact request is refused.

Tests: `cd santa && deno test -A && deno lint && deno check agent/v1.ts`.

Some code comments cite Magic's internal specs and lesson numbers (`DEPLOY_LESSONS`, rule `4a.1`).
Those documents are not in this repo; the comments still say why each rule is there.

## What it costs

Each letter is one speech-to-text pass per phrase plus one agent reply. The daily ceilings in
`Profile.ts` cap the worst day; set them before you open the page.
