import { AccessibilityInfo, Animated } from "react-native";
import { beforeEach, expect, test, vi } from "vitest";
import { render, resetHooks } from "./test-hooks";
import { day } from "./theme";
import { WorkspaceWave } from "./workspace-wave";

vi.mock("react", async () => (await import("./test-hooks")).hooks);
vi.mock("expo-secure-store", () => ({}));
vi.mock("./common", () => ({ Avatar: "Avatar" }));
vi.mock("./fonts", () => ({ fonts: {} }));
vi.mock("./launch-scene", () => ({
  between: () => 0,
  DAY: {},
  NIGHT: {},
  WAVE_HEIGHT_PT: 7,
  WAVE_MS: 2_600,
  WAVE_PT: 132,
  Water: "Water",
}));
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  Animated: {
    Value: class {},
    View: "View",
    loop: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
    // Each animation ends as soon as it starts.
    timing: vi.fn(() => ({
      start: (done?: (end: { finished: boolean }) => void) => done?.({ finished: true }),
      stop: vi.fn(),
    })),
  },
  Easing: { cubic: 0, in: vi.fn(), linear: 0, out: vi.fn() },
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ width: 402, height: 874 }),
}));

const onCovered = vi.fn();
const onDone = vi.fn();
const show = (isArrived: boolean, reduceMotion = false) =>
  render(() =>
    WorkspaceWave({
      workspace: { workspaceId: "w2", name: "Harbor Coffee", logoUrl: null } as never,
      isArrived,
      onCovered,
      onDone,
      palette: day,
      reduceMotion,
    }),
  );

beforeEach(() => {
  resetHooks();
  vi.clearAllMocks();
});

test("the water covers the old workspace, and falls only once the new one is behind it", () => {
  show(false);
  expect(onCovered).toHaveBeenCalledOnce();
  show(false);
  expect(onDone).not.toHaveBeenCalled();
  expect(AccessibilityInfo.announceForAccessibility).not.toHaveBeenCalled();
  show(true);
  expect(onDone).toHaveBeenCalledOnce();
  expect(onCovered).toHaveBeenCalledOnce();
  expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith(
    "Workspace: Harbor Coffee",
  );
});

test("with Reduce Motion on, the water only fades", () => {
  show(false, true);
  show(true, true);
  expect(onDone).toHaveBeenCalledOnce();
  expect(Animated.loop).not.toHaveBeenCalled();
});
