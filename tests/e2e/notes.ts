import type { Page } from "@playwright/test";

/** Counts the chime's notes: a stand-in for Web Audio, so a test hears nothing and can count. */
export function countNotes() {
  const page = window as unknown as { notes: number };
  page.notes = 0;
  class FakeAudio {
    state = "suspended";
    currentTime = 0;
    destination = {};
    resume() {
      this.state = "running";
      return Promise.resolve();
    }
    createOscillator() {
      page.notes += 1;
      return { frequency: { value: 0 }, connect: (node: unknown) => node, start() {}, stop() {} };
    }
    createGain() {
      const ramp = () => {};
      return {
        gain: {
          setValueAtTime: ramp,
          linearRampToValueAtTime: ramp,
          exponentialRampToValueAtTime: ramp,
        },
        connect() {},
      };
    }
  }
  Object.assign(window, { AudioContext: FakeAudio });
}

export const notes = (visitor: Page) =>
  visitor.evaluate(() => (window as unknown as { notes: number }).notes);
