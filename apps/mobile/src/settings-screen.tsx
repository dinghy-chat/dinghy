import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { t } from "../../operator/src/text.ts";
import { AdminTools } from "./AdminTools";
import { ApiError, type DinghyApi } from "./api";
import { AppVersion } from "./app-version";
import { Avatar, readableError } from "./common";
import { DeleteAccountSheet } from "./delete-account-sheet";
import { Icon } from "./icon";
import { inboxStyles as screen } from "./inbox-styles";
import { Invitations } from "./invitations";
import type { PushStatus } from "./notifications";
import { ProfileSheet } from "./profile-sheet";
import { MovingPatch } from "./scene-motion";
import { Sheet } from "./sheet";
import { useTabBarInset } from "./tab-bar-inset";
import { night, type Palette, type ThemePreference } from "./theme";
import type {
  AlertChange,
  AlertScope,
  AlertSettings,
  Me,
  Member,
  SavedReply,
  Session,
  Workspace,
} from "./types";
import { roleLabel, WorkspaceChoices } from "./workspace-choices";
import { workspaceLinks } from "./workspace-links";

function SettingsHeader({ workspace, palette }: { workspace: string; palette: Palette }) {
  const dark = palette === night;
  return (
    <View style={[screen.settingsHeader, { backgroundColor: palette.analyticsSky }]}>
      <View pointerEvents="none" style={screen.settingsArt}>
        <Image
          accessible={false}
          source={
            dark ? require("../assets/settings-night.png") : require("../assets/settings-day.png")
          }
          style={screen.settingsImage}
        />
        <MovingPatch
          name="settings"
          source={
            dark
              ? require("../assets/settings-nod-night.png")
              : require("../assets/settings-nod-day.png")
          }
        />
      </View>
      <View style={[screen.settingsHeaderCopy, { paddingTop: 22 }]}>
        <Text
          accessibilityRole="header"
          style={[screen.secondaryTitle, { color: palette.coverInk }]}
        >
          {t("settings")}
        </Text>
        <Text style={[screen.secondaryDetail, { color: palette.coverSub }]}>{workspace}</Text>
      </View>
    </View>
  );
}

function PresenceChoice({
  active,
  activeBackground,
  activeTextColor,
  indicatorColor,
  label,
  palette,
  onPress,
}: {
  active: boolean;
  activeBackground: string;
  activeTextColor: string;
  indicatorColor: string;
  label: string;
  palette: Palette;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [
        screen.presenceChoice,
        {
          backgroundColor: active ? activeBackground : "transparent",
          opacity: pressed ? 0.72 : 1,
        },
      ]}
    >
      <View
        style={[
          screen.presenceChoiceDot,
          { backgroundColor: active ? indicatorColor : palette.sub },
        ]}
      />
      <Text style={[screen.presenceChoiceText, { color: active ? activeTextColor : palette.sub }]}>
        {label}
      </Text>
    </Pressable>
  );
}

function NotificationPreference({
  detail,
  disabled,
  palette,
  status,
  onPress,
}: {
  detail: string;
  disabled: boolean;
  palette: Palette;
  status: PushStatus;
  onPress(): void;
}) {
  const healthy = status === "enabled";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        screen.preferenceRow,
        { borderColor: palette.line, opacity: pressed ? 0.72 : 1 },
      ]}
    >
      <View style={screen.preferenceIcon}>
        <Icon name="bell" size={21} color={palette.ink} />
      </View>
      <View style={screen.preferenceCopy}>
        <Text style={[screen.preferenceTitle, { color: palette.ink }]}>
          {t("mobilePushNotifications")}
        </Text>
        <View style={screen.preferenceStatusLine}>
          <View
            style={[
              screen.preferenceStatusDot,
              { backgroundColor: healthy ? palette.green : palette.amber },
            ]}
          />
          <Text style={[screen.preferenceDetail, { color: palette.sub }]}>{detail}</Text>
        </View>
      </View>
      {!disabled && <Icon name="next" size={18} color={palette.ink} />}
    </Pressable>
  );
}

function SettingsRow({
  detail,
  icon,
  palette,
  title,
  onPress,
}: {
  detail?: string;
  icon: "people" | "bookmark" | "settings" | "chat" | "globe";
  palette: Palette;
  title: string;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        screen.preferenceRow,
        { borderColor: palette.line, opacity: pressed ? 0.68 : 1 },
      ]}
    >
      <View style={screen.preferenceIcon}>
        <Icon name={icon} size={21} color={palette.ink} />
      </View>
      <View style={screen.preferenceCopy}>
        <Text style={[screen.preferenceTitle, { color: palette.ink }]}>{title}</Text>
        {detail !== undefined && (
          <Text style={[screen.preferenceDetail, { color: palette.sub }]}>{detail}</Text>
        )}
      </View>
      <Icon name="next" size={18} color={palette.sub} />
    </Pressable>
  );
}

function SwitchRow({
  detail,
  disabled,
  icon,
  onChange,
  palette,
  title,
  value,
}: {
  detail: string;
  disabled: boolean;
  icon: "mail" | "pause" | "lock" | "chart";
  onChange(value: boolean): void;
  palette: Palette;
  title: string;
  value: boolean;
}) {
  return (
    <View style={[screen.preferenceRow, { borderColor: palette.line }]}>
      <View style={screen.preferenceIcon}>
        <Icon name={icon} size={21} color={palette.ink} />
      </View>
      <View style={screen.preferenceCopy}>
        <Text style={[screen.preferenceTitle, { color: palette.ink }]}>{title}</Text>
        <Text style={[screen.preferenceDetail, { color: palette.sub }]}>{detail}</Text>
      </View>
      <Switch
        accessibilityLabel={title}
        disabled={disabled}
        ios_backgroundColor={palette.switchOff}
        onValueChange={onChange}
        trackColor={{ false: palette.switchOff, true: palette.green }}
        value={value}
      />
    </View>
  );
}

const scopeLabels: Record<AlertScope, string> = {
  all: t("alertScopeAll"),
  mine: t("alertScopeMine"),
  mentions: t("alertScopeMentions"),
};
const ALERT_SCOPES = ["all", "mine", "mentions"] as const;

function AlertScopeSheet({
  onClose,
  onScope,
  palette,
  scope,
  visible,
}: {
  onClose(): void;
  onScope(scope: AlertScope): void;
  palette: Palette;
  scope: AlertScope;
  visible: boolean;
}) {
  return (
    <Sheet onClose={onClose} palette={palette} title={t("alertScope")} visible={visible}>
      <Text style={[screen.sheetHelp, { color: palette.sub }]}>{t("alertScopeHelp")}</Text>
      {ALERT_SCOPES.map((value) => (
        <Pressable
          accessibilityRole="radio"
          accessibilityState={{ checked: scope === value }}
          key={value}
          onPress={() => {
            onClose();
            if (scope !== value) onScope(value);
          }}
          style={[screen.sheetChoice, { borderBottomColor: palette.line }]}
        >
          <Text style={[screen.sheetChoiceText, { color: palette.ink }]}>{scopeLabels[value]}</Text>
          {scope === value && <Icon name="check" size={20} color={palette.blue} />}
        </Pressable>
      ))}
    </Sheet>
  );
}

const themeChoices: { value: ThemePreference; label: string }[] = [
  { value: "system", label: t("mobileThemeAutomatic") },
  { value: "light", label: t("themeLight") },
  { value: "dark", label: t("themeDark") },
];

function ThemeChoice({
  palette,
  theme,
  onTheme,
}: {
  palette: Palette;
  theme: ThemePreference;
  onTheme(theme: ThemePreference): void;
}) {
  return (
    <View style={screen.themeSection}>
      <Text
        accessibilityRole="header"
        style={[screen.settingsSectionTitle, { color: palette.sub }]}
      >
        {t("pageAppearance")}
      </Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={t("pageAppearance")}
        style={screen.themeControl}
      >
        {themeChoices.map(({ value, label }) => {
          const selected = value === theme;
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ checked: selected }}
              onPress={() => onTheme(value)}
              style={({ pressed }) => [
                screen.themeChoice,
                {
                  backgroundColor: palette.sheet,
                  borderColor: selected ? palette.blue : palette.line,
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <View accessible={false} style={screen.themePreview}>
                {(value === "system" ? ["light", "dark"] : [value]).map((tone) => {
                  const light = tone === "light";
                  return (
                    <View
                      key={tone}
                      style={[
                        screen.previewPane,
                        { backgroundColor: light ? "#f1f0ec" : "#1c2937" },
                      ]}
                    >
                      <View
                        style={[
                          screen.previewHeading,
                          { backgroundColor: light ? "#586879" : "#bac8d8" },
                        ]}
                      />
                      <View
                        style={[
                          screen.previewLine,
                          { backgroundColor: light ? "#c2c7ce" : "#536479" },
                        ]}
                      />
                    </View>
                  );
                })}
              </View>
              <Text
                style={[screen.themeChoiceText, { color: selected ? palette.blue : palette.ink }]}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function WebSettings({
  api,
  me,
  session,
  workspace,
  palette,
}: {
  api: DinghyApi;
  me: Me;
  session: Session;
  workspace: Workspace;
  palette: Palette;
}) {
  const [visible, setVisible] = useState(false);
  const [canSetSender, setCanSetSender] = useState(false);
  useEffect(() => {
    if (!visible || workspace.role === "member") return;
    let active = true;
    // Older servers have the support email row alone, at the same address.
    api.canSetSender().then(
      (available) => {
        if (active) setCanSetSender(available);
      },
      () => {
        if (active) setCanSetSender(false);
      },
    );
    return () => {
      active = false;
    };
  }, [api, visible, workspace.role]);
  const { pages, chat } = workspaceLinks(session, me, workspace.role, canSetSender);
  const open = (url: string) => {
    void Linking.openURL(url).catch(() => Alert.alert(t("mobileBrowserFailed")));
  };
  return (
    <>
      {chat && (
        <SettingsRow
          detail={t("mobileOnWeb")}
          icon="chat"
          onPress={() => open(chat.url)}
          palette={palette}
          title={chat.title}
        />
      )}
      <SettingsRow
        icon="globe"
        onPress={() => setVisible(true)}
        palette={palette}
        title={t("mobileWebSettings")}
      />
      <Sheet
        onClose={() => setVisible(false)}
        palette={palette}
        title={t("mobileWebSettings")}
        visible={visible}
      >
        <ScrollView style={screen.teamList}>
          <Text style={[screen.sheetHelp, { color: palette.sub }]}>
            {t("mobileWebHelp", { workspace: workspace.name })}
          </Text>
          {pages.map(({ title, url }) => (
            <Pressable
              key={url}
              accessibilityRole="link"
              onPress={() => open(url)}
              style={({ pressed }) => [
                screen.sheetChoice,
                { borderColor: palette.line, opacity: pressed ? 0.7 : 1 },
              ]}
            >
              <Text style={[screen.sheetChoiceText, { flexShrink: 1, color: palette.ink }]}>
                {title}
              </Text>
              <Icon name="arrow" color={palette.sub} />
            </Pressable>
          ))}
        </ScrollView>
      </Sheet>
    </>
  );
}

function UsageReports({ api, palette }: { api: DinghyApi; palette: Palette }) {
  const [settings, setSettings] = useState<Awaited<ReturnType<DinghyApi["usageReports"]>>>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    api.usageReports().then(
      (result) => {
        if (active) setSettings(result);
      },
      (failure) => {
        if (!active || (failure instanceof ApiError && failure.status === 404)) return;
        setError(readableError(failure));
      },
    );
    return () => {
      active = false;
    };
  }, [api]);

  const update = async (choice: "preview" | boolean) => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      setSettings(
        await (choice === "preview" ? api.usageReports(true) : api.setUsageReports(choice)),
      );
    } catch (failure) {
      setError(readableError(failure));
    } finally {
      setBusy(false);
    }
  };
  if (!settings && error === null) return null;
  return (
    <View style={screen.sheetForm}>
      <Text style={[screen.settingsSectionTitle, { color: palette.sub }]}>
        {t("telemetryTitle")}
      </Text>
      {settings && (
        <>
          <SwitchRow
            detail={t("telemetryHelp")}
            disabled={busy || settings.locked}
            icon="chart"
            onChange={(enabled) => void update(enabled)}
            palette={palette}
            title={t("telemetryShare")}
            value={settings.enabled}
          />
          {settings.locked && (
            <Text style={[screen.teamEmail, { color: palette.sub }]}>{t("telemetryLocked")}</Text>
          )}
          {settings.preview === null ? (
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => void update("preview")}
              style={screen.cancelButton}
            >
              <Text style={[screen.cancelButtonText, { color: palette.blue }]}>
                {t(busy ? "loading" : "telemetryPreview")}
              </Text>
            </Pressable>
          ) : (
            <>
              <Text style={[screen.formLabel, { color: palette.ink }]}>
                {t("telemetrySnapshot")}
              </Text>
              <Text
                selectable
                style={[
                  screen.formInput,
                  { color: palette.ink, borderColor: palette.line, backgroundColor: palette.wash },
                ]}
              >
                {JSON.stringify(settings.preview, null, 2)}
              </Text>
            </>
          )}
        </>
      )}
      {error && (
        <Text accessibilityRole="alert" style={[screen.formError, { color: palette.amber }]}>
          {error}
        </Text>
      )}
    </View>
  );
}

function WorkspaceSheet({
  api,
  currentId,
  me,
  palette,
  visible,
  onClose,
  onRename,
  onWorkspace,
}: {
  api: DinghyApi;
  currentId: string;
  me: Me;
  palette: Palette;
  visible: boolean;
  onClose(): void;
  onRename(name: string): void;
  onWorkspace(workspaceId: string): void;
}) {
  const current = me.workspaces.find((workspace) => workspace.workspaceId === currentId);
  const [name, setName] = useState(current?.name ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setName(current?.name ?? ""), [current?.name]);
  const next = name.trim();
  const isDisabled = saving || !next || next === current?.name;
  const save = async () => {
    if (isDisabled) return;
    setSaving(true);
    setError(null);
    try {
      const result = await api.renameWorkspace(next);
      onRename(result.name);
    } catch (failure) {
      setError(readableError(failure));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Sheet onClose={onClose} palette={palette} title={t("pageWorkspace")} visible={visible}>
      <ScrollView keyboardShouldPersistTaps="handled" style={screen.settingsSheetScroll}>
        <WorkspaceChoices
          currentId={currentId}
          me={me}
          palette={palette}
          onPick={(workspaceId) => {
            onClose();
            onWorkspace(workspaceId);
          }}
        />
        {current !== undefined &&
          current.role !== "member" &&
          current.active &&
          !current.readOnly &&
          !current.suspended && (
            <View style={screen.sheetForm}>
              <Text style={[screen.formLabel, { color: palette.ink }]}>
                {t("workspaceNameLabel")}
              </Text>
              <TextInput
                accessibilityLabel={t("workspaceNameLabel")}
                maxLength={100}
                onChangeText={setName}
                style={[
                  screen.formInput,
                  { color: palette.ink, borderColor: palette.line, backgroundColor: palette.wash },
                ]}
                value={name}
              />
              {error !== null && (
                <Text style={[screen.formError, { color: palette.amber }]}>{error}</Text>
              )}
              <Pressable
                accessibilityRole="button"
                disabled={isDisabled}
                onPress={() => void save()}
                style={({ pressed }) => [
                  screen.formButton,
                  {
                    backgroundColor: palette.ink,
                    opacity: isDisabled ? 0.42 : pressed ? 0.72 : 1,
                  },
                ]}
              >
                <Text style={[screen.formButtonText, { color: palette.paper }]}>
                  {saving ? t("loading") : t("save")}
                </Text>
              </Pressable>
            </View>
          )}
        {current?.role === "owner" && me.billing === false && (
          <UsageReports api={api} palette={palette} />
        )}
      </ScrollView>
    </Sheet>
  );
}

function TeamSheet({
  api,
  workspace,
  meId,
  members,
  palette,
  visible,
  onClose,
}: {
  api: DinghyApi;
  workspace: Workspace | undefined;
  meId: string;
  members: Member[];
  palette: Palette;
  visible: boolean;
  onClose(): void;
}) {
  const { width, fontScale } = useWindowDimensions();
  const stacked = width / fontScale < 270;
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      dismissible={!busy}
      onClose={() => {
        if (!busy) onClose();
      }}
      palette={palette}
      title={t("mobileTeamTitle", { count: members.length })}
      visible={visible}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={screen.teamList}
        contentContainerStyle={screen.teamListContent}
      >
        {workspace && workspace.role !== "member" && (
          <Invitations
            api={api}
            owner={workspace.role === "owner"}
            canInvite={workspace.active && !workspace.readOnly && !workspace.suspended}
            palette={palette}
            busy={busy}
            setBusy={setBusy}
          />
        )}
        {members.map((member, index) => {
          const self = member.id === meId;
          const owner = member.role === "owner";
          const role = roleLabel(member.role);
          const roleBadge = (
            <Text
              style={[
                screen.teamRole,
                stacked && screen.teamBadgeStart,
                owner
                  ? { color: palette.blue, backgroundColor: palette.tint }
                  : { color: palette.sub, backgroundColor: palette.wash },
              ]}
            >
              {role}
            </Text>
          );
          return (
            <View key={member.id}>
              {index > 0 && (
                <View style={[screen.teamDivider, { backgroundColor: palette.line }]} />
              )}
              <View
                accessible
                accessibilityLabel={`${t("mobileTeamMember", {
                  name: self ? `${member.name}, ${t("you")}` : member.name,
                  role,
                })}, ${member.email}`}
                style={screen.teamRow}
              >
                <Avatar
                  name={member.name}
                  picture={member.pictureUrl}
                  size={42}
                  palette={palette}
                />
                <View style={screen.teamCopy}>
                  <View style={[screen.teamNameLine, stacked && screen.teamNameWrap]}>
                    <Text
                      numberOfLines={stacked ? undefined : 1}
                      style={[screen.teamName, { color: palette.ink }]}
                    >
                      {member.name}
                    </Text>
                    {self && (
                      <Text
                        style={[screen.teamYou, { color: palette.sub, borderColor: palette.line }]}
                      >
                        {t("you")}
                      </Text>
                    )}
                  </View>
                  <Text
                    numberOfLines={stacked ? undefined : 1}
                    style={[screen.teamEmail, { color: palette.sub }]}
                  >
                    {member.email}
                  </Text>
                  {stacked && roleBadge}
                </View>
                {!stacked && roleBadge}
              </View>
            </View>
          );
        })}
      </ScrollView>
    </Sheet>
  );
}

export function SavedRepliesSheet({
  api,
  canWrite,
  palette,
  visible,
  onClose,
}: {
  api: DinghyApi;
  canWrite: boolean;
  palette: Palette;
  visible: boolean;
  onClose(): void;
}) {
  const [replies, setReplies] = useState<SavedReply[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [shortcut, setShortcut] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reset = () => {
    setSelected(null);
    setShortcut("");
    setBody("");
    setError(null);
  };
  useEffect(() => {
    if (!visible) return;
    let active = true;
    setReplies(null);
    setError(null);
    void api.savedReplies().then(
      (result) => {
        if (active) setReplies(result.savedReplies);
      },
      (failure) => {
        if (active) setError(readableError(failure));
      },
    );
    return () => {
      active = false;
    };
  }, [api, visible]);
  const edit = (reply: SavedReply) => {
    setSelected(reply.id);
    setShortcut(reply.shortcut);
    setBody(reply.body);
    setError(null);
  };
  const save = async () => {
    const next = { shortcut: shortcut.trim(), body: body.trim() };
    if (!next.shortcut || !next.body || busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved =
        selected === null
          ? await api.addSavedReply(next)
          : await api.changeSavedReply(selected, next);
      setReplies((current) =>
        [...(current ?? []).filter((reply) => reply.id !== saved.id), saved].sort((left, right) =>
          left.shortcut.localeCompare(right.shortcut),
        ),
      );
      reset();
    } catch (failure) {
      setError(readableError(failure));
    } finally {
      setBusy(false);
    }
  };
  const remove = (reply: SavedReply) => {
    Alert.alert(
      t("savedReplyDeleteTitle", { shortcut: reply.shortcut }),
      t("savedReplyDeleteText"),
      [
        { text: t("cancel"), style: "cancel" },
        {
          text: t("delete"),
          style: "destructive",
          onPress: () => {
            setBusy(true);
            void api.deleteSavedReply(reply.id).then(
              () => {
                setReplies((current) => current?.filter((item) => item.id !== reply.id) ?? []);
                if (selected === reply.id) reset();
                setBusy(false);
              },
              (failure) => {
                setError(readableError(failure));
                setBusy(false);
              },
            );
          },
        },
      ],
    );
  };
  return (
    <Sheet onClose={onClose} palette={palette} title={t("pageSavedReplies")} visible={visible}>
      <ScrollView keyboardShouldPersistTaps="handled" style={screen.settingsSheetScroll}>
        {replies === null && error === null ? (
          <ActivityIndicator color={palette.blue} style={screen.sheetLoading} />
        ) : (
          replies?.map((reply) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: !canWrite || busy }}
              disabled={!canWrite || busy}
              key={reply.id}
              onPress={() => edit(reply)}
              style={[screen.replySettingRow, { borderBottomColor: palette.line }]}
            >
              <View style={screen.workspaceChoiceCopy}>
                <Text style={[screen.replyShortcut, { color: palette.ink }]}>
                  /{reply.shortcut}
                </Text>
                <Text numberOfLines={2} style={[screen.preferenceDetail, { color: palette.sub }]}>
                  {reply.body}
                </Text>
              </View>
              {canWrite && (
                <Pressable
                  accessibilityLabel={t("savedReplyDeleteLabel", { shortcut: reply.shortcut })}
                  accessibilityRole="button"
                  disabled={busy}
                  hitSlop={8}
                  onPress={(event) => {
                    event.stopPropagation();
                    remove(reply);
                  }}
                  style={screen.deleteReply}
                >
                  <Icon name="x" size={17} color={palette.sub} />
                </Pressable>
              )}
            </Pressable>
          ))
        )}
        {replies?.length === 0 && (
          <Text style={[screen.emptySheetCopy, { color: palette.sub }]}>
            {t("savedRepliesNone")}
          </Text>
        )}
        {error !== null && (
          <Text accessibilityRole="alert" style={[screen.formError, { color: palette.amber }]}>
            {error}
          </Text>
        )}
        {canWrite && (
          <View style={screen.sheetForm}>
            <Text style={[screen.formLabel, { color: palette.ink }]}>
              {selected === null ? t("savedReplyNew") : t("savedReplyEditLabel", { shortcut })}
            </Text>
            <TextInput
              editable={!busy}
              accessibilityLabel={t("savedReplyShortcut")}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={32}
              onChangeText={setShortcut}
              placeholder={t("savedReplyShortcutPlaceholder")}
              placeholderTextColor={palette.sub}
              style={[
                screen.formInput,
                { color: palette.ink, borderColor: palette.line, backgroundColor: palette.wash },
              ]}
              value={shortcut}
            />
            <TextInput
              editable={!busy}
              accessibilityLabel={t("savedReplyBody")}
              multiline
              onChangeText={setBody}
              placeholder={t("savedReplyBody")}
              placeholderTextColor={palette.sub}
              style={[
                screen.formInput,
                screen.replyBodyInput,
                { color: palette.ink, borderColor: palette.line, backgroundColor: palette.wash },
              ]}
              value={body}
            />
            <View style={screen.formActions}>
              {selected !== null && (
                <Pressable disabled={busy} onPress={reset} style={screen.cancelButton}>
                  <Text style={[screen.cancelButtonText, { color: palette.ink }]}>
                    {t("cancel")}
                  </Text>
                </Pressable>
              )}
              <Pressable
                accessibilityRole="button"
                disabled={busy || !shortcut.trim() || !body.trim()}
                onPress={() => void save()}
                style={({ pressed }) => [
                  screen.formButton,
                  {
                    backgroundColor: palette.ink,
                    opacity: busy || !shortcut.trim() || !body.trim() ? 0.42 : pressed ? 0.72 : 1,
                  },
                ]}
              >
                <Text style={[screen.formButtonText, { color: palette.paper }]}>
                  {busy ? t("loading") : t("save")}
                </Text>
              </Pressable>
            </View>
          </View>
        )}
      </ScrollView>
    </Sheet>
  );
}

export function SettingsScreen({
  api,
  me,
  members,
  hasAppLock,
  palette,
  pushStatus,
  session,
  signingOut,
  theme,
  onAccountDeleted,
  onAppLock,
  onAway,
  onEnablePush,
  onSessionEnded,
  onSignOut,
  onProfileSaved,
  onTheme,
  onWorkspace,
  onWorkspaceRenamed,
}: {
  api: DinghyApi;
  me: Me | null;
  members: Member[];
  hasAppLock: boolean;
  palette: Palette;
  pushStatus: PushStatus;
  session: Session;
  signingOut: boolean;
  theme: ThemePreference;
  onAccountDeleted(): void;
  onAppLock(isOn: boolean): Promise<void>;
  onAway(): void;
  onEnablePush(): void;
  onSessionEnded(failure: ApiError): void;
  onSignOut(): void;
  onProfileSaved(me: Me): void;
  onTheme(theme: ThemePreference): void;
  onWorkspace(workspaceId: string): void;
  onWorkspaceRenamed(name: string): void;
}) {
  const dockInset = useTabBarInset();
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [teamOpen, setTeamOpen] = useState(false);
  const [repliesOpen, setRepliesOpen] = useState(false);
  const [alerts, setAlerts] = useState<AlertSettings | null>(null);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [alertsBusy, setAlertsBusy] = useState(false);
  const [alertsError, setAlertsError] = useState<string | null>(null);
  const [lockBusy, setLockBusy] = useState(false);
  const [lockError, setLockError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void api.alerts().then(
      (result) => {
        if (active) setAlerts(result);
      },
      (failure) => {
        if (active) setAlertsError(readableError(failure));
      },
    );
    return () => {
      active = false;
    };
  }, [api]);
  const pushCopy = {
    checking: t("mobilePushChecking"),
    enabled: t("mobilePushEnabled"),
    denied: t("mobilePushDenied"),
    unavailable: t("mobilePushUnavailable"),
    error: t("mobilePushError"),
  }[pushStatus];
  const away = me?.away ?? false;
  const name = me?.name ?? session.operator.name;
  const workspace = me?.workspaces.find((item) => item.workspaceId === session.workspace.id);
  const workspaceName = workspace?.name ?? session.workspace.name;
  const changeAlerts = async (change: AlertChange) => {
    if (alertsBusy) return;
    setAlertsBusy(true);
    setAlertsError(null);
    try {
      setAlerts(await api.setAlerts(change));
    } catch (failure) {
      setAlertsError(readableError(failure));
    } finally {
      setAlertsBusy(false);
    }
  };
  const changeLock = async (isOn: boolean) => {
    setLockBusy(true);
    setLockError(null);
    try {
      await onAppLock(isOn);
    } catch (failure) {
      setLockError(readableError(failure));
    } finally {
      setLockBusy(false);
    }
  };
  return (
    <>
      <View
        pointerEvents="none"
        style={[screen.settingsOverscrollSky, { backgroundColor: palette.analyticsSky }]}
      />
      <ScrollView
        scrollIndicatorInsets={{ bottom: dockInset }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          backgroundColor: palette.paper,
          flexGrow: 1,
          paddingBottom: 16 + dockInset,
        }}
      >
        <SettingsHeader workspace={workspaceName} palette={palette} />
        <View
          style={[
            screen.profilePanel,
            { backgroundColor: palette.sheet, borderColor: palette.line },
          ]}
        >
          <Pressable
            accessibilityLabel={t("pageProfile")}
            accessibilityRole="button"
            disabled={me === null}
            onPress={() => setProfileOpen(true)}
            style={({ pressed }) => [screen.profileIdentity, pressed && { opacity: 0.7 }]}
          >
            <View style={screen.profileAvatar}>
              <Avatar name={name} picture={me?.pictureUrl ?? null} size={52} palette={palette} />
              <View
                style={[
                  screen.profileStatusDot,
                  {
                    backgroundColor: away ? palette.amber : palette.green,
                    borderColor: palette.sheet,
                  },
                ]}
              />
            </View>
            <View style={screen.profileCopy}>
              <Text style={[screen.profileName, { color: palette.ink }]}>{name}</Text>
              <Text style={[screen.profileEmail, { color: palette.sub }]}>{me?.email ?? ""}</Text>
            </View>
            {me !== null && (
              <View style={screen.editProfile}>
                <Text style={[screen.themeChoiceText, { color: palette.blue }]}>{t("edit")}</Text>
                <Icon name="next" size={14} color={palette.blue} />
              </View>
            )}
          </Pressable>
          <View
            accessibilityLabel={t("mobileHarborAvailability")}
            accessibilityRole="radiogroup"
            style={[screen.presenceControl, { backgroundColor: palette.wash }]}
          >
            <PresenceChoice
              active={!away}
              activeBackground="#bcebd2"
              activeTextColor="#12382c"
              indicatorColor="#167052"
              label={t("statusAvailable")}
              onPress={() => away && onAway()}
              palette={palette}
            />
            <PresenceChoice
              active={away}
              activeBackground={palette.line}
              activeTextColor={palette.ink}
              indicatorColor={palette.amber}
              label={t("statusAway")}
              onPress={() => !away && onAway()}
              palette={palette}
            />
          </View>
        </View>
        <ThemeChoice onTheme={onTheme} palette={palette} theme={theme} />
        <View style={screen.preferencesSection}>
          <Text style={[screen.settingsSectionTitle, { color: palette.sub }]}>
            {t("pageNotifications")}
          </Text>
          <NotificationPreference
            detail={pushCopy}
            disabled={pushStatus === "checking" || pushStatus === "unavailable"}
            onPress={onEnablePush}
            palette={palette}
            status={pushStatus}
          />
          {alerts?.emailAvailable === true && (
            <SwitchRow
              detail={t("emailAlertsHelp")}
              disabled={alertsBusy}
              icon="mail"
              onChange={(email) => void changeAlerts({ email })}
              palette={palette}
              title={t("emailAlerts")}
              value={alerts.email}
            />
          )}
          {alerts?.scope !== undefined && (
            <SettingsRow
              detail={scopeLabels[alerts.scope]}
              icon="chat"
              onPress={() => setScopeOpen(true)}
              palette={palette}
              title={t("alertScope")}
            />
          )}
          {alerts?.pauseAway !== undefined && (
            <SwitchRow
              detail={t("alertPauseAwayHelp")}
              disabled={alertsBusy}
              icon="pause"
              onChange={(pauseAway) => void changeAlerts({ pauseAway })}
              palette={palette}
              title={t("alertPauseAway")}
              value={alerts.pauseAway}
            />
          )}
          {alerts?.productUpdates !== undefined && workspace?.role === "owner" && (
            <SwitchRow
              detail={t("extraTipsHelp")}
              disabled={
                alertsBusy || !workspace.active || workspace.readOnly || workspace.suspended
              }
              icon="mail"
              onChange={(productUpdates) => void changeAlerts({ productUpdates })}
              palette={palette}
              title={t("extraTips")}
              value={alerts.productUpdates}
            />
          )}
          {alertsError !== null && (
            <Text style={[screen.formError, { color: palette.amber }]}>{alertsError}</Text>
          )}
        </View>
        <View style={screen.preferencesSection}>
          <Text style={[screen.settingsSectionTitle, { color: palette.sub }]}>
            {t("mobilePrivacy")}
          </Text>
          <SwitchRow
            detail={t("mobileAppLockHelp")}
            disabled={lockBusy}
            icon="lock"
            onChange={(isOn) => void changeLock(isOn)}
            palette={palette}
            title={t("mobileAppLock")}
            value={hasAppLock}
          />
          {lockError !== null && (
            <Text style={[screen.formError, { color: palette.amber }]}>{lockError}</Text>
          )}
        </View>
        {me !== null && (
          <View style={screen.preferencesSection}>
            <Text style={[screen.settingsSectionTitle, { color: palette.sub }]}>
              {t("settingsGroupWorkspace")}
            </Text>
            <SettingsRow
              detail={workspaceName}
              icon="settings"
              onPress={() => setWorkspaceOpen(true)}
              palette={palette}
              title={t("pageWorkspace")}
            />
            <SettingsRow
              detail={t("mobileSettingsMemberCount", { count: members.length })}
              icon="people"
              onPress={() => setTeamOpen(true)}
              palette={palette}
              title={t("pageTeam")}
            />
            <SettingsRow
              icon="bookmark"
              onPress={() => setRepliesOpen(true)}
              palette={palette}
              title={t("pageSavedReplies")}
            />
            {workspace !== undefined && workspace.role !== "member" && (
              <AdminTools
                api={api}
                canWrite={workspace.active && !workspace.readOnly && !workspace.suspended}
                palette={palette}
              />
            )}
            {workspace && (
              <WebSettings
                api={api}
                me={me}
                session={session}
                workspace={workspace}
                palette={palette}
              />
            )}
          </View>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: signingOut }}
          disabled={signingOut}
          onPress={onSignOut}
          style={({ pressed }) => [screen.signOutAction, { opacity: pressed ? 0.65 : 1 }]}
        >
          <Icon name="arrow" size={18} color={palette.sub} />
          <View style={screen.signOutCopy}>
            <Text style={[screen.signOutTitle, { color: palette.ink }]}>
              {signingOut ? t("mobileSigningOut") : t("signOut")}
            </Text>
          </View>
        </Pressable>
        {/* Small and far below Sign out, so nobody presses it by mistake. */}
        {me !== null && (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: signingOut }}
            disabled={signingOut}
            onPress={() => setDeleteOpen(true)}
            style={({ pressed }) => [screen.deleteAccountAction, { opacity: pressed ? 0.65 : 1 }]}
          >
            <Text style={[screen.deleteAccountTitle, { color: palette.danger }]}>
              {t("deleteAccountOpen")}
            </Text>
          </Pressable>
        )}
        <AppVersion palette={palette} />
      </ScrollView>
      {alerts?.scope !== undefined && (
        <AlertScopeSheet
          onClose={() => setScopeOpen(false)}
          onScope={(scope) => void changeAlerts({ scope })}
          palette={palette}
          scope={alerts.scope}
          visible={scopeOpen}
        />
      )}
      {me !== null && (
        <>
          <WorkspaceSheet
            api={api}
            currentId={session.workspace.id}
            me={me}
            onClose={() => setWorkspaceOpen(false)}
            onRename={onWorkspaceRenamed}
            onWorkspace={onWorkspace}
            palette={palette}
            visible={workspaceOpen}
          />
          <TeamSheet
            api={api}
            workspace={workspace}
            meId={me.id}
            members={members}
            onClose={() => setTeamOpen(false)}
            palette={palette}
            visible={teamOpen}
          />
          <SavedRepliesSheet
            api={api}
            canWrite={workspace?.active === true && !workspace.readOnly && !workspace.suspended}
            onClose={() => setRepliesOpen(false)}
            palette={palette}
            visible={repliesOpen}
          />
          <DeleteAccountSheet
            api={api}
            me={me}
            onClose={() => setDeleteOpen(false)}
            onDeleted={() => {
              setDeleteOpen(false);
              onAccountDeleted();
            }}
            onSessionEnded={(failure) => {
              setDeleteOpen(false);
              onSessionEnded(failure);
            }}
            palette={palette}
            visible={deleteOpen}
          />
          <ProfileSheet
            api={api}
            me={me}
            onClose={() => setProfileOpen(false)}
            onSaved={onProfileSaved}
            palette={palette}
            visible={profileOpen}
          />
        </>
      )}
    </>
  );
}
