// Generates the loud 2-second «new WhatsApp message» alert used by the dashboard (browser) and by
// the Android app (notification channel `whatsapp_urgent`). One synthesized file, two copies:
//
//   public/sounds/new-message.wav                              ← browser + Capacitor WebView
//   android/app/src/main/res/raw/new_message_alert.wav         ← Android channel sound (needs an APK rebuild)
//
// Run:  node scripts/make-alert-sound.mjs
//
// Why synthesized: a phone speaker is weak below ~500 Hz and the ear is most sensitive at 2–4 kHz,
// so the chime sits at E6 / A6 / C#7 with bell partials, then is soft-clipped to push the average
// level (RMS) up — a quiet-peaked chime that decays to nothing is NOT perceived as loud even at full
// peak. Two rising three-note bursts = unmistakable "someone is waiting", ending at exactly 2.0 s.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RATE = 22050;
const DURATION_S = 2.0;
const NOTES_HZ = [1318.5, 1760.0, 2217.5]; // E6, A6, C#7 — an ascending A-major arpeggio
const NOTE_STEP_S = 0.17; // gap between the three notes of a burst
const BURST_STARTS_S = [0.0, 1.0];
const DECAY_TAU_S = 0.3;
const DRIVE = 1.0; // soft-clip amount; higher = louder average, harsher sound
const PEAK = 0.97; // fraction of full scale, leaves a hair of headroom for resamplers

const n = Math.round(RATE * DURATION_S);
const mix = new Float64Array(n);

for (const burst of BURST_STARTS_S) {
  NOTES_HZ.forEach((f0, i) => {
    const t0 = burst + i * NOTE_STEP_S;
    // the last note of a burst rings out longer, so each burst ends on a held top note
    const tau = i === NOTES_HZ.length - 1 ? DECAY_TAU_S * 1.6 : DECAY_TAU_S;
    for (let k = Math.round(t0 * RATE); k < n; k++) {
      const t = k / RATE - t0;
      if (t > tau * 7) break;
      const env = Math.min(1, t / 0.004) * Math.exp(-t / tau);
      const phase = 2 * Math.PI * f0 * t;
      mix[k] += env * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.25 * Math.sin(3 * phase) + 0.15 * Math.sin(2.76 * phase));
    }
  });
}

// soft clip → louder average, then normalize the peak
let peak = 0;
for (let k = 0; k < n; k++) {
  mix[k] = Math.tanh(DRIVE * mix[k] / 2);
  peak = Math.max(peak, Math.abs(mix[k]));
}
// 40 ms fade-out so the file never ends on a click
const fade = Math.round(0.04 * RATE);
for (let k = 0; k < fade; k++) mix[n - 1 - k] *= k / fade;

const pcm = Buffer.alloc(44 + n * 2);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + n * 2, 4); pcm.write('WAVE', 8);
pcm.write('fmt ', 12); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
pcm.writeUInt32LE(RATE, 24); pcm.writeUInt32LE(RATE * 2, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34);
pcm.write('data', 36); pcm.writeUInt32LE(n * 2, 40);
let sumSq = 0;
for (let k = 0; k < n; k++) {
  const v = Math.max(-1, Math.min(1, (mix[k] / peak) * PEAK));
  sumSq += v * v;
  pcm.writeInt16LE(Math.round(v * 32767), 44 + k * 2);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
for (const rel of ['public/sounds/new-message.wav', 'android/app/src/main/res/raw/new_message_alert.wav']) {
  const out = resolve(root, rel);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, pcm);
  console.log('wrote', rel, `${(pcm.length / 1024).toFixed(0)} KB`);
}
const rms = Math.sqrt(sumSq / n);
console.log(`duration ${DURATION_S}s · peak ${(20 * Math.log10(PEAK)).toFixed(1)} dBFS · RMS ${(20 * Math.log10(rms)).toFixed(1)} dBFS`);
