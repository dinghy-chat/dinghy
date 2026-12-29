import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { t } from "../../operator/src/text.ts";
import { Avatar } from "./common";
import { fonts } from "./fonts";
import { between, DAY, NIGHT, WAVE_HEIGHT_PT, WAVE_MS, WAVE_PT, Water } from "./launch-scene";
import { night, type Palette } from "./theme";
import type { Workspace } from "./types";

const RISE_MS = 380;
/** How long the name stays still, once its inbox is behind the water. */
const HOLD_MS = 420;
const FALL_MS = 420;
/** With Reduce Motion on, the water does not move. It fades in and out. */
const FADE_MS = 200;

const CREST_PT = 2 * WAVE_HEIGHT_PT;
/** How far the wave behind stands above the one in front. */
const LEAD_PT = 18;
const TOP_PT = LEAD_PT + CREST_PT;

/**
 * Shows that the workspace changed. Water rises over the old inbox with the new workspace's logo
 * and name, the app switches behind it, and the water falls. The app takes taps where no water is.
 */
export function WorkspaceWave({
  workspace,
  isArrived,
  onCovered,
  onDone,
  palette,
  reduceMotion,
}: {
  workspace: Workspace;
  /** The app behind the water shows the workspace. */
  isArrived: boolean;
  /** The water hides the app, so it can switch unseen. */
  onCovered(): void;
  onDone(): void;
  palette: Palette;
  reduceMotion: boolean;
}) {
  const { width, height } = useWindowDimensions();
  const colors = palette === night ? NIGHT : DAY;
  const [isCovered, setCovered] = useState(false);
  const tide = useRef(new Animated.Value(0)).current;
  const drift = useRef(new Animated.Value(0)).current;
  const latest = useRef({ onCovered, onDone });
  latest.current = { onCovered, onDone };

  useEffect(() => {
    if (reduceMotion) return;
    const running = Animated.loop(
      Animated.timing(drift, {
        toValue: 1,
        duration: WAVE_MS,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    running.start();
    return () => running.stop();
  }, [reduceMotion, drift]);

  useEffect(() => {
    if (isCovered) return;
    const rising = Animated.timing(tide, {
      toValue: 1,
      duration: reduceMotion ? FADE_MS : RISE_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    rising.start(({ finished }) => {
      if (!finished) return;
      setCovered(true);
      latest.current.onCovered();
    });
    return () => rising.stop();
  }, [isCovered, reduceMotion, tide]);

  const isLeaving = isCovered && isArrived;
  useEffect(() => {
    if (!isLeaving) return;
    AccessibilityInfo.announceForAccessibility(t("workspaceMenu", { name: workspace.name }));
    const falling = Animated.timing(tide, {
      toValue: 0,
      delay: HOLD_MS,
      duration: reduceMotion ? FADE_MS : FALL_MS,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    });
    falling.start(({ finished }) => {
      if (finished) latest.current.onDone();
    });
    return () => falling.stop();
  }, [isLeaving, reduceMotion, tide, workspace.name]);

  const crest = (top: number, waterHeight: number, color: string, isForward: boolean) => (
    <Animated.View
      style={[
        s.crest,
        {
          top,
          transform: [
            { translateX: between(drift, isForward ? -WAVE_PT : 0, isForward ? 0 : -WAVE_PT) },
          ],
        },
      ]}
    >
      <Water color={color} height={waterHeight} width={width} />
    </Animated.View>
  );
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="box-none"
      style={[StyleSheet.absoluteFill, s.scene]}
    >
      <Animated.View
        style={[
          s.water,
          reduceMotion
            ? { opacity: tide }
            : { transform: [{ translateY: between(tide, height + TOP_PT, 0) }] },
        ]}
      >
        {crest(0, TOP_PT, colors.back, false)}
        {crest(LEAD_PT, CREST_PT, colors.front, true)}
        <View style={[s.body, { backgroundColor: colors.front }]}>
          <Avatar
            kind="workspace"
            name={workspace.name}
            picture={workspace.logoUrl}
            size={76}
            palette={palette}
          />
          <Text numberOfLines={2} style={s.name}>
            {workspace.name}
          </Text>
        </View>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  scene: { overflow: "hidden" },
  water: { position: "absolute", top: -TOP_PT, right: 0, bottom: 0, left: 0 },
  crest: { position: "absolute", left: 0 },
  // One point under the crest, so no line shows between them.
  body: {
    position: "absolute",
    top: TOP_PT - 1,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    paddingHorizontal: 32,
  },
  name: {
    color: "#ffffff",
    fontFamily: fonts.displayBold,
    fontSize: 28,
    lineHeight: 34,
    letterSpacing: -0.6,
    textAlign: "center",
  },
});
