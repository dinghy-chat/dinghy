import { type ComponentRef, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { AnchoredMenu } from "./anchored-menu";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { inboxStyles } from "./inbox-styles";
import type { Palette } from "./theme";
import type { Rect } from "./thread-logic";

/** A list's current filter or order, with the other choices beside it on tap. */
export function ListMenu<Value extends string>({
  label,
  value,
  options,
  onChange,
  palette,
  side,
  inboxTab = false,
}: {
  label: string;
  value: Value;
  options: { value: Value; label: string }[];
  onChange(value: Value): void;
  palette: Palette;
  side: "start" | "end";
  inboxTab?: boolean;
}) {
  const button = useRef<ComponentRef<typeof View>>(null);
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value)?.label;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${label}: ${selected}`}
        onPress={() =>
          button.current?.measureInWindow((x, y, width, height) => {
            setAnchor({ x, y, width, height });
            setOpen(true);
          })
        }
        style={({ pressed }) => [s.button, { opacity: pressed ? 0.6 : 1 }]}
      >
        <View collapsable={false} ref={button} style={s.inner}>
          <Text
            maxFontSizeMultiplier={inboxTab ? 1.2 : undefined}
            style={[s.text, inboxTab && inboxStyles.scopeLabel, { color: palette.ink }]}
          >
            {selected}
          </Text>
          <Icon name="down" size={15} color={palette.sub} />
        </View>
        {inboxTab && <View style={inboxStyles.scopeSelected} />}
      </Pressable>
      <AnchoredMenu
        anchor={anchor}
        items={options.map((option) => ({
          label: option.label,
          icon: (color) =>
            option.value === value ? <Icon name="check" size={19} color={color} /> : null,
          run: () => onChange(option.value),
        }))}
        label={label}
        onClose={() => setOpen(false)}
        palette={palette}
        side={side}
        visible={open}
      />
    </>
  );
}

const s = StyleSheet.create({
  button: { minHeight: 44, justifyContent: "center", flexShrink: 1 },
  inner: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 5 },
  text: { fontFamily: fonts.semibold, fontSize: 14, lineHeight: 19, flexShrink: 1 },
});
