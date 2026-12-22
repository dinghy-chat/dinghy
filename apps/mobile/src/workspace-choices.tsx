import { Pressable, Text, View } from "react-native";
import { t } from "../../operator/src/text.ts";
import { Avatar } from "./common";
import { Icon } from "./icon";
import { inboxStyles as screen } from "./inbox-styles";
import type { Palette } from "./theme";
import type { Me, Member } from "./types";

export function roleLabel(role: Member["role"]): string {
  if (role === "owner") return t("roleOwner");
  if (role === "admin") return t("roleAdmin");
  return t("roleMember");
}

/** The operator's workspaces, with how many chats wait in each when known. */
export function WorkspaceChoices({
  currentId,
  me,
  palette,
  waitingBy = {},
  onPick,
}: {
  currentId: string;
  me: Me;
  palette: Palette;
  waitingBy?: Record<string, number>;
  onPick(workspaceId: string): void;
}) {
  return me.workspaces.map((workspace) => {
    const selected = workspace.workspaceId === currentId;
    const count = waitingBy[workspace.workspaceId] ?? 0;
    return (
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ checked: selected }}
        key={workspace.workspaceId}
        onPress={() => {
          if (!selected) onPick(workspace.workspaceId);
        }}
        style={[screen.workspaceChoice, { borderBottomColor: palette.line }]}
      >
        <Avatar
          kind="workspace"
          name={workspace.name}
          picture={workspace.logoUrl}
          size={38}
          palette={palette}
        />
        <View style={screen.workspaceChoiceCopy}>
          <Text style={[screen.sheetChoiceText, { color: palette.ink }]}>{workspace.name}</Text>
          <Text style={[screen.preferenceDetail, { color: palette.sub }]}>
            {roleLabel(workspace.role)}
          </Text>
        </View>
        {count > 0 && (
          <View
            accessibilityLabel={t("waitingCount", { count })}
            style={[screen.workspaceWaiting, { backgroundColor: palette.danger }]}
          >
            <Text style={[screen.workspaceWaitingText, { color: palette.paper }]}>{count}</Text>
          </View>
        )}
        {selected && <Icon name="check" size={20} color={palette.blue} />}
      </Pressable>
    );
  });
}
