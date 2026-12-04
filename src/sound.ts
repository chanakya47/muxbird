// notifications.sound: a short generated tone (no audio files) when an agent starts waiting for you.
import { cfg } from "./configmodel";
import { logError } from "./log";

let ctx: AudioContext | null = null;
let last = 0;

export function playAttention(kind = cfg().notifications.sound) {
  if (kind === "off" || Date.now() - last < 2000) return; // several agents at once make one sound
  last = Date.now();
  try {
    ctx ??= new AudioContext();
    void ctx.resume();
    const notes = kind === "chime" ? [[880, 0], [1318.5, 0.14]] : [[587, 0]];
    for (const [freq, at] of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = ctx.currentTime + at;
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(kind === "chime" ? 0.18 : 0.08, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.4);
      osc.onended = () => { osc.disconnect(); gain.disconnect(); };
    }
  } catch (e) {
    logError("attention sound", e, "warn");
  }
}
