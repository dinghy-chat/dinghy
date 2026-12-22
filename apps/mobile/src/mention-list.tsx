import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { t } from "../../operator/src/text.ts";
import { Avatar } from "./common";
import { fonts } from "./fonts";
import type { Palette } from "./theme";
import type { Member } from "./types";

/** The teammates that a typed `@` offers in a note. A tap writes their name. */
export function MentionList({
  members,
  onPick,
  palette,
}: {
  members: Member[];
  onPick(member: Member): void;
  palette: Palette;
}) {
  return (
    <ScrollView
      accessibilityLabel={t("insertMention")}
      contentContainerStyle={s.list}
      horizontal
      keyboardShouldPersistTaps="always"
      showsHorizontalScrollIndicator={false}
    >
      {members.map((member) => (
        <Pressable
          accessibilityRole="button"
          key={member.id}
          onPress={() => onPick(member)}
          style={({ pressed }) => [
            s.member,
            { backgroundColor: palette.paper, opacity: pressed ? 0.6 : 1 },
          ]}
        >
          <Avatar name={member.name} palette={palette} picture={member.pictureUrl} size={24} />
          <Text style={[s.name, { color: palette.ink }]}>{member.name}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  list: { gap: 8 },
  member: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 8,
    paddingRight: 14,
    borderRadius: 20,
  },
  name: { fontFamily: fonts.semibold, fontSize: 14, lineHeight: 19 },
});
