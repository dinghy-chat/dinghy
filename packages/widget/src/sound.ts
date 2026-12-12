// A short rising chord made with Web Audio, so neither the widget nor the operator app, which
// plays the same sound, ships a sound file.

const GAP_MS = 2000;

let audio: AudioContext | undefined;
let lastPlayed = 0;

/**
 * Browsers start audio only after a click or a key press, so the context starts on the visitor's
 * first one inside the widget: the launcher's click or typing in the chat.
 */
export function prepareSound(root: ShadowRoot): void {
  const start = () => {
    try {
      audio ??= new AudioContext();
      audio.resume().catch(() => {});
    } catch {
      // No Web Audio here: the chat stays silent.
    }
  };
  root.addEventListener("pointerdown", start, true);
  root.addEventListener("keydown", start, true);
}

/**
 * The chime, at most once every 2 seconds, on the widget's audio or on the context given: the
 * operator app starts its own, and shares this gap.
 */
export function chime(context: AudioContext | null | undefined = audio): void {
  if (context?.state !== "running" || Date.now() - lastPlayed < GAP_MS) return;
  lastPlayed = Date.now();
  playChime(context);
}

/** Three quick notes up a major chord: E5, G#5 and B5. */
const NOTES = [
  { hz: 659, atSeconds: 0, fadeSeconds: 0.3 },
  { hz: 831, atSeconds: 0.07, fadeSeconds: 0.3 },
  { hz: 988, atSeconds: 0.14, fadeSeconds: 0.45 },
];

export function playChime(audio: AudioContext): void {
  const start = audio.currentTime;
  for (const note of NOTES) {
    const at = start + note.atSeconds;
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = note.hz;
    volume.gain.setValueAtTime(0, at);
    volume.gain.linearRampToValueAtTime(0.08, at + 0.01);
    volume.gain.exponentialRampToValueAtTime(0.0001, at + note.fadeSeconds);
    tone.connect(volume).connect(audio.destination);
    tone.start(at);
    tone.stop(at + note.fadeSeconds + 0.05);
  }
}
