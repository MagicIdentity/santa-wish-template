// santa.js: the letter page (Santa_Spec_0.2.0.md section 2). A visitor has no token: every call
// goes to the app's own tab with none. Launched from the shell by the owner, the page also shows
// the workshop switch.
import { canListen, listen } from "./lib/phrases.js";
import { Pen } from "./lib/pen.js";

const MAX_LETTER = 600;
const MAX_LISTEN_MS = 60_000;
const MAX_QUIET_MS = 8_000;
const GREETING = { en: "Dear Santa,", el: "Αγαπητέ Άγιε Βασίλη," };
const LABEL = {
  done: "We have done this",
  close: "We have done something close",
  not_done: "We have not done this yet",
};
const CLOSE_NOTE = "This is not the same as what you asked. It is the nearest thing we have delivered.";
const NOT_DONE_NOTE = "We have not built this. If it matters to you, ask us and we will work it out with you.";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

/** The tab's address. An app's id is a digest of its page address (the same rule as the platform's). */
async function tabBase() {
  const page = location.origin + location.pathname;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(page)));
  const b64 = btoa(String.fromCodePoint(...digest)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${location.origin}/tab/${b64.substring(0, 8)}/v1`;
}
// On a developer's own machine only, ?tab= points the page at a stand-in server.
const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
const BASE = (LOCAL && new URLSearchParams(location.search).get("tab")) || await tabBase();

const letter = $("letter");
const pen = new Pen(letter, sized);
let session = null; // { stop, lang, started, seq, next, results }
let inFlight = 0;

function say(text, bad = false) {
  $("status").textContent = text;
  $("status").className = bad ? "status bad" : "status";
}

function sized() {
  letter.style.height = "auto";
  letter.style.height = `${letter.scrollHeight}px`;
  $("count").textContent = String(letter.value.length);
  $("send").hidden = !letter.value.trim() || Boolean(session);
  $("pen").hidden = !(inFlight > 0 || pen.busy);
}

async function post(path, init) {
  let r;
  try {
    r = await fetch(`${BASE}${path}`, { method: "POST", ...init });
  } catch {
    return { error: "The workshop did not answer. Check your connection and try again.", reason: "network" };
  }
  const j = await r.json().catch(() => null);
  if (!j || (!j.ok && !j.error)) return { error: "The workshop did not answer. Please try again.", reason: "network" };
  return j;
}

// ── Listening ──────────────────────────────────────────────────────────────
function showListening(lang) {
  for (const l of ["en", "el"]) {
    const b = $(`speak-${l}`);
    b.textContent = lang === l ? "Stop" : l === "en" ? "Speak in English" : "Μιλήστε ελληνικά";
    b.classList.toggle("on", lang === l);
    b.disabled = Boolean(lang) && lang !== l;
  }
  $("clear").disabled = false;
  document.querySelector(".meter").classList.toggle("on", Boolean(lang));
  letter.readOnly = Boolean(lang);
  sized();
}

function stopListening(message) {
  const s = session;
  if (!s) return;
  session = null;
  clearTimeout(s.limit);
  s.stop();
  showListening(null);
  if (message !== undefined) say(message.text, message.bad);
  else say(inFlight ? "Writing down your last words…" : "");
}

/** Writes the phrases that have come back, in the order they were spoken. */
function flush(s) {
  while (s.results.has(s.next)) {
    const text = s.results.get(s.next);
    s.results.delete(s.next++);
    if (!text) continue;
    const have = letter.value.length + pen.pending;
    const gap = have && !/\s$/.test(letter.value) ? " " : "";
    if (have + gap.length + text.length > MAX_LETTER) {
      stopListening({ text: "The letter is full. Send it to the workshop, or clear it and start again." });
      s.full = true;
      return;
    }
    pen.write(gap + text);
  }
}

async function sendClip(s, blob, type) {
  const n = s.seq++;
  inFlight++;
  sized();
  const j = await post(`/hear?lang=${s.lang}`, { headers: { "content-type": type }, body: blob });
  inFlight--;
  if (s.cleared) return sized();
  if (j.ok) {
    s.results.set(n, j.ok.text);
  } else {
    s.results.set(n, "");
    // "speech" is one phrase that could not be heard; anything else ends the listening.
    if (j.reason === "speech") say(j.error, true);
    else stopListening({ text: j.error, bad: true });
  }
  if (!s.full) flush(s);
  if (!session && !inFlight && !$("status").classList.contains("bad")) say("");
  sized();
}

async function startListening(lang) {
  if (!canListen()) {
    say("This browser cannot record. You can type your wish on the letter instead.", true);
    return letter.focus();
  }
  $("greeting").textContent = GREETING[lang];
  $("greeting").lang = lang;
  letter.lang = lang;
  say("Asking for the microphone…");
  const s = { lang, seq: 0, next: 0, results: new Map(), full: false, cleared: false };
  try {
    const l = await listen({
      onClip: (blob, type) => sendClip(s, blob, type),
      onLevel: (v) => ($("level").style.width = `${Math.min(100, v * 600)}%`),
      onQuiet: (ms) => ms >= MAX_QUIET_MS && session === s && stopListening(),
    });
    s.stop = l.stop;
  } catch {
    say("Your browser did not give us the microphone. You can type your wish on the letter instead.", true);
    return letter.focus();
  }
  s.limit = setTimeout(() => session === s && stopListening(), MAX_LISTEN_MS);
  session = s;
  spoke = lang;
  hideAnswer();
  showListening(lang);
  say("Listening. Say what you wish for your business.");
}

for (const lang of ["en", "el"]) {
  $(`speak-${lang}`).onclick = () => (session ? stopListening() : startListening(lang));
}

$("clear").onclick = () => {
  if (session) session.cleared = true;
  stopListening({ text: "" });
  pen.clear();
  letter.value = "";
  spoke = "";
  hideAnswer();
  sized();
};
letter.oninput = () => {
  hideAnswer();
  sized();
};

// ── The answer ─────────────────────────────────────────────────────────────
let answer = null; // { letter, wishes, requestId }
let spoke = ""; // the language last spoken in, "" when the letter was only typed

function hideAnswer() {
  answer = null;
  $("answer").hidden = true;
}

function renderAnswer() {
  const list = $("wishes");
  list.replaceChildren();
  $("no-wish").hidden = answer.wishes.length > 0;
  for (const w of answer.wishes) {
    const li = el("li", `wish ${w.strength}`);
    li.append(el("span", "heard", `“${w.heard}”`), el("span", "label", LABEL[w.strength]));
    if (w.strength === "not_done") {
      li.append(el("p", "fixed", NOT_DONE_NOTE));
    } else {
      // The agent's sentence, then Magic's own record in its stored wording.
      li.append(el("p", "line", w.line));
      const q = el("blockquote", "", w.result.text);
      if (w.result.asOf) q.append(el("span", "asof", ` As of ${w.result.asOf}.`));
      li.append(q);
      if (w.strength === "close") li.append(el("p", "fixed", CLOSE_NOTE));
    }
    list.append(li);
  }
  $("ask").hidden = false;
  $("ask-open").hidden = false;
  $("ask-form").hidden = true;
  $("ask-done").hidden = true;
  $("ask-status").textContent = "";
}

$("send").onclick = async () => {
  const text = letter.value;
  if (!text.trim()) return;
  $("send").disabled = true;
  hideAnswer();
  say("The workshop is reading your letter…");
  const j = await post("/wish", {
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ letter: text }),
  });
  $("send").disabled = false;
  if (!j.ok) return say(j.error, true);
  // One id per answer: the same request sent twice is one row at Magic.
  answer = { letter: text, wishes: j.ok.wishes, requestId: crypto.randomUUID() };
  say(`Read in ${(j.ok.ms / 1000).toFixed(1)} seconds.`);
  renderAnswer();
  $("answer").hidden = false;
  $("answer").scrollIntoView({ behavior: "smooth", block: "start" });
};

$("ask-open").onclick = () => {
  $("ask-open").hidden = true;
  $("ask-form").hidden = false;
  $("ask-name").focus();
};

$("ask-form").onsubmit = async (e) => {
  e.preventDefault();
  if (!answer) return;
  const status = (text, bad = false) => {
    $("ask-status").textContent = text;
    $("ask-status").className = bad ? "ask-status bad" : "ask-status";
  };
  const name = $("ask-name").value.trim();
  const email = $("ask-email").value.trim();
  if (name.length < 2) {
    status("Please give your name.", true);
    return $("ask-name").focus();
  }
  if (!$("ask-email").checkValidity() || !email) {
    status("Please give one email address we can answer.", true);
    return $("ask-email").focus();
  }
  $("ask-send").disabled = true;
  status("Sending…");
  const j = await post("/contact", {
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      request_id: answer.requestId,
      name,
      email,
      company: $("ask-company").value.trim(),
      letter: answer.letter,
      lang: spoke,
      results: answer.wishes.map((w) => ({ id: w.result?.id, strength: w.strength })),
    }),
  });
  $("ask-send").disabled = false;
  // "Thank you" only on the tab's own word that the request was written.
  if (!j.ok?.sent) return status(j.error ?? "We could not send this. Please try again.", true);
  status("");
  $("ask").hidden = true;
  $("ask-done").hidden = false;
};
$("again").onclick = () => $("clear").onclick();

sized();

// ── Owner view: only when launched from the shell, which puts a token in the address ────────
if (location.hash.includes("party=")) {
  try {
    const { BrowserApp } = await import("https://webdaemon.online/latest/static/lib/dist/index.js");
    const app = await BrowserApp.getInstance("A wish for your business");
    const base = await app.getAgentEndpoint({ tab: "v1" });
    const admin = async (path, body) => {
      const init = { headers: { "x-tabserver-token": app.getTokenBase64() } };
      if (body !== undefined) {
        init.method = "POST";
        init.headers["content-type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      const r = await fetch(`${base}${path}`, init);
      const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
      if (j.error) throw new Error(j.error);
      return j.ok;
    };
    const load = async () => {
      const s = await admin("/admin/status");
      const c = s.contact.error ? `could not be read (${s.contact.error})` : s.contact.frozen ? "ready" : "NOT set up";
      const a = !s.alert
        ? "none yet"
        : s.alert.error
        ? `FAILED at ${s.alert.at}: ${s.alert.error}`
        : `${s.alert.sent} device(s) at ${s.alert.at}`;
      $("owner-status").textContent = `${s.open ? "Open" : "Closed (every visitor is refused)"}. Today (UTC): ` +
        `${s.today.letters} of ${s.ceilings.letters} letters, ${s.today.clips} of ${s.ceilings.clips} clips, ` +
        `${s.today.requests} of ${s.ceilings.requests} contact requests. Agent ${
          s.connected ? "connected" : "not connected"
        }. ` +
        `Request collection ${c}. Last alert: ${a}. Speech model ${s.speechModel}. Version ${s.version}.`;
      $("owner-setup").hidden = s.contact.frozen === true;
      $("owner-setup").onclick = async () => {
        $("owner-setup").disabled = true;
        try {
          await admin("/admin/setup", {});
          await load();
        } catch (e) {
          $("owner-status").textContent = e.message;
        } finally {
          $("owner-setup").disabled = false;
        }
      };
      $("owner-toggle").textContent = s.open ? "Close the workshop" : "Open the workshop";
      $("owner-toggle").hidden = false;
      $("owner-toggle").onclick = async () => {
        $("owner-toggle").disabled = true;
        try {
          await admin("/admin/open", { open: !s.open });
          await load();
        } catch (e) {
          $("owner-status").textContent = e.message;
        } finally {
          $("owner-toggle").disabled = false;
        }
      };
    };
    $("owner").hidden = false;
    await load();
  } catch (e) {
    $("owner").hidden = false;
    $("owner-status").textContent = e.message;
  }
}
