import { expect, test } from "vitest";
import { chime } from "./sound.ts";

test("the chime plays three notes up a major chord", () => {
  const started: number[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
  });
  const context = {
    state: "running",
    currentTime: 0,
    destination: {},
    createGain: () => ({ gain: param(), connect: (to: unknown) => to }),
    createOscillator() {
      const tone = {
        frequency: param(),
        connect: (to: unknown) => to,
        start: () => started.push(tone.frequency.value),
        stop() {},
      };
      return tone;
    },
  } as unknown as AudioContext;
  chime(context);
  expect(started).toEqual([659, 831, 988]);
});
