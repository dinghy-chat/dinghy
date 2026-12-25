import { useEffect, useMemo, useRef, useState } from "react";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { t } from "../../operator/src/text.ts";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import type { Palette } from "./theme";
import { foundMessageIds } from "./thread-logic";
import type { Message } from "./types";

/** The find bar's words, while it is open. */
export type Finding = {
  query: string;
  /** Stands for one opening of the bar. A new one starts again at the newest match. */
  opening: object;
  /** Opened from the menu, so the field takes the focus. A search result's bar does not. */
  focus: boolean;
};

/**
 * The messages that hold the find bar's words, and the one it shows. Once the thread is up to date,
 * each opening of the bar and each new words go to their newest match, once, unless the operator
 * stepped first. It is above the loaded messages when they hold none, so the find waits for older
 * pages then. A match that comes in later does not move the log.
 */
export function useThreadFind(
  finding: Finding | null,
  messages: Message[],
  isUpToDate: boolean,
  isComplete: boolean,
  show: (id: string, animated: boolean) => void,
) {
  const words = finding?.query.trim() ?? "";
  const opening = finding?.opening ?? null;
  const ids = useMemo(
    () => (words === "" ? [] : foundMessageIds(messages, words)),
    [messages, words],
  );
  const [picked, setPicked] = useState<{ opening: object; words: string; id: string } | null>(null);
  const isPicked =
    picked !== null &&
    picked.opening === opening &&
    picked.words === words &&
    ids.includes(picked.id);
  const newest = ids.at(-1) ?? null;
  const shown = isPicked ? picked.id : newest;
  const started = useRef<{ opening: object; words: string } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: show is new on each render.
  useEffect(() => {
    // Emptied words start again, so the same words typed back go to their newest match.
    if (words === "") started.current = null;
    if (!isUpToDate || opening === null || words === "") return;
    if (newest === null && !isComplete) return;
    if (started.current?.opening === opening && started.current.words === words) return;
    started.current = { opening, words };
    if (newest === null) return;
    setPicked({ opening, words, id: newest });
    show(newest, false);
  }, [isUpToDate, isComplete, opening, words, newest]);

  /** Steps to the older match with -1 and the newer one with 1, around the ends. */
  const step = (by: -1 | 1) => {
    const at = shown === null ? ids.length - 1 : ids.indexOf(shown);
    const id = ids[(at + by + ids.length) % ids.length];
    if (id === undefined || opening === null) return;
    started.current = { opening, words };
    setPicked({ opening, words, id });
    show(id, true);
  };
  return {
    words,
    ids,
    shown,
    count: ids.length,
    isComplete,
    /** 1 for the oldest match. */
    position: shown === null ? 0 : ids.indexOf(shown) + 1,
    step,
  };
}

/** How far from the newest message, in points, the arrow back to it shows. */
const AWAY_PT = 80;

/**
 * Whether the operator scrolled up from the newest message in the inverted log, and whether a
 * message came in below since, by the newest message's position.
 */
export function useNewestArrow(newestSeq: string | null) {
  const [away, setAway] = useState(false);
  const [missed, setMissed] = useState(false);
  const seen = useRef(newestSeq);
  useEffect(() => {
    if (newestSeq === seen.current) return;
    // A deleted newest message makes an older one the newest, which is nothing new.
    const grew =
      newestSeq !== null && (seen.current === null || BigInt(newestSeq) > BigInt(seen.current));
    seen.current = newestSeq;
    if (away && grew) setMissed(true);
  }, [newestSeq, away]);
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    // The log is inverted, so an offset of 0 is the newest message.
    const far = event.nativeEvent.contentOffset.y > AWAY_PT;
    if (far === away) return;
    setAway(far);
    if (!far) setMissed(false);
  };
  return { away, missed, onScroll };
}

function BarButton({
  label,
  icon,
  disabled = false,
  palette,
  onPress,
}: {
  label: string;
  icon: "up" | "down" | "x";
  disabled?: boolean;
  palette: Palette;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [
        findStyles.button,
        { opacity: disabled ? 0.35 : pressed ? 0.55 : 1 },
      ]}
    >
      <Icon color={palette.ink} name={icon} size={19} />
    </Pressable>
  );
}

/** The bar under the header that finds words in this conversation. Return steps to an older match. */
export function FindBar({
  finding,
  found,
  palette,
  onQuery,
  onClose,
}: {
  finding: Finding;
  found: ReturnType<typeof useThreadFind>;
  palette: Palette;
  onQuery(query: string): void;
  onClose(): void;
}) {
  const { words, count, isComplete, position, step } = found;
  return (
    <View style={[findStyles.bar, { borderBottomColor: palette.line }]}>
      <TextInput
        accessibilityLabel={t("findLabel")}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={finding.focus}
        maxLength={100}
        onChangeText={onQuery}
        onSubmitEditing={() => step(-1)}
        placeholder={t("findLabel")}
        placeholderTextColor={palette.sub}
        returnKeyType="search"
        submitBehavior="submit"
        style={[
          findStyles.input,
          { backgroundColor: palette.wash, color: palette.ink, fontFamily: fonts.body },
        ]}
        value={finding.query}
      />
      {words !== "" && (
        <Text
          accessibilityLiveRegion="polite"
          style={[findStyles.count, { color: palette.sub, fontFamily: fonts.medium }]}
        >
          {!isComplete
            ? t("loading")
            : count === 0
              ? t("findNone")
              : t("findPosition", { position, count })}
        </Text>
      )}
      <BarButton
        disabled={count === 0}
        icon="up"
        label={t("findOlder")}
        onPress={() => step(-1)}
        palette={palette}
      />
      <BarButton
        disabled={count === 0}
        icon="down"
        label={t("findNewer")}
        onPress={() => step(1)}
        palette={palette}
      />
      <BarButton icon="x" label={t("findClose")} onPress={onClose} palette={palette} />
    </View>
  );
}

/** The round arrow over the log's bottom edge, with a dot when a message came in below. */
export function NewestArrow({
  missed,
  palette,
  onPress,
}: {
  missed: boolean;
  palette: Palette;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityLabel={t(missed ? "newMessagesBelow" : "scrollToNewest")}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        findStyles.arrow,
        { backgroundColor: palette.sheet, borderColor: palette.line, opacity: pressed ? 0.7 : 1 },
      ]}
    >
      <Icon color={palette.ink} name="newest" size={20} />
      {missed && (
        <View
          style={[findStyles.dot, { backgroundColor: palette.blue, borderColor: palette.sheet }]}
        />
      )}
    </Pressable>
  );
}

const findStyles = StyleSheet.create({
  bar: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingLeft: 12,
    paddingRight: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    minWidth: 0,
    height: 36,
    borderRadius: 18,
    paddingHorizontal: 14,
    marginRight: 4,
    fontSize: 15,
  },
  count: { fontSize: 13, paddingHorizontal: 4 },
  button: { width: 38, height: 40, alignItems: "center", justifyContent: "center" },
  arrow: {
    position: "absolute",
    bottom: 12,
    alignSelf: "center",
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: {
    position: "absolute",
    top: 1,
    right: 1,
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
  },
});
