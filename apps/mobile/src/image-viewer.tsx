import { Image, type ImageSource } from "expo-image";
import { useMemo, useRef } from "react";
import {
  Animated,
  type GestureResponderEvent,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { t } from "../../operator/src/text.ts";
import { Icon } from "./icon";
import type { Size } from "./image-size";
import { moveZoom, NO_ZOOM, type Point, tapZoom, type Zoom } from "./zoom";

const DOUBLE_TAP_MS = 300;
/** A finger that moved less than this, in points, tapped. */
const TAP_SLOP = 10;

type Touches = { center: Point; distance: number; count: number };

/** Where the fingers are, from the middle of the screen. */
function touchesOf({ nativeEvent }: GestureResponderEvent, screen: Size): Touches | null {
  const [one, two] = nativeEvent.touches;
  if (one === undefined) return null;
  const middle = { x: screen.width / 2, y: screen.height / 2 };
  if (two === undefined) {
    return { center: { x: one.pageX - middle.x, y: one.pageY - middle.y }, distance: 0, count: 1 };
  }
  return {
    center: {
      x: (one.pageX + two.pageX) / 2 - middle.x,
      y: (one.pageY + two.pageY) / 2 - middle.y,
    },
    distance: Math.hypot(one.pageX - two.pageX, one.pageY - two.pageY),
    count: 2,
  };
}

/** Pinch, drag and double tap on the image. */
function useZoom(screen: Size) {
  const scale = useRef(new Animated.Value(1)).current;
  const offset = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const zoom = useRef<Zoom>(NO_ZOOM);
  const size = useRef(screen);
  size.current = screen;
  const handlers = useMemo(() => {
    let start: { zoom: Zoom; touches: Touches } | null = null;
    let lastTap: { at: number; point: Point } | null = null;
    let moved = false;
    const show = (next: Zoom) => {
      zoom.current = next;
      scale.setValue(next.scale);
      offset.setValue({ x: next.x, y: next.y });
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant() {
        start = null;
        moved = false;
      },
      onPanResponderMove(event, gesture) {
        const touches = touchesOf(event, size.current);
        if (touches === null) return;
        if (touches.count > 1 || Math.hypot(gesture.dx, gesture.dy) > TAP_SLOP) moved = true;
        // A finger that came or left starts the move again, or the image would jump to it.
        if (start === null || start.touches.count !== touches.count) {
          start = { zoom: zoom.current, touches };
          return;
        }
        show(moveZoom(start.zoom, start.touches, touches, size.current));
      },
      onPanResponderRelease({ nativeEvent }) {
        if (moved) return;
        const point = {
          x: nativeEvent.pageX - size.current.width / 2,
          y: nativeEvent.pageY - size.current.height / 2,
        };
        if (lastTap === null || nativeEvent.timestamp - lastTap.at > DOUBLE_TAP_MS) {
          lastTap = { at: nativeEvent.timestamp, point };
          return;
        }
        lastTap = null;
        show(tapZoom(zoom.current, point, size.current));
      },
    }).panHandlers;
  }, [offset, scale]);
  return { handlers, transform: [{ translateX: offset.x }, { translateY: offset.y }, { scale }] };
}

/** An image over the whole screen, with a pinch or a double tap to zoom. */
export function ImageViewer({
  isSharing,
  onClose,
  onError,
  onShare,
  placeholder,
  source,
}: {
  isSharing: boolean;
  onClose(): void;
  onError(): void;
  onShare(): void;
  /** Shows until the full image is there. */
  placeholder: ImageSource;
  source: ImageSource;
}) {
  const screen = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { handlers, transform } = useZoom(screen);
  return (
    <Modal
      animationType="fade"
      navigationBarTranslucent
      onRequestClose={onClose}
      presentationStyle="overFullScreen"
      statusBarTranslucent
      transparent
      visible
    >
      <View style={s.root}>
        <View {...handlers} style={s.stage}>
          <Animated.View style={[s.stage, { transform }]}>
            <Image
              accessibilityLabel={t("imageAlt")}
              contentFit="contain"
              onError={onError}
              placeholder={placeholder}
              placeholderContentFit="contain"
              source={source}
              style={s.stage}
            />
          </Animated.View>
        </View>
        <View style={[s.actions, { top: insets.top + 4 }]}>
          <Pressable
            accessibilityLabel={t("imageSave")}
            accessibilityRole="button"
            disabled={isSharing}
            onPress={onShare}
            style={[s.action, isSharing && { opacity: 0.5 }]}
          >
            <Icon color="#ffffff" name="share" size={22} />
          </Pressable>
          <Pressable
            accessibilityLabel={t("mobileDismiss")}
            accessibilityRole="button"
            onPress={onClose}
            style={s.action}
          >
            <Icon color="#ffffff" name="x" size={24} />
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: "rgba(0, 0, 0, 0.94)" },
  stage: { flex: 1 },
  actions: { position: "absolute", right: 14, flexDirection: "row", gap: 10 },
  action: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0, 0, 0, 0.5)",
  },
});
