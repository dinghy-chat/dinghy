import * as SplashScreen from "expo-splash-screen";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Svg, { Path, Rect } from "react-native-svg";

const RISE_MS = 700;
const LEAVE_MS = 520;
/** With Reduce Motion on, the scene only fades. */
const FADE_MS = 200;
const BOB_MS = 1_100;
/** How long the water takes to run along by one wave. */
export const WAVE_MS = 2_600;

/** The width of the mark on the native splash screen, in app.config.js, and its drawing's side. */
const MARK_PT = 112;
const MARK_UNITS = 52;
export const WAVE_PT = 132;
export const WAVE_HEIGHT_PT = 7;
/** How far below the middle of the screen the water stands, behind the boat and in front of it. */
const BACK_WATER_PT = 27;
const FRONT_WATER_PT = 37;

// The sky and the mark are those of the native splash screen, so the change between them is unseen.
export const DAY = { sky: "#ffc917", wood: "#0b2239", back: "#3f9cc4", front: "#1c7aa8" };
export const NIGHT: typeof DAY = {
  sky: "#0b2239",
  wood: "#fff8df",
  back: "#1d4a6b",
  front: "#163a57",
};

export const between = (progress: Animated.Value, from: number, to: number) =>
  progress.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
const turned = (progress: Animated.Value, from: number, to: number) =>
  progress.interpolate({ inputRange: [0, 1], outputRange: [`${from}deg`, `${to}deg`] });

function Mark({ children }: { children: ReactNode }) {
  return (
    <Svg
      width={MARK_PT}
      height={MARK_PT}
      viewBox={`0 0 ${MARK_UNITS} ${MARK_UNITS}`}
      style={StyleSheet.absoluteFill}
    >
      {children}
    </Svg>
  );
}

/** Water from its waves to the bottom of the screen, one wave wider than the screen so it can run. */
export function Water({ color, height, width }: { color: string; height: number; width: number }) {
  const waves = Math.ceil(width / WAVE_PT) + 1;
  const half = WAVE_PT / 2;
  const line = `M0 ${WAVE_HEIGHT_PT}q${half / 2} ${-2 * WAVE_HEIGHT_PT} ${half} 0${`t${half} 0`.repeat(waves * 2 - 1)}`;
  return (
    <Svg width={waves * WAVE_PT} height={height}>
      <Path d={`${line}V${height}H0Z`} fill={color} />
    </Svg>
  );
}

/**
 * Takes over from the native splash screen with the same picture. Water rises under the boat while
 * the app loads. Once the app is ready behind it, the boat sails off and the scene fades.
 */
export function LaunchScene({
  isNight,
  isReady,
  onLeave,
  onDone,
}: {
  isNight: boolean;
  isReady: boolean;
  /** The scene starts to uncover the app. */
  onLeave(): void;
  onDone(): void;
}) {
  const { width, height } = useWindowDimensions();
  // The app's own theme loads while the scene shows, and must not repaint it.
  const [colors] = useState(isNight ? NIGHT : DAY);
  const [motion, setMotion] = useState<"full" | "reduced" | null>(null);
  const [hasRisen, setRisen] = useState(false);
  const rise = useRef(new Animated.Value(0)).current;
  const bob = useRef(new Animated.Value(0)).current;
  const drift = useRef(new Animated.Value(0)).current;
  const sail = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    let isShown = true;
    const start = (isReduced: boolean) => {
      if (isShown) setMotion(isReduced ? "reduced" : "full");
    };
    void AccessibilityInfo.isReduceMotionEnabled().then(start, () => start(false));
    return () => {
      isShown = false;
    };
  }, []);

  useEffect(() => {
    if (motion === null) return;
    if (motion === "reduced") return setRisen(true);
    const swing = (toValue: number) =>
      Animated.timing(bob, {
        toValue,
        duration: BOB_MS / 2,
        easing: Easing.inOut(Easing.sin),
        useNativeDriver: true,
      });
    const sea = Animated.parallel([
      Animated.loop(Animated.sequence([swing(1), swing(-1), swing(0)])),
      Animated.loop(
        Animated.timing(drift, {
          toValue: 1,
          duration: WAVE_MS,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      ),
    ]);
    sea.start();
    const rising = Animated.timing(rise, {
      toValue: 1,
      duration: RISE_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    rising.start(({ finished }) => {
      if (finished) setRisen(true);
    });
    return () => {
      rising.stop();
      sea.stop();
    };
  }, [motion, rise, bob, drift]);

  const isLeaving = isReady && hasRisen;
  const latest = useRef({ onLeave, onDone });
  latest.current = { onLeave, onDone };
  useEffect(() => {
    if (!isLeaving) return;
    latest.current.onLeave();
    const duration = motion === "reduced" ? FADE_MS : LEAVE_MS;
    const leaving = Animated.parallel([
      Animated.timing(fade, {
        toValue: 1,
        duration: duration / 2,
        delay: duration / 2,
        useNativeDriver: true,
      }),
      ...(motion === "reduced"
        ? []
        : [
            Animated.timing(sail, {
              toValue: 1,
              duration,
              easing: Easing.in(Easing.quad),
              useNativeDriver: true,
            }),
          ]),
    ]);
    leaving.start(({ finished }) => {
      if (finished) latest.current.onDone();
    });
    return () => leaving.stop();
  }, [isLeaving, motion, fade, sail]);

  const water = (top: number, color: string, isForward: boolean) => (
    <Animated.View
      style={[
        s.water,
        {
          top: height / 2 + top,
          transform: [
            { translateX: between(drift, isForward ? -WAVE_PT : 0, isForward ? 0 : -WAVE_PT) },
            { translateY: between(rise, height / 2, 0) },
          ],
        },
      ]}
    >
      <Water color={color} height={height / 2} width={width} />
    </Animated.View>
  );
  // The wind fills the sails from the mast.
  const wind = { transform: [{ scaleX: between(sail, 1, 1.14) }] };
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={() => SplashScreen.hide()}
      pointerEvents={isLeaving ? "none" : "auto"}
      style={[
        StyleSheet.absoluteFill,
        s.scene,
        { backgroundColor: colors.sky, opacity: between(fade, 1, 0) },
      ]}
    >
      {water(BACK_WATER_PT, colors.back, false)}
      <Animated.View
        style={[
          s.mark,
          {
            left: (width - MARK_PT) / 2,
            top: (height - MARK_PT) / 2,
            transform: [
              { translateX: between(sail, 0, width / 2 + MARK_PT) },
              { translateY: between(bob, 0, 3) },
              { rotate: turned(bob, 0, 2.5) },
              { rotate: turned(sail, 0, 7) },
            ],
          },
        ]}
      >
        <Animated.View style={[StyleSheet.absoluteFill, s.jib, wind]}>
          <Mark>
            <Path
              d="M24 12C18 20 12 28 8 36H24z"
              fill="#fff8df"
              stroke="#0b2239"
              strokeLinejoin="round"
              strokeWidth={1.6}
            />
          </Mark>
        </Animated.View>
        <Animated.View style={[StyleSheet.absoluteFill, s.mainsail, wind]}>
          <Mark>
            <Path d="M28 6C37 14 43 25 45 36H28z" fill="#e5352b" />
          </Mark>
        </Animated.View>
        <View style={StyleSheet.absoluteFill}>
          <Mark>
            <Rect x={25} y={2} width={1.9} height={38} fill={colors.wood} />
            <Path d="M3 39H49C47.5 45 42 49 36 49H16C10 49 4.5 45 3 39z" fill={colors.wood} />
          </Mark>
        </View>
      </Animated.View>
      {water(FRONT_WATER_PT, colors.front, true)}
    </Animated.View>
  );
}

const s = StyleSheet.create({
  scene: { overflow: "hidden" },
  water: { position: "absolute", left: 0 },
  mark: { position: "absolute", width: MARK_PT, height: MARK_PT },
  jib: { transformOrigin: ["46%", "50%", 0] },
  mainsail: { transformOrigin: ["54%", "50%", 0] },
});
