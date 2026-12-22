// phrases.js: cuts speech into phrases (Santa_Spec_0.1.0.md section 4, "Cutting phrases").
//
// One microphone stream. A recorder runs all the time, so the first sound of a phrase is never
// lost; `Cutter` decides when the running clip ends and whether it held speech. A clip with speech
// is a whole file the speech model can read; a clip of silence is dropped and never sent, which
// keeps room noise away from a model that may invent words for it and from the paid meter.

export const CUT = {
  /** Level (0 to 1, RMS) above which a frame counts as voice. Tuned in the battery. */
  threshold: 0.02,
  /** Voice needed before a clip counts as speech, in ms. */
  minVoiceMs: 150,
  /** Silence after speech that ends a phrase, in ms. */
  pauseMs: 700,
  /** A phrase is cut here even with no pause, in ms. */
  maxMs: 12_000,
  /** A clip with no speech is dropped and restarted after this long, in ms. */
  idleMs: 3_000,
};

/** The cutting rule, pure: feed it a level and a time, it answers "none", "send" or "drop". */
export class Cutter {
  constructor(cfg = CUT, now = 0) {
    this.cfg = cfg;
    this.reset(now);
  }
  reset(now) {
    this.start = now;
    this.last = now;
    this.voiceMs = 0;
    this.lastVoice = null;
  }
  get spoke() {
    return this.voiceMs >= this.cfg.minVoiceMs;
  }
  feed(level, now) {
    const dt = Math.max(0, now - this.last);
    this.last = now;
    if (level >= this.cfg.threshold) {
      this.voiceMs += dt;
      this.lastVoice = now;
    }
    const age = now - this.start;
    const quiet = this.lastVoice === null ? age : now - this.lastVoice;
    if (this.spoke && (quiet >= this.cfg.pauseMs || age >= this.cfg.maxMs)) return "send";
    if (!this.spoke && age >= this.cfg.idleMs && quiet >= this.cfg.pauseMs) return "drop";
    return "none";
  }
}

const TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"];

export function canListen() {
  return Boolean(
    navigator.mediaDevices?.getUserMedia && globalThis.MediaRecorder &&
      (globalThis.AudioContext || globalThis.webkitAudioContext),
  );
}

/**
 * Listens until stop() is called. onClip(blob, type) gets each phrase in order; onLevel(0..1) and
 * onVoice(ms since the last voice) drive the meter and the page's own silence stop.
 * Throws when the microphone is refused.
 */
export async function listen({ onClip, onLevel, onQuiet }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
  const ctx = new Ctx();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  const mime = TYPES.find((t) => MediaRecorder.isTypeSupported?.(t));

  let stopped = false;
  let recorder = null;
  let lastVoice = performance.now();
  const cutter = new Cutter(CUT, performance.now());

  function begin() {
    const chunks = [];
    const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    r.keep = false;
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    r.onstop = () => {
      if (!r.keep) return;
      // The type comes from the recorder, never from a default (lesson 269).
      const type = (r.mimeType || chunks[0]?.type || "").split(";")[0].trim().toLowerCase();
      onClip(new Blob(chunks, { type }), type);
    };
    r.start();
    recorder = r;
  }
  function cut(keep) {
    const r = recorder;
    recorder = null;
    if (r && r.state !== "inactive") {
      r.keep = keep;
      r.stop();
    }
  }

  begin();
  const timer = setInterval(() => {
    if (stopped) return;
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    const level = Math.sqrt(sum / buf.length);
    const now = performance.now();
    if (level >= CUT.threshold) lastVoice = now;
    onLevel?.(level);
    onQuiet?.(now - lastVoice);
    const action = cutter.feed(level, now);
    if (action === "none") return;
    cut(action === "send");
    cutter.reset(now);
    begin();
  }, 50);

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      cut(cutter.spoke); // what was being said when listening stopped is still a phrase
      for (const t of stream.getTracks()) t.stop();
      ctx.close().catch(() => {});
    },
  };
}
