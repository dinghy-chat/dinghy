import { hide } from "expo-splash-screen";
import { AccessibilityInfo, Animated } from "react-native";
import { beforeEach, expect, test, vi } from "vitest";
import { LaunchScene } from "./launch-scene";
import { render, resetHooks } from "./test-hooks";

vi.mock("react", async () => (await import("./test-hooks")).hooks);
vi.mock("expo-splash-screen", () => ({ hide: vi.fn() }));
vi.mock("react-native-svg", () => ({ default: "Svg", Path: "Path", Rect: "Rect" }));
vi.mock("react-native", () => {
  // Each animation ends as soon as it starts, except a loop, which never ends.
  const ended = () => ({
    start: (done?: (end: { finished: boolean }) => void) => done?.({ finished: true }),
    stop: vi.fn(),
  });
  return {
    AccessibilityInfo: { isReduceMotionEnabled: vi.fn() },
    Animated: {
      Value: class {
        interpolate = () => 0;
      },
      View: "View",
      loop: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
      parallel: ended,
      sequence: ended,
      timing: vi.fn(ended),
    },
    Easing: { cubic: 0, in: vi.fn(), inOut: vi.fn(), linear: 0, out: vi.fn(), quad: 0, sin: 0 },
    StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
    View: "View",
    useWindowDimensions: () => ({ width: 402, height: 874 }),
  };
});

const onLeave = vi.fn();
const onDone = vi.fn();
const show = (isReady: boolean) =>
  render(() => LaunchScene({ isNight: false, isReady, onLeave, onDone })) as unknown as {
    props: { onLayout(): void; style: unknown[] };
  };

beforeEach(() => {
  resetHooks();
  vi.clearAllMocks();
});

test("the scene replaces the native splash screen, and leaves only when the app is ready", async () => {
  vi.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(false);
  const scene = show(false);
  expect(hide).not.toHaveBeenCalled();
  scene.props.onLayout();
  expect(hide).toHaveBeenCalledOnce();
  await Promise.resolve();
  show(false);
  show(false);
  expect(Animated.loop).toHaveBeenCalled();
  expect(onLeave).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
  show(true);
  expect(onLeave).toHaveBeenCalledOnce();
  expect(onDone).toHaveBeenCalledOnce();
});

test("with Reduce Motion on, the scene only fades", async () => {
  vi.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(true);
  show(true);
  await Promise.resolve();
  show(true);
  show(true);
  expect(onDone).toHaveBeenCalledOnce();
  expect(Animated.loop).not.toHaveBeenCalled();
  expect(Animated.timing).toHaveBeenCalledOnce();
});
